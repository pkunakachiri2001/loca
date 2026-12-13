import crypto from 'node:crypto';
import QRCode from 'qrcode';

const LEGACY_HMAC_SECRET =
  process.env.BUS_TICKET_SIGNING_SECRET ||
  process.env.JWT_ACCESS_SECRET ||
  'famba-bus-ticket-hmac-dev-secret-2026';

// Unambiguous Crockford-style alphabet (omits 0, O, 1, I, L)
const CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';

export interface BusTicketQrPayload {
  /** Ticket ID */
  t: string;
  /** Trip ID */
  tr: string;
  /** Short manual code (e.g. FMB-7K29AP) */
  c: string;
  /** Origin stop order */
  o: number;
  /** Destination stop order */
  d: number;
}

// Deterministic PKCS#8 Ed25519 key derivation from env secret when explicit PEM keys are not provided
// (ensures stable keypair across restarts in dev/test while supporting explicit Ed25519 PEMs in prod).
const ED25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');

let cachedKeys: {
  privateKey: crypto.KeyObject;
  publicKey: crypto.KeyObject;
  publicKeyPem: string;
  publicKeyRawBase64Url: string;
} | null = null;

function getEd25519KeyPair() {
  if (cachedKeys) return cachedKeys;

  let privateKey: crypto.KeyObject;
  if (process.env.BUS_TICKET_ED25519_PRIVATE_KEY_PEM) {
    privateKey = crypto.createPrivateKey(
      process.env.BUS_TICKET_ED25519_PRIVATE_KEY_PEM.replace(/\\n/g, '\n')
    );
  } else {
    const seed = crypto
      .createHash('sha256')
      .update(`famba-ed25519-v2:${LEGACY_HMAC_SECRET}`, 'utf8')
      .digest(); // 32-byte Ed25519 seed
    const pkcs8Der = Buffer.concat([ED25519_PKCS8_PREFIX, seed]);
    privateKey = crypto.createPrivateKey({ key: pkcs8Der, format: 'der', type: 'pkcs8' });
  }

  const publicKey = crypto.createPublicKey(privateKey);
  const publicKeyPem = publicKey.export({ format: 'pem', type: 'spki' }).toString();
  const spkiDer = publicKey.export({ format: 'der', type: 'spki' }) as Buffer;
  // Raw 32-byte Ed25519 public key sits at the end of SPKI DER (after 12-byte ASN.1 header)
  const publicKeyRawBase64Url = spkiDer.subarray(spkiDer.length - 32).toString('base64url');

  cachedKeys = { privateKey, publicKey, publicKeyPem, publicKeyRawBase64Url };
  return cachedKeys;
}

/**
 * Exposes the public Ed25519 verification key so the Conductor Android APK & offline PWA
 * can verify genuine tickets cryptographically even when completely offline.
 */
export function getBusTicketPublicKeyInfo(): {
  algorithm: 'Ed25519';
  tokenVersion: 'FMB2';
  publicKeyPem: string;
  publicKeyRawBase64Url: string;
} {
  const { publicKeyPem, publicKeyRawBase64Url } = getEd25519KeyPair();
  return {
    algorithm: 'Ed25519',
    tokenVersion: 'FMB2',
    publicKeyPem,
    publicKeyRawBase64Url,
  };
}

export function generateTicketCode(prefix = 'FMB'): string {
  const bytes = crypto.randomBytes(6);
  let chars = '';
  for (let i = 0; i < 6; i++) {
    chars += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  }
  return `${prefix}-${chars.slice(0, 3)}${chars.slice(3, 6)}`;
}

/**
 * Signs a bus ticket with Ed25519 (`FMB2.<base64url(payload)>.<ed25519SigBase64Url>`).
 * Compact enough for low-density fast QR scanning while enabling offline asymmetric verification.
 */
export function signBusTicketToken(payload: BusTicketQrPayload): string {
  const { privateKey } = getEd25519KeyPair();
  const encodedPayload = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const signingInput = Buffer.from(`FMB2.${encodedPayload}`, 'utf8');
  const sig = crypto.sign(null, signingInput, privateKey).toString('base64url');
  return `FMB2.${encodedPayload}.${sig}`;
}

