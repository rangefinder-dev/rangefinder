import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';

/*
 * Signed notes: how Rangefinder tells its own writing from an edit.
 *
 * A note is a comment on a ticket that Rangefinder's account wrote. Anyone who may edit that comment in
 * the tracker can change its words and it still says Rangefinder's account wrote it. So a note may
 * carry one more line, a signature: an HMAC-SHA256, made with a key the tracker never holds, over the
 * ticket's key, the note's kind and the note's words. A person who edits the comment cannot make a
 * signature for the new words; a copy on another ticket fails because the ticket key was signed.
 *
 * The state a note is in is advice. Nothing here ever hides a note or stops anything: the pages show
 * what a note says and say beside it how far it can be trusted. See docs/design/signed-notes.md.
 */

/** What the signature line starts with. Plain words, so it is harmless to anyone who reads the ticket. */
export const NOTE_SIGNATURE_PREFIX = 'rangefinder-sig: ';

/** What was found of a note's signature. */
export const NOTE_VERIFICATIONS = ['signed', 'edited', 'before-signing', 'key-unheld'] as const;
export type NoteVerification = (typeof NOTE_VERIFICATIONS)[number];

/** What each state says, in words for a page. */
export const NOTE_VERIFICATION_WORDS: Readonly<Record<NoteVerification, string>> = {
  signed: 'Written by Rangefinder',
  edited: 'Edited since Rangefinder wrote it',
  'before-signing': 'Written before signing was on',
  'key-unheld': 'Signed with a key that is no longer held',
};

const KEY_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** A key is any secret of at least this many characters, such as `openssl rand -base64 32` makes. */
export const MIN_SIGNING_KEY_CHARS = 32;
const MAX_SIGNING_KEY_CHARS = 512;
const LINE = /^rangefinder-sig: v1 ([A-Za-z0-9][A-Za-z0-9._-]{0,31}) ([A-Za-z0-9_-]{43})$/;

const KeyIdSchema = z.string().regex(KEY_ID, 'must be a short name such as k1 (letters, digits, . _ -)');
const EnvNameSchema = z
  .string()
  .regex(ENV_NAME, 'must be the name of an environment variable, not the secret itself');

/**
 * Where a tracker's signing keys are, as the config file spells it. The file names them; it never
 * holds one. `enabled` is the switch an admin may change from the app (tier 2): it is off unless
 * somebody turns it on.
 */
export const NoteSigningConfigSchema = z
  .strictObject({
    enabled: z.boolean().default(false),
    /** The id written into each signature this key makes, so a note says which key signed it. */
    keyId: KeyIdSchema.default('k1'),
    /** The NAME of the secret that holds the signing key (a variable; on a shared server, the tenant's vault). */
    keyEnv: EnvNameSchema,
    /** Keys that no longer sign but still check the notes they signed. Leave one out and its notes read as unheld. */
    previous: z
      .array(z.strictObject({ id: KeyIdSchema, keyEnv: EnvNameSchema }))
      .max(8)
      .default([]),
  })
  .superRefine((value, context) => {
    const ids = [value.keyId, ...value.previous.map((one) => one.id)];
    if (new Set(ids).size !== ids.length) {
      context.addIssue({ code: 'custom', message: 'every key id must be different', path: ['previous'] });
    }
  });
export type NoteSigningConfig = z.infer<typeof NoteSigningConfigSchema>;

/** A key and the id its signatures carry. The secret is never part of a message or a log line. */
export interface HeldKey {
  id: string;
  secret: string;
}

export class NoteKeyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NoteKeyError';
  }
}

function checkKey(key: HeldKey): Buffer {
  if (!KEY_ID.test(key.id)) throw new NoteKeyError('A signing key id is a short name such as k1.');
  if (
    typeof key.secret !== 'string' ||
    key.secret.length < MIN_SIGNING_KEY_CHARS ||
    key.secret.length > MAX_SIGNING_KEY_CHARS
  ) {
    throw new NoteKeyError(
      `The signing key ${key.id} must be a secret of at least ${MIN_SIGNING_KEY_CHARS} characters.`,
    );
  }
  return Buffer.from(key.secret, 'utf8');
}

/**
 * The words of a note as they are signed: the lines tidied so that how a tracker lays text out
 * (spacing, runs of blank lines, a trailing blank) cannot change what was signed, and nothing else.
 * Changing a word changes it.
 */
