/**
 * Famba — Bus Ticketing & On-Board QR Scanning Routes
 *
 * Implements DEC-01..DEC-13 from BUS_TICKETING_DECISIONS_AND_ARCHITECTURE.md:
 * - Multi-tenant (companyId-scoped), launched with partner bus operator first
 * - Capacity-based segment-aware seating (Option A, no seat picker)
 * - Dynamic multi-stop routes & stop-to-stop USD fare matrix
 * - Recurring-rule schedule engine + per-date exceptions
 * - 1 individual signed QR ticket per passenger
 * - Dummy EcoCash USD & InnBucks USD adapter (ready for live Paynow swap)
 * - Strict conductor isolation (only explicitly assigned trips)
 */

import { Router, Request, Response, NextFunction } from 'express';
import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import { prisma } from '../config/database';
import { authenticate, authorize } from '../middleware/auth';
import { ApiError } from '../middleware/errorHandler';
import { logger } from '../config/logger';
import { sendImage } from '../services/whatsapp/sender';
import {
  generateTicketCode,
  signBusTicketToken,
  verifyBusTicketToken,
  generateTicketQrDataUrl,
  getBusTicketPublicKeyInfo,
} from '../services/bus/ticketCrypto';
import {
  computeSegmentAvailableSeats,
  buildStopManifestSummaries,
} from '../services/bus/capacity';
import {
  buildHarareDepartureDate,
  buildTripCode,
  formatIsoDate,
  hhmmToMinutes,
  materializeScheduleRuleTrips,
  parseIsoDateUtc,
  validateSameDayTurnaround,
} from '../services/bus/scheduler';
import {
  initiateBusPayment,
  BusPaymentMethodType,
  computeOrderFeeBreakdown,
  isTerminalPaynowFailureStatus,
  pollCompanyPaynowOrder,
  testCompanyPaynowCredentials,
  validateZimbabweMobilePaymentPhone,
  verifyCompanyPaynowWebhookHash,
} from '../services/bus/paymentAdapter';
import {
  reconcilePendingBusOrders,
  startBusPaymentReconciliationWorker,
} from '../services/bus/reconciler';
import {
  encryptPaynowSecret,
  maskCredential,
} from '../services/bus/credentialCrypto';

const router = Router();

const DEFAULT_HOLD_MINUTES = 10;
const DEFAULT_RESCHEDULE_CUTOFF_MINUTES = 120;
const DEFAULT_BOOKING_CUTOFF_MINUTES = 15;
const PRE_BOARDING_OPEN_MINUTES = 120; // DEC-27: boarding opens 2 hours before departure
const POST_ARRIVAL_AUTO_CLOSE_MINUTES = 240; // DEC-27: auto-close 4 hours past estimated arrival

function formatHarareTime12h(date: Date): string {
  return `${new Intl.DateTimeFormat('en-US', {
    timeZone: 'Africa/Harare',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).format(date)} CAT`;
}

async function getCompanyPaymentConfig(companyId: string) {
  if (!prisma.busPaymentConfig) return null;
  return prisma.busPaymentConfig.findUnique({ where: { companyId } });
}

function sanitizePaymentConfigForClient(companyId: string, cfg: any) {
  const apiUrl = process.env.API_URL || 'http://localhost:5000';
  return {
    companyId,
    mode: cfg?.mode || 'SANDBOX',
    paynowIntegrationIdMasked: maskCredential(cfg?.paynowIntegrationId),
    paynowIntegrationIdSet: Boolean(cfg?.paynowIntegrationId),
    paynowKeyConfigured: Boolean(cfg?.paynowIntegrationKeyEncrypted),
    paynowKeyLast4: cfg?.paynowKeyLast4 || null,
    currency: cfg?.currency || 'USD',
    platformFeeFlatUsd: Number(cfg?.platformFeeFlatUsd || 0),
    platformFeePct: Number(cfg?.platformFeePct || 0),
    feePayer: cfg?.feePayer || 'PASSENGER',
    seatHoldMinutes: Number(cfg?.seatHoldMinutes || DEFAULT_HOLD_MINUTES),
    rescheduleCutoffMinutes: Number(cfg?.rescheduleCutoffMinutes || DEFAULT_RESCHEDULE_CUTOFF_MINUTES),
    webhookUrl: `${apiUrl}/api/bus/payments/paynow-webhook/${companyId}`,
  };
}

/**
 * Idempotently transitions a HELD (or late-paid EXPIRED) bus order + all its tickets to PAID.
 * Enforces DEC-23 late-payment capacity guard: if a payment arrives AFTER the 10-minute seat hold
 * expired AND the bus has since filled up, marks PAID_OVERBOOKED_REFUND_REQUIRED instead of overbooking.
 */
async function finalizeBusOrderPaid(
  orderId: string,
  paynowTransactionId: string,
  opts?: { allowLatePaymentCheck?: boolean }
) {
  const order = await prisma.busTicketOrder.findUnique({
    where: { id: orderId },
    include: {
      tickets: true,
      trip: { include: { route: true, company: true } },
    },
  });
  if (!order) throw new ApiError(404, 'Ticket order not found.');

  if (order.status === 'PAID') {
    const existingTickets = await prisma.busTicket.findMany({
      where: { orderId: order.id },
      orderBy: { createdAt: 'asc' },
    });
    return { order, tickets: existingTickets, alreadyPaid: true, overbookedRefundRequired: false };
  }

  if (order.status === 'PAID_OVERBOOKED_REFUND_REQUIRED') {
    const existingTickets = await prisma.busTicket.findMany({
      where: { orderId: order.id },
      orderBy: { createdAt: 'asc' },
    });
    return { order, tickets: existingTickets, alreadyPaid: true, overbookedRefundRequired: true };
  }

  const paidAt = new Date();
  const orderTickets = order.tickets || [];
  const holdAlreadyExpired =
    order.status === 'EXPIRED' ||
    order.status === 'FAILED' ||
    (opts?.allowLatePaymentCheck && new Date(order.holdExpiresAt).getTime() < paidAt.getTime());

  if (holdAlreadyExpired && orderTickets.length > 0) {
    const trip = await prisma.busTrip.findUnique({
      where: { id: order.tripId },
      include: {
        route: true,
        company: true,
        tickets: { include: { order: { select: { holdExpiresAt: true } } } },
      },
    });

    const otherTickets = (trip?.tickets || []).filter((t: any) => t.orderId !== order.id);
    const originOrder = orderTickets[0].originStopOrder;
    const destOrder = orderTickets[0].destinationStopOrder;
    const avail = trip
      ? computeSegmentAvailableSeats(
          trip.onlineSeatCap,
          otherTickets,
          originOrder,
          destOrder,
          paidAt
        )
      : { availableSeats: 0 };

    const tripUnavailable = !trip || !['SCHEDULED', 'BOARDING'].includes(trip.status);
    if (tripUnavailable || avail.availableSeats < orderTickets.length) {
      const overbookReason = tripUnavailable
        ? 'Late mobile-money confirmation received after trip closed — priority refund required'
        : 'Late mobile-money confirmation received after bus reached full capacity — priority refund required';

      const overbookOrder = await prisma.busTicketOrder.update({
        where: { id: order.id },
        data: {
          status: 'PAID_OVERBOOKED_REFUND_REQUIRED',
          paidAt,
          paynowTransactionId,
        },
      });

      await prisma.busTicket.updateMany({
        where: { orderId: order.id },
        data: {
          status: 'REFUNDED',
          refundEligible: true,
          refundStatus: 'PENDING',
          refundReason: overbookReason,
        },
      });

      await prisma.notification
        .create({
          data: {
            userId: order.buyerUserId,
            type: 'BOOKING_CANCELLED',
            title: 'Payment Received After Bus Filled — Priority Refund Queued',
            message: `Your payment of $${Number(order.totalAmount).toFixed(2)} USD (${order.orderRef}) arrived after the seat hold expired and the bus had already filled. Your refund has been queued with ${trip?.company?.name || 'the bus operator'}.`,
            link: '/dashboard/tickets',
          },
        })
        .catch(() => {});

      if (trip?.company?.ownerId) {
        await prisma.notification
          .create({
            data: {
              userId: trip.company.ownerId,
              type: 'SYSTEM',
              title: 'Priority Refund Required — Late Payment After Bus Full',
              message: `Order ${order.orderRef} ($${Number(order.totalAmount).toFixed(2)} USD via ${order.paymentMethod}) confirmed after hold expiry while trip ${trip.tripCode} was full. Please process refund in Payments → Refunds Queue.`,
              link: '/bus-ops',
            },
          })
          .catch(() => {});
      }

      const refundedTickets = await prisma.busTicket.findMany({
        where: { orderId: order.id },
        orderBy: { createdAt: 'asc' },
      });
      return {
        order: overbookOrder,
        tickets: refundedTickets,
        alreadyPaid: false,
        overbookedRefundRequired: true,
      };
    }
  }

  const updatedOrder = await prisma.busTicketOrder.update({
    where: { id: order.id },
    data: {
      status: 'PAID',
      paidAt,
      paynowTransactionId,
    },
  });

  await prisma.busTicket.updateMany({
    where: { orderId: order.id },
    data: { status: 'PAID' },
  });

  await prisma.busTrip.update({
    where: { id: order.tripId },
    data: { manifestVersion: (order.trip?.manifestVersion || 1) + 1 },
  });

  const paidTickets = await prisma.busTicket.findMany({
    where: { orderId: order.id },
    orderBy: { createdAt: 'asc' },
  });

  if (process.env.NODE_ENV !== 'test') {
    for (const t of paidTickets) {
      if (t.qrCodeDataUrl) {
        const caption = `🎫 *Famba Bus Ticket (${t.ticketCode})*\nPassenger: ${t.passengerName}\nRoute: ${t.originStopName} → ${t.destinationStopName}\nTrip: ${order.trip?.tripCode}\nReschedule allowed up to 2h before departure. Show this QR to the conductor when boarding.`;
        sendImage(t.passengerPhone, t.qrCodeDataUrl, caption).catch((err) =>
          logger.warn('[BusTicket] WhatsApp dispatch skipped:', err?.message)
        );
      }
    }
  }

  return { order: updatedOrder, tickets: paidTickets, alreadyPaid: false, overbookedRefundRequired: false };
}

// Start 60-second background reconciliation worker (auto-skips in test mode)
startBusPaymentReconciliationWorker(prisma, finalizeBusOrderPaid, 60_000);

async function resolveOperatorCompanyId(req: Request): Promise<string> {
  const user = req.user!;
  if (user.role === 'ADMIN') {
    const requested = (req.query.companyId as string) || (req.body?.companyId as string);
    if (requested) return requested;
    const firstBusCompany = await prisma.company.findFirst({
      where: { categories: { has: 'BUS_TICKETING' } },
      select: { id: true },
    });
    if (firstBusCompany) return firstBusCompany.id;
    const anyCompany = await prisma.company.findFirst({ select: { id: true } });
    if (anyCompany) return anyCompany.id;
    throw new ApiError(404, 'No bus operator company found.');
  }

  const owned = await prisma.company.findUnique({
    where: { ownerId: user.id },
    select: { id: true },
  });
  if (owned) return owned.id;

  const staff = await prisma.busStaff.findFirst({
    where: { userId: user.id, staffRole: 'OPERATOR_MANAGER', isActive: true },
    select: { companyId: true },
  });
  if (staff) return staff.companyId;

  throw new ApiError(403, 'No active bus operator company linked to your account.');
}

async function assertConductorTripAccess(
  req: Request,
  tripId: string
): Promise<{ trip: any; staffId: string | null }> {
  const user = req.user!;
  const trip = await prisma.busTrip.findUnique({
    where: { id: tripId },
    include: {
      route: { include: { stops: { orderBy: { stopOrder: 'asc' } } } },
      bus: true,
      company: { select: { id: true, name: true, ownerId: true } },
    },
  });

  if (!trip) {
    throw new ApiError(404, 'Bus trip not found.');
  }

  if (user.role === 'ADMIN') {
    return { trip, staffId: null };
  }

  if (user.role === 'BUS_OPERATOR') {
    const companyId = await resolveOperatorCompanyId(req);
    if (trip.companyId !== companyId) {
      throw new ApiError(403, 'Forbidden: Trip belongs to another bus operator.');
    }
    return { trip, staffId: null };
  }

  // Strictly enforce DEC-08 for BUS_CONDUCTOR: active staff + explicit trip assignment
  const staff = await prisma.busStaff.findFirst({
    where: { userId: user.id, companyId: trip.companyId, isActive: true },
  });
  if (!staff) {
    throw new ApiError(403, 'Forbidden: Your conductor profile is inactive or belongs to another operator.');
  }

  const assignment = await prisma.busTripConductor.findFirst({
    where: { tripId: trip.id, staffId: staff.id },
  });
  if (!assignment) {
    throw new ApiError(403, 'Forbidden: You are not assigned to this bus trip.');
  }

  return { trip, staffId: staff.id };
}

