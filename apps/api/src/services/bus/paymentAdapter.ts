import crypto from 'node:crypto';
import QRCode from 'qrcode';
import { Paynow } from 'paynow';
import { logger } from '../../config/logger';
import { decryptPaynowSecret } from './credentialCrypto';

export type BusPaymentMethodType = 'ECOCASH' | 'INNBUCKS';

export interface CompanyPaynowConfigLike {
  companyId: string;
  mode: 'SANDBOX' | 'LIVE' | string;
  paynowIntegrationId?: string | null;
  paynowIntegrationKeyEncrypted?: string | null;
  currency?: string;
  platformFeeFlatUsd?: number | string | { toString(): string };
  platformFeePct?: number | string | { toString(): string };
  feePayer?: 'PASSENGER' | 'OPERATOR' | string;
  seatHoldMinutes?: number;
  rescheduleCutoffMinutes?: number;
}

export interface InitiateBusPaymentInput {
  companyConfig?: CompanyPaynowConfigLike | null;
  orderRef: string;
  amountUsd: number;
  method: BusPaymentMethodType;
  payerPhone: string;
  payerEmail: string;
}

export interface InitiateBusPaymentResult {
  success: boolean;
  isDummyPayment: boolean;
  paynowReference: string;
  paynowPollUrl?: string;
  instructions: string;
  innbucksAuthCode?: string;
  innbucksDeepLink?: string;
  innbucksQrDataUrl?: string;
  innbucksExpiresAt?: Date;
  error?: string;
}

export function normaliseZimbabweLocalPhone(raw: string): string {
  const digits = String(raw || '').replace(/\D/g, '');
  if (digits.startsWith('263') && digits.length >= 12) {
    return `0${digits.slice(3, 12)}`;
  }
  if (digits.startsWith('0')) return digits.slice(0, 10);
  if (digits.startsWith('7') && digits.length === 9) return `0${digits}`;
  return digits ? `0${digits}` : '';
}

/**
 * Validates Zimbabwe mobile money numbers before hitting Paynow (DEC-25):
 * - EcoCash USD strictly requires Econet prefixes (077 / 078).
 * - InnBucks USD accepts any valid 10-digit Zimbabwe mobile number (071 / 073 / 077 / 078).
 */
export function validateZimbabweMobilePaymentPhone(
  raw: string,
  method: BusPaymentMethodType
): { valid: boolean; normalizedLocal: string; reason?: string } {
  const normalizedLocal = normaliseZimbabweLocalPhone(raw);
  if (!/^07[1378]\d{7}$/.test(normalizedLocal)) {
    return {
      valid: false,
      normalizedLocal,
      reason: 'Enter a valid 10-digit Zimbabwe mobile number (e.g. +263 77 123 4567 or 0771234567).',
    };
  }
  if (method === 'ECOCASH' && !/^07[78]\d{7}$/.test(normalizedLocal)) {
    return {
      valid: false,
      normalizedLocal,
      reason: `EcoCash USD requires an Econet number starting with 077 or 078 (got ${normalizedLocal.slice(0, 3)}). Use an Econet number or switch to InnBucks.`,
    };
  }
  return { valid: true, normalizedLocal };
}

/**
 * Computes platform fee & passenger total (DEC-15: $0.00 / 0% for pilot launch,
 * configurable per company without breaking historical order accounting).
 */
export function computeOrderFeeBreakdown(
  subtotalUsd: number,
  config?: CompanyPaynowConfigLike | null
): { subtotalAmount: number; platformFeeAmount: number; totalAmount: number; feePayer: string } {
  const flat = Number(config?.platformFeeFlatUsd || 0);
  const pct = Number(config?.platformFeePct || 0);
  const feePayer = config?.feePayer || 'PASSENGER';

  const rawFee = flat + (subtotalUsd * pct) / 100;
  const platformFeeAmount = Number(Math.max(0, rawFee).toFixed(2));
  const totalAmount =
    feePayer === 'PASSENGER'
      ? Number((subtotalUsd + platformFeeAmount).toFixed(2))
      : Number(subtotalUsd.toFixed(2));

  return {
    subtotalAmount: Number(subtotalUsd.toFixed(2)),
    platformFeeAmount,
    totalAmount,
    feePayer,
  };
}

export function getCompanyWebhookUrl(companyId: string): string {
  const apiUrl = (process.env.API_URL || 'http://localhost:5000').replace(/\/$/, '');
  return `${apiUrl}/api/bus/payments/paynow-webhook/${companyId}`;
}

/**
 * Instantiates a Paynow client strictly using the Bus Operator's own USD credentials (DEC-14).
 */