export function canonicalLines(lines: readonly string[]): string {
  const out: string[] = [];
  for (const line of lines) {
    const tidy = line.replace(/\s+/g, ' ').trim();
    if (tidy === '' && (out.length === 0 || out.at(-1) === '')) continue;
    out.push(tidy);
  }
  while (out.at(-1) === '') out.pop();
  return out.join('\n');
}

const dataOf = (ticket: string, marker: string, lines: readonly string[]): string =>
  `rangefinder-note/1\n${ticket}\n${marker}\n${canonicalLines(lines)}`;

/**
 * If the last line is a signature line (or anything that starts like one), takes it off `lines` and
 * returns it. A line that starts like one and is not one is still taken off: the words are read
 * without it, and the note is then read as edited.
 */
export function takeSignatureLine(lines: string[]): string | null {
  while (lines.length > 0 && (lines.at(-1) ?? '').trim() === '') lines.pop();
  const last = (lines.at(-1) ?? '').trim();
  if (!last.startsWith(NOTE_SIGNATURE_PREFIX.trim())) return null;
  lines.pop();
  return last;
}

/** Signs a note's words and checks what was signed. Holds the keys; nothing here reaches a tracker. */
export class NoteSigner {
  readonly #current: { id: string; key: Buffer };
  readonly #held = new Map<string, Buffer>();

  constructor(current: HeldKey, previous: readonly HeldKey[] = []) {
    this.#current = { id: current.id, key: checkKey(current) };
    this.#held.set(current.id, this.#current.key);
    for (const key of previous) {
      if (this.#held.has(key.id)) throw new NoteKeyError(`The signing key id ${key.id} is used twice.`);
      this.#held.set(key.id, checkKey(key));
    }
  }

  /** The id of the key new notes are signed with. */
  get keyId(): string {
    return this.#current.id;
  }

  /** The ids of every key held, the signing one first. */
  get heldIds(): string[] {
    return [...this.#held.keys()];
  }

  #mac(key: Buffer, ticket: string, marker: string, lines: readonly string[]): Buffer {
    return createHmac('sha256', key)
      .update(dataOf(ticket, marker, lines))
      .digest();
  }

  /** The line to put above the marker line, for a note of this kind on this ticket with these words. */
  signatureLine(ticket: string, marker: string, words: readonly string[]): string {
    const mac = this.#mac(this.#current.key, ticket, marker, words).toString('base64url');
    return `${NOTE_SIGNATURE_PREFIX}v1 ${this.#current.id} ${mac}`;
  }

  /**
   * What is found of a stored note. `stored` is the note's lines as the tracker holds them, the
   * marker line last (the marker line is taken off here when it is the last).
   */
  verify(ticket: string, marker: string, stored: readonly string[]): NoteVerification {
    const lines = [...stored];
    while (lines.length > 0 && (lines.at(-1) ?? '').trim() === '') lines.pop();
    if ((lines.at(-1) ?? '').trim() === `rangefinder:${marker}`) lines.pop();
    const line = takeSignatureLine(lines);
    if (line === null) return 'before-signing';
    const parts = LINE.exec(line);
    if (!parts) return 'edited';
    const key = this.#held.get(parts[1] ?? '');
    if (!key) return 'key-unheld';
    const wanted = this.#mac(key, ticket, marker, lines);
    const given = Buffer.from(parts[2] ?? '', 'base64url');
    return given.length === wanted.length && timingSafeEqual(given, wanted) ? 'signed' : 'edited';
  }
}

/** One note of Rangefinder's own on a ticket, and what was found of its signature. */
export interface NoteVerificationEntry {
  marker: string;
  state: NoteVerification;
  /** When the tracker says it was last written, as an ISO time, or null when it does not say. */
  at: string | null;
}

/**
 * Every note of Rangefinder's own on one ticket and its state, for a page to show beside the
 * notes. A failed check is advice: the notes are read and used as they always were.
 */
export interface NoteVerificationReport {
  /** The ticket the notes are on. */
  on: string;
  notes: NoteVerificationEntry[];
  /**
   * Comments on the ticket that a person wrote with their own connection (a gate comment). They are
   * the person's own, are never signed, and are counted here and nowhere else.
   */
  personal: number;
}