async function resolveScanVerdict(params: {
  trip: any;
  rawInput: string;
  scannedByUserId: string;
  boardedByStaffId: string | null;
  stopName?: string;
  wasOffline?: boolean;
  scannedAt?: Date;
  deviceId?: string;
  clientScanId?: string;
  lateOriginOverride?: boolean;
  auditNote?: string;
}) {
  const {
    trip,
    rawInput,
    scannedByUserId,
    boardedByStaffId,
    stopName,
    wasOffline = false,
    scannedAt = new Date(),
    deviceId,
    clientScanId,
    lateOriginOverride = false,
    auditNote,
  } = params;

  if (trip.status === 'CANCELLED') {
    throw new ApiError(400, 'This departure has been cancelled. Do not board passengers.');
  }
  if (trip.status === 'COMPLETED' && !wasOffline) {
    throw new ApiError(400, 'This trip has already been completed. Boarding is closed.');
  }

  // DEC-27 Smart Time Guardrails on live scans (2h pre-boarding open; 4h post-arrival hard auto-close)
  if (!wasOffline) {
    const depMs = trip.departureTime ? new Date(trip.departureTime).getTime() : 0;
    const arrMs = trip.estimatedArrivalTime
      ? new Date(trip.estimatedArrivalTime).getTime()
      : depMs > 0
      ? depMs + 360 * 60_000
      : 0;
    const scanMs = scannedAt.getTime();

    if (depMs > 0 && scanMs < depMs - PRE_BOARDING_OPEN_MINUTES * 60_000) {
      const opensAt = new Date(depMs - PRE_BOARDING_OPEN_MINUTES * 60_000);
      throw new ApiError(
        400,
        `Boarding has not opened yet. Scanning opens 2 hours before departure (at ${formatHarareTime12h(opensAt)}).`
      );
    }

    if (arrMs > 0 && scanMs > arrMs + POST_ARRIVAL_AUTO_CLOSE_MINUTES * 60_000) {
      if (trip.status !== 'COMPLETED') {
        await prisma.busTrip.update({
          where: { id: trip.id },
          data: { status: 'COMPLETED' },
        });
      }
      throw new ApiError(
        400,
        'This departure has ended (more than 4 hours past scheduled arrival). Boarding is closed.'
      );
    }
  }

  const trimmed = (rawInput || '').trim();
  if (!trimmed) {
    throw new ApiError(400, 'QR token or ticket code is required.');
  }

  // Idempotency guard for flaky-3G offline sync retries (prevents false duplicate alerts)
  if (clientScanId) {
    const existingLog = await prisma.ticketScanLog.findFirst({
      where: { clientScanId },
    });
    if (existingLog) {
      const linkedTicket = existingLog.ticketId
        ? await prisma.busTicket.findUnique({ where: { id: existingLog.ticketId } })
        : null;
      return {
        ok: existingLog.result === 'VALID_BOARDED',
        result: existingLog.result,
        idempotentReplay: true,
        message:
          existingLog.result === 'VALID_BOARDED'
            ? `Already synced (${existingLog.scannedCode}).`
            : `Previously recorded as ${existingLog.result}.`,
        ticket: linkedTicket
          ? {
              id: linkedTicket.id,
              ticketCode: linkedTicket.ticketCode,
              passengerName: linkedTicket.passengerName,
              originStopName: linkedTicket.originStopName,
              destinationStopName: linkedTicket.destinationStopName,
              boardedAt: linkedTicket.boardedAt,
              status: linkedTicket.status,
            }
          : null,
      };
    }
  }

  let ticket: any = null;
  let scannedCodeLabel = trimmed.slice(0, 40);

  if (trimmed.startsWith('FMB2.') || trimmed.startsWith('FMB1.')) {
    const verified = verifyBusTicketToken(trimmed);
    if (!verified.valid || !verified.payload) {
      await prisma.ticketScanLog.create({
        data: {
          clientScanId: clientScanId || null,
          companyId: trip.companyId,
          tripId: trip.id,
          ticketId: null,
          scannedCode: scannedCodeLabel,
          scannedByUserId,
          result: 'INVALID_SIGNATURE',
          scannedAt,
          wasOffline,
          deviceId,
          stopName,
          notes: verified.reason || 'Tampered or invalid QR signature',
        },
      });
      return {
        ok: false,
        result: 'INVALID_SIGNATURE',
        message: 'Invalid or tampered QR ticket signature. Do not board.',
        ticket: null,
      };
    }

    scannedCodeLabel = verified.payload.c;
    ticket = await prisma.busTicket.findUnique({
      where: { id: verified.payload.t },
      include: { trip: { include: { route: true } } },
    });
  } else {
    const normalizedCode = trimmed.toUpperCase();
    scannedCodeLabel = normalizedCode;
    ticket = await prisma.busTicket.findUnique({
      where: { ticketCode: normalizedCode },
      include: { trip: { include: { route: true } } },
    });
  }

  if (!ticket) {
    await prisma.ticketScanLog.create({
      data: {
        clientScanId: clientScanId || null,
        companyId: trip.companyId,
        tripId: trip.id,
        ticketId: null,
        scannedCode: scannedCodeLabel,
        scannedByUserId,
        result: 'NOT_FOUND',
        scannedAt,
        wasOffline,
        deviceId,
        stopName,
      },
    });
    return {
      ok: false,
      result: 'NOT_FOUND',
      message: 'Ticket not found in Famba registry.',
      ticket: null,
    };
  }

  // Wrong trip / wrong bus check
  if (ticket.tripId !== trip.id) {
    await prisma.ticketScanLog.create({
      data: {
        clientScanId: clientScanId || null,
        companyId: trip.companyId,
        tripId: trip.id,
        ticketId: ticket.id,
        scannedCode: ticket.ticketCode,
        scannedByUserId,
        result: 'WRONG_TRIP',
        scannedAt,
        wasOffline,
        deviceId,
        stopName,
        notes: `Ticket belongs to trip ${ticket.trip?.tripCode || ticket.tripId}`,
      },
    });
    const cleanExpectedRoute = String(ticket.trip?.route?.name || 'another route')
      .replace(/\s*(?:→|->|â†’)\s*/g, ' to ')
      .trim();
    const expectedServiceDate = ticket.trip?.serviceDate ? formatIsoDate(ticket.trip.serviceDate) : null;
    const expectedWhen = ticket.trip?.departureTime
      ? `${new Intl.DateTimeFormat('en-US', {
          timeZone: 'Africa/Harare',
          weekday: 'short',
          day: 'numeric',
          month: 'short',
        }).format(new Date(ticket.trip.departureTime))} at ${new Intl.DateTimeFormat('en-US', {
          timeZone: 'Africa/Harare',
          hour: '2-digit',
          minute: '2-digit',
          hour12: true,
        }).format(new Date(ticket.trip.departureTime))} CAT`
      : null;
    const sameRoute = Boolean(ticket.trip?.routeId && trip.routeId && ticket.trip.routeId === trip.routeId);
    const cleanMessage = expectedWhen
      ? sameRoute
        ? `Booked for ${expectedWhen}.`
        : `Booked for ${cleanExpectedRoute} • ${expectedWhen}.`
      : `Booked for ${cleanExpectedRoute}.`;

    return {
      ok: false,
      result: 'WRONG_TRIP',
      message: cleanMessage,
      ticket: {
        id: ticket.id,
        ticketCode: ticket.ticketCode,
        passengerName: ticket.passengerName,
        originStopName: ticket.originStopName,
        destinationStopName: ticket.destinationStopName,
        expectedRouteName: cleanExpectedRoute,
        expectedServiceDate,
        expectedTripCode: ticket.trip?.tripCode || null,
        expectedDepartureTime: ticket.trip?.departureTime || null,
      },
    };
  }

  if (ticket.status === 'CANCELLED' || ticket.status === 'REFUNDED') {
    await prisma.ticketScanLog.create({
      data: {
        clientScanId: clientScanId || null,
        companyId: trip.companyId,
        tripId: trip.id,
        ticketId: ticket.id,
        scannedCode: ticket.ticketCode,
        scannedByUserId,
        result: 'CANCELLED',
        scannedAt,
        wasOffline,
        deviceId,
        stopName,
        notes: ticket.status === 'REFUNDED' ? 'Operator refunded ticket' : 'Rescheduled/replaced ticket',
      },
    });
    return {
      ok: false,
      result: 'CANCELLED',
      message:
        ticket.status === 'REFUNDED'
          ? 'This ticket was refunded after a trip cancellation and is no longer valid.'
          : 'This ticket was rescheduled or cancelled. Ask passenger for their NEW ticket code.',
      ticket: {
        id: ticket.id,
        ticketCode: ticket.ticketCode,
        passengerName: ticket.passengerName,
        status: ticket.status,
      },
    };
  }

  if (ticket.status === 'HELD' || ticket.status === 'EXPIRED') {
    await prisma.ticketScanLog.create({
      data: {
        clientScanId: clientScanId || null,
        companyId: trip.companyId,
        tripId: trip.id,
        ticketId: ticket.id,
        scannedCode: ticket.ticketCode,
        scannedByUserId,
        result: 'UNPAID_OR_EXPIRED',
        scannedAt,
        wasOffline,
        deviceId,
        stopName,
      },
    });
    return {
      ok: false,
      result: 'UNPAID_OR_EXPIRED',
      message: 'Ticket payment is incomplete or expired. Do not board.',
      ticket: {
        id: ticket.id,
        ticketCode: ticket.ticketCode,
        passengerName: ticket.passengerName,
        status: ticket.status,
      },
    };
  }

  if (ticket.status === 'BOARDED' || ticket.status === 'ALIGHTED') {
    const conflictNote = wasOffline
      ? `Offline duplicate/cross-device conflict; originally boarded at ${ticket.boardedAt?.toISOString?.() || ticket.boardedAt}`
      : `Duplicate scan attempt; originally boarded at ${ticket.boardedAt?.toISOString?.() || ticket.boardedAt}`;
    await prisma.ticketScanLog.create({
      data: {
        clientScanId: clientScanId || null,
        companyId: trip.companyId,
        tripId: trip.id,
        ticketId: ticket.id,
        scannedCode: ticket.ticketCode,
        scannedByUserId,
        result: 'ALREADY_BOARDED',
        scannedAt,
        wasOffline,
        deviceId,
        stopName,
        notes: conflictNote,
      },
    });
    const boardedHarareTime = ticket.boardedAt
      ? `${new Intl.DateTimeFormat('en-US', {
          timeZone: 'Africa/Harare',
          hour: '2-digit',
          minute: '2-digit',
          hour12: true,
        }).format(new Date(ticket.boardedAt))} CAT`
      : 'earlier';
    return {
      ok: false,
      result: 'ALREADY_BOARDED',
      conflict: wasOffline,
      message: `Already boarded at ${ticket.boardedStopName || ticket.originStopName} (${boardedHarareTime}).`,
      ticket: {
        id: ticket.id,
        ticketCode: ticket.ticketCode,
        passengerName: ticket.passengerName,
        passengerPhone: ticket.passengerPhone,
        originStopName: ticket.originStopName,
        destinationStopName: ticket.destinationStopName,
        boardedAt: ticket.boardedAt,
        boardedStopName: ticket.boardedStopName,
        status: ticket.status,
      },
    };
  }

  // Atomic single-use transition: PAID -> BOARDED
  const updated = await prisma.busTicket.update({
    where: { id: ticket.id },
    data: {
      status: 'BOARDED',
      boardedAt: scannedAt,
      boardedByStaffId,
      boardedStopName: stopName || ticket.originStopName,
    },
  });

  await prisma.busTrip.update({
    where: { id: trip.id },
    data: {
      manifestVersion: (trip.manifestVersion || 1) + 1,
      ...(trip.status === 'SCHEDULED' ? { status: 'BOARDING' } : {}),
    },
  });

  const combinedNotes = [
    lateOriginOverride
      ? `LATE_ORIGIN_ADMITTED: origin=${ticket.originStopName}, boardedAt=${stopName || 'en-route'}`
      : null,
    auditNote ? String(auditNote).trim() : null,
  ]
    .filter(Boolean)
    .join(' | ') || null;

  await prisma.ticketScanLog.create({
    data: {
      clientScanId: clientScanId || null,
      companyId: trip.companyId,
      tripId: trip.id,
      ticketId: ticket.id,
      scannedCode: ticket.ticketCode,
      scannedByUserId,
      result: 'VALID_BOARDED',
      scannedAt,
      wasOffline,
      deviceId,
      stopName: stopName || ticket.originStopName,
      notes: combinedNotes,
    },
  });

  return {
    ok: true,
    result: 'VALID_BOARDED',
    message: `VALID TICKET — Board ${updated.passengerName} (${updated.originStopName} → ${updated.destinationStopName}).`,
    ticket: {
      id: updated.id,
      ticketCode: updated.ticketCode,
      passengerName: updated.passengerName,
      passengerPhone: updated.passengerPhone,
      passengerIdLast4: updated.passengerIdLast4,
      originStopName: updated.originStopName,
      destinationStopName: updated.destinationStopName,
      originStopOrder: updated.originStopOrder,
      destinationStopOrder: updated.destinationStopOrder,
      fareAmount: Number(updated.fareAmount),
      currency: updated.currency,
      boardedAt: updated.boardedAt,
      status: updated.status,
    },
  };
}

// ════════════════════════════════════════════════════════════════
// PUBLIC / PASSENGER SEARCH & TICKET BOOKING ENDPOINTS
// ════════════════════════════════════════════════════════════════

// GET /api/bus/stops — Available cities across active operator routes
router.get('/stops', async (_req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const routes = await prisma.busRoute.findMany({
      where: { isActive: true },
      include: { stops: { orderBy: { stopOrder: 'asc' } } },
    });

    const cities = new Set<string>();
    const stopsByCity: Record<string, string[]> = {};
    for (const r of routes) {
      for (const s of r.stops || []) {
        cities.add(s.cityName);
        if (!stopsByCity[s.cityName]) stopsByCity[s.cityName] = [];
        if (!stopsByCity[s.cityName].includes(s.boardingPoint)) {
          stopsByCity[s.cityName].push(s.boardingPoint);
        }
      }
    }

    res.json({
      success: true,
      data: {
        cities: Array.from(cities).sort(),
        stopsByCity,
      },
    });
  } catch (err) {
    next(err);
  }
});

// GET /api/bus/trips/search?originCity=&destinationCity=&date=YYYY-MM-DD&passengers=1
router.get('/trips/search', async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const originCity = String(req.query.originCity || '').trim().toLowerCase();
    const destinationCity = String(req.query.destinationCity || '').trim().toLowerCase();
    const dateParam = String(req.query.date || formatIsoDate(new Date())).slice(0, 10);
    const passengers = Math.max(1, Math.min(6, Number(req.query.passengers) || 1));

    // Lazily materialize any active schedule rules so dates inside horizon are always bookable
    const activeRules = await prisma.busScheduleRule.findMany({
      where: { isActive: true },
      select: { id: true },
    });
    for (const rule of activeRules) {
      await materializeScheduleRuleTrips(prisma, rule.id).catch(() => {});
    }

    const targetDate = parseIsoDateUtc(dateParam);
    const trips = await prisma.busTrip.findMany({
      where: {
        serviceDate: targetDate,
        status: { in: ['SCHEDULED', 'BOARDING'] },
      },
      include: {
        company: { select: { id: true, name: true, logo: true, phone: true } },
        bus: true,
        route: {
          include: {
            stops: { orderBy: { stopOrder: 'asc' } },
            fares: { where: { isActive: true } },
          },
        },
        tickets: {
          include: { order: { select: { holdExpiresAt: true } } },
        },
      },
      orderBy: { departureTime: 'asc' },
    });

    const now = new Date();
    const matches: any[] = [];
    let departedCount = 0;

    for (const trip of trips) {
      if (!trip.route || trip.route.isActive === false) continue;
      const stops: any[] = [...(trip.route?.stops || [])].sort(
        (a, b) => a.stopOrder - b.stopOrder
      );
      if (stops.length < 2) continue;

      const originStop = originCity
        ? stops.find((s) => s.cityName.toLowerCase() === originCity && s.canBoard !== false)
        : stops[0];
      const destStop = destinationCity
        ? stops.find(
            (s) =>
              s.cityName.toLowerCase() === destinationCity &&
              s.canAlight !== false &&
              originStop &&
              s.stopOrder > originStop.stopOrder
          )
        : stops[stops.length - 1];

      if (!originStop || !destStop || destStop.stopOrder <= originStop.stopOrder) continue;

      const fare = (trip.route?.fares || []).find(
        (f: any) =>
          f.originStopId === originStop.id &&
          f.destinationStopId === destStop.id &&
          f.isActive !== false
      );
      if (!fare) continue;

      const occupancyInput = (trip.tickets || []).map((t: any) => ({
        originStopOrder: t.originStopOrder,
        destinationStopOrder: t.destinationStopOrder,
        status: t.status,
        holdExpiresAt: t.order?.holdExpiresAt || null,
      }));

      const avail = computeSegmentAvailableSeats(
        trip.onlineSeatCap,
        occupancyInput,
        originStop.stopOrder,
        destStop.stopOrder,
        now
      );

      const depMs = new Date(trip.departureTime).getTime();
      const boardingTime = new Date(depMs + (Number(originStop.offsetMinutes) || 0) * 60_000);
      const arrivalTime = new Date(depMs + (Number(destStop.offsetMinutes) || 0) * 60_000);
      const bookingClosesAtMs = boardingTime.getTime() - DEFAULT_BOOKING_CUTOFF_MINUTES * 60_000;

      // Stop-aware booking cutoff: never offer buses that have already departed (or passed 15m cutoff) at the passenger's boarding stop
      if (now.getTime() >= bookingClosesAtMs) {
        departedCount++;
        continue;
      }

      matches.push({
        tripId: trip.id,
        tripCode: trip.tripCode,
        serviceDate: formatIsoDate(trip.serviceDate),
        status: trip.status,
        company: trip.company,
        bus: {
          id: trip.bus?.id,
          name: trip.bus?.name,
          fleetNumber: trip.bus?.fleetNumber,
          amenities: trip.bus?.amenities || [],
        },
        route: {
          id: trip.route?.id,
          code: trip.route?.code,
          name: trip.route?.name,
          stops: stops.map((s) => ({
            id: s.id,
            stopOrder: s.stopOrder,
            cityName: s.cityName,
            boardingPoint: s.boardingPoint,
            offsetMinutes: s.offsetMinutes,
          })),
        },
        segment: {
          originStopId: originStop.id,
          originCity: originStop.cityName,
          originBoardingPoint: originStop.boardingPoint,
          originStopOrder: originStop.stopOrder,
          destinationStopId: destStop.id,
          destinationCity: destStop.cityName,
          destinationBoardingPoint: destStop.boardingPoint,
          destinationStopOrder: destStop.stopOrder,
          boardingTime: boardingTime.toISOString(),
          estimatedArrivalTime: arrivalTime.toISOString(),
          fareUsd: Number(fare.fareAmount),
          currency: fare.currency || 'USD',
        },
        capacity: {
          totalCapacity: trip.totalCapacity,
          onlineSeatCap: trip.onlineSeatCap,
          availableSeats: avail.availableSeats,
          canBookRequestedQty: avail.availableSeats >= passengers,
        },
      });
    }

    res.json({
      success: true,
      data: matches,
      meta: {
        departedCount,
        bookingCutoffMinutes: DEFAULT_BOOKING_CUTOFF_MINUTES,
      },
    });
  } catch (err) {
    next(err);
  }
});

