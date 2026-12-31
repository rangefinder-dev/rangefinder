import {
  apiOf,
  effectiveConfig,
  openConfiguredStore,
  type RangefinderConfig,
} from '@rangefinder-dev/compose';
import { API_SCOPES, mintToken, TokensRequestError, type TokenView, viewOf } from '@rangefinder-dev/server';
import type { Store } from '@rangefinder-dev/store';
import { InputError, type Lines } from './plan-commands.js';

/**
 * `rangefinder tokens create|list|revoke`: access tokens for the public read API (docs/api.md), kept in
 * the store the config names. `create` prints the token once and keeps only its hash; nothing here
 * can print a token again, and nothing here moves a ticket or writes to a tracker. It makes read
 * tokens only.
 */

const NO_STORE = 'No store is set up in this config, and tokens are kept in the store.';
const COMMAND_LINE = { name: 'Command line', email: 'command-line@rangefinder.invalid' };
const pad = (text: string, width: number): string => text.padEnd(width);

export interface TokensOptions {
  sub: string | undefined;
  rest: string[];
  json: boolean;
  label?: string | undefined;
  scopes?: string[] | undefined;
  days?: string | undefined;
  rate?: string | undefined;
  cidrs?: string[] | undefined;
  env?: Record<string, string | undefined>;
  now?: () => Date;
}

const when = (iso: string | null): string => (iso === null ? '-' : iso.slice(0, 16).replace('T', ' '));

function row(view: TokenView): string {
  return [
    pad(view.id, 14),
    pad(view.state, 9),
    pad(view.kind, 6),
    pad(view.label.slice(0, 28), 30),
    pad(view.scopes.join(','), 34),
    pad(when(view.expiresAt), 18),
    when(view.lastUsedAt),
  ].join('');
}

export async function tokensCommand(config: RangefinderConfig, options: TokensOptions): Promise<Lines> {
  const { sub, rest } = options;
  if (sub !== 'create' && sub !== 'list' && sub !== 'revoke') {
    throw new InputError(
      sub ? `Unknown tokens command: ${sub}` : 'tokens needs a sub-command: create, list or revoke <id>.',
    );
  }
  if (sub !== 'revoke' && rest.length > 0) throw new InputError(`tokens ${sub} takes no arguments.`);
  if (sub === 'revoke' && rest.length !== 1)
    throw new InputError('tokens revoke needs exactly one token id.');
  const env = options.env ?? process.env;
  const now = options.now?.() ?? new Date();

  if (sub === 'list') {
    const store = config.store ? openConfiguredStore(config, env, { mode: 'read' }) : null;
    if (!config.store) return { out: [NO_STORE], err: [] };
    if (!store)
      return { out: ['The store has not been made yet: it is made when the server first starts.'], err: [] };
    try {
      const views = store.tokens.list().map((token) => viewOf(token, now.getTime()));
      if (options.json) return { out: [JSON.stringify(views, null, 2)], err: [] };
      if (views.length === 0) return { out: ['No tokens.'], err: [] };
      return {
        out: [
          `${pad('ID', 14)}${pad('STATE', 9)}${pad('KIND', 6)}${pad('LABEL', 30)}${pad('SCOPES', 34)}${pad('EXPIRES', 18)}LAST USED`,
          ...views.map(row),
        ],
        err: [],
      };
    } finally {
      store.close();
    }
  }

  if (!config.store) return { out: [NO_STORE], err: [] };
  const store: Store | null = openConfiguredStore(config, env);
  if (!store) return { out: [NO_STORE], err: [] };
  try {
    if (sub === 'revoke') {
      const id = rest[0] ?? '';
      const done = /^[A-Za-z0-9]{6,24}$/.test(id) && store.tokens.revoke(id, COMMAND_LINE, now.toISOString());
      return {
        out: [
          done
            ? `Revoked ${id}. It stops working at once; the history keeps the record.`
            : `No active token has the id ${id.slice(0, 40)}.`,
        ],
        err: [],
      };
    }
    // create
    if (!apiOf(config).tokens) {
      throw new InputError('Access tokens are off. Set api.tokens: true in the config file (docs/api.md).');
    }
    if (!options.label) throw new InputError('tokens create needs --label <words>.');
    if (!options.scopes || options.scopes.length === 0) {
      throw new InputError(`tokens create needs at least one --scope. Scopes: ${API_SCOPES.join(', ')}.`);
    }
    if (options.days === undefined || !/^[0-9]{1,4}$/.test(options.days)) {
      throw new InputError('tokens create needs --days <1 to 365>: a token must expire.');
    }
    if (options.rate !== undefined && !/^[0-9]{1,5}$/.test(options.rate)) {
      throw new InputError('--rate is a whole number of requests a minute.');
    }
    // What the app would use: the file with the settings an admin changed from the app on top of it.
    const effective = effectiveConfig(config, store.settings.all()).config;
    const api = apiOf(effective);
    try {
      const made = mintToken(
        store,
        {
          kind: 'api',
          label: options.label,
          scopes: options.scopes,
          expiresInDays: Number(options.days),
          ...(options.rate !== undefined ? { ratePerMinute: Number(options.rate) } : {}),
          ...(options.cidrs ? { cidrs: options.cidrs } : {}),
        },
        COMMAND_LINE,
        {
          maxDays: api.tokenMaxDays,
          defaultRatePerMinute: api.defaultRatePerMinute,
          maxActive: api.maxActiveTokens,
        },
        now,
      );
      const view = viewOf(made.record, now.getTime());
      if (options.json) return { out: [JSON.stringify({ token: made.token, ...view }, null, 2)], err: [] };
      return {
        out: [
          made.token,
          '',
          `Token ${view.id} (${view.label}), scopes ${view.scopes.join(', ')}, expires ${view.expiresAt.slice(0, 10)}, ${view.ratePerMinute} requests a minute.`,
          'That is the only time it is shown: Rangefinder keeps a hash and cannot print it again. Put it where the script that needs it reads secrets from.',
        ],
        err: [],
      };
    } catch (error) {
      if (error instanceof TokensRequestError) throw new InputError(error.reason);
      throw error;
    }
  } finally {
    store.close();
  }
}