/**
 * Standalone Ed25519 verifier using ONLY the public key (mirrors what the offline Android APK executes).
 */
export function verifyBusTicketTokenWithPublicKey(
  token: string,
  publicKeyPem: string
): { valid: boolean; payload?: BusTicketQrPayload; reason?: string } {
  if (!token || typeof token !== 'string') {
    return { valid: false, reason: 'Empty token' };
  }
  const parts = token.trim().split('.');
  if (parts.length !== 3 || parts[0] !== 'FMB2') {
    return { valid: false, reason: 'Unsupported token version for public-key verification' };
  }
  const [, encodedPayload, providedSig] = parts;
  try {
    const sigBuf = Buffer.from(providedSig, 'base64url');
    if (sigBuf.length !== 64) {
      return { valid: false, reason: 'Invalid Ed25519 signature length' };
    }
    const pubKey = crypto.createPublicKey(publicKeyPem);
    const ok = crypto.verify(null, Buffer.from(`FMB2.${encodedPayload}`, 'utf8'), pubKey, sigBuf);
    if (!ok) {
      return { valid: false, reason: 'Invalid cryptographic signature' };
    }
    const parsed = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8'));
    if (
      typeof parsed?.t !== 'string' ||
      typeof parsed?.tr !== 'string' ||
      typeof parsed?.c !== 'string' ||
      typeof parsed?.o !== 'number' ||
      typeof parsed?.d !== 'number'
    ) {
      return { valid: false, reason: 'Malformed payload fields' };
    }
    return { valid: true, payload: parsed as BusTicketQrPayload };
  } catch {
    return { valid: false, reason: 'Corrupted token encoding or signature' };
  }
}

/**
 * Verifies both FMB2 (Ed25519 asymmetric) and legacy FMB1 (HMAC-SHA256) bus ticket tokens.
 */
export function verifyBusTicketToken(token: string): {
  valid: boolean;
  payload?: BusTicketQrPayload;
  reason?: string;
} {
  if (!token || typeof token !== 'string') {
    return { valid: false, reason: 'Empty token' };
  }

  const trimmed = token.trim();
  if (trimmed.startsWith('FMB2.')) {
    const { publicKeyPem } = getEd25519KeyPair();
    return verifyBusTicketTokenWithPublicKey(trimmed, publicKeyPem);
  }

  const parts = trimmed.split('.');
  if (parts.length !== 3 || parts[0] !== 'FMB1') {
    return { valid: false, reason: 'Invalid token format' };
  }

  const [, encodedPayload, providedSig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', LEGACY_HMAC_SECRET)
    .update(`FMB1.${encodedPayload}`)
    .digest()
    .subarray(0, 16)
    .toString('base64url');

  const providedBuf = Buffer.from(providedSig);
  const expectedBuf = Buffer.from(expectedSig);
  if (
    providedBuf.length !== expectedBuf.length ||
    !crypto.timingSafeEqual(providedBuf, expectedBuf)
  ) {
    return { valid: false, reason: 'Invalid cryptographic signature' };
  }

  try {
    const parsed = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8'));
    if (
      typeof parsed?.t !== 'string' ||
      typeof parsed?.tr !== 'string' ||
      typeof parsed?.c !== 'string' ||
      typeof parsed?.o !== 'number' ||
      typeof parsed?.d !== 'number'
    ) {
      return { valid: false, reason: 'Malformed payload fields' };
    }
    return { valid: true, payload: parsed as BusTicketQrPayload };
  } catch {
    return { valid: false, reason: 'Corrupted payload encoding' };
  }
}

export async function generateTicketQrDataUrl(qrToken: string): Promise<string> {
  return QRCode.toDataURL(qrToken, {
    type: 'image/png',
    width: 320,
    margin: 2,
    errorCorrectionLevel: 'M',
    color: {
      dark: '#0B192C',
      light: '#FFFFFF',
    },
  });
}