// POST /api/bus/orders — Hold segment capacity & create 1 QR ticket per passenger (Famba account required: DEC-06, DEC-10)
router.post(
  '/orders',
  authenticate,
  authorize('CUSTOMER', 'ADMIN'),
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const {
        tripId,
        originStopId,
        destinationStopId,
        paymentMethod,
        payerPhone,
        passengers,
        idempotencyKey,
      } = req.body;

      if (!tripId || !originStopId || !destinationStopId) {
        throw new ApiError(400, 'tripId, originStopId, and destinationStopId are required.');
      }

      const normalizedMethod: BusPaymentMethodType =
        String(paymentMethod || '').toUpperCase() === 'INNBUCKS' ? 'INNBUCKS' : 'ECOCASH';

      // Strict Zimbabwe carrier prefix check before holding seats or hitting Paynow (DEC-25)
      const phoneCheck = validateZimbabweMobilePaymentPhone(String(payerPhone || ''), normalizedMethod);
      if (!phoneCheck.valid) {
        throw new ApiError(400, phoneCheck.reason || 'Enter a valid Zimbabwe mobile number.');
      }

      const cleanIdempotencyKey =
        typeof idempotencyKey === 'string' && idempotencyKey.trim().length >= 6
          ? idempotencyKey.trim().slice(0, 120)
          : null;

      // Double-tap / flaky-3G idempotency guard (DEC-25)
      if (cleanIdempotencyKey) {
        const existingOrder = await prisma.busTicketOrder.findFirst({
          where: { idempotencyKey: cleanIdempotencyKey, buyerUserId: req.user!.id },
          include: { tickets: true },
        });
        if (existingOrder) {
          res.status(200).json({
            success: true,
            idempotentReplay: true,
            message: 'Checkout already initiated. Continue completing your payment.',
            data: {
              order: existingOrder,
              pricing: {
                subtotalAmount: Number(existingOrder.subtotalAmount || existingOrder.totalAmount),
                platformFeeAmount: Number(existingOrder.platformFeeAmount || 0),
                totalAmount: Number(existingOrder.totalAmount),
              },
              payment: {
                method: existingOrder.paymentMethod,
                isDummyPayment: existingOrder.isDummyPayment,
                paynowReference: existingOrder.paynowReference,
                instructions:
                  existingOrder.paymentMethod === 'INNBUCKS' && existingOrder.innbucksAuthCode
                    ? `Open InnBucks and enter code ${existingOrder.innbucksAuthCode} to pay $${Number(existingOrder.totalAmount).toFixed(2)} USD.`
                    : `Check your phone (${existingOrder.payerPhone}) for the EcoCash USD payment prompt.`,
                innbucksAuthCode: existingOrder.innbucksAuthCode,
                innbucksDeepLink: existingOrder.innbucksDeepLink,
                innbucksExpiresAt: existingOrder.innbucksExpiresAt,
              },
              tickets: (existingOrder.tickets || []).map((t: any) => ({
                id: t.id,
                ticketCode: t.ticketCode,
                passengerName: t.passengerName,
                originStopName: t.originStopName,
                destinationStopName: t.destinationStopName,
                fareAmount: Number(t.fareAmount),
                status: t.status,
              })),
            },
          });
          return;
        }
      }

      const passengerList: Array<{
        passengerName: string;
        passengerPhone?: string;
        passengerIdLast4?: string;
      }> = Array.isArray(passengers) ? passengers : [];

      if (passengerList.length < 1 || passengerList.length > 6) {
        throw new ApiError(400, 'Provide between 1 and 6 passengers per order.');
      }

      for (const p of passengerList) {
        if (!p.passengerName || !p.passengerName.trim()) {
          throw new ApiError(400, 'Every passenger must have a full name.');
        }
      }

      const now = new Date();
      const orderRef = `ORD-${Date.now().toString(36).toUpperCase()}-${crypto.randomInt(100, 999)}`;

      const createOrderCore = async (tx: any) => {
        // Row-level lock on BusTrip in PostgreSQL to eliminate concurrent overselling
        if (typeof tx.$queryRaw === 'function') {
          await tx.$queryRaw`SELECT id FROM bus_trips WHERE id = ${tripId} FOR UPDATE`;
        }

        const trip = await tx.busTrip.findUnique({
          where: { id: tripId },
          include: {
            route: {
              include: {
                stops: { orderBy: { stopOrder: 'asc' } },
                fares: { where: { isActive: true } },
              },
            },
            tickets: {
              include: { order: { select: { holdExpiresAt: true } } },
            },
          },
        });

        if (!trip || !['SCHEDULED', 'BOARDING'].includes(trip.status)) {
          throw new ApiError(404, 'Selected bus trip is unavailable for booking.');
        }

        const companyPaymentConfig = await getCompanyPaymentConfig(trip.companyId);
        const holdMinutes = Number(companyPaymentConfig?.seatHoldMinutes || DEFAULT_HOLD_MINUTES);
        const holdExpiresAt = new Date(now.getTime() + holdMinutes * 60_000);

        const originStop = (trip.route?.stops || []).find((s: any) => s.id === originStopId);
        const destStop = (trip.route?.stops || []).find((s: any) => s.id === destinationStopId);

        if (!originStop || !destStop || destStop.stopOrder <= originStop.stopOrder) {
          throw new ApiError(400, 'Invalid origin or destination stop for this route.');
        }

        const boardingMs =
          new Date(trip.departureTime).getTime() + (Number(originStop.offsetMinutes) || 0) * 60_000;
        const cutoffMs = boardingMs - DEFAULT_BOOKING_CUTOFF_MINUTES * 60_000;
        if (now.getTime() >= cutoffMs) {
          throw new ApiError(
            400,
            now.getTime() >= boardingMs
              ? `This bus has already departed from ${originStop.cityName}. Please select an upcoming departure.`
              : `Online booking for ${originStop.cityName} closes ${DEFAULT_BOOKING_CUTOFF_MINUTES} minutes before boarding. Please select a later departure.`
          );
        }

        const fare = (trip.route?.fares || []).find(
          (f: any) =>
            f.originStopId === originStop.id &&
            f.destinationStopId === destStop.id &&
            f.isActive !== false
        );
        if (!fare) {
          throw new ApiError(400, 'This stop-to-stop segment is not enabled for ticket sales.');
        }

        const occupancy = (trip.tickets || []).map((t: any) => ({
          originStopOrder: t.originStopOrder,
          destinationStopOrder: t.destinationStopOrder,
          status: t.status,
          holdExpiresAt: t.order?.holdExpiresAt || null,
        }));

        const avail = computeSegmentAvailableSeats(
          trip.onlineSeatCap,
          occupancy,
          originStop.stopOrder,
          destStop.stopOrder,
          now
        );

        if (avail.availableSeats < passengerList.length) {
          throw new ApiError(
            409,
            `Only ${avail.availableSeats} online seat(s) left on ${originStop.cityName} → ${destStop.cityName}.`
          );
        }

        const unitFare = Number(fare.fareAmount);
        const feeBreakdown = computeOrderFeeBreakdown(unitFare * passengerList.length, companyPaymentConfig);

        const order = await tx.busTicketOrder.create({
          data: {
            orderRef,
            idempotencyKey: cleanIdempotencyKey,
            companyId: trip.companyId,
            tripId: trip.id,
            buyerUserId: req.user!.id,
            ticketCount: passengerList.length,
            subtotalAmount: feeBreakdown.subtotalAmount,
            platformFeeAmount: feeBreakdown.platformFeeAmount,
            totalAmount: feeBreakdown.totalAmount,
            currency: fare.currency || 'USD',
            paymentMethod: normalizedMethod,
            payerPhone: String(payerPhone).trim(),
            isDummyPayment: companyPaymentConfig?.mode !== 'LIVE',
            status: 'HELD',
            holdExpiresAt,
          },
        });

        const createdTickets: any[] = [];
        for (const pax of passengerList) {
          const ticketId = `tkt_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
          const ticketCode = generateTicketCode('FMB');
          const qrToken = signBusTicketToken({
            t: ticketId,
            tr: trip.id,
            c: ticketCode,
            o: originStop.stopOrder,
            d: destStop.stopOrder,
          });
          const qrCodeDataUrl = await generateTicketQrDataUrl(qrToken);

          const t = await tx.busTicket.create({
            data: {
              id: ticketId,
              orderId: order.id,
              tripId: trip.id,
              companyId: trip.companyId,
              buyerUserId: req.user!.id,
              ticketCode,
              qrToken,
              qrCodeDataUrl,
              passengerName: pax.passengerName.trim(),
              passengerPhone: (pax.passengerPhone || payerPhone).trim(),
              passengerIdLast4: pax.passengerIdLast4?.trim().slice(-4) || null,
              originStopId: originStop.id,
              destinationStopId: destStop.id,
              originStopOrder: originStop.stopOrder,
              destinationStopOrder: destStop.stopOrder,
              originStopName: `${originStop.cityName} (${originStop.boardingPoint})`,
              destinationStopName: `${destStop.cityName} (${destStop.boardingPoint})`,
              fareAmount: unitFare,
              currency: fare.currency || 'USD',
              status: 'HELD',
            },
          });
          createdTickets.push(t);
        }

        return {
          order,
          tickets: createdTickets,
          feeBreakdown,
          trip,
          companyPaymentConfig,
          holdMinutes,
        };
      };

      const { order, tickets, feeBreakdown, companyPaymentConfig, holdMinutes } =
        typeof (prisma as any).$transaction === 'function'
          ? await (prisma as any).$transaction(async (tx: any) => createOrderCore(tx))
          : await createOrderCore(prisma);

      // Initiate EcoCash USD / InnBucks USD payment using THAT bus company's own Paynow credentials (DEC-14)
      const payResult = await initiateBusPayment({
        companyConfig: companyPaymentConfig,
        orderRef,
        amountUsd: feeBreakdown.totalAmount,
        method: normalizedMethod,
        payerPhone: String(payerPhone).trim(),
        payerEmail: req.user!.email,
      });

      if (!payResult.success) {
        await prisma.busTicketOrder.update({
          where: { id: order.id },
          data: { status: 'FAILED' },
        });
        await prisma.busTicket.updateMany({
          where: { orderId: order.id },
          data: { status: 'EXPIRED' },
        });
        throw new ApiError(502, payResult.error || 'Payment initiation failed.');
      }

      const updatedOrder = await prisma.busTicketOrder.update({
        where: { id: order.id },
        data: {
          isDummyPayment: payResult.isDummyPayment,
          paynowReference: payResult.paynowReference,
          paynowPollUrl: payResult.paynowPollUrl || null,
          innbucksAuthCode: payResult.innbucksAuthCode || null,
          innbucksDeepLink: payResult.innbucksDeepLink || null,
          innbucksExpiresAt: payResult.innbucksExpiresAt || null,
        },
      });

      res.status(201).json({
        success: true,
        message: `Seats held for ${holdMinutes} minutes. Complete payment to activate your QR tickets.`,
        data: {
          order: updatedOrder,
          pricing: feeBreakdown,
          policy: {
            seatHoldMinutes: holdMinutes,
            pollIntervalSeconds: 5,
            rescheduleCutoffMinutes: Number(
              companyPaymentConfig?.rescheduleCutoffMinutes || DEFAULT_RESCHEDULE_CUTOFF_MINUTES
            ),
            refundRule: 'Reschedule-only up to 2 hours before departure. Refunds apply only if the operator cancels the trip.',
          },
          payment: {
            method: normalizedMethod,
            isDummyPayment: payResult.isDummyPayment,
            paynowReference: payResult.paynowReference,
            instructions: payResult.instructions,
            innbucksAuthCode: payResult.innbucksAuthCode,
            innbucksDeepLink: payResult.innbucksDeepLink,
            innbucksQrDataUrl: payResult.innbucksQrDataUrl,
            innbucksExpiresAt: payResult.innbucksExpiresAt,
          },
          tickets: tickets.map((t: any) => ({
            id: t.id,
            ticketCode: t.ticketCode,
            passengerName: t.passengerName,
            originStopName: t.originStopName,
            destinationStopName: t.destinationStopName,
            fareAmount: Number(t.fareAmount),
            status: t.status,
          })),
        },
      });
    } catch (err) {
      next(err);
    }
  }
);

// GET /api/bus/orders/:orderId/status — 5-second live polling endpoint (DEC-16)
router.get(
  '/orders/:orderId/status',
  authenticate,
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const order = await prisma.busTicketOrder.findUnique({
        where: { id: req.params.orderId },
        include: { tickets: true },
      });
      if (!order) throw new ApiError(404, 'Ticket order not found.');
      if (order.buyerUserId !== req.user!.id && req.user!.role !== 'ADMIN') {
        throw new ApiError(403, 'Forbidden.');
      }

      const nowMs = Date.now();
      const holdMs = new Date(order.holdExpiresAt).getTime();
      const remainingSeconds = Math.max(0, Math.floor((holdMs - nowMs) / 1000));

      if (order.status === 'HELD' && remainingSeconds <= 0) {
        await prisma.busTicketOrder.update({ where: { id: order.id }, data: { status: 'EXPIRED' } });
        await prisma.busTicket.updateMany({ where: { orderId: order.id }, data: { status: 'EXPIRED' } });
        res.json({
          success: true,
          data: {
            orderId: order.id,
            status: 'EXPIRED',
            remainingSeconds: 0,
            holdExpiresAt: order.holdExpiresAt,
            tickets: [],
          },
        });
        return;
      }

      // If LIVE Paynow order is still HELD, actively poll Paynow as source of truth
      if (order.status === 'HELD' && !order.isDummyPayment && order.paynowPollUrl) {
        const companyConfig = await getCompanyPaymentConfig(order.companyId);
        const poll = await pollCompanyPaynowOrder(companyConfig, order.paynowPollUrl);
        if (poll?.paid && (poll.amount === undefined || poll.amount >= Number(order.totalAmount))) {
          const finalized = await finalizeBusOrderPaid(
            order.id,
            poll.paynowReference || order.paynowReference || `PAYNOW-${Date.now()}`,
            { allowLatePaymentCheck: true }
          );
          res.json({
            success: true,
            data: {
              orderId: order.id,
              status: finalized.order.status,
              overbookedRefundRequired: finalized.overbookedRefundRequired,
              remainingSeconds,
              holdExpiresAt: order.holdExpiresAt,
              tickets: finalized.tickets,
            },
          });
          return;
        }
        // Release held seats immediately if passenger cancelled or failed EcoCash/InnBucks prompt (DEC-24)
        if (poll?.isTerminalFailure) {
          await prisma.busTicketOrder.update({ where: { id: order.id }, data: { status: 'FAILED' } });
          await prisma.busTicket.updateMany({ where: { orderId: order.id }, data: { status: 'EXPIRED' } });
          res.json({
            success: true,
            data: {
              orderId: order.id,
              status: 'FAILED',
              providerStatus: poll.status,
              remainingSeconds: 0,
              holdExpiresAt: order.holdExpiresAt,
              tickets: [],
            },
          });
          return;
        }
      }

      res.json({
        success: true,
        data: {
          orderId: order.id,
          status: order.status,
          remainingSeconds,
          holdExpiresAt: order.holdExpiresAt,
          tickets: order.status === 'PAID' ? order.tickets : [],
        },
      });
    } catch (err) {
      next(err);
    }
  }
);

// POST /api/bus/orders/:orderId/retry-payment — Switch between EcoCash & InnBucks or re-send prompt (DEC-25)
router.post(
  '/orders/:orderId/retry-payment',
  authenticate,
  authorize('CUSTOMER', 'ADMIN'),
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const order = await prisma.busTicketOrder.findUnique({
        where: { id: req.params.orderId },
        include: { tickets: true, trip: true },
      });
      if (!order) throw new ApiError(404, 'Ticket order not found.');
      if (order.buyerUserId !== req.user!.id && req.user!.role !== 'ADMIN') {
        throw new ApiError(403, 'Forbidden.');
      }
      if (order.status === 'PAID') {
        throw new ApiError(400, 'This order is already paid.');
      }

      const nextMethod: BusPaymentMethodType =
        String(req.body?.paymentMethod || order.paymentMethod).toUpperCase() === 'INNBUCKS'
          ? 'INNBUCKS'
          : 'ECOCASH';
      const nextPhoneRaw = String(req.body?.payerPhone || order.payerPhone).trim();
      const phoneCheck = validateZimbabweMobilePaymentPhone(nextPhoneRaw, nextMethod);
      if (!phoneCheck.valid) {
        throw new ApiError(400, phoneCheck.reason || 'Enter a valid Zimbabwe mobile number.');
      }

      const now = new Date();
      const companyConfig = await getCompanyPaymentConfig(order.companyId);
      const holdMinutes = Number(companyConfig?.seatHoldMinutes || DEFAULT_HOLD_MINUTES);

      // If previous hold expired/failed, verify segment seats are still available before re-holding
      if (order.status !== 'HELD' || new Date(order.holdExpiresAt).getTime() <= now.getTime()) {
        const orderTickets = order.tickets || [];
        if (orderTickets.length === 0) throw new ApiError(400, 'Order has no tickets to retry.');
        const trip = await prisma.busTrip.findUnique({
          where: { id: order.tripId },
          include: { tickets: { include: { order: { select: { holdExpiresAt: true } } } } },
        });
        if (!trip || !['SCHEDULED', 'BOARDING'].includes(trip.status)) {
          throw new ApiError(400, 'This departure is no longer open for booking.');
        }
        const otherTickets = (trip.tickets || []).filter((t: any) => t.orderId !== order.id);
        const avail = computeSegmentAvailableSeats(
          trip.onlineSeatCap,
          otherTickets,
          orderTickets[0].originStopOrder,
          orderTickets[0].destinationStopOrder,
          now
        );
        if (avail.availableSeats < orderTickets.length) {
          throw new ApiError(409, 'Those seats have been taken by another passenger. Please pick another departure.');
        }
      }

      const payResult = await initiateBusPayment({
        companyConfig,
        orderRef: order.orderRef,
        amountUsd: Number(order.totalAmount),
        method: nextMethod,
        payerPhone: nextPhoneRaw,
        payerEmail: req.user!.email,
      });

      if (!payResult.success) {
        throw new ApiError(502, payResult.error || 'Could not initiate payment retry.');
      }

      const nextHoldExpiresAt = new Date(now.getTime() + holdMinutes * 60_000);
      const updatedOrder = await prisma.busTicketOrder.update({
        where: { id: order.id },
        data: {
          status: 'HELD',
          paymentMethod: nextMethod,
          payerPhone: nextPhoneRaw,
          holdExpiresAt: nextHoldExpiresAt,
          isDummyPayment: payResult.isDummyPayment,
          paynowReference: payResult.paynowReference,
          paynowPollUrl: payResult.paynowPollUrl || null,
          innbucksAuthCode: payResult.innbucksAuthCode || null,
          innbucksDeepLink: payResult.innbucksDeepLink || null,
          innbucksExpiresAt: payResult.innbucksExpiresAt || null,
        },
      });
      await prisma.busTicket.updateMany({
        where: { orderId: order.id },
        data: { status: 'HELD' },
      });

      res.json({
        success: true,
        message: `Payment prompt sent via ${nextMethod}. Seats held for ${holdMinutes} minutes.`,
        data: {
          order: updatedOrder,
          payment: {
            method: nextMethod,
            isDummyPayment: payResult.isDummyPayment,
            paynowReference: payResult.paynowReference,
            instructions: payResult.instructions,
            innbucksAuthCode: payResult.innbucksAuthCode,
            innbucksDeepLink: payResult.innbucksDeepLink,
            innbucksQrDataUrl: payResult.innbucksQrDataUrl,
            innbucksExpiresAt: payResult.innbucksExpiresAt,
          },
        },
      });
    } catch (err) {
      next(err);
    }
  }
);

// POST /api/bus/payments/paynow-webhook/:companyId — SHA-512 verified per-company Paynow webhook (DEC-14, DEC-23, DEC-24)
router.post(
  '/payments/paynow-webhook/:companyId',
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { companyId } = req.params;
      const body = req.body || {};
      const companyConfig = await getCompanyPaymentConfig(companyId);

      // Mandatory cryptographic hash check using THAT bus operator's Paynow Integration Key
      if (!verifyCompanyPaynowWebhookHash(companyConfig, body)) {
        logger.warn(`[BusPaynowWebhook] Rejected invalid hash for company ${companyId}`);
        res.status(403).json({ success: false, message: 'Invalid Paynow signature hash.' });
        return;
      }

      const status = String(body.status || '').toLowerCase();
      const reference = String(body.reference || '');
      const paynowRef = String(body.paynowreference || reference);
      const paidAmount = Number(body.amount || 0);

      const order = await prisma.busTicketOrder.findFirst({
        where: { companyId, paynowReference: reference },
      });

      // Immediately release held seats when Paynow reports Cancelled / Failed / Disputed (DEC-24)
      if (isTerminalPaynowFailureStatus(status)) {
        if (order && order.status === 'HELD') {
          await prisma.busTicketOrder.update({ where: { id: order.id }, data: { status: 'FAILED' } });
          await prisma.busTicket.updateMany({ where: { orderId: order.id }, data: { status: 'EXPIRED' } });
        }
        res.status(200).json({ success: true, released: Boolean(order), status: body.status });
        return;
      }

      if (status !== 'paid' && status !== 'awaiting delivery' && status !== 'delivered') {
        res.status(200).json({ success: true, ignored: true, status: body.status });
        return;
      }

      if (!order) {
        res.status(404).json({ success: false, message: 'Order reference not found for this operator.' });
        return;
      }

      if (paidAmount < Number(order.totalAmount)) {
        logger.warn(
          `[BusPaynowWebhook] Underpayment rejected for ${reference}: paid ${paidAmount} < expected ${order.totalAmount}`
        );
        res.status(400).json({ success: false, message: 'Paid amount is less than order total.' });
        return;
      }

      // Cross-verify against Paynow poll URL in non-test environments
      if (process.env.NODE_ENV !== 'test' && order.paynowPollUrl && !order.paynowPollUrl.startsWith('dummy://')) {
        const poll = await pollCompanyPaynowOrder(companyConfig, order.paynowPollUrl);
        if (!poll?.paid) {
          res.status(409).json({ success: false, message: 'Paynow poll status did not confirm payment.' });
          return;
        }
      }

      const finalized = await finalizeBusOrderPaid(order.id, paynowRef, { allowLatePaymentCheck: true });
      res.status(200).json({
        success: true,
        message: finalized.overbookedRefundRequired ? 'OVERBOOKED_REFUND_QUEUED' : 'OK',
        overbookedRefundRequired: finalized.overbookedRefundRequired,
      });
    } catch (err) {
      next(err);
    }
  }
);

// POST /api/bus/orders/:orderId/confirm-dummy — Simulate EcoCash/InnBucks confirmation (SANDBOX mode)
router.post(
  '/orders/:orderId/confirm-dummy',
  authenticate,
  authorize('CUSTOMER', 'ADMIN'),
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { orderId } = req.params;
      const order = await prisma.busTicketOrder.findUnique({ where: { id: orderId } });

      if (!order) throw new ApiError(404, 'Ticket order not found.');
      if (order.buyerUserId !== req.user!.id && req.user!.role !== 'ADMIN') {
        throw new ApiError(403, 'Forbidden: You can only confirm your own ticket orders.');
      }
      if (!order.isDummyPayment) {
        throw new ApiError(400, 'This order is in LIVE Paynow mode and cannot be dummy-confirmed.');
      }
      if (order.status === 'PAID') {
        const finalized = await finalizeBusOrderPaid(order.id, order.paynowTransactionId || `DUMMY-${order.paymentMethod}`);
        res.json({ success: true, message: 'Order already paid.', data: finalized });
        return;
      }
      if (order.status !== 'HELD') {
        throw new ApiError(400, `Cannot confirm order in status ${order.status}.`);
      }
      if (new Date(order.holdExpiresAt).getTime() < Date.now()) {
        await prisma.busTicketOrder.update({ where: { id: order.id }, data: { status: 'EXPIRED' } });
        await prisma.busTicket.updateMany({ where: { orderId: order.id }, data: { status: 'EXPIRED' } });
        throw new ApiError(409, 'Seat hold expired. Please start a new checkout.');
      }

      const finalized = await finalizeBusOrderPaid(
        order.id,
        `DUMMY-${order.paymentMethod}-${Date.now().toString().slice(-6)}`
      );

      res.json({
        success: true,
        message: `${finalized.tickets.length} bus ticket(s) paid & issued!`,
        data: { order: finalized.order, tickets: finalized.tickets },
      });
    } catch (err) {
      next(err);
    }
  }
);

// POST /api/bus/tickets/:ticketId/reschedule — Self-service reschedule up to 2h before departure (DEC-17)
router.post(
  '/tickets/:ticketId/reschedule',
  authenticate,
  authorize('CUSTOMER', 'ADMIN'),
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { ticketId } = req.params;
      const { targetTripId } = req.body;
      if (!targetTripId) {
        throw new ApiError(400, 'targetTripId is required.');
      }

      const oldTicket = await prisma.busTicket.findUnique({
        where: { id: ticketId },
        include: { trip: true },
      });
      if (!oldTicket) throw new ApiError(404, 'Ticket not found.');
      if (oldTicket.buyerUserId !== req.user!.id && req.user!.role !== 'ADMIN') {
        throw new ApiError(403, 'Forbidden: You can only reschedule your own tickets.');
      }
      if (oldTicket.status !== 'PAID') {
        throw new ApiError(400, `Only PAID unboarded tickets can be rescheduled (current status: ${oldTicket.status}).`);
      }
      if (oldTicket.tripId === targetTripId) {
        throw new ApiError(400, 'Select a different departure trip to reschedule to.');
      }

      const companyConfig = await getCompanyPaymentConfig(oldTicket.companyId);
      const cutoffMinutes = Number(companyConfig?.rescheduleCutoffMinutes || DEFAULT_RESCHEDULE_CUTOFF_MINUTES);
      const msUntilDeparture = new Date(oldTicket.trip.departureTime).getTime() - Date.now();

      if (msUntilDeparture < cutoffMinutes * 60_000) {
        throw new ApiError(
          400,
          `Rescheduling closes ${Math.round(cutoffMinutes / 60)} hours before departure. Missed buses are non-refundable.`
        );
      }

      const rescheduleCore = async (tx: any) => {
        if (typeof tx.$queryRaw === 'function') {
          await tx.$queryRaw`SELECT id FROM bus_trips WHERE id = ${targetTripId} FOR UPDATE`;
        }

        const targetTrip = await tx.busTrip.findUnique({
          where: { id: targetTripId },
          include: {
            route: { include: { stops: true } },
            tickets: { include: { order: { select: { holdExpiresAt: true } } } },
          },
        });

        if (!targetTrip || !['SCHEDULED', 'BOARDING'].includes(targetTrip.status)) {
          throw new ApiError(404, 'Target departure trip is not open for rescheduling.');
        }
        if (targetTrip.routeId !== oldTicket.trip.routeId || targetTrip.companyId !== oldTicket.companyId) {
          throw new ApiError(400, 'Tickets can only be rescheduled to another departure on the same route.');
        }

        const targetOriginStop = (targetTrip.route?.stops || []).find(
          (s: any) => s.stopOrder === oldTicket.originStopOrder
        );
        const targetBoardingMs =
          new Date(targetTrip.departureTime).getTime() +
          (Number(targetOriginStop?.offsetMinutes) || 0) * 60_000;
        if (Date.now() >= targetBoardingMs - DEFAULT_BOOKING_CUTOFF_MINUTES * 60_000) {
          throw new ApiError(400, 'Cannot reschedule onto a bus that has already departed or closed boarding.');
        }

        const occupancy = (targetTrip.tickets || []).map((t: any) => ({
          originStopOrder: t.originStopOrder,
          destinationStopOrder: t.destinationStopOrder,
          status: t.status,
          holdExpiresAt: t.order?.holdExpiresAt || null,
        }));

        const avail = computeSegmentAvailableSeats(
          targetTrip.onlineSeatCap,
          occupancy,
          oldTicket.originStopOrder,
          oldTicket.destinationStopOrder
        );
        if (avail.availableSeats < 1) {
          throw new ApiError(409, 'No online seats remaining on the selected departure for your route segment.');
        }

        // Cancel old ticket (releases segment capacity on original bus)
        await tx.busTicket.update({
          where: { id: oldTicket.id },
          data: { status: 'CANCELLED' },
        });

        // Issue fresh signed QR pass on targetTrip
        const newTicketId = `tkt_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
        const newTicketCode = generateTicketCode('FMB');
        const newQrToken = signBusTicketToken({
          t: newTicketId,
          tr: targetTrip.id,
          c: newTicketCode,
          o: oldTicket.originStopOrder,
          d: oldTicket.destinationStopOrder,
        });
        const newQrDataUrl = await generateTicketQrDataUrl(newQrToken);

        const newTicket = await tx.busTicket.create({
          data: {
            id: newTicketId,
            orderId: oldTicket.orderId,
            tripId: targetTrip.id,
            companyId: oldTicket.companyId,
            buyerUserId: oldTicket.buyerUserId,
            ticketCode: newTicketCode,
            qrToken: newQrToken,
            qrCodeDataUrl: newQrDataUrl,
            passengerName: oldTicket.passengerName,
            passengerPhone: oldTicket.passengerPhone,
            passengerIdLast4: oldTicket.passengerIdLast4,
            originStopId: oldTicket.originStopId,
            destinationStopId: oldTicket.destinationStopId,
            originStopOrder: oldTicket.originStopOrder,
            destinationStopOrder: oldTicket.destinationStopOrder,
            originStopName: oldTicket.originStopName,
            destinationStopName: oldTicket.destinationStopName,
            fareAmount: oldTicket.fareAmount,
            currency: oldTicket.currency,
            status: 'PAID',
            rescheduledFromTicketId: oldTicket.id,
            rescheduleCount: Number(oldTicket.rescheduleCount || 0) + 1,
          },
        });

        await tx.busTrip.update({
          where: { id: oldTicket.tripId },
          data: { manifestVersion: (oldTicket.trip.manifestVersion || 1) + 1 },
        });
        await tx.busTrip.update({
          where: { id: targetTrip.id },
          data: { manifestVersion: (targetTrip.manifestVersion || 1) + 1 },
        });

        return { newTicket, targetTrip };
      };

      const { newTicket } =
        typeof (prisma as any).$transaction === 'function'
          ? await (prisma as any).$transaction(async (tx: any) => rescheduleCore(tx))
          : await rescheduleCore(prisma);

      res.json({
        success: true,
        message: 'Ticket rescheduled! Your previous QR code is now invalid — use your new QR pass to board.',
        data: newTicket,
      });
    } catch (err) {
      next(err);
    }
  }
);

