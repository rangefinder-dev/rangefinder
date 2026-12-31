import type { ScimGroupRecord, ScimGroupState, ScimUserRecord, ScimUserState } from '@rangefinder-dev/store';

/**
 * SCIM 2.0 (RFC 7643 and 7644) as an identity provider speaks it: what a request means, and the
 * resources and errors that answer it. This file is only text in and out: it holds no store and no
 * secret, and it never repeats what a caller sent in an error (an error is a status, a SCIM type
 * and a fixed sentence). The quirks of Entra and Okta that it tolerates are listed in docs/scim.md.
 * Written from the RFCs and from memory of how those two providers behave; nothing here was run
 * against either.
 */

export const SCHEMA_USER = 'urn:ietf:params:scim:schemas:core:2.0:User';
export const SCHEMA_GROUP = 'urn:ietf:params:scim:schemas:core:2.0:Group';
export const SCHEMA_ERROR = 'urn:ietf:params:scim:api:messages:2.0:Error';
export const SCHEMA_LIST = 'urn:ietf:params:scim:api:messages:2.0:ListResponse';
export const SCHEMA_PATCH = 'urn:ietf:params:scim:api:messages:2.0:PatchOp';
export const SCHEMA_SPC = 'urn:ietf:params:scim:schemas:core:2.0:ServiceProviderConfig';
export const SCHEMA_RESOURCE_TYPE = 'urn:ietf:params:scim:schemas:core:2.0:ResourceType';
export const SCHEMA_SCHEMA = 'urn:ietf:params:scim:schemas:core:2.0:Schema';

export const MAX_PATCH_OPERATIONS = 1000;
export const MAX_FILTER_CHARS = 400;
export const DEFAULT_COUNT = 100;
export const MAX_COUNT = 200;

export type ScimStatus = 400 | 401 | 403 | 404 | 405 | 409 | 413 | 429 | 500 | 503;
export type ScimType =
  | 'invalidFilter'
  | 'tooMany'
  | 'uniqueness'
  | 'mutability'
  | 'invalidSyntax'
  | 'invalidPath'
  | 'noTarget'
  | 'invalidValue'
  | 'invalidVers'
  | 'sensitive';

/** A refused request: the RFC 7644 error answer, in fixed words. */
export class ScimError extends Error {
  constructor(
    readonly status: ScimStatus,
    readonly detail: string,
    readonly scimType?: ScimType,
  ) {
    super(detail);
    this.name = 'ScimError';
  }
  get body(): { schemas: string[]; status: string; scimType?: ScimType; detail: string } {
    return {
      schemas: [SCHEMA_ERROR],
      status: String(this.status),
      ...(this.scimType ? { scimType: this.scimType } : {}),
      detail: this.detail,
    };
  }
}

// ---------------------------------------------------------------------------------------------
// Values

const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
const EMAIL = /^[^\s@,;<>()[\]\\"]{1,64}@[A-Za-z0-9.-]{1,190}\.[A-Za-z]{2,63}$/;
const MAX_TEXT = 200;
const asciiLower = (value: string): string => value.replace(/[A-Z]/g, (letter) => letter.toLowerCase());

/** A short plain text, or null for none. Anything else is refused. */
function plainText(value: unknown, what: string): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string' || value.length > MAX_TEXT || CONTROL.test(value)) {
    throw new ScimError(400, `${what} must be a short plain text.`, 'invalidValue');
  }
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

/**
 * A yes or no. Entra sends `"True"` and `"False"` as strings; some providers send them in any
 * casing. Anything else is refused: a value that is not clearly a yes must never switch a person off or on.
 */
export function boolOf(value: unknown): boolean {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const word = value.trim().toLowerCase();
    if (word === 'true') return true;
    if (word === 'false') return false;
  }
  throw new ScimError(400, 'active must be true or false.', 'invalidValue');
}

