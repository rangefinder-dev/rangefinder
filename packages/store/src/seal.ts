import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/**
 * Sealing one named value under the master key: AES-256-GCM, a fresh random nonce each time, and
 * the value's name bound in as additional data. A row moved under another name, changed, cut short
 * or opened with another key fails whole: GCM checks the tag before any plaintext is given out.
 */
const KEY_BYTES = 32;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
/** Says what the bytes are for, so a sealed value can never be passed off as some other kind of thing. */
const CONTEXT = 'rangefinder:store:v1:';

/** The master key is missing or is not one. The message names the variable and never holds the key. */
export class KeyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'KeyError';
  }
}

/** A fresh master key, as the text to put in the environment: 32 random bytes in base64. */
export function newKey(): string {
  return randomBytes(KEY_BYTES).toString('base64');
}

/**
 * The master key from the text of an environment variable. `variable` is the variable's NAME, for
 * the message. Node decodes almost anything as base64, so the shape is checked first: a key with a
 * typo in it must be refused, not quietly become a different key.
 */
export function readKey(text: string | undefined, variable: string): Buffer {
  const trimmed = text?.trim() ?? '';
  if (trimmed === '') throw new KeyError(`The environment variable ${variable} is not set.`);
  // 32 bytes are 43 characters of base64 and one of padding, which some tools leave off.
  if (!/^[A-Za-z0-9+/_-]{43}=?$/.test(trimmed)) {
    throw new KeyError(
      `The environment variable ${variable} does not hold a key: it must be 32 bytes in base64 (44 characters). "rangefinder store new-key" prints one.`,
    );
  }
  const key = Buffer.from(trimmed.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
  if (key.length !== KEY_BYTES) {
    throw new KeyError(
      `The environment variable ${variable} does not hold a key: it must be 32 bytes in base64 (44 characters). "rangefinder store new-key" prints one.`,
    );
  }
  return key;
}

/** `value` sealed for `name`: nonce, tag, then the ciphertext, as one run of bytes. */
export function seal(key: Buffer, name: string, value: string): Buffer {
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(Buffer.from(CONTEXT + name, 'utf8'));
  const ciphertext = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), ciphertext]);
}

/** What was sealed for `name`, or null when these bytes are not that: never a part of a value. */
export function open(key: Buffer, name: string, sealed: Uint8Array): string | null {
  if (sealed.length < NONCE_BYTES + TAG_BYTES) return null;
  try {
    const bytes = Buffer.from(sealed);
    const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, NONCE_BYTES), {
      authTagLength: TAG_BYTES,
    });
    decipher.setAAD(Buffer.from(CONTEXT + name, 'utf8'));
    decipher.setAuthTag(bytes.subarray(NONCE_BYTES, NONCE_BYTES + TAG_BYTES));
    // Nothing is returned until final() has checked the tag.
    const plain = Buffer.concat([decipher.update(bytes.subarray(NONCE_BYTES + TAG_BYTES)), decipher.final()]);
    return plain.toString('utf8');
  } catch {
    return null;
  }
}