// POST /api/bus/orders/:orderId/fail-dummy — Simulate failed/cancelled EcoCash/InnBucks prompt (releases hold immediately)
router.post(
  '/orders/:orderId/fail-dummy',
  authenticate,
  authorize('CUSTOMER', 'ADMIN'),
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { orderId } = req.params;
      const order = await prisma.busTicketOrder.findUnique({ where: { id: orderId } });
      if (!order) throw new ApiError(404, 'Ticket order not found.');
      if (order.buyerUserId !== req.user!.id && req.user!.role !== 'ADMIN') {
        throw new ApiError(403, 'Forbidden.');
      }
      if (order.status !== 'HELD') {
        throw new ApiError(400, `Cannot fail order in status ${order.status}.`);
      }

      const updated = await prisma.busTicketOrder.update({
        where: { id: order.id },
        data: { status: 'FAILED' },
      });
      await prisma.busTicket.updateMany({
        where: { orderId: order.id },
        data: { status: 'EXPIRED' },
      });

      res.json({
        success: true,
        message: 'Payment cancelled and held seats released immediately.',
        data: updated,
      });
    } catch (err) {
      next(err);
    }
  }
);

// GET /api/bus/my-tickets — Signed-in customer's own QR tickets strictly isolated by buyerUserId
router.get('/my-tickets', authenticate, async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const tickets = await prisma.busTicket.findMany({
      where: { buyerUserId: req.user!.id },
      include: {
        trip: {
          include: {
            route: true,
            bus: { select: { name: true, fleetNumber: true, registrationNumber: true } },
            company: { select: { name: true, phone: true } },
          },
        },
        order: {
          select: {
            orderRef: true,
            paymentMethod: true,
            status: true,
            totalAmount: true,
            paidAt: true,
            isDummyPayment: true,
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    res.json({ success: true, data: tickets });
  } catch (err) {
    next(err);
  }
});

// ════════════════════════════════════════════════════════════════
// BUS OPERATOR PORTAL ENDPOINTS (/api/bus/ops/*)
// ════════════════════════════════════════════════════════════════

router.get(
  '/ops/overview',
  authenticate,
  authorize('BUS_OPERATOR', 'ADMIN'),
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const companyId = await resolveOperatorCompanyId(req);
      const [buses, routes, rules, conductors, trips, tickets] = await Promise.all([
        prisma.bus.count({ where: { companyId, isActive: true } }),
        prisma.busRoute.count({ where: { companyId, isActive: true } }),
        prisma.busScheduleRule.count({ where: { companyId, isActive: true } }),
        prisma.busStaff.count({ where: { companyId, staffRole: 'CONDUCTOR', isActive: true } }),
        prisma.busTrip.count({ where: { companyId, status: { in: ['SCHEDULED', 'BOARDING'] } } }),
        prisma.busTicket.findMany({
          where: { companyId, status: { in: ['PAID', 'BOARDED', 'ALIGHTED'] } },
          select: { fareAmount: true, status: true },
        }),
      ]);

      const grossRevenueUsd = tickets.reduce((sum: number, t: any) => sum + Number(t.fareAmount || 0), 0);
      const boardedCount = tickets.filter((t: any) => t.status === 'BOARDED' || t.status === 'ALIGHTED').length;

      res.json({
        success: true,
        data: {
          companyId,
          activeBuses: buses,
          activeRoutes: routes,
          activeScheduleRules: rules,
          activeConductors: conductors,
          upcomingTrips: trips,
          paidTickets: tickets.length,
          boardedTickets: boardedCount,
          grossRevenueUsd: Number(grossRevenueUsd.toFixed(2)),
        },
      });
    } catch (err) {
      next(err);
    }
  }
);

// Fleet CRUD
router.get(
  '/ops/buses',
  authenticate,
  authorize('BUS_OPERATOR', 'ADMIN'),
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const companyId = await resolveOperatorCompanyId(req);
      const buses = await prisma.bus.findMany({
        where: { companyId },
        orderBy: { createdAt: 'desc' },
      });
      res.json({ success: true, data: buses });
    } catch (err) {
      next(err);
    }
  }
);

router.post(
  '/ops/buses',
  authenticate,
  authorize('BUS_OPERATOR', 'ADMIN'),
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const companyId = await resolveOperatorCompanyId(req);
      const { fleetNumber, registrationNumber, name, totalCapacity, defaultOnlineSeatCap, amenities = [] } = req.body;

      if (!fleetNumber || !registrationNumber || !name || !totalCapacity) {
        throw new ApiError(400, 'fleetNumber, registrationNumber, name, and totalCapacity are required.');
      }

      const cap = Math.max(10, Number(totalCapacity));
      const onlineCap = Math.min(cap, Math.max(1, Number(defaultOnlineSeatCap || cap)));

      const bus = await prisma.bus.create({
        data: {
          companyId,
          fleetNumber: String(fleetNumber).trim().toUpperCase(),
          registrationNumber: String(registrationNumber).trim().toUpperCase(),
          name: String(name).trim(),
          totalCapacity: cap,
          defaultOnlineSeatCap: onlineCap,
          amenities: Array.isArray(amenities) ? amenities : [],
        },
      });

      res.status(201).json({ success: true, data: bus });
    } catch (err) {
      next(err);
    }
  }
);

// Dynamic Multi-Stop Routes & Fare Matrix
router.get(
  '/ops/routes',
  authenticate,
  authorize('BUS_OPERATOR', 'ADMIN'),
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const companyId = await resolveOperatorCompanyId(req);
      const routes = await prisma.busRoute.findMany({
        where: { companyId },
        include: {
          stops: { orderBy: { stopOrder: 'asc' } },
          fares: { include: { originStop: true, destinationStop: true } },
        },
        orderBy: { createdAt: 'desc' },
      });
      res.json({ success: true, data: routes });
    } catch (err) {
      next(err);
    }
  }
);

router.post(
  '/ops/routes',
  authenticate,
  authorize('BUS_OPERATOR', 'ADMIN'),
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const companyId = await resolveOperatorCompanyId(req);
      const { code, name, stops = [], fares = [], createReverseRoute = false } = req.body;

      if (!code || !name || !Array.isArray(stops) || stops.length < 2) {
        throw new ApiError(400, 'Route code, name, and at least 2 ordered stops are required.');
      }

      const normalizedCode = String(code).trim().toUpperCase();
      const route = await prisma.busRoute.create({
        data: {
          companyId,
          code: normalizedCode,
          name: String(name).trim(),
          isActive: true,
        },
      });

      const createdStops: any[] = [];
      for (let idx = 0; idx < stops.length; idx++) {
        const s = stops[idx];
        const created = await prisma.busRouteStop.create({
          data: {
            routeId: route.id,
            stopOrder: idx,
            cityName: String(s.cityName || '').trim(),
            boardingPoint: String(s.boardingPoint || `${s.cityName} Terminus`).trim(),
            offsetMinutes: Number(s.offsetMinutes) || 0,
            canBoard: s.canBoard !== false && idx < stops.length - 1,
            canAlight: s.canAlight !== false && idx > 0,
          },
        });
        createdStops.push(created);
      }

      const createdFares: any[] = [];
      for (const f of fares) {
        const oStop = createdStops[Number(f.originIndex)];
        const dStop = createdStops[Number(f.destinationIndex)];
        const amount = Number(f.fareAmount);
        if (!oStop || !dStop || dStop.stopOrder <= oStop.stopOrder || !(amount > 0)) continue;

        const fare = await prisma.busRouteFare.create({
          data: {
            routeId: route.id,
            originStopId: oStop.id,
            destinationStopId: dStop.id,
            fareAmount: amount,
            currency: 'USD',
            isActive: f.isActive !== false,
          },
        });
        createdFares.push(fare);
      }

      let reverseRouteResult: any = null;
      if (Boolean(createReverseRoute)) {
        const reversedRawStops = [...stops].reverse();
        const maxOffset = stops.reduce(
          (m: number, s: any) => Math.max(m, Number(s.offsetMinutes) || 0),
          0
        );
        const firstCity = String(reversedRawStops[0]?.cityName || '').trim();
        const lastCity = String(reversedRawStops[reversedRawStops.length - 1]?.cityName || '').trim();
        const codeParts = normalizedCode.split('-');
        const reverseCode =
          codeParts.length === 2 && codeParts[0] !== codeParts[1]
            ? `${codeParts[1]}-${codeParts[0]}`
            : `${normalizedCode}-REV`;

        const reverseRoute = await prisma.busRoute.create({
          data: {
            companyId,
            code: reverseCode,
            name: `${firstCity} → ${lastCity}`,
            reverseRouteId: route.id,
            isActive: true,
          },
        });

        await prisma.busRoute.update({
          where: { id: route.id },
          data: { reverseRouteId: reverseRoute.id },
        });
        (route as any).reverseRouteId = reverseRoute.id;

        const revStops: any[] = [];
        for (let idx = 0; idx < reversedRawStops.length; idx++) {
          const s = reversedRawStops[idx];
          const revOffset = Math.max(0, maxOffset - (Number(s.offsetMinutes) || 0));
          const created = await prisma.busRouteStop.create({
            data: {
              routeId: reverseRoute.id,
              stopOrder: idx,
              cityName: String(s.cityName || '').trim(),
              boardingPoint: String(s.boardingPoint || `${s.cityName} Terminus`).trim(),
              offsetMinutes: revOffset,
              canBoard: idx < reversedRawStops.length - 1,
              canAlight: idx > 0,
            },
          });
          revStops.push(created);
        }

        const n = stops.length;
        const revFares: any[] = [];
        for (const f of fares) {
          const origIdx = Number(f.originIndex);
          const destIdx = Number(f.destinationIndex);
          const amount = Number(f.fareAmount);
          if (!(amount > 0) || destIdx <= origIdx) continue;
          const revOrigIdx = n - 1 - destIdx;
          const revDestIdx = n - 1 - origIdx;
          const oStop = revStops[revOrigIdx];
          const dStop = revStops[revDestIdx];
          if (!oStop || !dStop || dStop.stopOrder <= oStop.stopOrder) continue;

          const fare = await prisma.busRouteFare.create({
            data: {
              routeId: reverseRoute.id,
              originStopId: oStop.id,
              destinationStopId: dStop.id,
              fareAmount: amount,
              currency: 'USD',
              isActive: f.isActive !== false,
            },
          });
          revFares.push(fare);
        }

        reverseRouteResult = { ...reverseRoute, stops: revStops, fares: revFares };
      }

      res.status(201).json({
        success: true,
        message: reverseRouteResult
          ? `Route ${route.name} and reverse route ${reverseRouteResult.name} created.`
          : `Route ${route.name} created.`,
        data: { ...route, stops: createdStops, fares: createdFares, reverseRoute: reverseRouteResult },
      });
    } catch (err) {
      next(err);
    }
  }
);