export function createCompanyPaynowClient(config?: CompanyPaynowConfigLike | null): any | null {
  if (!config?.paynowIntegrationId || !config?.paynowIntegrationKeyEncrypted) {
    return null;
  }
  const decryptedKey = decryptPaynowSecret(config.paynowIntegrationKeyEncrypted);
  if (!decryptedKey) return null;

  const client = new Paynow(config.paynowIntegrationId.trim(), decryptedKey.trim());
  const appUrl = (process.env.NEXT_PUBLIC_APP_URL || 'http://localhost:3000').replace(/\/$/, '');
  client.resultUrl = getCompanyWebhookUrl(config.companyId);
  client.returnUrl = `${appUrl}/dashboard/tickets`;
  return client;
}

/**
 * Pre-flight readiness check before an operator switches to LIVE Paynow USD mode (DEC-26).
 */
export function testCompanyPaynowCredentials(config?: CompanyPaynowConfigLike | null): {
  ready: boolean;
  webhookUrl: string;
  webhookIsPublic: boolean;
  checks: Array<{ name: string; ok: boolean; detail: string }>;
} {
  const companyId = config?.companyId || 'unknown';
  const webhookUrl = getCompanyWebhookUrl(companyId);
  const webhookIsPublic =
    webhookUrl.startsWith('https://') &&
    !webhookUrl.includes('localhost') &&
    !webhookUrl.includes('127.0.0.1');

  const hasId = Boolean(config?.paynowIntegrationId?.trim());
  const decryptedKey = config?.paynowIntegrationKeyEncrypted
    ? decryptPaynowSecret(config.paynowIntegrationKeyEncrypted)
    : null;
  const keyDecrypts = Boolean(decryptedKey && decryptedKey.trim().length >= 8);
  const clientReady = Boolean(hasId && keyDecrypts && createCompanyPaynowClient(config));

  const checks = [
    {
      name: 'Paynow Integration ID',
      ok: hasId,
      detail: hasId
        ? 'Integration ID is saved.'
        : 'Missing Paynow USD Integration ID.',
    },
    {
      name: 'Paynow Integration Key',
      ok: keyDecrypts,
      detail: keyDecrypts
        ? 'Encrypted Integration Key decrypted and verified.'
        : 'Missing or invalid Integration Key.',
    },
    {
      name: 'Paynow Client Initialization',
      ok: clientReady,
      detail: clientReady
        ? 'Direct merchant settlement client initialized cleanly.'
        : 'Cannot initialize Paynow client until both ID and Key are saved.',
    },
    {
      name: 'Public HTTPS Webhook URL',
      ok: webhookIsPublic,
      detail: webhookIsPublic
        ? `Webhook URL (${webhookUrl}) is HTTPS and publicly reachable.`
        : `Webhook URL (${webhookUrl}) points to localhost or non-HTTPS. Set a public HTTPS API_URL before going live so Paynow can deliver payment callbacks.`,
    },
  ];

  return {
    ready: hasId && keyDecrypts && clientReady,
    webhookUrl,
    webhookIsPublic,
    checks,
  };
}

/**
 * Initiates EcoCash USD or InnBucks USD checkout using per-company Paynow credentials (LIVE)
 * or deterministic Sandbox simulator (SANDBOX).
 */
