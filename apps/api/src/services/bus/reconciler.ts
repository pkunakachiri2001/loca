/**
 * Famba Bus Ticketing — Background Payment Reconciliation & Seat-Hold Expiry Worker (DEC-24)
 *
 * Ensures:
 * 1. If a passenger approves EcoCash/InnBucks and closes their browser while a webhook drops,
 *    the worker polls Paynow before expiring their HELD order and still issues their QR ticket.
 * 2. Terminal Paynow failures (Cancelled / Failed / Disputed) release seats immediately.
 * 3. Truly abandoned holds past `holdExpiresAt` are cleanly marked EXPIRED in the DB.
 */

import { logger } from '../../config/logger';
import { pollCompanyPaynowOrder } from './paymentAdapter';

export interface ReconcileSummary {
  checked: number;
  finalizedPaid: number;
  failedReleased: number;
  expiredReleased: number;
}

export async function reconcilePendingBusOrders(
  prisma: any,
  finalizeOrderPaidFn: (orderId: string, txRef: string, opts?: { allowLatePaymentCheck?: boolean }) => Promise<any>,
  now: Date = new Date()
): Promise<ReconcileSummary> {
  const summary: ReconcileSummary = {
    checked: 0,
    finalizedPaid: 0,
    failedReleased: 0,
    expiredReleased: 0,
  };

  const heldOrders = await prisma.busTicketOrder.findMany({
    where: { status: 'HELD' },
  });

  const nowMs = now.getTime();
  for (const order of heldOrders || []) {
    summary.checked++;
    const holdMs = new Date(order.holdExpiresAt).getTime();
    const ageMs = nowMs - new Date(order.createdAt || nowMs).getTime();
    const isPastHold = holdMs <= nowMs;

    // For LIVE Paynow orders older than 90s (or past hold expiry), poll Paynow as source of truth first
    if (!order.isDummyPayment && order.paynowPollUrl && (isPastHold || ageMs >= 90_000)) {
      const cfg = await prisma.busPaymentConfig
        .findUnique({ where: { companyId: order.companyId } })
        .catch(() => null);
      const poll = await pollCompanyPaynowOrder(cfg, order.paynowPollUrl);

      if (poll?.paid && (poll.amount === undefined || poll.amount >= Number(order.totalAmount))) {
        await finalizeOrderPaidFn(
          order.id,
          poll.paynowReference || order.paynowReference || `PAYNOW-REC-${Date.now()}`,
          { allowLatePaymentCheck: isPastHold }
        );
        summary.finalizedPaid++;
        continue;
      }

      if (poll?.isTerminalFailure) {
        await prisma.busTicketOrder.update({ where: { id: order.id }, data: { status: 'FAILED' } });
        await prisma.busTicket.updateMany({ where: { orderId: order.id }, data: { status: 'EXPIRED' } });
        summary.failedReleased++;
        continue;
      }
    }

    // Expire any hold whose TTL has elapsed
    if (isPastHold) {
      await prisma.busTicketOrder.update({ where: { id: order.id }, data: { status: 'EXPIRED' } });
      await prisma.busTicket.updateMany({ where: { orderId: order.id }, data: { status: 'EXPIRED' } });
      summary.expiredReleased++;
    }
  }

  return summary;
}

let workerInterval: NodeJS.Timeout | null = null;

export function startBusPaymentReconciliationWorker(
  prisma: any,
  finalizeOrderPaidFn: (orderId: string, txRef: string, opts?: { allowLatePaymentCheck?: boolean }) => Promise<any>,
  intervalMs = 60_000
): void {
  if (process.env.NODE_ENV === 'test' || workerInterval) return;

  workerInterval = setInterval(async () => {
    try {
      const res = await reconcilePendingBusOrders(prisma, finalizeOrderPaidFn);
      if (res.finalizedPaid > 0 || res.failedReleased > 0 || res.expiredReleased > 0) {
        logger.info('[BusPaymentReconciler] Sweep completed:', res);
      }
    } catch (err: any) {
      logger.error('[BusPaymentReconciler] Sweep error:', err?.message);
    }
  }, intervalMs);
  workerInterval.unref?.();
}