/** The address a person is known by. Lower case, and an address: it is the identity. */
export function userNameOf(value: unknown): string {
  if (typeof value !== 'string') {
    throw new ScimError(
      400,
      'userName is required and must be the email address of the person.',
      'invalidValue',
    );
  }
  const name = asciiLower(value.trim());
  if (name.length > 254 || !EMAIL.test(name)) {
    throw new ScimError(400, 'userName must be the email address of the person.', 'invalidValue');
  }
  return name;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

// ---------------------------------------------------------------------------------------------
// Paths and filters

const URN_PREFIXES = [
  `${SCHEMA_USER}:`,
  `${SCHEMA_GROUP}:`,
  'urn:ietf:params:scim:schemas:core:2.0:',
] as const;

/** A path as the attribute it names, lower case, without a core schema prefix; and the filter in brackets, if any. */
export interface ParsedPath {
  /** `members`, `name.givenname`, `emails`. */
  attribute: string;
  /** The text inside `[...]`, or null. */
  filter: string | null;
  /** The part after `].`, lower case, or null. */
  sub: string | null;
}

export function parsePath(path: string): ParsedPath {
  let text = path.trim();
  for (const prefix of URN_PREFIXES) {
    if (text.toLowerCase().startsWith(prefix.toLowerCase())) {
      text = text.slice(prefix.length);
      break;
    }
  }
  const match = /^([A-Za-z0-9_$:.-]{1,200})(?:\[(.{1,300})\])?(?:\.([A-Za-z0-9_$-]{1,60}))?$/.exec(text);
  if (!match) throw new ScimError(400, 'The path is not one this server can read.', 'invalidPath');
  return {
    attribute: (match[1] ?? '').toLowerCase(),
    filter: match[2] ?? null,
    sub: match[3] ? match[3].toLowerCase() : null,
  };
}

const FILTER = /^\s*([A-Za-z][A-Za-z0-9_.:-]{0,100})\s+eq\s+"((?:[^"\\]|\\.)*)"\s*$/i;
const unquote = (text: string): string => text.replace(/\\(["\\])/g, '$1');

/** `attr eq "value"` and nothing more, with the attribute and `eq` in any casing. Anything else is refused. */
export function parseEq(filter: string): { attribute: string; value: string } {
  if (filter.length > MAX_FILTER_CHARS) throw new ScimError(400, 'The filter is too long.', 'invalidFilter');
  const match = FILTER.exec(filter);
  if (!match) {
    throw new ScimError(400, 'Only filters of the form attribute eq "value" are supported.', 'invalidFilter');
  }
  let attribute = (match[1] ?? '').toLowerCase();
  for (const prefix of URN_PREFIXES) {
    if (attribute.startsWith(prefix.toLowerCase())) attribute = attribute.slice(prefix.length);
  }
  return { attribute, value: unquote(match[2] ?? '') };
}

/** The `userName eq "x"` of a list request, or null when there is no filter. */
export function userFilter(filter: string | undefined): string | null {
  if (filter === undefined || filter.trim() === '') return null;
  const { attribute, value } = parseEq(filter);
  if (attribute !== 'username') {
    throw new ScimError(400, 'Users can be filtered by userName only.', 'invalidFilter');
  }
  return asciiLower(value);
}

/** The `displayName eq "x"` of a list request, or null when there is no filter. */
export function groupFilter(filter: string | undefined): string | null {
  if (filter === undefined || filter.trim() === '') return null;
  const { attribute, value } = parseEq(filter);
  if (attribute !== 'displayname') {
    throw new ScimError(400, 'Groups can be filtered by displayName only.', 'invalidFilter');
  }
  return value;
}

/** `startIndex` is 1-based and at least 1; `count` is at most MAX_COUNT, and below 0 means 0. */
export function pageOf(query: { startIndex?: string | undefined; count?: string | undefined }): {
  startIndex: number;
  count: number;
} {
  const number = (text: string | undefined, fallback: number): number => {
    if (text === undefined || text === '') return fallback;
    if (!/^-?[0-9]{1,9}$/.test(text))
      throw new ScimError(400, 'startIndex and count are whole numbers.', 'invalidValue');
    return Number(text);
  };
  return {
    startIndex: Math.max(1, number(query.startIndex, 1)),
    count: Math.min(MAX_COUNT, Math.max(0, number(query.count, DEFAULT_COUNT))),
  };
}

// ---------------------------------------------------------------------------------------------
// Users

/** What a body that makes or replaces a person says, with nothing trusted. A password is never read. */
export function userStateOf(body: unknown, existing?: ScimUserRecord): ScimUserState {
  if (!isObject(body)) throw new ScimError(400, 'The body must be a SCIM User.', 'invalidSyntax');
  const name = isObject(body.name) ? body.name : {};
  const userName = userNameOf(body.userName);
  if (existing && existing.userName !== userName) {
    throw new ScimError(400, 'userName cannot be changed once a person is made.', 'mutability');
  }
  return {
    userName,
    externalId: plainText(body.externalId, 'externalId'),
    displayName: plainText(body.displayName, 'displayName'),
    givenName: plainText(name.givenName, 'name.givenName'),
    familyName: plainText(name.familyName, 'name.familyName'),
    // Left out on a replace, active stays as it is; on a make it is true (the providers' meaning).
    active: body.active === undefined ? (existing?.active ?? true) : boolOf(body.active),
  };
}

const stateOfUser = (user: ScimUserRecord): ScimUserState => ({
  userName: user.userName,
  externalId: user.externalId,
  displayName: user.displayName,
  givenName: user.givenName,
  familyName: user.familyName,
  active: user.active,
});

export interface PatchOperation {
  op: 'add' | 'replace' | 'remove';
  path: string | null;
  value: unknown;
}

/** The operations of a PatchOp body. `op` is read in any casing ("Add", "Replace", "Remove" from Entra). */
export function operationsOf(body: unknown): PatchOperation[] {
  if (!isObject(body) || !Array.isArray(body.Operations ?? body.operations)) {
    throw new ScimError(400, 'A PATCH needs an Operations list.', 'invalidSyntax');
  }
  const list = (body.Operations ?? body.operations) as unknown[];
  if (list.length === 0 || list.length > MAX_PATCH_OPERATIONS) {
    throw new ScimError(400, `A PATCH needs from 1 to ${MAX_PATCH_OPERATIONS} operations.`, 'invalidSyntax');
  }
  return list.map((raw): PatchOperation => {
    if (!isObject(raw) || typeof raw.op !== 'string') {
      throw new ScimError(400, 'Every operation needs an op.', 'invalidSyntax');
    }
    const op = raw.op.trim().toLowerCase();
    if (op !== 'add' && op !== 'replace' && op !== 'remove') {
      throw new ScimError(400, 'op must be add, replace or remove.', 'invalidSyntax');
    }
    const path = raw.path === undefined || raw.path === null || raw.path === '' ? null : raw.path;
    if (path !== null && typeof path !== 'string') {
      throw new ScimError(400, 'path must be text.', 'invalidPath');
    }
    return { op, path, value: raw.value };
  });
}

/** One attribute of a person, set from a patch. Unknown or read-only attributes are skipped, as providers send many. */
function setUserAttribute(
  state: ScimUserState,
  attribute: string,
  sub: string | null,
  value: unknown,
  removing: boolean,
): void {
  switch (attribute) {
    case 'active':
      // Removing "active" says nothing about whether the person is in; it is left as it is.
      if (!removing) state.active = boolOf(value);
      return;
    case 'username': {
      if (removing) throw new ScimError(400, 'userName cannot be removed.', 'mutability');
      if (userNameOf(value) !== state.userName) {
        throw new ScimError(400, 'userName cannot be changed once a person is made.', 'mutability');
      }
      return;
    }
    case 'externalid':
      state.externalId = removing ? null : plainText(value, 'externalId');
      return;
    case 'displayname':
      state.displayName = removing ? null : plainText(value, 'displayName');
      return;
    case 'name': {
      if (sub === 'givenname') state.givenName = removing ? null : plainText(value, 'name.givenName');
      else if (sub === 'familyname') state.familyName = removing ? null : plainText(value, 'name.familyName');
      else if (sub === null) {
        if (removing) {
          state.givenName = null;
          state.familyName = null;
        } else if (isObject(value)) {
          if ('givenName' in value) state.givenName = plainText(value.givenName, 'name.givenName');
          if ('familyName' in value) state.familyName = plainText(value.familyName, 'name.familyName');
        }
      }
      return;
    }
    default:
      // password (never read), groups (read only), emails, phone numbers, the enterprise extension...
      return;
  }
}

/** A person after a PATCH: the operations applied to what is there, with nothing else changed. */
export function patchUser(existing: ScimUserRecord, operations: readonly PatchOperation[]): ScimUserState {
  const state = stateOfUser(existing);
  for (const operation of operations) {
    const removing = operation.op === 'remove';
    if (operation.path === null) {
      // Without a path the value is an object of attributes (Okta; Entra sometimes), a key may be dotted.
      if (removing) throw new ScimError(400, 'remove needs a path.', 'noTarget');
      if (!isObject(operation.value)) {
        throw new ScimError(400, 'Without a path the value must be an object.', 'invalidValue');
      }
      for (const [key, value] of Object.entries(operation.value)) {
        const parsed = parsePath(key);
        const dotted = parsed.attribute.split('.');
        const attribute = dotted[0] ?? parsed.attribute;
        const sub = parsed.sub ?? dotted[1] ?? null;
        setUserAttribute(state, attribute, sub, value, false);
      }
      continue;
    }
    const parsed = parsePath(operation.path);
    const dotted = parsed.attribute.split('.');
    const attribute = dotted[0] ?? parsed.attribute;
    const sub = parsed.sub ?? dotted[1] ?? null;
    setUserAttribute(state, attribute, sub, operation.value, removing);
  }
  return state;
}

// ---------------------------------------------------------------------------------------------
// Groups

/** The people a value names as members: `[{ "value": "<id>" }]`, or the same object alone. */
function memberIdsOf(value: unknown): string[] {
  const list = Array.isArray(value) ? value : value === undefined || value === null ? [] : [value];
  return list.map((one) => {
    const id = isObject(one) ? one.value : undefined;
    if (typeof id !== 'string' || !/^[0-9a-f]{24}$/.test(id)) {
      throw new ScimError(400, 'A member must be given by the id of a person made here.', 'invalidValue');
    }
    return id;
  });
}

export function groupStateOf(body: unknown, existing?: ScimGroupRecord): ScimGroupState {
  if (!isObject(body)) throw new ScimError(400, 'The body must be a SCIM Group.', 'invalidSyntax');
  const displayName = plainText(body.displayName, 'displayName');
  if (displayName === null) throw new ScimError(400, 'displayName is required.', 'invalidValue');
  return {
    displayName,
    externalId: plainText(body.externalId, 'externalId'),
    memberIds:
      body.members === undefined && existing
        ? existing.members.map((member) => member.id)
        : memberIdsOf(body.members),
  };
}

const stateOfGroup = (group: ScimGroupRecord): ScimGroupState => ({
  displayName: group.displayName,
  externalId: group.externalId,
  memberIds: group.members.map((member) => member.id),
});

function setGroupAttribute(
  state: ScimGroupState,
  attribute: string,
  filter: string | null,
  op: PatchOperation['op'],
  value: unknown,
): void {
  switch (attribute) {
    case 'displayname': {
      if (op === 'remove') throw new ScimError(400, 'displayName cannot be removed.', 'mutability');
      const name = plainText(value, 'displayName');
      if (name === null) throw new ScimError(400, 'displayName is required.', 'invalidValue');
      state.displayName = name;
      return;
    }
    case 'externalid':
      state.externalId = op === 'remove' ? null : plainText(value, 'externalId');
      return;
    case 'members': {
      const members = new Set(state.memberIds);
      if (op === 'remove') {
        if (filter !== null) {
          const { attribute: on, value: id } = parseEq(filter);
          if (on !== 'value')
            throw new ScimError(400, 'A member filter is value eq "<id>".', 'invalidFilter');
          members.delete(id);
        } else if (value === undefined || value === null) {
          members.clear();
        } else {
          for (const id of memberIdsOf(value)) members.delete(id);
        }
      } else if (op === 'add') {
        for (const id of memberIdsOf(value)) members.add(id);
      } else {
        // replace: exactly these people.
        members.clear();
        for (const id of memberIdsOf(value)) members.add(id);
      }
      state.memberIds = [...members];
      return;
    }
    default:
      return;
  }
}

/** A group after a PATCH. `remove` with `members[value eq "id"]`, as Entra and Okta send it, takes one person out. */
export function patchGroup(existing: ScimGroupRecord, operations: readonly PatchOperation[]): ScimGroupState {
  const state = stateOfGroup(existing);
  for (const operation of operations) {
    if (operation.path === null) {
      if (operation.op === 'remove') throw new ScimError(400, 'remove needs a path.', 'noTarget');
      if (!isObject(operation.value)) {
        throw new ScimError(400, 'Without a path the value must be an object.', 'invalidValue');
      }
      for (const [key, value] of Object.entries(operation.value)) {
        setGroupAttribute(state, parsePath(key).attribute, null, operation.op, value);
      }
      continue;
    }
    const parsed = parsePath(operation.path);
    setGroupAttribute(state, parsed.attribute, parsed.filter, operation.op, operation.value);
  }
  return state;
}

// ---------------------------------------------------------------------------------------------
// Resources

export function userResource(user: ScimUserRecord, base: string): Record<string, unknown> {
  const name =
    user.givenName !== null || user.familyName !== null
      ? {
          name: {
            ...(user.givenName !== null ? { givenName: user.givenName } : {}),
            ...(user.familyName !== null ? { familyName: user.familyName } : {}),
          },
        }
      : {};
  return {
    schemas: [SCHEMA_USER],
    id: user.id,
    ...(user.externalId !== null ? { externalId: user.externalId } : {}),
    userName: user.userName,
    ...name,
    ...(user.displayName !== null ? { displayName: user.displayName } : {}),
    emails: [{ value: user.userName, type: 'work', primary: true }],
    active: user.active,
    groups: user.groups.map((group) => ({
      value: group.id,
      display: group.displayName,
      $ref: `${base}/Groups/${group.id}`,
    })),
    meta: {
      resourceType: 'User',
      created: user.createdAt,
      lastModified: user.updatedAt,
      location: `${base}/Users/${user.id}`,
    },
  };
}

export function groupResource(group: ScimGroupRecord, base: string): Record<string, unknown> {
  return {
    schemas: [SCHEMA_GROUP],
    id: group.id,
    ...(group.externalId !== null ? { externalId: group.externalId } : {}),
    displayName: group.displayName,
    members: group.members.map((member) => ({
      value: member.id,
      display: member.userName,
      $ref: `${base}/Users/${member.id}`,
    })),
    meta: {
      resourceType: 'Group',
      created: group.createdAt,
      lastModified: group.updatedAt,
      location: `${base}/Groups/${group.id}`,
    },
  };
}

export function listResponse(
  resources: Record<string, unknown>[],
  total: number,
  startIndex: number,
): Record<string, unknown> {
  return {
    schemas: [SCHEMA_LIST],
    totalResults: total,
    startIndex,
    itemsPerPage: resources.length,
    Resources: resources,
  };
}

// ---------------------------------------------------------------------------------------------
// Discovery (RFC 7644 section 4)

export function serviceProviderConfig(base: string): Record<string, unknown> {
  return {
    schemas: [SCHEMA_SPC],
    documentationUri: 'https://github.com/rangefinder-dev/rangefinder/blob/main/docs/scim.md',
    patch: { supported: true },
    bulk: { supported: false, maxOperations: 0, maxPayloadSize: 0 },
    filter: { supported: true, maxResults: MAX_COUNT },
    changePassword: { supported: false },
    sort: { supported: false },
    etag: { supported: false },
    authenticationSchemes: [
      {
        type: 'oauthbearertoken',
        name: 'Bearer token',
        description:
          'A SCIM token made by an admin in Rangefinder, sent as Authorization: Bearer. It works for SCIM only.',
        specUri: 'https://www.rfc-editor.org/rfc/rfc6750',
        primary: true,
      },
    ],
    meta: { resourceType: 'ServiceProviderConfig', location: `${base}/ServiceProviderConfig` },
  };
}

export function resourceTypes(base: string): Record<string, unknown>[] {
  const one = (id: string, name: string, endpoint: string, schema: string, description: string) => ({
    schemas: [SCHEMA_RESOURCE_TYPE],
    id,
    name,
    endpoint,
    description,
    schema,
    schemaExtensions: [],
    meta: { resourceType: 'ResourceType', location: `${base}/ResourceTypes/${id}` },
  });
  return [
    one('User', 'User', '/Users', SCHEMA_USER, 'A person, known by their email address.'),
    one('Group', 'Group', '/Groups', SCHEMA_GROUP, 'A group of people, which may map to a role.'),
  ];
}

const attribute = (
  name: string,
  description: string,
  extra: Record<string, unknown> = {},
): Record<string, unknown> => ({
  name,
  type: 'string',
  multiValued: false,
  description,
  required: false,
  caseExact: false,
  mutability: 'readWrite',
  returned: 'default',
  uniqueness: 'none',
  ...extra,
});

export function schemaDocuments(base: string): Record<string, unknown>[] {
  return [
    {
      schemas: [SCHEMA_SCHEMA],
      id: SCHEMA_USER,
      name: 'User',
      description: 'A person. The identity is userName, which must be an email address.',
      attributes: [
        attribute('userName', 'The email address of the person. It is the identity and cannot be changed.', {
          required: true,
          mutability: 'immutable',
          uniqueness: 'server',
        }),
        attribute(
          'externalId',
          'The identity provider\u2019s own id. Kept and shown back, never used to identify anyone.',
        ),
        attribute('displayName', 'The name to show.'),
        attribute('name', 'The name of the person.', {
          type: 'complex',
          subAttributes: [
            attribute('givenName', 'The given name.'),
            attribute('familyName', 'The family name.'),
          ],
        }),
        attribute('active', 'False when the person is deactivated: their sessions end at once.', {
          type: 'boolean',
        }),
        attribute('emails', 'The email address of the person (read only: it is userName).', {
          type: 'complex',
          multiValued: true,
          mutability: 'readOnly',
        }),
        attribute('groups', 'The groups the person is in (read only).', {
          type: 'complex',
          multiValued: true,
          mutability: 'readOnly',
        }),
      ],
      meta: { resourceType: 'Schema', location: `${base}/Schemas/${SCHEMA_USER}` },
    },
    {
      schemas: [SCHEMA_SCHEMA],
      id: SCHEMA_GROUP,
      name: 'Group',
      description: 'A group of people. What role it gives, if any, is set by an admin in Rangefinder.',
      attributes: [
        attribute('displayName', 'The name of the group. A role is mapped by this name.', {
          required: true,
          uniqueness: 'server',
          caseExact: true,
        }),
        attribute('externalId', 'The identity provider\u2019s own id. Kept, never trusted.'),
        attribute('members', 'The people in the group, by the id of a person made here.', {
          type: 'complex',
          multiValued: true,
        }),
      ],
      meta: { resourceType: 'Schema', location: `${base}/Schemas/${SCHEMA_GROUP}` },
    },
  ];
}
