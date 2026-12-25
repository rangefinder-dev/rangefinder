import { createHash } from 'node:crypto';
import type { RangefinderConfig } from '@rangefinder-dev/compose';
import type { User } from '@rangefinder-dev/core';
import {
  NOTIFIER_CARD_LIMITS,
  type Notifier,
  type NotifierMessage,
  PortUnavailableError,
} from '@rangefinder-dev/ports';
import { z } from 'zod';
import type { BoardResponse } from './board.js';
import { boardMessage } from './schedule.js';

/**
 * Posting the walk-the-board summary to the team's chat from the app, as `rangefinder board --send`
 * does at the terminal. It goes through the one notifier the config file names, and nowhere else:
 * the page cannot say where to post. The person sees the exact words first, the post says who sent
 * it, and a post is made only if the words are still the ones shown (a digest of them is sent back).
 */

/** What the page is shown before anything is posted. */
export interface BoardSendPreview {
  /** False when the file configures no notifier: the page then offers nothing. */
  available: boolean;
  /** The kind of notifier, such as "webhook"; never an address. */
  via: string | null;
  /** The words that will be posted, exactly. */
  text: string | null;
  /** Names the words, so a post is made only if they are unchanged. */
  digest: string | null;
}

export const BoardSendRequestSchema = z.strictObject({ digest: z.string().regex(/^[0-9a-f]{64}$/) });

export interface BoardSendResult {
  sent: true;
}

export interface BoardSendOptions {
  logError?: (error: unknown) => void;
  now?: () => number;
}

/** A second post this soon after one is refused: a button pressed twice must not post twice. */
export const BOARD_SEND_PAUSE_MS = 60_000;

const oneLine = (text: string, max: number): string => {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length <= max ? line : `${line.slice(0, max - 1)}…`;
};

/** The summary as the scheduled message has it, with the name of the person who sent it added. */
export function sentBy(message: NotifierMessage, user: User): NotifierMessage {
  const who = oneLine(user.name, 60);
  const line = `Sent from Rangefinder by ${who}`;
  return {
    text: `${message.text}\n${line}`,
    ...(message.markdown === undefined ? {} : { markdown: `${message.markdown}\n_${line}_` }),
    ...(message.card === undefined
      ? {}
      : {
          card: {
            ...message.card,
            title: oneLine(`${message.card.title} (sent by ${who})`, NOTIFIER_CARD_LIMITS.title),
          },
        }),
  };
}

const digestOf = (message: NotifierMessage): string =>
  createHash('sha256').update(JSON.stringify(message)).digest('hex');

export class BoardSend {
  private lastSentAt: number | null = null;
  private readonly now: () => number;
  private readonly logError: (error: unknown) => void;

  constructor(options: BoardSendOptions = {}) {
    this.now = options.now ?? Date.now;
    this.logError = options.logError ?? (() => undefined);
  }

  unavailable(): BoardSendPreview {
    return { available: false, via: null, text: null, digest: null };
  }

  preview(
    board: BoardResponse,
    config: Pick<RangefinderConfig, 'server' | 'notifier'>,
    user: User,
  ): BoardSendPreview {
    const message = sentBy(boardMessage(board, config), user);
    return {
      available: true,
      via: config.notifier?.kind ?? null,
      text: message.text,
      digest: digestOf(message),
    };
  }

  async send(
    notifier: Notifier,
    board: BoardResponse,
    config: Pick<RangefinderConfig, 'server'>,
    user: User,
    digest: string,
  ): Promise<{ status: 200; body: BoardSendResult } | { status: 409 | 429 | 502; body: { error: string } }> {
    const message = sentBy(boardMessage(board, config), user);
    // The board moves on between the preview and the press: what was shown is what is posted, or nothing is.
    if (digestOf(message) !== digest) return { status: 409, body: { error: 'board_changed' } };
    const at = this.now();
    if (this.lastSentAt !== null && at - this.lastSentAt < BOARD_SEND_PAUSE_MS) {
      return { status: 429, body: { error: 'sent_just_now' } };
    }
    try {
      await notifier.send(message);
    } catch (error) {
      if (!(error instanceof PortUnavailableError)) throw error;
      // The name only: an error's message can carry the address it was sent to.
      this.logError(new Error(`The board summary could not be posted (${error.name}).`));
      return { status: 502, body: { error: 'notifier_unavailable' } };
    }
    this.lastSentAt = at;
    return { status: 200, body: { sent: true } };
  }
}
