import { apiOf, type Live, scimGroupRoleWord } from '@rangefinder-dev/compose';
import {
  isScimId,
  type ScimActor,
  ScimStoreError,
  StoreError,
  type TokenRecord,
} from '@rangefinder-dev/store';
import { type Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { bearerOf, clientAddress, looksLikeToken, type TokenAuthority } from './api-tokens.js';
import {
  groupFilter,
  groupResource,
  groupStateOf,
  listResponse,
  operationsOf,
  pageOf,
  patchGroup,
  patchUser,
  resourceTypes,
  ScimError,
  schemaDocuments,
  serviceProviderConfig,
  userFilter,
  userResource,
  userStateOf,
} from './scim-protocol.js';
import type { Access } from './tokens-routes.js';

/**
 * `/scim/v2`: SCIM 2.0 for an identity provider (docs/scim.md). It has its own bearer token kind
 * (`rfs_`), checked here and nowhere else: a read token is refused here and a SCIM token is refused
 * on `/api`. Every route has the parameter last in its path. Nothing here deletes a person: DELETE
 * is a deactivation, and `active: false` ends the person's sessions at once through the same path
 * an admin's deactivation takes. Nothing here writes to a tracker or a repository.
 */

/** The only scope of a SCIM token. */
export const SCIM_SCOPE = 'scim:provision';
const JSON_TYPE = 'application/scim+json; charset=utf-8';
const MAX_BODY = 2_000_000;

export interface ScimRouteOptions {
  live: Live;
  access: () => Access;
  authority: TokenAuthority;
  logError: (error: unknown) => void;
}

type ScimEnv = {
  Variables: { token: TokenRecord };
  Bindings: { incoming?: { socket?: { remoteAddress?: string } } };
};

export function scimRoutes(options: ScimRouteOptions): Hono<ScimEnv> {
  const { live, authority } = options;
  const sub = new Hono<ScimEnv>();

  const send = (c: Context<ScimEnv> | Context, status: number, body: unknown): Response =>
    c.body(JSON.stringify(body), status as ContentfulStatusCode, {
      'Content-Type': JSON_TYPE,
      'Cache-Control': 'no-store',
    });

  const base = (url: string): string => {
    const own = live.file.server.publicUrl;
    const origin = own !== undefined ? own.replace(/\/+$/, '') : new URL(url).origin;
    return `${origin}/scim/v2`;
  };

  sub.onError((error, c) => {
    if (error instanceof ScimError) return send(c, error.status, error.body);
    if (error instanceof StoreError) {
      options.logError(error);
      return send(c, 503, new ScimError(503, 'The store could not be used just now.').body);
    }
    options.logError(error);
    return send(c, 500, new ScimError(500, 'Something went wrong. Nothing was changed.').body);
  });

  sub.use(
    '*',
    bodyLimit({
      maxSize: MAX_BODY,
      onError: (c) => send(c, 413, new ScimError(413, 'The request is too large.', 'tooMany').body),
    }),
  );

  // The token, and nothing else, says who is calling. No cookie, no session and no signed-in person is read here.
  sub.use('*', async (c, next) => {
    const access = options.access();
    const store = live.store;
    if (!access.scim || !store) throw new ScimError(403, 'SCIM is not switched on here.');
    const bearer = bearerOf(c.req.header('authorization'));
    if (bearer === null || !looksLikeToken(bearer)) {
      c.header('WWW-Authenticate', 'Bearer');
      throw new ScimError(401, 'A SCIM token is required.');
    }
    const ip = clientAddress(
      c.env?.incoming?.socket?.remoteAddress ?? '',
      c.req.header('x-forwarded-for'),
      apiOf(live.file).trustedProxyHops,
    );
    const verdict = authority.authenticate(store, bearer, { ip, kind: 'scim' });
    if (verdict.rate) {
      c.header('RateLimit-Limit', String(verdict.rate.limit));
      c.header('RateLimit-Remaining', String(verdict.rate.remaining));
      c.header('RateLimit-Reset', String(verdict.rate.resetSeconds));
    }
    if (!verdict.ok) {
      if (verdict.status === 401) c.header('WWW-Authenticate', 'Bearer error="invalid_token"');
      if (verdict.retryAfterSeconds !== undefined) c.header('Retry-After', String(verdict.retryAfterSeconds));
      throw new ScimError(verdict.status, verdict.reason);
    }
    if (!verdict.token.scopes.includes(SCIM_SCOPE)) {
      throw new ScimError(403, 'This token does not have the scope scim:provision.');
    }
    authority.touch(store, verdict.token);
    c.set('token', verdict.token);
    await next();
  });

  const store = () => {
    const kept = live.store;
    if (!kept) throw new ScimError(403, 'SCIM is not switched on here.');
    return kept.scim;
  };
  const actorOf = (token: TokenRecord): ScimActor => ({ tokenId: token.id, label: token.label });
  /** Anything the store refuses is said in the provider's own terms, in fixed words. */
  const guard = <T>(work: () => T): T => {
    try {
      return work();
    } catch (error) {
      if (error instanceof ScimStoreError) {
        switch (error.reason) {
          case 'uniqueness':
            throw new ScimError(409, 'That userName or group name is already in use.', 'uniqueness');
          case 'not-found':
            throw new ScimError(404, 'There is no such resource.');
          case 'immutable':
            throw new ScimError(400, 'userName cannot be changed once a person is made.', 'mutability');
          case 'limit':
            throw new ScimError(403, 'The most people SCIM may keep active here is reached.');
          case 'too-many':
            throw new ScimError(403, 'The most this server keeps is reached.');
          case 'unknown-member':
            throw new ScimError(400, 'A member must be a person made here.', 'invalidValue');
        }
      }
      throw error;
    }
  };

  const bodyOf = async (c: { req: { text(): Promise<string> } }): Promise<unknown> => {
    const text = await c.req.text();
    if (text.trim() === '') throw new ScimError(400, 'The request needs a body.', 'invalidSyntax');
    try {
      return JSON.parse(text);
    } catch {
      throw new ScimError(400, 'The body is not valid JSON.', 'invalidSyntax');
    }
  };
  const roleWord = (name: string): string => scimGroupRoleWord(live.file, name);
  const maxPeople = (): number => options.access().scimMaxPeople;
  const idOf = (id: string): string => {
    if (!isScimId(id)) throw new ScimError(404, 'There is no such resource.');
    return id;
  };

  // --- discovery (RFC 7644 section 4) ---
  sub.get('/ServiceProviderConfig', (c) => send(c, 200, serviceProviderConfig(base(c.req.url))));
  sub.get('/ResourceTypes', (c) => {
    const all = resourceTypes(base(c.req.url));
    return send(c, 200, listResponse(all, all.length, 1));
  });
  sub.get('/ResourceTypes/:id', (c) => {
    const found = resourceTypes(base(c.req.url)).find((one) => one.id === c.req.param('id'));
    if (!found) throw new ScimError(404, 'There is no such resource type.');
    return send(c, 200, found);
  });
  sub.get('/Schemas', (c) => {
    const all = schemaDocuments(base(c.req.url));
    return send(c, 200, listResponse(all, all.length, 1));
  });
  sub.get('/Schemas/:id', (c) => {
    const found = schemaDocuments(base(c.req.url)).find((one) => one.id === c.req.param('id'));
    if (!found) throw new ScimError(404, 'There is no such schema.');
    return send(c, 200, found);
  });

  // --- people ---
  sub.get('/Users', (c) => {
    const userName = userFilter(c.req.query('filter'));
    const page = pageOf({ startIndex: c.req.query('startIndex'), count: c.req.query('count') });
    const found = guard(() =>
      store().listUsers({
        ...(userName !== null ? { userName } : {}),
        startIndex: page.startIndex,
        count: page.count,
      }),
    );
    const where = base(c.req.url);
    return send(
      c,
      200,
      listResponse(
        found.rows.map((user) => userResource(user, where)),
        found.total,
        page.startIndex,
      ),
    );
  });
  sub.get('/Users/:id', (c) => {
    const user = guard(() => store().getUser(idOf(c.req.param('id'))));
    if (!user) throw new ScimError(404, 'There is no such person.');
    return send(c, 200, userResource(user, base(c.req.url)));
  });
  sub.post('/Users', async (c) => {
    const state = userStateOf(await bodyOf(c));
    const made = guard(() => store().createUser(state, actorOf(c.get('token')), maxPeople()));
    const where = base(c.req.url);
    c.header('Location', `${where}/Users/${made.id}`);
    return send(c, 201, userResource(made, where));
  });
  sub.put('/Users/:id', async (c) => {
    const id = idOf(c.req.param('id'));
    const existing = guard(() => store().getUser(id));
    if (!existing) throw new ScimError(404, 'There is no such person.');
    const state = userStateOf(await bodyOf(c), existing);
    const saved = guard(() => store().updateUser(id, state, actorOf(c.get('token')), maxPeople()));
    return send(c, 200, userResource(saved, base(c.req.url)));
  });
  sub.patch('/Users/:id', async (c) => {
    const id = idOf(c.req.param('id'));
    const existing = guard(() => store().getUser(id));
    if (!existing) throw new ScimError(404, 'There is no such person.');
    const state = patchUser(existing, operationsOf(await bodyOf(c)));
    const saved = guard(() => store().updateUser(id, state, actorOf(c.get('token')), maxPeople()));
    return send(c, 200, userResource(saved, base(c.req.url)));
  });
  // Never a delete: a person who is removed at the provider is deactivated here, and their row stays.
  sub.delete('/Users/:id', (c) => {
    const id = idOf(c.req.param('id'));
    const existing = guard(() => store().getUser(id));
    if (!existing) throw new ScimError(404, 'There is no such person.');
    guard(() => store().updateUser(id, { ...existing, active: false }, actorOf(c.get('token')), maxPeople()));
    return c.body(null, 204, { 'Cache-Control': 'no-store' });
  });

  // --- groups ---
  sub.get('/Groups', (c) => {
    const displayName = groupFilter(c.req.query('filter'));
    const page = pageOf({ startIndex: c.req.query('startIndex'), count: c.req.query('count') });
    const found = guard(() =>
      store().listGroups({
        ...(displayName !== null ? { displayName } : {}),
        startIndex: page.startIndex,
        count: page.count,
      }),
    );
    const where = base(c.req.url);
    return send(
      c,
      200,
      listResponse(
        found.rows.map((group) => groupResource(group, where)),
        found.total,
        page.startIndex,
      ),
    );
  });
  sub.get('/Groups/:id', (c) => {
    const group = guard(() => store().getGroup(idOf(c.req.param('id'))));
    if (!group) throw new ScimError(404, 'There is no such group.');
    return send(c, 200, groupResource(group, base(c.req.url)));
  });
  sub.post('/Groups', async (c) => {
    const state = groupStateOf(await bodyOf(c));
    const made = guard(() =>
      store().createGroup(state, actorOf(c.get('token')), roleWord(state.displayName)),
    );
    const where = base(c.req.url);
    c.header('Location', `${where}/Groups/${made.id}`);
    return send(c, 201, groupResource(made, where));
  });
  sub.put('/Groups/:id', async (c) => {
    const id = idOf(c.req.param('id'));
    const existing = guard(() => store().getGroup(id));
    if (!existing) throw new ScimError(404, 'There is no such group.');
    const state = groupStateOf(await bodyOf(c), existing);
    const saved = guard(() =>
      store().updateGroup(id, state, actorOf(c.get('token')), roleWord(state.displayName)),
    );
    return send(c, 200, groupResource(saved, base(c.req.url)));
  });
  sub.patch('/Groups/:id', async (c) => {
    const id = idOf(c.req.param('id'));
    const existing = guard(() => store().getGroup(id));
    if (!existing) throw new ScimError(404, 'There is no such group.');
    const state = patchGroup(existing, operationsOf(await bodyOf(c)));
    const saved = guard(() =>
      store().updateGroup(id, state, actorOf(c.get('token')), roleWord(state.displayName)),
    );
    return send(c, 200, groupResource(saved, base(c.req.url)));
  });
  // A group is only a list of who is in it at the provider: removing it takes the list, never a person.
  sub.delete('/Groups/:id', (c) => {
    const id = idOf(c.req.param('id'));
    const existing = guard(() => store().getGroup(id));
    if (!existing) throw new ScimError(404, 'There is no such group.');
    guard(() => store().deleteGroup(id, actorOf(c.get('token')), 'none'));
    return c.body(null, 204, { 'Cache-Control': 'no-store' });
  });

  // Anything else under /scim/v2 is not there: said in the SCIM error shape.
  sub.all('*', () => {
    throw new ScimError(404, 'There is nothing at this address.');
  });

  return sub;
}
