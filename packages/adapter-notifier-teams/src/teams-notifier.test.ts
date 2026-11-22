import {
  type NotifierCard,
  NotifierCardSchema,
  type NotifierMessage,
  PortUnavailableError,
} from '@rangefinder-dev/ports';
import { describe, expect, it } from 'vitest';
import {
  MAX_PAYLOAD_BYTES,
  TeamsConfigError,
  TeamsNotifier,
  TeamsNotifierConfigSchema,
  teamsPayload,
  teamsUrlFromEnv,
} from './index.js';
import { expectInert } from './inert.test.js';

const SECRET_SIG = 'Zx9-s3cr3t_signature_value';
const SECRET_PATH = 'workflows/0123456789abcdef/triggers/manual/paths/invoke';
const URL_VALUE = `https://prod-12.westeurope.logic.example.test:443/${SECRET_PATH}?api-version=2016-06-01&sp=%2Ftriggers%2Fmanual%2Frun&sv=1.0&sig=${SECRET_SIG}`;
const ENV = { BOARD_TEAMS_URL: URL_VALUE };
const config = (over: Record<string, unknown> = {}) =>
  TeamsNotifierConfigSchema.parse({ kind: 'teams', urlEnv: 'BOARD_TEAMS_URL', ...over });

const CARD: NotifierCard = {
  title: 'Walk the board',
  headline: 'Two slices have waited more than three days in Verify.',
  facts: [
    { label: 'Build', value: '4' },
    { label: 'Verify', value: '2' },
  ],
  sections: [
    {
      title: 'Waiting longest',
      items: [
        { text: 'Pay by card (first slice)', url: 'https://rangefinder.example.test/slices/S-1' },
        { text: 'Refund to the same card' },
      ],
    },
    { title: 'Nothing deployed this week', items: [] },
  ],
  link: { text: 'Open the board', url: 'https://rangefinder.example.test/board' },
};
const MESSAGE: NotifierMessage = { text: 'Two slices have waited.', markdown: '**Two** slices', card: CARD };

interface Block {
  type: string;
  text?: string;
  facts?: Array<{ title: string; value: string }>;
  [key: string]: unknown;
}
interface Payload {
  type: string;
  attachments: Array<{
    contentType: string;
    contentUrl: null;
    content: {
      body: Block[];
      actions?: Array<{ type: string; title: string; url: string }>;
      [key: string]: unknown;
    };
  }>;
}
const payloadOf = (message: NotifierMessage) => teamsPayload(message) as unknown as Payload;
const contentOf = (message: NotifierMessage) => {
  const [attachment] = payloadOf(message).attachments;
  if (!attachment) throw new Error('no attachment');
  return attachment.content;
};
const bytesOf = (message: NotifierMessage) =>
  new TextEncoder().encode(JSON.stringify(teamsPayload(message))).length;

/** Every string a TextBlock or FactSet would render as Markdown. */
function renderedTexts(message: NotifierMessage): string[] {
  return contentOf(message).body.flatMap((block) =>
    block.type === 'FactSet' ? (block.facts ?? []).flatMap((f) => [f.title, f.value]) : [block.text ?? ''],
  );
}