export async function initiateBusPayment(
  input: InitiateBusPaymentInput
): Promise<InitiateBusPaymentResult> {
  const localPhone = normaliseZimbabweLocalPhone(input.payerPhone);
  const paynowReference = `BUS-${input.orderRef}-${Date.now().toString().slice(-5)}`;

  const shouldUseLive =
    input.companyConfig?.mode === 'LIVE' &&
    Boolean(input.companyConfig?.paynowIntegrationId) &&
    Boolean(input.companyConfig?.paynowIntegrationKeyEncrypted);

  if (!shouldUseLive) {
    if (input.method === 'INNBUCKS') {
      const authCode = `INB${crypto.randomInt(100000, 999999)}`;
      const deepLink = `schinn.wbpycode://innbucks.co.zw?pymInnCode=${authCode}`;
      const expiresAt = new Date(Date.now() + 10 * 60_000);
      // Locally generated QR (avoids Paynow SDK's deprecated Google Charts QR URL)
      const qrDataUrl = await QRCode.toDataURL(deepLink, {
        width: 240,
        margin: 2,
        errorCorrectionLevel: 'M',
      });

      return {
        success: true,
        isDummyPayment: true,
        paynowReference,
        paynowPollUrl: `dummy://poll/${paynowReference}`,
        innbucksAuthCode: authCode,
        innbucksDeepLink: deepLink,
        innbucksQrDataUrl: qrDataUrl,
        innbucksExpiresAt: expiresAt,
        instructions: `Open InnBucks and enter code ${authCode} to pay $${input.amountUsd.toFixed(2)} USD.`,
      };
    }

    return {
      success: true,
      isDummyPayment: true,
      paynowReference,
      paynowPollUrl: `dummy://poll/${paynowReference}`,
      instructions: `Check your phone (${localPhone}) for the EcoCash USD payment prompt for $${input.amountUsd.toFixed(2)} USD.`,
    };
  }

  // LIVE per-company Paynow Express Checkout (direct settlement into bus company Paynow USD account)
  const client = createCompanyPaynowClient(input.companyConfig);
  if (!client) {
    return {
      success: false,
      isDummyPayment: false,
      paynowReference,
      instructions: '',
      error: 'Bus operator Paynow USD credentials could not be decrypted. Contact operator.',
    };
  }

  try {
    const payment = client.createPayment(paynowReference, input.payerEmail || 'tickets@famba.co.zw');
    payment.add(`Famba Bus Ticket ${input.orderRef}`, input.amountUsd);

    const methodKey = input.method === 'INNBUCKS' ? 'innbucks' : 'ecocash';
    const response: any = await client.sendMobile(payment, localPhone, methodKey);

    if (!response?.success) {
      return {
        success: false,
        isDummyPayment: false,
        paynowReference,
        instructions: '',
        error: response?.error || 'Paynow rejected mobile money initiation.',
      };
    }

    if (input.method === 'INNBUCKS' && response.isInnbucks && response.innbucks_info?.[0]) {
      const info = response.innbucks_info[0];
      const qrDataUrl = await QRCode.toDataURL(info.deep_link_url || info.authorizationcode, {
        width: 240,
        margin: 2,
      });

      return {
        success: true,
        isDummyPayment: false,
        paynowReference,
        paynowPollUrl: response.pollUrl,
        innbucksAuthCode: info.authorizationcode,
        innbucksDeepLink: info.deep_link_url,
        innbucksQrDataUrl: qrDataUrl,
        innbucksExpiresAt: info.expires_at ? new Date(info.expires_at) : new Date(Date.now() + 10 * 60_000),
        instructions:
          response.instructions ||
          `Open your InnBucks app and authorize code ${info.authorizationcode} within 10 minutes.`,
      };
    }

    return {
      success: true,
      isDummyPayment: false,
      paynowReference,
      paynowPollUrl: response.pollUrl,
      instructions:
        response.instructions ||
        `Check your phone (${localPhone}) for the EcoCash USD PIN prompt to approve $${input.amountUsd.toFixed(2)} USD.`,
    };
  } catch (err: any) {
    logger.error('[BusPaymentAdapter] Live Paynow initiation failed:', err);
    return {
      success: false,
      isDummyPayment: false,
      paynowReference,
      instructions: '',
      error: err?.message || 'Payment provider error.',
    };
  }
}

/**
 * Verifies Paynow SHA-512 webhook signature using THAT specific bus operator's Integration Key.
 */
export function verifyCompanyPaynowWebhookHash(
  config: CompanyPaynowConfigLike | null | undefined,
  body: Record<string, any>
): boolean {
  const client = createCompanyPaynowClient(config);
  if (!client) return false;
  try {
    return Boolean((client as any).verifyHash?.(body));
  } catch {
    return false;
  }
}

const TERMINAL_FAILURE_STATUSES = new Set(['cancelled', 'failed', 'disputed', 'refunded']);

export function isTerminalPaynowFailureStatus(statusRaw: unknown): boolean {
  return TERMINAL_FAILURE_STATUSES.has(String(statusRaw || '').trim().toLowerCase());
}

/**
 * Polls Paynow directly as the source of truth for a LIVE bus order (used by 5s polling, reconciler & webhook cross-check).
 */
export async function pollCompanyPaynowOrder(
  config: CompanyPaynowConfigLike | null | undefined,
  pollUrl?: string | null
): Promise<{
  paid: boolean;
  isTerminalFailure: boolean;
  status: string;
  amount?: number;
  paynowReference?: string;
} | null> {
  if (!pollUrl || pollUrl.startsWith('dummy://')) return null;
  const client = createCompanyPaynowClient(config);
  if (!client) return null;
  try {
    const res: any = await client.pollTransaction(pollUrl);
    if (!res) return null;
    const statusStr = String(res.status || '').trim().toLowerCase();
    return {
      paid: statusStr === 'paid' || statusStr === 'awaiting delivery' || statusStr === 'delivered',
      isTerminalFailure: TERMINAL_FAILURE_STATUSES.has(statusStr),
      status: res.status || 'Unknown',
      amount: res.amount !== undefined ? Number(res.amount) : undefined,
      paynowReference: res.paynowReference || res.paynowreference,
    };
  } catch (err: any) {
    logger.error('[BusPaymentAdapter] Poll failed:', err?.message);
    return null;
  }
}