router.patch(
  '/ops/routes/:routeId/status',
  authenticate,
  authorize('BUS_OPERATOR', 'ADMIN'),
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const companyId = await resolveOperatorCompanyId(req);
      const { routeId } = req.params;
      const isActive = Boolean(req.body.isActive);

      const route = await prisma.busRoute.findUnique({ where: { id: routeId } });
      if (!route || route.companyId !== companyId) {
        throw new ApiError(404, 'Route not found for your bus company.');
      }

      const updated = await prisma.busRoute.update({
        where: { id: routeId },
        data: { isActive },
      });

      res.json({
        success: true,
        message: isActive
          ? `Route ${route.name} is now active and searchable by passengers.`
          : `Route ${route.name} retired from passenger search. Historical manifests and tickets remain intact.`,
        data: updated,
      });
    } catch (err) {
      next(err);
    }
  }
);

// Recurring-Rule Schedule Engine Endpoints (DEC-12)
router.get(
  '/ops/schedules',
  authenticate,
  authorize('BUS_OPERATOR', 'ADMIN'),
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const companyId = await resolveOperatorCompanyId(req);
      const rules = await prisma.busScheduleRule.findMany({
        where: { companyId },
        include: {
          route: { select: { id: true, code: true, name: true } },
          bus: { select: { id: true, fleetNumber: true, name: true, totalCapacity: true } },
          defaultConductor: { include: { user: { select: { firstName: true, lastName: true, email: true } } } },
          exceptions: { orderBy: { exceptionDate: 'asc' } },
        },
        orderBy: { createdAt: 'desc' },
      });
      res.json({ success: true, data: rules });
    } catch (err) {
      next(err);
    }
  }
);

router.post(
  '/ops/schedules',
  authenticate,
  authorize('BUS_OPERATOR', 'ADMIN'),
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const companyId = await resolveOperatorCompanyId(req);
      const {
        routeId,
        busId,
        defaultConductorId,
        name,
        departureTimeLocal,
        recurrenceType = 'DAILY',
        daysOfWeek = [],
        specificDates = [],
        effectiveFrom,
        effectiveUntil,
        horizonDays = 14,
        onlineSeatCapOverride,
        returnMode = 'ONE_WAY',
        returnRouteId,
        returnDepartureTimeLocal,
        turnaroundMinutes = 60,
      } = req.body;

      if (!routeId || !busId || !name || !departureTimeLocal) {
        throw new ApiError(400, 'routeId, busId, name, and departureTimeLocal (HH:mm) are required.');
      }

      const route = await prisma.busRoute.findUnique({
        where: { id: routeId },
        include: { stops: { orderBy: { stopOrder: 'asc' } } },
      });
      if (!route || route.companyId !== companyId) {
        throw new ApiError(404, 'Route not found for your bus company.');
      }
      if (route.isActive === false) {
        throw new ApiError(400, 'Cannot create a recurring schedule on a retired route. Reactivate it first.');
      }
      const bus = await prisma.bus.findUnique({ where: { id: busId } });
      if (!bus || bus.companyId !== companyId) {
        throw new ApiError(404, 'Bus not found for your bus company.');
      }

      const normalizedReturnMode = ['ONE_WAY', 'SAME_DAY_RETURN', 'NEXT_DAY_RETURN'].includes(returnMode)
        ? returnMode
        : 'ONE_WAY';
      const resolvedReturnRouteId =
        normalizedReturnMode !== 'ONE_WAY'
          ? returnRouteId || (route as any).reverseRouteId || null
          : null;

      if (normalizedReturnMode !== 'ONE_WAY') {
        if (!resolvedReturnRouteId) {
          throw new ApiError(
            400,
            'Select a reverse/return route (or create one first) to enable a paired return schedule.'
          );
        }
        const retRoute = await prisma.busRoute.findUnique({ where: { id: resolvedReturnRouteId } });
        if (!retRoute || retRoute.companyId !== companyId) {
          throw new ApiError(404, 'Selected return route not found for your bus company.');
        }
        if (!returnDepartureTimeLocal) {
          throw new ApiError(400, 'Return departure time (HH:mm) is required for paired return rules.');
        }

        if (normalizedReturnMode === 'SAME_DAY_RETURN') {
          const routeDuration =
            (route.stops || []).reduce(
              (m: number, s: any) => Math.max(m, Number(s.offsetMinutes) || 0),
              0
            ) || 180;
          const check = validateSameDayTurnaround(
            String(departureTimeLocal).trim(),
            routeDuration,
            String(returnDepartureTimeLocal).trim(),
            Number(turnaroundMinutes) || 60
          );
          if (!check.ok) {
            throw new ApiError(400, check.reason || 'Return departure time overlaps outbound trip.');
          }
        }
      }

      // Compute full daily occupied window [startMin, endMin] for this new rule (including same-day return)
      const newRouteDur =
        (route.stops || []).reduce((m: number, s: any) => Math.max(m, Number(s.offsetMinutes) || 0), 0) || 180;
      const newDepMin = hhmmToMinutes(String(departureTimeLocal).trim());
      const newEndMin =
        normalizedReturnMode === 'SAME_DAY_RETURN' && returnDepartureTimeLocal
          ? hhmmToMinutes(String(returnDepartureTimeLocal).trim()) + newRouteDur
          : newDepMin + newRouteDur;

      const newDays = new Set<number>(
        recurrenceType === 'DAILY'
          ? [1, 2, 3, 4, 5, 6, 7]
          : Array.isArray(daysOfWeek)
          ? daysOfWeek.map(Number)
          : []
      );

      // Strict Conductor Double-Booking Guard: a conductor cannot work two overlapping routes simultaneously
      if (defaultConductorId) {
        const conductorStaff = await prisma.busStaff.findUnique({
          where: { id: defaultConductorId },
          include: { user: { select: { firstName: true, lastName: true } } },
        });
        const condName = conductorStaff?.user
          ? `${conductorStaff.user.firstName} ${conductorStaff.user.lastName}`.trim()
          : 'Selected conductor';

        const activeCondRules = await prisma.busScheduleRule.findMany({
          where: { companyId, defaultConductorId, isActive: true },
          include: { route: { include: { stops: true } } },
        });

        for (const existingRule of activeCondRules) {
          const exDays =
            existingRule.recurrenceType === 'DAILY'
              ? [1, 2, 3, 4, 5, 6, 7]
              : Array.isArray(existingRule.daysOfWeek)
              ? existingRule.daysOfWeek
              : [];
          if (!exDays.some((d: number) => newDays.has(d))) continue;

          const exDur =
            (existingRule.route?.stops || []).reduce(
              (m: number, s: any) => Math.max(m, Number(s.offsetMinutes) || 0),
              0
            ) || 180;
          const exStart = hhmmToMinutes(existingRule.departureTimeLocal);
          const exEnd =
            existingRule.returnMode === 'SAME_DAY_RETURN' && existingRule.returnDepartureTimeLocal
              ? hhmmToMinutes(existingRule.returnDepartureTimeLocal) + exDur
              : exStart + exDur;

          if (newDepMin < exEnd && exStart < newEndMin) {
            throw new ApiError(
              400,
              `Conductor ${condName} is already assigned to "${existingRule.name}" (${existingRule.departureTimeLocal} CAT) on overlapping days. Choose another conductor, leave unassigned, or add a new conductor first.`
            );
          }
        }
      }

      // Detect potential bus overlap with existing active rules on the same bus
      const activeBusRules = await prisma.busScheduleRule.findMany({
        where: { companyId, busId, isActive: true },
        include: { route: { select: { name: true } } },
      });
      const busOverlapWarnings: string[] = [];
      for (const existingRule of activeBusRules) {
        const exDays =
          existingRule.recurrenceType === 'DAILY'
            ? [1, 2, 3, 4, 5, 6, 7]
            : Array.isArray(existingRule.daysOfWeek)
            ? existingRule.daysOfWeek
            : [];
        const sharesDay = exDays.some((d: number) => newDays.has(d));
        if (!sharesDay) continue;
        const exDepMin = hhmmToMinutes(existingRule.departureTimeLocal);
        if (Math.abs(exDepMin - newDepMin) < 240) {
          busOverlapWarnings.push(
            `Bus ${bus.fleetNumber} is also assigned to "${existingRule.name}" (${existingRule.departureTimeLocal}) on overlapping days.`
          );
        }
      }

      const rule = await prisma.busScheduleRule.create({
        data: {
          companyId,
          routeId,
          busId,
          defaultConductorId: defaultConductorId || null,
          name: String(name).trim(),
          timezone: 'Africa/Harare',
          departureTimeLocal: String(departureTimeLocal).trim(),
          recurrenceType,
          daysOfWeek: Array.isArray(daysOfWeek) ? daysOfWeek.map(Number) : [],
          specificDates: Array.isArray(specificDates)
            ? specificDates.map((d: string) => parseIsoDateUtc(d))
            : [],
          effectiveFrom: parseIsoDateUtc(effectiveFrom || formatIsoDate(new Date())),
          effectiveUntil: effectiveUntil ? parseIsoDateUtc(effectiveUntil) : null,
          horizonDays: Math.min(60, Math.max(1, Number(horizonDays) || 14)),
          onlineSeatCapOverride: onlineSeatCapOverride ? Number(onlineSeatCapOverride) : null,
          returnMode: normalizedReturnMode,
          returnRouteId: resolvedReturnRouteId,
          returnDepartureTimeLocal:
            normalizedReturnMode !== 'ONE_WAY' ? String(returnDepartureTimeLocal).trim() : null,
          turnaroundMinutes: Math.max(15, Number(turnaroundMinutes) || 60),
          isActive: true,
        },
      });

      const materialized = await materializeScheduleRuleTrips(prisma, rule.id);

      res.status(201).json({
        success: true,
        message: `Schedule rule created and ${materialized.created} upcoming trip(s) materialized.`,
        data: { rule, materialized, busOverlapWarnings },
      });
    } catch (err) {
      next(err);
    }
  }
);

router.patch(
  '/ops/schedules/:ruleId',
  authenticate,
  authorize('BUS_OPERATOR', 'ADMIN'),
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const companyId = await resolveOperatorCompanyId(req);
      const { ruleId } = req.params;
      const rule = await prisma.busScheduleRule.findUnique({ where: { id: ruleId } });
      if (!rule || rule.companyId !== companyId) {
        throw new ApiError(404, 'Schedule rule not found.');
      }

      const nextName =
        req.body.name !== undefined ? String(req.body.name).trim() : rule.name;
      if (!nextName) {
        throw new ApiError(400, 'Rule label cannot be empty.');
      }

      const nextBusId = req.body.busId !== undefined ? String(req.body.busId) : rule.busId;
      const bus = await prisma.bus.findUnique({ where: { id: nextBusId } });
      if (!bus || bus.companyId !== companyId) {
        throw new ApiError(404, 'Selected bus not found for your company.');
      }

      const route = await prisma.busRoute.findUnique({
        where: { id: rule.routeId },
        include: { stops: true },
      });
      if (!route || route.companyId !== companyId) {
        throw new ApiError(404, 'Route not found for this schedule rule.');
      }

      const nextConductorId =
        req.body.defaultConductorId !== undefined
          ? req.body.defaultConductorId
            ? String(req.body.defaultConductorId)
            : null
          : rule.defaultConductorId;

      if (nextConductorId) {
        const staff = await prisma.busStaff.findUnique({ where: { id: nextConductorId } });
        if (!staff || staff.companyId !== companyId) {
          throw new ApiError(404, 'Selected conductor not found for your company.');
        }
        if (!staff.isActive) {
          throw new ApiError(400, 'Cannot assign a suspended conductor. Reactivate them first.');
        }
      }

      const nextDepartureTimeLocal =
        req.body.departureTimeLocal !== undefined
          ? String(req.body.departureTimeLocal).trim()
          : rule.departureTimeLocal;
      const nextRecurrenceType =
        req.body.recurrenceType !== undefined ? req.body.recurrenceType : rule.recurrenceType;
      const nextDaysOfWeek =
        req.body.daysOfWeek !== undefined
          ? Array.isArray(req.body.daysOfWeek)
            ? req.body.daysOfWeek.map(Number)
            : []
          : Array.isArray(rule.daysOfWeek)
          ? rule.daysOfWeek
          : [];
      const nextHorizonDays =
        req.body.horizonDays !== undefined
          ? Math.min(60, Math.max(1, Number(req.body.horizonDays) || 14))
          : rule.horizonDays;
      const nextOnlineCapOverride =
        req.body.onlineSeatCapOverride !== undefined
          ? req.body.onlineSeatCapOverride
            ? Number(req.body.onlineSeatCapOverride)
            : null
          : rule.onlineSeatCapOverride;

      const rawReturnMode =
        req.body.returnMode !== undefined ? req.body.returnMode : rule.returnMode || 'ONE_WAY';
      const normalizedReturnMode =
        rawReturnMode === 'SAME_DAY_RETURN' || rawReturnMode === 'NEXT_DAY_RETURN'
          ? rawReturnMode
          : 'ONE_WAY';
      const nextTurnaroundMinutes =
        req.body.turnaroundMinutes !== undefined
          ? Math.max(15, Number(req.body.turnaroundMinutes) || 60)
          : Number(rule.turnaroundMinutes || 60);

      let resolvedReturnRouteId: string | null = null;
      let resolvedReturnTime: string | null = null;
      const outboundDurationMinutes =
        (route.stops || []).reduce(
          (max: number, s: any) => Math.max(max, Number(s.offsetMinutes) || 0),
          0
        ) || 180;

      if (normalizedReturnMode !== 'ONE_WAY') {
        const candidateRetRouteId =
          req.body.returnRouteId !== undefined
            ? req.body.returnRouteId
            : rule.returnRouteId || route.reverseRouteId;
        if (!candidateRetRouteId) {
          throw new ApiError(
            400,
            'A return route is required when enabling Same-Day or Next-Day return trips.'
          );
        }
        const retRoute = await prisma.busRoute.findUnique({
          where: { id: candidateRetRouteId },
          include: { stops: true },
        });
        if (!retRoute || retRoute.companyId !== companyId) {
          throw new ApiError(404, 'Selected return route not found.');
        }
        resolvedReturnRouteId = retRoute.id;
        resolvedReturnTime =
          req.body.returnDepartureTimeLocal !== undefined
            ? String(req.body.returnDepartureTimeLocal || '').trim()
            : rule.returnDepartureTimeLocal || '';
        if (!resolvedReturnTime) {
          throw new ApiError(
            400,
            'Return departure time (HH:mm) is required for Same-Day or Next-Day return rules.'
          );
        }
        if (normalizedReturnMode === 'SAME_DAY_RETURN') {
          const check = validateSameDayTurnaround(
            nextDepartureTimeLocal,
            outboundDurationMinutes,
            resolvedReturnTime,
            nextTurnaroundMinutes
          );
          if (!check.ok) {
            throw new ApiError(400, check.reason || 'Return departure time is too early.');
          }
        }
      }

      // Strict Conductor Double-Booking Guard (excluding this rule itself)
      const editDays = new Set<number>(
        nextRecurrenceType === 'DAILY' ? [1, 2, 3, 4, 5, 6, 7] : nextDaysOfWeek
      );
      const editDepMin = hhmmToMinutes(nextDepartureTimeLocal);
      const editEndMin =
        normalizedReturnMode === 'SAME_DAY_RETURN' && resolvedReturnTime
          ? hhmmToMinutes(resolvedReturnTime) + outboundDurationMinutes
          : editDepMin + outboundDurationMinutes;

      if (nextConductorId && rule.isActive) {
        const conductorStaff = await prisma.busStaff.findUnique({
          where: { id: nextConductorId },
          include: { user: { select: { firstName: true, lastName: true } } },
        });
        const condName = conductorStaff?.user
          ? `${conductorStaff.user.firstName} ${conductorStaff.user.lastName}`.trim()
          : 'Selected conductor';

        const activeCondRules = await prisma.busScheduleRule.findMany({
          where: { companyId, defaultConductorId: nextConductorId, isActive: true },
          include: { route: { include: { stops: true } } },
        });

        for (const existingRule of activeCondRules) {
          if (existingRule.id === ruleId) continue;
          const exDays =
            existingRule.recurrenceType === 'DAILY'
              ? [1, 2, 3, 4, 5, 6, 7]
              : Array.isArray(existingRule.daysOfWeek)
              ? existingRule.daysOfWeek
              : [];
          if (!exDays.some((d: number) => editDays.has(d))) continue;

          const exDur =
            (existingRule.route?.stops || []).reduce(
              (m: number, s: any) => Math.max(m, Number(s.offsetMinutes) || 0),
              0
            ) || 180;
          const exStart = hhmmToMinutes(existingRule.departureTimeLocal);
          const exEnd =
            existingRule.returnMode === 'SAME_DAY_RETURN' && existingRule.returnDepartureTimeLocal
              ? hhmmToMinutes(existingRule.returnDepartureTimeLocal) + exDur
              : exStart + exDur;

          if (editDepMin < exEnd && exStart < editEndMin) {
            throw new ApiError(
              400,
              `Conductor ${condName} is already assigned to "${existingRule.name}" (${existingRule.departureTimeLocal} CAT) on overlapping days. Choose another conductor, leave unassigned, or add a new conductor first.`
            );
          }
        }
      }

      const conductorChanged = nextConductorId !== rule.defaultConductorId;
      const busChanged = nextBusId !== rule.busId;
      const capChanged = nextOnlineCapOverride !== rule.onlineSeatCapOverride;
      const outboundTimeChanged = nextDepartureTimeLocal !== rule.departureTimeLocal;
      const returnTimeChanged = resolvedReturnTime !== (rule.returnDepartureTimeLocal || null);

      const updatedRule = await prisma.busScheduleRule.update({
        where: { id: ruleId },
        data: {
          name: nextName,
          busId: nextBusId,
          defaultConductorId: nextConductorId,
          departureTimeLocal: nextDepartureTimeLocal,
          recurrenceType: nextRecurrenceType,
          daysOfWeek: nextDaysOfWeek,
          horizonDays: nextHorizonDays,
          onlineSeatCapOverride: nextOnlineCapOverride,
          returnMode: normalizedReturnMode,
          returnRouteId: resolvedReturnRouteId,
          returnDepartureTimeLocal: resolvedReturnTime,
          turnaroundMinutes: nextTurnaroundMinutes,
        },
      });

      const applyToFutureTrips = req.body.applyToFutureTrips !== false;
      let updatedTripsCount = 0;
      const protectedBookedTrips: Array<{
        id: string;
        tripCode: string;
        serviceDate: string;
        paidCount: number;
      }> = [];

      if (applyToFutureTrips) {
        const todayIsoStr = formatIsoDate(new Date());
        const futureTrips = await prisma.busTrip.findMany({
          where: {
            scheduleRuleId: ruleId,
            status: 'SCHEDULED',
          },
          include: {
            tickets: {
              where: { status: { in: ['PAID', 'BOARDED'] } },
              select: { id: true },
            },
          },
        });

        let retDurationMinutes = outboundDurationMinutes;
        if (resolvedReturnRouteId) {
          const retRoute = await prisma.busRoute.findUnique({
            where: { id: resolvedReturnRouteId },
            include: { stops: true },
          });
          retDurationMinutes =
            (retRoute?.stops || []).reduce(
              (max: number, s: any) => Math.max(max, Number(s.offsetMinutes) || 0),
              0
            ) || outboundDurationMinutes;
        }

        for (const t of futureTrips) {
          const tripIso = formatIsoDate(t.serviceDate);
          if (tripIso < todayIsoStr) continue;

          const paidCount = (t.tickets || []).length;
          const tripPatch: Record<string, any> = {};

          if (busChanged || capChanged) {
            const desiredCap = nextOnlineCapOverride
              ? Math.min(bus.totalCapacity, Math.max(1, nextOnlineCapOverride))
              : Math.min(bus.totalCapacity, bus.defaultOnlineSeatCap || bus.totalCapacity);
            tripPatch.busId = bus.id;
            tripPatch.totalCapacity = bus.totalCapacity;
            tripPatch.onlineSeatCap = Math.max(paidCount, desiredCap);
          }

          const isReturnLeg = t.legDirection === 'RETURN';
          const relevantTimeChanged = isReturnLeg ? returnTimeChanged : outboundTimeChanged;
          const newHhmm = isReturnLeg ? resolvedReturnTime : nextDepartureTimeLocal;
          const legDuration = isReturnLeg ? retDurationMinutes : outboundDurationMinutes;

          if (relevantTimeChanged && newHhmm) {
            if (paidCount > 0) {
              protectedBookedTrips.push({
                id: t.id,
                tripCode: t.tripCode,
                serviceDate: tripIso,
                paidCount,
              });
            } else {
              const newDep = buildHarareDepartureDate(tripIso, newHhmm);
              tripPatch.departureTime = newDep;
              tripPatch.estimatedArrivalTime = new Date(newDep.getTime() + legDuration * 60_000);
            }
          }

          let touched = false;
          if (Object.keys(tripPatch).length > 0) {
            await prisma.busTrip.update({
              where: { id: t.id },
              data: tripPatch,
            });
            touched = true;
          }

          if (conductorChanged) {
            await prisma.busTripConductor.deleteMany({ where: { tripId: t.id } });
            if (nextConductorId) {
              await prisma.busTripConductor.create({
                data: {
                  tripId: t.id,
                  staffId: nextConductorId,
                  assignedByUserId: req.user!.id,
                },
              });
            }
            touched = true;
          }

          if (touched) updatedTripsCount++;
        }
      }

      let materialized = { created: 0, skipped: 0 };
      if (updatedRule.isActive) {
        materialized = await materializeScheduleRuleTrips(prisma, ruleId);
      }

      res.json({
        success: true,
        message: `Schedule rule updated (${updatedTripsCount} upcoming trip(s) synced${
          protectedBookedTrips.length > 0
            ? `; ${protectedBookedTrips.length} booked departure time(s) protected`
            : ''
        }).`,
        data: {
          rule: updatedRule,
          updatedTripsCount,
          protectedBookedTrips,
          materialized,
        },
      });
    } catch (err) {
      next(err);
    }
  }
);

