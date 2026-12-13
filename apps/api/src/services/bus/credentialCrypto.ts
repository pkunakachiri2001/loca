import crypto from 'node:crypto';

/**
 * AES-256-GCM encryption at rest for per-company Paynow USD integration keys (DEC-14).
 * Uses BUS_CREDENTIAL_ENCRYPTION_KEY (derived to 32 bytes via SHA-256).
 */
function getEncryptionKey(): Buffer {
  const raw =
    process.env.BUS_CREDENTIAL_ENCRYPTION_KEY ||
    process.env.JWT_ACCESS_SECRET ||
    'famba-bus-paynow-credential-dev-key-2026';
  return crypto.createHash('sha256').update(raw, 'utf8').digest();
}

export function encryptPaynowSecret(plaintext: string): string {
  const key = getEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `v1.${iv.toString('base64url')}.${authTag.toString('base64url')}.${encrypted.toString('base64url')}`;
}

export function decryptPaynowSecret(ciphertext?: string | null): string | null {
  if (!ciphertext || typeof ciphertext !== 'string') return null;
  const parts = ciphertext.split('.');
  if (parts.length !== 4 || parts[0] !== 'v1') return null;
  try {
    const key = getEncryptionKey();
    const iv = Buffer.from(parts[1], 'base64url');
    const authTag = Buffer.from(parts[2], 'base64url');
    const encrypted = Buffer.from(parts[3], 'base64url');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(authTag);
    const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]);
    return decrypted.toString('utf8');
  } catch {
    return null;
  }
}

export function maskCredential(value?: string | null): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (trimmed.length <= 4) return '****';
  return `${trimmed.slice(0, 2)}****${trimmed.slice(-2)}`;
}