/** A link the adapter wrote: inert text, and an address that nothing in it can end early. */
const ADAPTER_LINK = /^\[([^[\]]*)\]\((https:\/\/[A-Za-z0-9\-./:?#=&%+,;@]+)\)$/;

/** Each rendered string is either inert text, or one whole link from the adapter around inert text. */
function expectAllInert(message: NotifierMessage, allowedLinks: string[] = []): void {
  for (const text of renderedTexts(message)) {
    const link = ADAPTER_LINK.exec(text);
    if (link) {
      expectInert(link[1] as string);
      expect(allowedLinks).toContain(link[2]);
    } else {
      expectInert(text);
    }
  }
}

interface Call {
  url: string;
  init: RequestInit;
}
function fakeFetch(respond: (call: Call) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const call = { url: String(input), init };
    calls.push(call);
    return respond(call);
  }) as typeof globalThis.fetch;
  return { fetch, calls };
}

/** Everything a caller or a log could see of a failure, cause chain included. */
function everything(error: unknown): string {
  const parts: string[] = [];
  for (let e: unknown = error, depth = 0; e instanceof Error && depth < 10; e = e.cause, depth += 1) {
    parts.push(e.name, e.message, e.stack ?? '', JSON.stringify(e, Object.getOwnPropertyNames(e)));
  }
  return parts.join('\n');
}
function expectNoSecret(seen: string): void {
  expect(seen).not.toContain(SECRET_SIG);
  expect(seen).not.toContain('sig=');
  expect(seen).not.toContain(SECRET_PATH);
  expect(seen).not.toContain('0123456789abcdef');
  expect(seen).not.toContain('logic.example.test');
}

async function failure(notifier: TeamsNotifier): Promise<PortUnavailableError> {
  const error = await notifier.send(MESSAGE).then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(PortUnavailableError);
  const unavailable = error as PortUnavailableError;
  expect(unavailable.port).toBe('notifier');
  expectNoSecret(everything(unavailable));
  return unavailable;
}
const cause = (error: PortUnavailableError): string => (error.cause as Error).message;

describe('the card schema on the port', () => {
  it('accepts a full card and a bare one', () => {
    expect(NotifierCardSchema.parse(CARD)).toEqual(CARD);
    expect(NotifierCardSchema.parse({ title: 't', headline: 'h', facts: [], sections: [] })).toBeTruthy();
  });

  it.each([
    'http://rangefinder.example.test/',
    'javascript:alert(1)',
    'data:text/html,x',
    '/board',
    'not a url',
    'https://user:pass@rangefinder.example.test/',
    `https://rangefinder.example.test/${'a'.repeat(2_000)}`,
  ])('refuses %j as an item url and as the button url', (url) => {
    const withItem = { ...CARD, sections: [{ title: 's', items: [{ text: 'x', url }] }] };
    expect(NotifierCardSchema.safeParse(withItem).success).toBe(false);
    expect(NotifierCardSchema.safeParse({ ...CARD, link: { text: 'x', url } }).success).toBe(false);
  });

  it('refuses more than it allows, and anything unknown', () => {
    const fact = { label: 'l', value: 'v' };
    const item = { text: 'x' };
    const section = { title: 's', items: [item] };
    const refused = (card: unknown) => expect(NotifierCardSchema.safeParse(card).success).toBe(false);
    refused({ ...CARD, facts: Array(11).fill(fact) });
    refused({ ...CARD, sections: Array(7).fill(section) });
    refused({ ...CARD, sections: [{ title: 's', items: Array(11).fill(item) }] });
    refused({ ...CARD, title: 'x'.repeat(201) });
    refused({ ...CARD, title: '' });
    refused({ ...CARD, headline: 'x'.repeat(501) });
    refused({ ...CARD, facts: [{ label: 'x'.repeat(61), value: 'v' }] });
    refused({ ...CARD, facts: [{ label: 'l', value: 'x'.repeat(201) }] });
    refused({ ...CARD, sections: [{ title: 'x'.repeat(101), items: [] }] });
    refused({ ...CARD, sections: [{ title: 's', items: [{ text: 'x'.repeat(301) }] }] });
    refused({ ...CARD, link: { text: 'x'.repeat(101), url: 'https://ok.example.test/' } });
    refused({ ...CARD, colour: 'red' });
    refused({ ...CARD, facts: [{ ...fact, icon: 'x' }] });
    refused({ ...CARD, sections: [{ ...section, collapsed: true }] });
    refused({ ...CARD, sections: [{ title: 's', items: [{ text: 'x', mention: 'everyone' }] }] });
    expect(NotifierCardSchema.safeParse({ ...CARD, facts: Array(10).fill(fact) }).success).toBe(true);
    expect(NotifierCardSchema.safeParse({ ...CARD, sections: Array(6).fill(section) }).success).toBe(true);
  });
});

describe('config', () => {
  it('has a default timeout', () => {
    expect(config()).toEqual({ kind: 'teams', urlEnv: 'BOARD_TEAMS_URL', timeoutMs: 10_000 });
  });

  it('rejects unknown settings and a wrong kind', () => {
    expect(() => config({ url: URL_VALUE })).toThrow();
    expect(() => config({ kind: 'webhook' })).toThrow();
    expect(() => config({ timeoutMs: 0 })).toThrow();
    expect(() => config({ timeoutMs: 60_001 })).toThrow();
    expect(() => config({ retries: 3 })).toThrow();
    expect(() => config({ format: 'teams' })).toThrow();
  });

  it('refuses an address pasted where the variable name belongs, without repeating it', () => {
    const result = TeamsNotifierConfigSchema.safeParse({ kind: 'teams', urlEnv: URL_VALUE });
    expect(result.success).toBe(false);
    const messages = result.success ? '' : result.error.issues.map((issue) => issue.message).join(' ');
    expect(messages).toContain('must be the name of an environment variable');
    expectNoSecret(result.success ? '' : JSON.stringify(result.error.issues));
  });
});

describe('the address', () => {
  it('is read from the named variable', () => {
    expect(teamsUrlFromEnv(config(), ENV)).toBe(new URL(URL_VALUE).href);
  });

  it.each([
    ['missing', {}, 'is not set'],
    ['empty', { BOARD_TEAMS_URL: '' }, 'is not set'],
    ['not https', { BOARD_TEAMS_URL: URL_VALUE.replace('https:', 'http:') }, 'must hold an https URL'],
    ['not a URL', { BOARD_TEAMS_URL: `logic.example.test sig=${SECRET_SIG}` }, 'does not hold a URL'],
    [
      'carrying credentials',
      { BOARD_TEAMS_URL: URL_VALUE.replace('https://', `https://user:${SECRET_SIG}@`) },
      'no credentials',
    ],
  ])('is refused when %s, naming the variable and not its value', (_, env, expected) => {
    for (const attempt of [
      () => teamsUrlFromEnv(config(), env),
      () => TeamsNotifier.fromEnv(config(), env),
    ]) {
      let error: unknown;
      try {
        attempt();
      } catch (e) {
        error = e;
      }
      expect(error).toBeInstanceOf(TeamsConfigError);
      expect((error as Error).message).toContain('BOARD_TEAMS_URL');
      expect((error as Error).message).toContain(expected);
      expectNoSecret(everything(error));
    }
  });

  it('is checked again by the constructor', () => {
    let error: unknown;
    try {
      new TeamsNotifier(config(), URL_VALUE.replace('https:', 'http:'));
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(TeamsConfigError);
    expectNoSecret(everything(error));
  });
});

describe('the payload for a card', () => {
  it('is one Adaptive Card in a message, in the published shape', () => {
    expect(teamsPayload(MESSAGE)).toEqual({
      type: 'message',
      attachments: [
        {
          contentType: 'application/vnd.microsoft.card.adaptive',
          contentUrl: null,
          content: {
            $schema: 'http://adaptivecards.io/schemas/adaptive-card.json',
            type: 'AdaptiveCard',
            version: '1.4',
            msteams: { width: 'Full' },
            body: [
              { type: 'TextBlock', text: 'Walk the board', weight: 'Bolder', size: 'Medium', wrap: true },
              {
                type: 'TextBlock',
                text: 'Two slices have waited more than three days in Verify.',
                wrap: true,
              },
              {
                type: 'FactSet',
                facts: [
                  { title: 'Build', value: '4' },
                  { title: 'Verify', value: '2' },
                ],
              },
              {
                type: 'TextBlock',
                text: 'Waiting longest',
                isSubtle: true,
                weight: 'Bolder',
                spacing: 'Medium',
                wrap: true,
              },
              {
                type: 'TextBlock',
                text: '[Pay by card (first slice)](https://rangefinder.example.test/slices/S-1)',
                spacing: 'Small',
                wrap: true,
              },
              { type: 'TextBlock', text: 'Refund to the same card', spacing: 'Small', wrap: true },
              {
                type: 'TextBlock',
                text: 'Nothing deployed this week',
                isSubtle: true,
                weight: 'Bolder',
                spacing: 'Medium',
                wrap: true,
              },
            ],
            actions: [
              {
                type: 'Action.OpenUrl',
                title: 'Open the board',
                url: 'https://rangefinder.example.test/board',
              },
            ],
          },
        },
      ],
    });
  });

  it('leaves out the FactSet and the button when there are none', () => {
    const content = contentOf({ text: 't', card: { title: 'T', headline: 'H', facts: [], sections: [] } });
    expect(content.body.map((block) => block.type)).toEqual(['TextBlock', 'TextBlock']);
    expect(content).not.toHaveProperty('actions');
  });

  const HOSTILE = [
    '[x](https://evil.example)',
    '![i](https://evil.example/pixel.png)',
    '<at>everyone</at>',
    '**bold**',
    '# heading',
    '- list',
    '1. numbered',
    'back\\slash \\[x\\](https://evil.example)',
    'a title containing ]( and ](https://evil.example)',
    'invoice \u202egnp.exe',
    'see https://evil.example now\n- and a list',
    'x'.repeat(10_000),
    '[x](https://evil.example)'.repeat(400),
  ];

  it.each(HOSTILE)('keeps %j inert wherever it appears', (hostile) => {
    // Cast: the hostile card is exactly what an unchecked caller could hand over.
    const card = {
      title: hostile,
      headline: hostile,
      facts: [{ label: hostile, value: hostile }],
      sections: [
        {
          title: hostile,
          items: [{ text: hostile }, { text: hostile, url: 'https://rangefinder.example.test/slices/S-1' }],
        },
      ],
      link: { text: hostile, url: 'https://rangefinder.example.test/board' },
    } as NotifierCard;
    const message = { text: hostile, markdown: hostile, card };
    expectAllInert(message, ['https://rangefinder.example.test/slices/S-1']);
    expect(JSON.stringify(teamsPayload(message))).not.toContain('https://evil.example');
    expect(bytesOf(message)).toBeLessThanOrEqual(MAX_PAYLOAD_BYTES);
    const [action] = contentOf(message).actions ?? [];
    expect(action?.url).toBe('https://rangefinder.example.test/board');
    expectInert(action?.title ?? '');
    expect([...(action?.title ?? '')].length).toBeLessThanOrEqual(100);
  });

  it('never sends mention entities, so no text can notify anyone', () => {
    const json = JSON.stringify(teamsPayload({ ...MESSAGE, text: '<at>everyone</at>' }));
    expect(json).not.toContain('entities');
    expect(json).not.toContain('mention');
  });

  it.each([
    'http://rangefinder.example.test/x',
    'javascript:alert(1)',
    'data:text/html,x',
    'https://user:pass@rangefinder.example.test/',
    'not a url',
  ])('shows an item with the url %j as text only, and drops such a button', (url) => {
    const card = {
      ...CARD,
      sections: [{ title: 'S', items: [{ text: 'Pay by card', url }] }],
      link: { text: 'Open', url },
    };
    const message = { text: 't', card };
    expect(renderedTexts(message).at(-1)).toBe('Pay by card');
    expect(contentOf(message)).not.toHaveProperty('actions');
    expect(JSON.stringify(teamsPayload(message))).not.toContain('](');
  });

  it('encodes an address so that nothing in it can end the link early', () => {
    const url = 'https://rangefinder.example.test/slices/a)b c](https://evil.example)';
    const card = { ...CARD, sections: [{ title: 'S', items: [{ text: 'Pay', url }] }] };
    const text = renderedTexts({ text: 't', card }).at(-1) as string;
    const link = ADAPTER_LINK.exec(text);
    expect(link?.[1]).toBe('Pay');
    expect(link?.[2]).toBe('https://rangefinder.example.test/slices/a%29b%20c%5D%28https://evil.example%29');
  });

  it('shows at most 10 facts, 6 sections and 10 items a section, and says how many items it left out', () => {
    const card = {
      title: 'T',
      headline: 'H',
      facts: Array.from({ length: 50 }, (_, i) => ({ label: `L${i}`, value: `${i}` })),
      sections: Array.from({ length: 20 }, (_, s) => ({
        title: `Section ${s}`,
        items: Array.from({ length: 25 }, (_, i) => ({ text: `item ${s}.${i}` })),
      })),
    };
    const body = contentOf({ text: 't', card }).body;
    expect(body.find((block) => block.type === 'FactSet')?.facts).toHaveLength(10);
    const texts = body.map((block) => block.text ?? '');
    expect(texts.filter((text) => text.startsWith('Section '))).toHaveLength(6);
    expect(texts.filter((text) => text.startsWith('item 0.'))).toHaveLength(10);
    expect(texts.filter((text) => text === 'and 15 more')).toHaveLength(6);
  });

  it('survives a card that is not the shape it should be', () => {
    for (const card of [
      null,
      'card',
      42,
      [],
      {},
      { title: 1, headline: {}, facts: 'x', sections: [null, 3] },
    ]) {
      const message = { text: 'The plain text still arrives.', card } as unknown as NotifierMessage;
      expect(() => teamsPayload(message)).not.toThrow();
      expect(JSON.stringify(teamsPayload(message))).toContain('TextBlock');
    }
    const broken = { text: 'The plain text still arrives.', card: {} } as unknown as NotifierMessage;
    expect(renderedTexts(broken)).toEqual(['The plain text still arrives.']);
  });
});

describe('the size of the payload', () => {
  // Four bytes a character, the most UTF-8 can take, and every bound filled.
  const wide = (count: number) => '😀'.repeat(count);
  const longUrl = (n: number) => `https://rangefinder.example.test/slices/${n}?q=${')'.repeat(600)}`;

  it('drops items from the end of the longest sections and says how many', () => {
    const card: NotifierCard = {
      title: 'Walk the board',
      headline: 'Many slices are waiting.',
      facts: [{ label: 'Build', value: '40' }],
      sections: [
        {
          title: 'Short',
          items: [{ text: 'only one', url: 'https://rangefinder.example.test/slices/0' }],
        },
        {
          title: 'Long',
          items: Array.from({ length: 10 }, (_, i) => ({ text: `long ${i} ${wide(280)}`, url: longUrl(i) })),
        },
        {
          title: 'Longer',
          items: Array.from({ length: 10 }, (_, i) => ({
            text: `longer ${i} ${wide(280)}`,
            url: longUrl(i),
          })),
        },
      ],
      link: { text: 'Open the board', url: 'https://rangefinder.example.test/board' },
    };
    expect(NotifierCardSchema.safeParse(card).success).toBe(true);
    const message = { text: 't', card };
    expect(bytesOf(message)).toBeLessThanOrEqual(MAX_PAYLOAD_BYTES);

    const json = JSON.stringify(teamsPayload(message));
    // Still valid JSON, and valid text: nothing was cut inside a string.
    expect(JSON.parse(json)).toEqual(teamsPayload(message));
    expect(json).not.toMatch(/\p{Cs}/u);

    const texts = renderedTexts(message);
    const shown = (prefix: string) => texts.filter((text) => text.startsWith(`[${prefix} `)).length;
    const more = texts.filter((text) => /^and \d+ more$/.test(text));
    expect(shown('long') + shown('longer')).toBeLessThan(20);
    expect(shown('long') + shown('longer')).toBeGreaterThan(0);
    // Taken from the longest first, so the two long sections end within one item of each other.
    expect(Math.abs(shown('long') - shown('longer'))).toBeLessThanOrEqual(1);
    // The items that stay are the first ones, in order, and each is whole.
    expect(texts.find((text) => text.startsWith('[long '))).toMatch(/^\[long 0 /);
    for (const text of texts.filter((t) => t.startsWith('[long'))) expect(text).toMatch(ADAPTER_LINK);
    const dropped = more.reduce((sum, text) => sum + Number(/\d+/.exec(text)?.[0]), 0);
    expect(dropped).toBe(20 - shown('long') - shown('longer'));
    // The short section and everything above the lists is untouched.
    expect(texts).toContain('[only one](https://rangefinder.example.test/slices/0)');
    expect(texts).toContain('Walk the board');
    expect(contentOf(message).actions).toHaveLength(1);
  });

  it('holds for the largest card the schema allows', () => {
    const card: NotifierCard = {
      title: wide(100),
      headline: wide(250),
      facts: Array.from({ length: 10 }, () => ({ label: wide(30), value: wide(100) })),
      sections: Array.from({ length: 6 }, () => ({
        title: wide(50),
        items: Array.from({ length: 10 }, (_, i) => ({
          text: wide(150),
          url: `https://rangefinder.example.test/${i}?${')'.repeat(1_950)}`,
        })),
      })),
      link: { text: wide(50), url: `https://rangefinder.example.test/?${')'.repeat(1_960)}` },
    };
    expect(NotifierCardSchema.safeParse(card).success).toBe(true);
    const message = { text: wide(5_000), card };
    expect(bytesOf(message)).toBeLessThanOrEqual(MAX_PAYLOAD_BYTES);
    expect(renderedTexts(message)[0]).toBe(wide(100));
  });

  it('holds for a card far larger than the schema allows', () => {
    const huge = '😀[x](https://evil.example)'.repeat(2_000);
    const card = {
      title: huge,
      headline: huge,
      facts: Array.from({ length: 500 }, () => ({ label: huge, value: huge })),
      sections: Array.from({ length: 500 }, () => ({
        title: huge,
        items: Array.from({ length: 500 }, () => ({ text: huge, url: `https://ok.example.test/${huge}` })),
      })),
      link: { text: huge, url: `https://ok.example.test/${huge}` },
    } as NotifierCard;
    const started = Date.now();
    const message = { text: huge, card };
    expect(bytesOf(message)).toBeLessThanOrEqual(MAX_PAYLOAD_BYTES);
    expect(Date.now() - started).toBeLessThan(5_000);
    expectAllInert(message);
  });

  it('holds for a text-only message of any size', () => {
    for (const text of [wide(1_000_000), `${wide(390)}\n`.repeat(10_000), 'x\n'.repeat(1_000_000)]) {
      const message = { text };
      expect(bytesOf(message)).toBeLessThanOrEqual(MAX_PAYLOAD_BYTES);
      expect(contentOf(message).body.length).toBeGreaterThan(0);
    }
  });
});

describe('the payload for a text-only message', () => {
  it('is one wrapped TextBlock a line, with no button', () => {
    const payload = teamsPayload({
      text: 'Walk the board\n\nTwo slices have waited.\r\n  Build: 4  \n',
      markdown: '**ignored**',
    });
    expect(payload).toEqual({
      type: 'message',
      attachments: [
        {
          contentType: 'application/vnd.microsoft.card.adaptive',
          contentUrl: null,
          content: {
            $schema: 'http://adaptivecards.io/schemas/adaptive-card.json',
            type: 'AdaptiveCard',
            version: '1.4',
            msteams: { width: 'Full' },
            body: [
              { type: 'TextBlock', text: 'Walk the board', wrap: true },
              { type: 'TextBlock', text: 'Two slices have waited.', wrap: true },
              { type: 'TextBlock', text: 'Build: 4', wrap: true },
            ],
          },
        },
      ],
    });
  });

  it('makes every line inert', () => {
    const text = [
      '[x](https://evil.example)',
      '![i](https://evil.example/i.png)',
      '<at>everyone</at>',
      '**bold**',
      '# heading',
      '- list',
      'back\\slash',
      'a title containing ](',
      '\u202edesrever',
    ].join('\n');
    expectAllInert({ text });
    expect(renderedTexts({ text })).toHaveLength(9);
  });

  it('shows a bounded number of lines and says how many it left out', () => {
    const text = Array.from({ length: 100 }, (_, i) => `line ${i}`).join('\n');
    const texts = renderedTexts({ text });
    expect(texts).toHaveLength(31);
    expect(texts[0]).toBe('line 0');
    expect(texts[29]).toBe('line 29');
    expect(texts[30]).toBe('and 70 more lines');
  });

  it('still sends something when the text is empty', () => {
    expect(renderedTexts({ text: '' })).toEqual(['…']);
    expect(renderedTexts({ text: ' \n \n' })).toEqual(['…']);
  });
});

describe('send', () => {
  it('posts the payload as JSON, once, without following redirects', async () => {
    const { fetch, calls } = fakeFetch(() => new Response(null, { status: 202 }));
    await TeamsNotifier.fromEnv(config(), ENV, { fetch }).send(MESSAGE);
    expect(calls).toHaveLength(1);
    const [call] = calls;
    expect(call?.url).toBe(new URL(URL_VALUE).href);
    expect(call?.init.method).toBe('POST');
    expect(call?.init.redirect).toBe('error');
    expect(call?.init.signal).toBeInstanceOf(AbortSignal);
    expect(call?.init.headers).toEqual({ 'Content-Type': 'application/json' });
    expect(JSON.parse(String(call?.init.body))).toEqual(teamsPayload(MESSAGE));
  });

  it.each([200, 201, 202, 204])('treats %i as sent', async (status) => {
    const { fetch } = fakeFetch(() => new Response(null, { status }));
    await expect(TeamsNotifier.fromEnv(config(), ENV, { fetch }).send(MESSAGE)).resolves.toBeUndefined();
  });

  it.each([400, 401, 403, 404, 413, 429, 500, 502, 503])(
    'a %i is one request and an error without the address, even when the body repeats it',
    async (status) => {
      const { fetch, calls } = fakeFetch(
        () => new Response(`cannot POST ${URL_VALUE}`, { status, headers: { 'Retry-After': '1' } }),
      );
      const error = await failure(TeamsNotifier.fromEnv(config(), ENV, { fetch }));
      expect(cause(error)).toBe(`Teams answered ${status}`);
      expect(calls).toHaveLength(1);
    },
  );

  it('never reads the answer, however large it is', async () => {
    let pulled = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        controller.enqueue(new TextEncoder().encode(URL_VALUE.repeat(100)));
      },
    });
    const { fetch } = fakeFetch(() => new Response(endless, { status: 200 }));
    await TeamsNotifier.fromEnv(config(), ENV, { fetch }).send(MESSAGE);
    // A stream fills its small queue before anyone reads; the point is that it is not drained.
    expect(pulled).toBeLessThan(5);
  });

  it('a network failure is one request and an error without the address', async () => {
    const { fetch, calls } = fakeFetch(() => {
      throw new TypeError(`fetch failed for ${URL_VALUE}`, {
        cause: Object.assign(new Error(`connect ECONNREFUSED ${URL_VALUE}`), { code: 'ECONNREFUSED' }),
      });
    });
    const error = await failure(TeamsNotifier.fromEnv(config(), ENV, { fetch }));
    expect(cause(error)).toBe('Teams could not be reached: ECONNREFUSED');
    expect(calls).toHaveLength(1);
  });

  it('an error whose code or name carries the address shows neither', async () => {
    const { fetch } = fakeFetch(() => {
      const inner = Object.assign(new Error('x'), { code: URL_VALUE });
      const outer = new Error('x', { cause: inner });
      outer.name = URL_VALUE;
      throw outer;
    });
    const error = await failure(TeamsNotifier.fromEnv(config(), ENV, { fetch }));
    expect(cause(error)).toBe('Teams could not be reached: unknown error');
  });

  it('something thrown that is not an error shows nothing of itself', async () => {
    const { fetch } = fakeFetch(() => {
      throw URL_VALUE;
    });
    const error = await failure(TeamsNotifier.fromEnv(config(), ENV, { fetch }));
    expect(cause(error)).toBe('Teams could not be reached: unknown error');
  });

  it('a timeout is one request and an error without the address', async () => {
    const { fetch, calls } = fakeFetch(
      ({ init }) =>
        new Promise<Response>((_, reject) => {
          init.signal?.addEventListener('abort', () => reject(init.signal?.reason));
        }),
    );
    const error = await failure(TeamsNotifier.fromEnv(config({ timeoutMs: 20 }), ENV, { fetch }));
    expect(cause(error)).toBe('Teams could not be reached: the request timed out');
    expect(calls).toHaveLength(1);
  });

  it('a redirect is refused, whether fetch rejects it or hands it back', async () => {
    const rejecting = fakeFetch(() => {
      throw new TypeError(`redirect mode is set to error: ${URL_VALUE}`);
    });
    const first = await failure(TeamsNotifier.fromEnv(config(), ENV, { fetch: rejecting.fetch }));
    expect(cause(first)).toBe('Teams could not be reached: TypeError');
    expect(rejecting.calls).toHaveLength(1);

    const returning = fakeFetch(
      () => new Response(null, { status: 302, headers: { Location: 'https://elsewhere.example.test/' } }),
    );
    const second = await failure(TeamsNotifier.fromEnv(config(), ENV, { fetch: returning.fetch }));
    expect(cause(second)).toBe('Teams answered 302');
    expect(returning.calls).toHaveLength(1);
  });

  it('sends exactly one request per send, and never a second after a failure', async () => {
    const ok = fakeFetch(() => new Response(null, { status: 202 }));
    const notifier = TeamsNotifier.fromEnv(config(), ENV, { fetch: ok.fetch });
    await notifier.send(MESSAGE);
    await notifier.send(MESSAGE);
    expect(ok.calls).toHaveLength(2);

    const failing = fakeFetch(() => new Response(null, { status: 503 }));
    await failure(TeamsNotifier.fromEnv(config(), ENV, { fetch: failing.fetch }));
    expect(failing.calls).toHaveLength(1);
  });

  it('a card that cannot be built is an unavailable notifier, not a crash', async () => {
    const { fetch, calls } = fakeFetch(() => new Response(null, { status: 202 }));
    const hostile = {
      text: 't',
      get card(): never {
        throw new Error(`boom ${URL_VALUE}`);
      },
    };
    const error = await TeamsNotifier.fromEnv(config(), ENV, { fetch })
      .send(hostile)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PortUnavailableError);
    expectNoSecret(everything(error));
    expect(calls).toHaveLength(0);
  });
});