router.patch(
  '/ops/schedules/:ruleId/status',
  authenticate,
  authorize('BUS_OPERATOR', 'ADMIN'),
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const companyId = await resolveOperatorCompanyId(req);
      const { ruleId } = req.params;
      const rule = await prisma.busScheduleRule.findUnique({ where: { id: ruleId } });
      if (!rule || rule.companyId !== companyId) {
        throw new ApiError(404, 'Schedule rule not found.');
      }

      const isActive = req.body.isActive !== undefined ? Boolean(req.body.isActive) : rule.isActive;
      const effectiveUntilRaw: string | null | undefined = req.body.effectiveUntil;
      const cancelUnbookedFutureTrips = req.body.cancelUnbookedFutureTrips !== false;

      const updatedRule = await prisma.busScheduleRule.update({
        where: { id: ruleId },
        data: {
          isActive,
          ...(effectiveUntilRaw !== undefined
            ? { effectiveUntil: effectiveUntilRaw ? parseIsoDateUtc(effectiveUntilRaw) : null }
            : {}),
        },
      });

      let cancelledUnbookedCount = 0;
      const protectedBookedTrips: Array<{
        id: string;
        tripCode: string;
        serviceDate: string;
        paidCount: number;
      }> = [];

      if ((!isActive || effectiveUntilRaw) && cancelUnbookedFutureTrips) {
        const cutoffIso = effectiveUntilRaw
          ? formatIsoDate(effectiveUntilRaw)
          : formatIsoDate(new Date());

        const futureTrips = await prisma.busTrip.findMany({
          where: {
            scheduleRuleId: ruleId,
            status: 'SCHEDULED',
          },
          include: {
            tickets: {
              where: { status: { in: ['PAID', 'BOARDED'] } },
              select: { id: true },
            },
          },
        });

        for (const t of futureTrips) {
          const tripIso = formatIsoDate(t.serviceDate);
          const shouldDrop = effectiveUntilRaw ? tripIso > cutoffIso : tripIso >= cutoffIso;
          if (!shouldDrop) continue;

          const paidCount = (t.tickets || []).length;
          if (paidCount > 0) {
            protectedBookedTrips.push({
              id: t.id,
              tripCode: t.tripCode,
              serviceDate: tripIso,
              paidCount,
            });
          } else {
            await prisma.busTrip.update({
              where: { id: t.id },
              data: { status: 'CANCELLED' },
            });
            cancelledUnbookedCount++;
          }
        }
      } else if (isActive) {
        await materializeScheduleRuleTrips(prisma, ruleId);
      }

      res.json({
        success: true,
        message: isActive
          ? effectiveUntilRaw
            ? `Rule end date set to ${formatIsoDate(effectiveUntilRaw)}. ${cancelledUnbookedCount} unbooked future trip(s) removed; ${protectedBookedTrips.length} booked trip(s) protected.`
            : 'Schedule rule reactivated and upcoming trips refreshed.'
          : `Schedule rule paused. ${cancelledUnbookedCount} unbooked future trip(s) cancelled; ${protectedBookedTrips.length} trip(s) with paid passengers remain protected.`,
        data: {
          rule: updatedRule,
          cancelledUnbookedCount,
          protectedBookedTrips,
        },
      });
    } catch (err) {
      next(err);
    }
  }
);

router.post(
  '/ops/schedules/:ruleId/exceptions',
  authenticate,
  authorize('BUS_OPERATOR', 'ADMIN'),
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const companyId = await resolveOperatorCompanyId(req);
      const { ruleId } = req.params;
      const rule = await prisma.busScheduleRule.findUnique({ where: { id: ruleId } });
      if (!rule || rule.companyId !== companyId) {
        throw new ApiError(404, 'Schedule rule not found.');
      }

      const {
        exceptionDate,
        type,
        overrideBusId,
        overrideDepartureTimeLocal,
        overrideOnlineSeatCap,
        overrideConductorId,
        reason,
      } = req.body;

      if (!exceptionDate || !type) {
        throw new ApiError(400, 'exceptionDate (YYYY-MM-DD) and type are required.');
      }

      const exDate = parseIsoDateUtc(exceptionDate);
      const existing = await prisma.busScheduleException.findFirst({
        where: { scheduleRuleId: ruleId, exceptionDate: exDate },
      });

      const payload = {
        type,
        overrideBusId: overrideBusId || null,
        overrideDepartureTimeLocal: overrideDepartureTimeLocal || null,
        overrideOnlineSeatCap: overrideOnlineSeatCap ? Number(overrideOnlineSeatCap) : null,
        overrideConductorId: overrideConductorId || null,
        reason: reason || null,
      };

      const exception = existing
        ? await prisma.busScheduleException.update({ where: { id: existing.id }, data: payload })
        : await prisma.busScheduleException.create({
            data: { scheduleRuleId: ruleId, exceptionDate: exDate, ...payload },
          });

      const materialized = await materializeScheduleRuleTrips(prisma, ruleId);

      res.status(201).json({
        success: true,
        data: { exception, materialized },
      });
    } catch (err) {
      next(err);
    }
  }
);

router.delete(
  '/ops/schedules/:ruleId/exceptions/:exceptionId',
  authenticate,
  authorize('BUS_OPERATOR', 'ADMIN'),
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const companyId = await resolveOperatorCompanyId(req);
      const { ruleId, exceptionId } = req.params;
      const rule = await prisma.busScheduleRule.findUnique({ where: { id: ruleId } });
      if (!rule || rule.companyId !== companyId) {
        throw new ApiError(404, 'Schedule rule not found.');
      }

      const existing = await prisma.busScheduleException.findFirst({
        where: { id: exceptionId, scheduleRuleId: ruleId },
      });
      if (!existing) {
        throw new ApiError(404, 'Schedule exception not found.');
      }

      const exIso = formatIsoDate(existing.exceptionDate);
      const wasSkip = existing.type === 'SKIP';

      await prisma.busScheduleException.delete({ where: { id: existing.id } });

      // If a future SKIP was removed, restore any cancelled trip for that date or re-materialize
      if (wasSkip && exIso >= formatIsoDate(new Date()) && rule.isActive) {
        const ruleTrips = await prisma.busTrip.findMany({
          where: { scheduleRuleId: ruleId, status: 'CANCELLED' },
        });
        for (const t of ruleTrips) {
          if (formatIsoDate(t.serviceDate) === exIso) {
            await prisma.busTrip.update({
              where: { id: t.id },
              data: { status: 'SCHEDULED' },
            });
          }
        }
        await materializeScheduleRuleTrips(prisma, ruleId);
      }

      res.json({
        success: true,
        message: `Date exception for ${exIso} removed.`,
      });
    } catch (err) {
      next(err);
    }
  }
);

// Conductor Management (Created & revoked ONLY by Bus Operator — DEC-07, DEC-08)
router.get(
  '/ops/conductors',
  authenticate,
  authorize('BUS_OPERATOR', 'ADMIN'),
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const companyId = await resolveOperatorCompanyId(req);
      const staff = await prisma.busStaff.findMany({
        where: { companyId, staffRole: 'CONDUCTOR' },
        include: {
          user: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
              email: true,
              phone: true,
              status: true,
            },
          },
        },
        orderBy: { createdAt: 'desc' },
      });
      res.json({ success: true, data: staff });
    } catch (err) {
      next(err);
    }
  }
);

router.post(
  '/ops/conductors',
  authenticate,
  authorize('BUS_OPERATOR', 'ADMIN'),
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const companyId = await resolveOperatorCompanyId(req);
      const { firstName, lastName, email, phone, password, employeeCode } = req.body;

      if (!firstName || !lastName || !email || !password || String(password).length < 8) {
        throw new ApiError(400, 'firstName, lastName, email, and password (min 8 chars) are required.');
      }

      const normalizedEmail = String(email).trim().toLowerCase();
      const existingUser = await prisma.user.findUnique({ where: { email: normalizedEmail } });
      if (existingUser) {
        throw new ApiError(409, 'A user with this email already exists.');
      }

      const hashedPassword = await bcrypt.hash(String(password), 12);
      const user = await prisma.user.create({
        data: {
          email: normalizedEmail,
          password: hashedPassword,
          firstName: String(firstName).trim(),
          lastName: String(lastName).trim(),
          phone: phone ? String(phone).trim() : null,
          role: 'BUS_CONDUCTOR',
          status: 'ACTIVE',
          isEmailVerified: true,
        },
        select: {
          id: true,
          firstName: true,
          lastName: true,
          email: true,
          phone: true,
          role: true,
          status: true,
        },
      });

      const staff = await prisma.busStaff.create({
        data: {
          companyId,
          userId: user.id,
          staffRole: 'CONDUCTOR',
          employeeCode: employeeCode ? String(employeeCode).trim().toUpperCase() : null,
          isActive: true,
        },
      });

      res.status(201).json({
        success: true,
        message: 'Conductor account created and linked to your bus company.',
        data: { ...staff, user },
      });
    } catch (err) {
      next(err);
    }
  }
);

router.patch(
  '/ops/conductors/:staffId',
  authenticate,
  authorize('BUS_OPERATOR', 'ADMIN'),
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const companyId = await resolveOperatorCompanyId(req);
      const { staffId } = req.params;
      const { firstName, lastName, email, phone, employeeCode, newPassword } = req.body;

      const staff = await prisma.busStaff.findUnique({
        where: { id: staffId },
        include: { user: true },
      });
      if (!staff || staff.companyId !== companyId) {
        throw new ApiError(404, 'Conductor not found in your company.');
      }

      const userPatch: Record<string, any> = {};
      if (firstName !== undefined) {
        const cleanFirst = String(firstName).trim();
        if (!cleanFirst) throw new ApiError(400, 'First name cannot be empty.');
        userPatch.firstName = cleanFirst;
      }
      if (lastName !== undefined) {
        const cleanLast = String(lastName).trim();
        if (!cleanLast) throw new ApiError(400, 'Last name cannot be empty.');
        userPatch.lastName = cleanLast;
      }
      if (phone !== undefined) {
        userPatch.phone = phone ? String(phone).trim() : null;
      }
      if (email !== undefined) {
        const normalizedEmail = String(email).trim().toLowerCase();
        if (!normalizedEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
          throw new ApiError(400, 'A valid email address is required.');
        }
        if (normalizedEmail !== staff.user?.email) {
          const existing = await prisma.user.findUnique({ where: { email: normalizedEmail } });
          if (existing && existing.id !== staff.userId) {
            throw new ApiError(409, 'Another account is already using this email address.');
          }
          userPatch.email = normalizedEmail;
        }
      }
      if (newPassword !== undefined && String(newPassword).length > 0) {
        if (String(newPassword).length < 8) {
          throw new ApiError(400, 'New password must be at least 8 characters.');
        }
        userPatch.password = await bcrypt.hash(String(newPassword), 12);
        userPatch.refreshToken = null;
      }

      const staffPatch: Record<string, any> = {};
      if (employeeCode !== undefined) {
        staffPatch.employeeCode = employeeCode ? String(employeeCode).trim().toUpperCase() : null;
      }

      const updatedUser =
        Object.keys(userPatch).length > 0
          ? await prisma.user.update({
              where: { id: staff.userId },
              data: userPatch,
              select: {
                id: true,
                firstName: true,
                lastName: true,
                email: true,
                phone: true,
                status: true,
              },
            })
          : {
              id: staff.user.id,
              firstName: staff.user.firstName,
              lastName: staff.user.lastName,
              email: staff.user.email,
              phone: staff.user.phone,
              status: staff.user.status,
            };

      const updatedStaff =
        Object.keys(staffPatch).length > 0
          ? await prisma.busStaff.update({
              where: { id: staffId },
              data: staffPatch,
            })
          : staff;

      res.json({
        success: true,
        message:
          userPatch.password
            ? 'Conductor profile updated and password reset.'
            : 'Conductor details updated.',
        data: { ...updatedStaff, user: updatedUser },
      });
    } catch (err) {
      next(err);
    }
  }
);

router.patch(
  '/ops/conductors/:staffId/status',
  authenticate,
  authorize('BUS_OPERATOR', 'ADMIN'),
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const companyId = await resolveOperatorCompanyId(req);
      const { staffId } = req.params;
      const isActive = Boolean(req.body.isActive);

      const staff = await prisma.busStaff.findUnique({ where: { id: staffId } });
      if (!staff || staff.companyId !== companyId) {
        throw new ApiError(404, 'Conductor not found in your company.');
      }

      const updatedStaff = await prisma.busStaff.update({
        where: { id: staffId },
        data: { isActive },
      });

      await prisma.user.update({
        where: { id: staff.userId },
        data: { status: isActive ? 'ACTIVE' : 'SUSPENDED' },
      });

      res.json({
        success: true,
        message: isActive ? 'Conductor reactivated.' : 'Conductor suspended and scanner access revoked.',
        data: updatedStaff,
      });
    } catch (err) {
      next(err);
    }
  }
);

// Trip Listing, Ad-Hoc Creation, Explicit Conductor Assignment & Operator Manifest
router.get(
  '/ops/trips',
  authenticate,
  authorize('BUS_OPERATOR', 'ADMIN'),
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const companyId = await resolveOperatorCompanyId(req);
      const trips = await prisma.busTrip.findMany({
        where: { companyId },
        include: {
          route: { include: { stops: { orderBy: { stopOrder: 'asc' } } } },
          bus: true,
          conductors: {
            include: {
              staff: {
                include: {
                  user: { select: { id: true, firstName: true, lastName: true, email: true } },
                },
              },
            },
          },
          tickets: {
            select: { id: true, status: true, fareAmount: true },
          },
        },
        orderBy: { departureTime: 'asc' },
      });

      const enriched = trips.map((t: any) => {
        const paidTickets = (t.tickets || []).filter((x: any) =>
          ['PAID', 'BOARDED', 'ALIGHTED'].includes(x.status)
        );
        const boardedCount = paidTickets.filter((x: any) =>
          ['BOARDED', 'ALIGHTED'].includes(x.status)
        ).length;
        return {
          ...t,
          metrics: {
            paidCount: paidTickets.length,
            boardedCount,
            revenueUsd: paidTickets.reduce((s: number, x: any) => s + Number(x.fareAmount || 0), 0),
          },
        };
      });

      res.json({ success: true, data: enriched });
    } catch (err) {
      next(err);
    }
  }
);

router.post(
  '/ops/trips',
  authenticate,
  authorize('BUS_OPERATOR', 'ADMIN'),
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const companyId = await resolveOperatorCompanyId(req);
      const { routeId, busId, serviceDate, departureTimeLocal = '06:00', onlineSeatCap, conductorStaffIds = [] } = req.body;

      if (!routeId || !busId || !serviceDate) {
        throw new ApiError(400, 'routeId, busId, and serviceDate (YYYY-MM-DD) are required.');
      }

      const route = await prisma.busRoute.findUnique({
        where: { id: routeId },
        include: { stops: { orderBy: { stopOrder: 'asc' } } },
      });
      if (!route || route.companyId !== companyId) throw new ApiError(404, 'Route not found.');

      const bus = await prisma.bus.findUnique({ where: { id: busId } });
      if (!bus || bus.companyId !== companyId) throw new ApiError(404, 'Bus not found.');

      const isoDate = formatIsoDate(serviceDate);
      const depTime = buildHarareDepartureDate(isoDate, departureTimeLocal);
      const maxOffset = (route.stops || []).reduce((m: number, s: any) => Math.max(m, s.offsetMinutes || 0), 0) || 180;
      const cap = Math.min(bus.totalCapacity, Math.max(1, Number(onlineSeatCap || bus.defaultOnlineSeatCap)));

      const trip = await prisma.busTrip.create({
        data: {
          companyId,
          routeId,
          busId,
          serviceDate: parseIsoDateUtc(isoDate),
          tripCode: `${buildTripCode(route.code, isoDate, departureTimeLocal)}-${crypto.randomInt(10, 99)}`,
          departureTime: depTime,
          estimatedArrivalTime: new Date(depTime.getTime() + maxOffset * 60_000),
          totalCapacity: bus.totalCapacity,
          onlineSeatCap: cap,
          status: 'SCHEDULED',
        },
      });

      if (Array.isArray(conductorStaffIds)) {
        for (const staffId of conductorStaffIds) {
          const staff = await prisma.busStaff.findUnique({ where: { id: staffId } });
          if (staff && staff.companyId === companyId && staff.isActive) {
            await prisma.busTripConductor.create({
              data: { tripId: trip.id, staffId, assignedByUserId: req.user!.id },
            });
          }
        }
      }

      res.status(201).json({ success: true, data: trip });
    } catch (err) {
      next(err);
    }
  }
);

router.patch(
  '/ops/trips/:tripId',
  authenticate,
  authorize('BUS_OPERATOR', 'ADMIN'),
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const companyId = await resolveOperatorCompanyId(req);
      const { tripId } = req.params;
      const trip = await prisma.busTrip.findUnique({ where: { id: tripId } });
      if (!trip || trip.companyId !== companyId) {
        throw new ApiError(404, 'Trip not found for your company.');
      }

      const updateData: any = {};
      let targetBus: any = null;
      const pairedId = (trip as any).pairedTripId;
      const excludedIds = new Set<string>([tripId, ...(pairedId ? [pairedId] : [])]);
      const tripStartMs = new Date(trip.departureTime).getTime();
      const tripEndMs = trip.estimatedArrivalTime
        ? new Date(trip.estimatedArrivalTime).getTime()
        : tripStartMs + 180 * 60_000;

      if (req.body.busId && req.body.busId !== trip.busId) {
        targetBus = await prisma.bus.findUnique({ where: { id: req.body.busId } });
        if (!targetBus || targetBus.companyId !== companyId) {
          throw new ApiError(404, 'Replacement bus not found for your company.');
        }

        // Prevent bus double-booking on overlapping trips the same day
        const sameDayBusTrips = await prisma.busTrip.findMany({
          where: { companyId, busId: targetBus.id, status: { in: ['SCHEDULED', 'BOARDING', 'DEPARTED'] } },
          include: { route: { select: { name: true } } },
        });
        for (const other of sameDayBusTrips) {
          if (excludedIds.has(other.id)) continue;
          const oStart = new Date(other.departureTime).getTime();
          const oEnd = other.estimatedArrivalTime ? new Date(other.estimatedArrivalTime).getTime() : oStart + 180 * 60_000;
          if (tripStartMs < oEnd && oStart < tripEndMs) {
            throw new ApiError(
              400,
              `Bus ${targetBus.fleetNumber} is already scheduled on ${other.route?.name || other.tripCode} (${formatIsoDate(other.serviceDate)}) at an overlapping time.`
            );
          }
        }

        updateData.busId = targetBus.id;
        updateData.totalCapacity = targetBus.totalCapacity;
        updateData.onlineSeatCap = Math.min(targetBus.totalCapacity, trip.onlineSeatCap);
      }

      // Prevent conductor double-booking on overlapping trips the same day
      if (Array.isArray(req.body.conductorStaffIds) && req.body.conductorStaffIds.length > 0) {
        for (const staffId of req.body.conductorStaffIds) {
          const staff = await prisma.busStaff.findUnique({
            where: { id: staffId },
            include: { user: { select: { firstName: true, lastName: true } } },
          });
          if (!staff || staff.companyId !== companyId || !staff.isActive) continue;

          const existingAssignments = await prisma.busTripConductor.findMany({
            where: { staffId },
            include: { trip: { include: { route: { select: { name: true } } } } },
          });
          for (const asgn of existingAssignments) {
            const other = asgn.trip;
            if (!other || excludedIds.has(other.id)) continue;
            if (!['SCHEDULED', 'BOARDING', 'DEPARTED'].includes(other.status)) continue;
            const oStart = new Date(other.departureTime).getTime();
            const oEnd = other.estimatedArrivalTime
              ? new Date(other.estimatedArrivalTime).getTime()
              : oStart + 180 * 60_000;
            if (tripStartMs < oEnd && oStart < tripEndMs) {
              const condName = staff.user
                ? `${staff.user.firstName} ${staff.user.lastName}`.trim()
                : 'Conductor';
              throw new ApiError(
                400,
                `Cannot assign ${condName} — already assigned to ${other.route?.name || other.tripCode} on ${formatIsoDate(other.serviceDate)} at an overlapping time.`
              );
            }
          }
        }
      }
      if (req.body.onlineSeatCap !== undefined) {
        const maxCap = targetBus ? targetBus.totalCapacity : trip.totalCapacity;
        updateData.onlineSeatCap = Math.min(maxCap, Math.max(1, Number(req.body.onlineSeatCap)));
      }
      if (req.body.status && ['SCHEDULED', 'BOARDING', 'DEPARTED', 'COMPLETED', 'CANCELLED'].includes(req.body.status)) {
        updateData.status = req.body.status;
      }

      const updated = await prisma.busTrip.update({
        where: { id: tripId },
        data: updateData,
      });

      const assignConductors = async (targetTripId: string, staffIds: string[]) => {
        await prisma.busTripConductor.deleteMany({ where: { tripId: targetTripId } });
        for (const staffId of staffIds) {
          const staff = await prisma.busStaff.findUnique({ where: { id: staffId } });
          if (staff && staff.companyId === companyId && staff.isActive) {
            await prisma.busTripConductor.create({
              data: { tripId: targetTripId, staffId, assignedByUserId: req.user!.id },
            });
          }
        }
      };

      if (Array.isArray(req.body.conductorStaffIds)) {
        await assignConductors(tripId, req.body.conductorStaffIds);
      }

      let pairedTripUpdated = false;
      if (req.body.applyToPairedReturn && pairedId) {
        const pairedTrip = await prisma.busTrip.findUnique({ where: { id: pairedId } });
        if (pairedTrip && pairedTrip.companyId === companyId && pairedTrip.status !== 'CANCELLED') {
          const pairedUpdate: any = {};
          if (targetBus) {
            pairedUpdate.busId = targetBus.id;
            pairedUpdate.totalCapacity = targetBus.totalCapacity;
            pairedUpdate.onlineSeatCap = Math.min(targetBus.totalCapacity, pairedTrip.onlineSeatCap);
          }
          if (Object.keys(pairedUpdate).length > 0) {
            await prisma.busTrip.update({ where: { id: pairedId }, data: pairedUpdate });
          }
          if (Array.isArray(req.body.conductorStaffIds)) {
            await assignConductors(pairedId, req.body.conductorStaffIds);
          }
          pairedTripUpdated = true;
        }
      }

      res.json({ success: true, data: { ...updated, pairedTripUpdated } });
    } catch (err) {
      next(err);
    }
  }
);

// Operator Per-Company Paynow USD Credentials & Policy Settings (DEC-14, DEC-15, DEC-16, DEC-17)
router.get(
  '/ops/payment-config',
  authenticate,
  authorize('BUS_OPERATOR', 'ADMIN'),
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const companyId = await resolveOperatorCompanyId(req);
      const cfg = await getCompanyPaymentConfig(companyId);
      res.json({
        success: true,
        data: sanitizePaymentConfigForClient(companyId, cfg),
      });
    } catch (err) {
      next(err);
    }
  }
);

router.put(
  '/ops/payment-config',
  authenticate,
  authorize('BUS_OPERATOR', 'ADMIN'),
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const companyId = await resolveOperatorCompanyId(req);
      const existing = await getCompanyPaymentConfig(companyId);
      const {
        mode,
        paynowIntegrationId,
        paynowIntegrationKey,
        seatHoldMinutes,
        rescheduleCutoffMinutes,
        platformFeeFlatUsd,
        platformFeePct,
        feePayer,
      } = req.body || {};

      const nextIntegrationId =
        typeof paynowIntegrationId === 'string' && paynowIntegrationId.trim()
          ? paynowIntegrationId.trim()
          : existing?.paynowIntegrationId || null;

      let nextEncryptedKey = existing?.paynowIntegrationKeyEncrypted || null;
      let nextKeyLast4 = existing?.paynowKeyLast4 || null;
      if (typeof paynowIntegrationKey === 'string' && paynowIntegrationKey.trim()) {
        const trimmedKey = paynowIntegrationKey.trim();
        nextEncryptedKey = encryptPaynowSecret(trimmedKey);
        nextKeyLast4 = trimmedKey.slice(-4);
      }

      const nextMode = mode === 'LIVE' ? 'LIVE' : 'SANDBOX';
      if (nextMode === 'LIVE' && (!nextIntegrationId || !nextEncryptedKey)) {
        throw new ApiError(
          400,
          'Both Paynow USD Integration ID and Integration Key are required before enabling LIVE settlement mode.'
        );
      }

      const data: any = {
        mode: nextMode,
        paynowIntegrationId: nextIntegrationId,
        paynowIntegrationKeyEncrypted: nextEncryptedKey,
        paynowKeyLast4: nextKeyLast4,
        currency: 'USD',
        seatHoldMinutes:
          seatHoldMinutes !== undefined
            ? Math.min(30, Math.max(3, Number(seatHoldMinutes) || DEFAULT_HOLD_MINUTES))
            : existing?.seatHoldMinutes || DEFAULT_HOLD_MINUTES,
        rescheduleCutoffMinutes:
          rescheduleCutoffMinutes !== undefined
            ? Math.min(720, Math.max(30, Number(rescheduleCutoffMinutes) || DEFAULT_RESCHEDULE_CUTOFF_MINUTES))
            : existing?.rescheduleCutoffMinutes || DEFAULT_RESCHEDULE_CUTOFF_MINUTES,
      };

      // Platform fee fields are configurable by Famba Admin only (default $0.00 / 0% pilot: DEC-15)
      if (req.user!.role === 'ADMIN') {
        if (platformFeeFlatUsd !== undefined) data.platformFeeFlatUsd = Math.max(0, Number(platformFeeFlatUsd) || 0);
        if (platformFeePct !== undefined) data.platformFeePct = Math.min(25, Math.max(0, Number(platformFeePct) || 0));
        if (feePayer === 'PASSENGER' || feePayer === 'OPERATOR') data.feePayer = feePayer;
      }

      const saved = existing
        ? await prisma.busPaymentConfig.update({ where: { companyId }, data })
        : await prisma.busPaymentConfig.create({
            data: {
              companyId,
              platformFeeFlatUsd: 0,
              platformFeePct: 0,
              feePayer: 'PASSENGER',
              ...data,
            },
          });

      res.json({
        success: true,
        message:
          nextMode === 'LIVE'
            ? 'Paynow USD credentials encrypted & saved. Direct operator LIVE settlement enabled.'
            : 'Payment & policy settings saved (SANDBOX mode active).',
        data: sanitizePaymentConfigForClient(companyId, saved),
      });
    } catch (err) {
      next(err);
    }
  }
);

// POST /api/bus/ops/payment-config/test — Pre-flight Paynow credentials & public webhook check (DEC-26)
router.post(
  '/ops/payment-config/test',
  authenticate,
  authorize('BUS_OPERATOR', 'ADMIN'),
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const companyId = await resolveOperatorCompanyId(req);
      const cfg = await getCompanyPaymentConfig(companyId);
      const report = testCompanyPaynowCredentials(cfg || { companyId, mode: 'SANDBOX' });
      res.json({
        success: true,
        message: report.ready
          ? report.webhookIsPublic
            ? 'Paynow USD credentials and public HTTPS webhook passed pre-flight checks.'
            : 'Credentials verified, but API_URL is not a public HTTPS address yet.'
          : 'Paynow USD credentials are incomplete. Save both Integration ID and Integration Key first.',
        data: report,
      });
    } catch (err) {
      next(err);
    }
  }
);

// GET /api/bus/ops/payments/ledger — Daily reconciliation ledger (EcoCash USD vs InnBucks USD) (DEC-26)
router.get(
  '/ops/payments/ledger',
  authenticate,
  authorize('BUS_OPERATOR', 'ADMIN'),
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const companyId = await resolveOperatorCompanyId(req);
      const dateFilter = String(req.query.date || '').trim().slice(0, 10);
      const methodFilter = String(req.query.method || 'ALL').toUpperCase();

      const allOrders = await prisma.busTicketOrder.findMany({
        where: { companyId },
        include: {
          trip: { include: { route: { select: { name: true, code: true } } } },
          tickets: { select: { id: true, ticketCode: true, passengerName: true, status: true, refundStatus: true } },
        },
        orderBy: { createdAt: 'desc' },
      });

      const filtered = (allOrders || []).filter((o: any) => {
        if (dateFilter) {
          const createdIso = new Date(o.createdAt || o.paidAt || Date.now()).toISOString().slice(0, 10);
          if (createdIso !== dateFilter) return false;
        }
        if (methodFilter !== 'ALL' && o.paymentMethod !== methodFilter) return false;
        return true;
      });

      let grossUsd = 0;
      let platformFeeUsd = 0;
      let ecocashUsd = 0;
      let innbucksUsd = 0;
      let paidCount = 0;
      let pendingCount = 0;
      let failedOrExpiredCount = 0;
      let overbookedRefundCount = 0;

      const rows = filtered.map((o: any) => {
        const subtotal = Number(o.subtotalAmount || o.totalAmount || 0);
        const fee = Number(o.platformFeeAmount || 0);
        const total = Number(o.totalAmount || 0);

        if (o.status === 'PAID') {
          paidCount++;
          grossUsd += total;
          platformFeeUsd += fee;
          if (o.paymentMethod === 'ECOCASH') ecocashUsd += total;
          else innbucksUsd += total;
        } else if (o.status === 'HELD') {
          pendingCount++;
        } else if (o.status === 'PAID_OVERBOOKED_REFUND_REQUIRED') {
          overbookedRefundCount++;
        } else {
          failedOrExpiredCount++;
        }

        return {
          id: o.id,
          orderRef: o.orderRef,
          paynowReference: o.paynowReference || o.paynowTransactionId || null,
          paymentMethod: o.paymentMethod,
          payerPhone: o.payerPhone,
          ticketCount: o.ticketCount,
          subtotalAmount: subtotal,
          platformFeeAmount: fee,
          totalAmount: total,
          netOperatorAmount: Number(Math.max(0, total - fee).toFixed(2)),
          currency: o.currency || 'USD',
          status: o.status,
          tripCode: o.trip?.tripCode || '',
          routeName: o.trip?.route?.name || '',
          paidAt: o.paidAt,
          createdAt: o.createdAt,
        };
      });

      res.json({
        success: true,
        data: {
          totals: {
            grossUsd: Number(grossUsd.toFixed(2)),
            platformFeeUsd: Number(platformFeeUsd.toFixed(2)),
            netOperatorUsd: Number(Math.max(0, grossUsd - platformFeeUsd).toFixed(2)),
            ecocashUsd: Number(ecocashUsd.toFixed(2)),
            innbucksUsd: Number(innbucksUsd.toFixed(2)),
            paidCount,
            pendingCount,
            failedOrExpiredCount,
            overbookedRefundCount,
          },
          orders: rows,
        },
      });
    } catch (err) {
      next(err);
    }
  }
);

// GET /api/bus/ops/payments/refunds — Pending & Completed operator refund queue (DEC-26)
router.get(
  '/ops/payments/refunds',
  authenticate,
  authorize('BUS_OPERATOR', 'ADMIN'),
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const companyId = await resolveOperatorCompanyId(req);
      const tickets = await prisma.busTicket.findMany({
        where: { companyId, status: 'REFUNDED' },
        include: {
          order: { select: { orderRef: true, paymentMethod: true, payerPhone: true, paynowReference: true } },
          trip: { include: { route: { select: { name: true } } } },
        },
        orderBy: { updatedAt: 'desc' },
      });

      const items = (tickets || []).map((t: any) => ({
        ticketId: t.id,
        ticketCode: t.ticketCode,
        orderRef: t.order?.orderRef || '',
        passengerName: t.passengerName,
        passengerPhone: t.passengerPhone,
        payerPhone: t.order?.payerPhone || t.passengerPhone,
        paymentMethod: t.order?.paymentMethod || 'ECOCASH',
        paynowReference: t.order?.paynowReference || null,
        tripCode: t.trip?.tripCode || '',
        routeName: t.trip?.route?.name || '',
        fareAmount: Number(t.fareAmount || 0),
        currency: t.currency || 'USD',
        refundReason: t.refundReason || 'Operator-initiated refund',
        refundStatus: t.refundStatus || 'PENDING',
        refundPayoutRef: t.refundPayoutRef || null,
        refundPaidAt: t.refundPaidAt || null,
      }));

      res.json({
        success: true,
        data: {
          pendingCount: items.filter((i: any) => i.refundStatus !== 'PAID').length,
          pendingTotalUsd: Number(
            items
              .filter((i: any) => i.refundStatus !== 'PAID')
              .reduce((s: number, i: any) => s + i.fareAmount, 0)
              .toFixed(2)
          ),
          items,
        },
      });
    } catch (err) {
      next(err);
    }
  }
);

// PATCH /api/bus/ops/payments/refunds/:ticketId/mark-paid — Record EcoCash/InnBucks payout reference & notify passenger
router.patch(
  '/ops/payments/refunds/:ticketId/mark-paid',
  authenticate,
  authorize('BUS_OPERATOR', 'ADMIN'),
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const companyId = await resolveOperatorCompanyId(req);
      const { ticketId } = req.params;
      const payoutReference = String(req.body?.payoutReference || '').trim();
      if (!payoutReference) {
        throw new ApiError(400, 'Enter the EcoCash or InnBucks refund payout reference number.');
      }

      const ticket = await prisma.busTicket.findUnique({ where: { id: ticketId } });
      if (!ticket || ticket.companyId !== companyId) {
        throw new ApiError(404, 'Refundable ticket not found for your company.');
      }
      if (ticket.status !== 'REFUNDED') {
        throw new ApiError(400, 'Only REFUNDED tickets can be marked paid in the refund queue.');
      }

      const paidAt = new Date();
      const updated = await prisma.busTicket.update({
        where: { id: ticketId },
        data: {
          refundStatus: 'PAID',
          refundPayoutRef: payoutReference,
          refundPaidAt: paidAt,
          refundPaidByUserId: req.user!.id,
        },
      });

      await prisma.notification
        .create({
          data: {
            userId: ticket.buyerUserId,
            type: 'SYSTEM',
            title: 'Bus Ticket Refund Sent',
            message: `Your refund of $${Number(ticket.fareAmount).toFixed(2)} USD for ticket ${ticket.ticketCode} has been sent (Reference: ${payoutReference}).`,
            link: '/dashboard/tickets',
          },
        })
        .catch(() => {});

      res.json({
        success: true,
        message: `Refund marked as paid (Ref: ${payoutReference}) and passenger notified.`,
        data: updated,
      });
    } catch (err) {
      next(err);
    }
  }
);

// POST /api/bus/ops/payments/reconcile — Run on-demand payment reconciliation & expired hold sweep
router.post(
  '/ops/payments/reconcile',
  authenticate,
  authorize('BUS_OPERATOR', 'ADMIN'),
  async (_req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const summary = await reconcilePendingBusOrders(prisma, finalizeBusOrderPaid);
      res.json({
        success: true,
        message: `Reconciled ${summary.checked} pending order(s): ${summary.finalizedPaid} confirmed, ${summary.failedReleased} failed released, ${summary.expiredReleased} expired.`,
        data: summary,
      });
    } catch (err) {
      next(err);
    }
  }
);

// POST /api/bus/ops/trips/:tripId/cancel — Operator cancels departure -> PAID tickets become REFUNDED (DEC-17)
router.post(
  '/ops/trips/:tripId/cancel',
  authenticate,
  authorize('BUS_OPERATOR', 'ADMIN'),
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const companyId = await resolveOperatorCompanyId(req);
      const { tripId } = req.params;
      const reason = String(req.body?.reason || 'Operator cancelled departure').trim();

      const trip = await prisma.busTrip.findUnique({
        where: { id: tripId },
        include: { route: true },
      });
      if (!trip || trip.companyId !== companyId) {
        throw new ApiError(404, 'Trip not found for your company.');
      }

      const affectedTickets = await prisma.busTicket.findMany({
        where: { tripId: trip.id, status: { in: ['PAID', 'HELD'] } },
      });

      await prisma.busTrip.update({
        where: { id: trip.id },
        data: { status: 'CANCELLED', manifestVersion: (trip.manifestVersion || 1) + 1 },
      });

      const paidTickets = affectedTickets.filter((t: any) => t.status === 'PAID');
      if (paidTickets.length > 0) {
        await prisma.busTicket.updateMany({
          where: { tripId: trip.id, status: 'PAID' },
          data: { status: 'REFUNDED', refundEligible: true, refundStatus: 'PENDING', refundReason: reason },
        });
      }
      await prisma.busTicket.updateMany({
        where: { tripId: trip.id, status: 'HELD' },
        data: { status: 'EXPIRED' },
      });

      const uniqueBuyers = Array.from(new Set(paidTickets.map((t: any) => t.buyerUserId)));
      for (const buyerId of uniqueBuyers) {
        await prisma.notification
          .create({
            data: {
              userId: buyerId as string,
              type: 'BOOKING_CANCELLED',
              title: 'Bus Departure Cancelled — Full Refund Eligible',
              message: `Your departure ${trip.tripCode} (${trip.route?.name || 'Bus'}) was cancelled by the operator (${reason}). Your ticket(s) are marked REFUNDED for full operator refund.`,
              link: '/dashboard/tickets',
            },
          })
          .catch(() => {});
      }

      res.json({
        success: true,
        message: `Trip ${trip.tripCode} cancelled. ${paidTickets.length} paid ticket(s) marked REFUNDED.`,
        data: { tripId: trip.id, refundedCount: paidTickets.length, reason },
      });
    } catch (err) {
      next(err);
    }
  }
);

router.get(
  '/ops/trips/:tripId/manifest',
  authenticate,
  authorize('BUS_OPERATOR', 'ADMIN'),
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { trip } = await assertConductorTripAccess(req, req.params.tripId);
      const [tickets, scanLogs] = await Promise.all([
        prisma.busTicket.findMany({
          where: { tripId: trip.id, status: { in: ['PAID', 'BOARDED', 'ALIGHTED'] } },
          orderBy: [{ originStopOrder: 'asc' }, { passengerName: 'asc' }],
        }),
        prisma.ticketScanLog.findMany({
          where: { tripId: trip.id },
          orderBy: { scannedAt: 'desc' },
          take: 100,
        }),
      ]);

      const stopSummaries = buildStopManifestSummaries(trip.route?.stops || [], tickets);

      res.json({
        success: true,
        data: {
          trip,
          tickets,
          stopSummaries,
          scanLogs,
        },
      });
    } catch (err) {
      next(err);
    }
  }
);

// ════════════════════════════════════════════════════════════════
// CONDUCTOR ON-BOARD QR SCANNER ENDPOINTS (/api/bus/conductor/*)
// Strictly enforces DEC-08 (assigned trips only) + Offline Manifest Sync
// ════════════════════════════════════════════════════════════════

router.get(
  '/conductor/trips',
  authenticate,
  authorize('BUS_CONDUCTOR', 'BUS_OPERATOR', 'ADMIN'),
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const user = req.user!;
      if (user.role === 'BUS_CONDUCTOR') {
        const staff = await prisma.busStaff.findFirst({
          where: { userId: user.id, isActive: true },
        });
        if (!staff) {
          res.json({ success: true, data: [] });
          return;
        }

        const assignments = await prisma.busTripConductor.findMany({
          where: { staffId: staff.id },
          include: {
            trip: {
              include: {
                route: { include: { stops: { orderBy: { stopOrder: 'asc' } } } },
                bus: { select: { id: true, name: true, fleetNumber: true, registrationNumber: true } },
                tickets: { select: { id: true, status: true } },
              },
            },
          },
        });

        const todayHarareIso = new Date(Date.now() + 2 * 3600_000).toISOString().slice(0, 10);
        const nowMs = Date.now();
        const isRelevantConductorTrip = (t: any) => {
          if (!t || t.status === 'CANCELLED' || t.status === 'COMPLETED') return false;
          const tripDateIso = formatIsoDate(t.serviceDate);
          if (tripDateIso >= todayHarareIso) return true;
          // Keep an overnight trip from yesterday only if actively boarding/in-transit within 4h of arrival
          if (t.status === 'BOARDING' || t.status === 'DEPARTED') {
            const arrMs = t.estimatedArrivalTime ? new Date(t.estimatedArrivalTime).getTime() : 0;
            return arrMs > 0 && nowMs <= arrMs + 4 * 3600_000;
          }
          return false;
        };

        const assignedTrips = assignments
          .map((a: any) => a.trip)
          .filter(isRelevantConductorTrip)
          .sort((a: any, b: any) => new Date(a.departureTime).getTime() - new Date(b.departureTime).getTime())
          .map((t: any) => ({
            ...t,
            route: t.route
              ? {
                  ...t.route,
                  stops: (t.route.stops || []).map((s: any) => ({
                    ...s,
                    stopName: s.stopName || s.cityName,
                    city: s.city || s.cityName,
                  })),
                }
              : t.route,
            counts: {
              paid: (t.tickets || []).filter((x: any) => ['PAID', 'BOARDED', 'ALIGHTED'].includes(x.status)).length,
              boarded: (t.tickets || []).filter((x: any) => ['BOARDED', 'ALIGHTED'].includes(x.status)).length,
            },
          }));

        res.json({ success: true, data: assignedTrips });
        return;
      }

      // Operator/Admin viewing their company's active trips
      const companyId = await resolveOperatorCompanyId(req);
      const todayHarareIso = new Date(Date.now() + 2 * 3600_000).toISOString().slice(0, 10);
      const trips = await prisma.busTrip.findMany({
        where: { companyId, status: { in: ['SCHEDULED', 'BOARDING', 'DEPARTED'] } },
        include: {
          route: { include: { stops: { orderBy: { stopOrder: 'asc' } } } },
          bus: { select: { id: true, name: true, fleetNumber: true, registrationNumber: true } },
          tickets: { select: { id: true, status: true } },
        },
        orderBy: { departureTime: 'asc' },
      });

      const relevantTrips = trips.filter((t: any) => {
        const tripDateIso = formatIsoDate(t.serviceDate);
        return tripDateIso >= todayHarareIso || t.status === 'BOARDING' || t.status === 'DEPARTED';
      });

      res.json({
        success: true,
        data: relevantTrips.map((t: any) => ({
          ...t,
          route: t.route
            ? {
                ...t.route,
                stops: (t.route.stops || []).map((s: any) => ({
                  ...s,
                  stopName: s.stopName || s.cityName,
                  city: s.city || s.cityName,
                })),
              }
            : t.route,
          counts: {
            paid: (t.tickets || []).filter((x: any) => ['PAID', 'BOARDED', 'ALIGHTED'].includes(x.status)).length,
            boarded: (t.tickets || []).filter((x: any) => ['BOARDED', 'ALIGHTED'].includes(x.status)).length,
          },
        })),
      });
    } catch (err) {
      next(err);
    }
  }
);

router.get(
  '/conductor/trips/:tripId/manifest',
  authenticate,
  authorize('BUS_CONDUCTOR', 'BUS_OPERATOR', 'ADMIN'),
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { trip } = await assertConductorTripAccess(req, req.params.tripId);
      const tickets = await prisma.busTicket.findMany({
        where: { tripId: trip.id, status: { in: ['PAID', 'BOARDED', 'ALIGHTED'] } },
        select: {
          id: true,
          ticketCode: true,
          qrToken: true,
          passengerName: true,
          passengerPhone: true,
          passengerIdLast4: true,
          originStopId: true,
          destinationStopId: true,
          originStopOrder: true,
          destinationStopOrder: true,
          originStopName: true,
          destinationStopName: true,
          status: true,
          boardedAt: true,
          boardedStopName: true,
        },
        orderBy: [{ originStopOrder: 'asc' }, { passengerName: 'asc' }],
      });

      const stopSummaries = buildStopManifestSummaries(trip.route?.stops || [], tickets).map((s) => ({
        ...s,
        stopName: s.cityName,
        boardedSoFar: s.boardedCount,
      }));
      const stopsWithAliases = (trip.route?.stops || []).map((s: any) => ({
        ...s,
        stopName: s.cityName,
        city: s.cityName,
      }));

      res.json({
        success: true,
        data: {
          syncedAt: new Date().toISOString(),
          manifestVersion: trip.manifestVersion || 1,
          verificationKey: getBusTicketPublicKeyInfo(),
          trip: {
            id: trip.id,
            tripCode: trip.tripCode,
            serviceDate: formatIsoDate(trip.serviceDate),
            departureTime: trip.departureTime,
            estimatedArrivalTime: trip.estimatedArrivalTime,
            status: trip.status,
            onlineSeatCap: trip.onlineSeatCap,
            totalCapacity: trip.totalCapacity,
            routeName: trip.route?.name,
            busName: trip.bus?.name,
            fleetNumber: trip.bus?.fleetNumber,
            registrationNumber: trip.bus?.registrationNumber,
            stops: stopsWithAliases,
          },
          counts: {
            paid: tickets.length,
            boarded: tickets.filter((t: any) => t.status === 'BOARDED' || t.status === 'ALIGHTED').length,
            remainingToBoard: tickets.filter((t: any) => t.status === 'PAID').length,
          },
          tickets,
          stopSummaries,
        },
      });
    } catch (err) {
      next(err);
    }
  }
);

router.patch(
  '/conductor/trips/:tripId/lifecycle',
  authenticate,
  authorize('BUS_CONDUCTOR', 'BUS_OPERATOR', 'ADMIN'),
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { trip } = await assertConductorTripAccess(req, req.params.tripId);
      const action = String(req.body?.action || '').toUpperCase();
      const delayMinutes = req.body?.delayMinutes ? Number(req.body.delayMinutes) : null;
      const stopName = req.body?.stopName ? String(req.body.stopName).trim() : null;
      const note = req.body?.note ? String(req.body.note).trim() : null;

      if (trip.status === 'CANCELLED') {
        throw new ApiError(400, 'This departure has been cancelled.');
      }

      if (!['START_BOARDING', 'MARK_DELAYED', 'ADVANCE_STOP', 'COMPLETE_TRIP'].includes(action)) {
        throw new ApiError(400, 'Invalid lifecycle action.');
      }

      let nextStatus = trip.status;
      if (action === 'START_BOARDING') {
        if (trip.status === 'COMPLETED') {
          throw new ApiError(400, 'This trip is already completed.');
        }
        const depMs = trip.departureTime ? new Date(trip.departureTime).getTime() : 0;
        if (depMs > 0 && Date.now() < depMs - PRE_BOARDING_OPEN_MINUTES * 60_000) {
          const opensAt = new Date(depMs - PRE_BOARDING_OPEN_MINUTES * 60_000);
          throw new ApiError(
            400,
            `Boarding opens 2 hours before departure (at ${formatHarareTime12h(opensAt)}).`
          );
        }
        nextStatus = 'BOARDING';
      } else if (action === 'MARK_DELAYED') {
        if (trip.status === 'COMPLETED') {
          throw new ApiError(400, 'This trip is already completed.');
        }
        if (trip.status === 'SCHEDULED') nextStatus = 'BOARDING';
      } else if (action === 'ADVANCE_STOP') {
        if (trip.status === 'COMPLETED') {
          throw new ApiError(400, 'This trip is already completed.');
        }
        nextStatus = 'DEPARTED';
      } else if (action === 'COMPLETE_TRIP') {
        nextStatus = 'COMPLETED';
      }

      const updated = await prisma.busTrip.update({
        where: { id: trip.id },
        data: {
          status: nextStatus,
          manifestVersion: (trip.manifestVersion || 1) + 1,
        },
      });

      logger.info(
        `[BusTripLifecycle] trip=${trip.tripCode} action=${action} status=${nextStatus} stop=${stopName || '-'} delay=${delayMinutes ?? '-'} note=${note || '-'}`
      );

      res.json({
        success: true,
        message:
          action === 'COMPLETE_TRIP'
            ? 'Trip marked completed. Boarding is now closed.'
            : action === 'MARK_DELAYED'
            ? 'Delay recorded. Boarding remains open.'
            : action === 'ADVANCE_STOP'
            ? `Bus departed — active stop updated${stopName ? ` to ${stopName}` : ''}.`
            : 'Boarding started.',
        data: {
          tripId: updated.id,
          status: updated.status,
          manifestVersion: updated.manifestVersion,
        },
      });
    } catch (err) {
      next(err);
    }
  }
);

router.post(
  '/conductor/trips/:tripId/scan',
  authenticate,
  authorize('BUS_CONDUCTOR', 'BUS_OPERATOR', 'ADMIN'),
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { trip, staffId } = await assertConductorTripAccess(req, req.params.tripId);
      const { qrToken, ticketCode, stopName, deviceId, clientScanId, lateOriginOverride, auditNote } = req.body;
      const verdict = await resolveScanVerdict({
        trip,
        rawInput: qrToken || ticketCode,
        scannedByUserId: req.user!.id,
        boardedByStaffId: staffId,
        stopName,
        wasOffline: false,
        deviceId,
        clientScanId,
        lateOriginOverride: Boolean(lateOriginOverride),
        auditNote,
      });

      res.json({ success: true, data: { ...verdict, valid: Boolean(verdict.ok) } });
    } catch (err) {
      next(err);
    }
  }
);

router.post(
  '/conductor/trips/:tripId/sync-scans',
  authenticate,
  authorize('BUS_CONDUCTOR', 'BUS_OPERATOR', 'ADMIN'),
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { trip, staffId } = await assertConductorTripAccess(req, req.params.tripId);
      const rawScans: Array<{
        clientScanId?: string;
        qrToken?: string;
        ticketCode?: string;
        scannedAt?: string;
        stopName?: string;
        deviceId?: string;
        lateOriginOverride?: boolean;
        auditNote?: string;
      }> = Array.isArray(req.body?.scans) ? req.body.scans : [];

      // Sort chronologically so earlier genuine scans always beat later duplicate screenshots
      const sortedScans = [...rawScans].sort((a, b) => {
        const ta = a.scannedAt ? new Date(a.scannedAt).getTime() : 0;
        const tb = b.scannedAt ? new Date(b.scannedAt).getTime() : 0;
        return ta - tb;
      });

      const results = [];
      for (const s of sortedScans) {
        const verdict = await resolveScanVerdict({
          trip,
          rawInput: s.qrToken || s.ticketCode || '',
          scannedByUserId: req.user!.id,
          boardedByStaffId: staffId,
          stopName: s.stopName,
          wasOffline: true,
          scannedAt: s.scannedAt ? new Date(s.scannedAt) : new Date(),
          deviceId: s.deviceId,
          clientScanId: s.clientScanId,
          lateOriginOverride: Boolean(s.lateOriginOverride),
          auditNote: s.auditNote,
        });
        results.push({ clientScanId: s.clientScanId || null, ...verdict, valid: Boolean(verdict.ok) });
      }

      res.json({
        success: true,
        message: `Synced ${results.length} offline scan event(s).`,
        data: {
          results,
          replayedCount: results.filter((r: any) => r.idempotentReplay).length,
          conflictCount: results.filter((r: any) => r.conflict).length,
        },
      });
    } catch (err) {
      next(err);
    }
  }
);

export default router;
