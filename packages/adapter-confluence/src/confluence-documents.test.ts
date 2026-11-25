import { DocumentRefusedError, PortUnavailableError } from '@rangefinder-dev/ports';
import { documentsContract } from '@rangefinder-dev/testing';
import { describe, expect, it } from 'vitest';
import { ConfluenceConfigSchema } from './config.js';
import { ConfluenceDocuments } from './confluence-documents.js';
import { type FakePage, fakeConfluence } from './test-support/fake-confluence.js';

const BASE = 'https://docs.example.test';
const TOKEN = 'tok-3n-Sup3rSecret';
const config = ConfluenceConfigSchema.parse({
  kind: 'confluence',
  baseUrl: BASE,
  emailEnv: 'CONFLUENCE_EMAIL',
  tokenEnv: 'CONFLUENCE_TOKEN',
  allowedSpaces: ['CLAIMS', 'ARCH'],
});
const pages: FakePage[] = [
  {
    id: '101',
    title: 'Claims workshop notes',
    spaceKey: 'CLAIMS',
    body: '<h1>Decisions</h1><p>Claims over 500 go to a person.</p><script>x()</script>',
  },
  { id: '202', title: 'Board minutes', spaceKey: 'SECRET', body: '<p>Not for everyone.</p>' },
  { id: '303', title: 'Huge', spaceKey: 'CLAIMS', body: `<p>${'word '.repeat(60_000)}</p>` },
  { id: '404', title: 'A draft', spaceKey: 'CLAIMS', body: '<p>Draft</p>', status: 'draft' },
];
const link = (space: string, id: string, tail = '') => `${BASE}/wiki/spaces/${space}/pages/${id}${tail}`;

function world() {
  const fake = fakeConfluence(BASE, pages);
  const documents = new ConfluenceDocuments(config, { email: 'bot@example.test', token: TOKEN }, fake);
  return { fake, documents };
}

documentsContract('Confluence', () => {
  const { fake, documents } = world();
  return {
    documents,
    page: {
      link: link('CLAIMS', '101', '/Claims+workshop+notes'),
      title: 'Claims workshop notes',
      textIncludes: 'Claims over 500 go to a person.',
    },
    missing: link('CLAIMS', '999'),
    refused: [
      // Another host, and hosts made to look like this one.
      'https://evil.example/wiki/spaces/CLAIMS/pages/101',
      'https://docs.example.test.evil.example/wiki/spaces/CLAIMS/pages/101',
      'https://docs.example.test@evil.example/wiki/spaces/CLAIMS/pages/101',
      'https://evil.example/https://docs.example.test/wiki/spaces/CLAIMS/pages/101',
      'https://docs.example.test:8443/wiki/spaces/CLAIMS/pages/101',
      'https://DOCS.example.test\\@evil.example/wiki/spaces/CLAIMS/pages/101',
      'https://docs.exаmple.test/wiki/spaces/CLAIMS/pages/101', // a Cyrillic "а"
      'http://docs.example.test/wiki/spaces/CLAIMS/pages/101',
      '//docs.example.test/wiki/spaces/CLAIMS/pages/101',
      'javascript:alert(1)',
      'file:///etc/passwd',
      // A space that is not allowed, and ways of dressing one up as allowed.
      link('SECRET', '202'),
      link('claims', '101'),
      `${BASE}/wiki/spaces/CLAIMS/../SECRET/pages/202`,
      `${BASE}/wiki/spaces/CLAIMS%2F..%2FSECRET/pages/202`,
      `${BASE}/wiki/spaces/SECRET/pages/202?space=CLAIMS`,
      // Not a page: an attachment, a short link, a page by number alone, the API itself.
      `${BASE}/wiki/download/attachments/101/secret.pdf`,
      `${BASE}/wiki/spaces/CLAIMS/pages/101/attachments/secret.pdf/extra`,
      `${BASE}/wiki/x/AbCd`,
      `${BASE}/wiki/pages/viewpage.action?pageId=101`,
      `${BASE}/wiki/api/v2/pages/101`,
      `${BASE}/wiki/spaces/CLAIMS/pages/101x`,
      `${BASE}/wiki/spaces/CLAIMS/pages/`,
      `${BASE}/wiki/spaces/CLAIMS/overview`,
      `${BASE}/`,
    ],
    tooLarge: link('CLAIMS', '303'),
    requests: () => fake.requests.length,
    goDown: () => {
      fake.down = true;
    },
  };
});

describe('ConfluenceDocuments', () => {
  it('sends the credential to the configured site and nowhere else, and never follows a redirect', async () => {
    const { fake, documents } = world();
    await documents.fetchPage(link('CLAIMS', '101'));
    expect(fake.requests.map((r) => r.url)).toEqual([
      `${BASE}/wiki/api/v2/pages/101?body-format=storage`,
      `${BASE}/wiki/api/v2/spaces/1000`,
    ]);
    const basic = `Basic ${Buffer.from(`bot@example.test:${TOKEN}`).toString('base64')}`;
    for (const request of fake.requests) {
      expect(request.url.startsWith(`${BASE}/`)).toBe(true);
      expect(request.authorization).toBe(basic);
      expect(request.redirect).toBe('error');
      expect(request.method).toBe('GET');
      expect(request.hasSignal).toBe(true);
    }
  });

  it('builds the address it hands back itself, and drops a query and a fragment from the link', async () => {
    const { fake, documents } = world();
    const page = await documents.fetchPage(`${link('CLAIMS', '101', '/Any+Title')}?atlOrigin=abc#Decisions`);
    expect(page.url).toBe(`${BASE}/wiki/spaces/CLAIMS/pages/101`);
    expect(fake.requests.every((r) => !r.url.includes('atlOrigin'))).toBe(true);
    expect(page.text).toBe('Decisions\nClaims over 500 go to a person.');
  });

  it('refuses a page that turns out to be in another space than the link says', async () => {
    const { documents } = world();
    // The link claims an allowed space; the page itself lives in one that is not.
    await expect(documents.fetchPage(link('CLAIMS', '202'))).rejects.toMatchObject({
      name: 'DocumentRefusedError',
      code: 'not_allowed',
    });
    // Allowed, but not the one the link names: the link is wrong, and is not followed on trust.
    await expect(documents.fetchPage(link('ARCH', '101'))).rejects.toMatchObject({ code: 'not_allowed' });
  });

  it('does not read a draft or a page in the bin', async () => {
    const { documents } = world();
    await expect(documents.fetchPage(link('CLAIMS', '404'))).rejects.toMatchObject({ code: 'not_found' });
  });

  it('a redirect is an outage, and the token goes nowhere new', async () => {
    const { fake, documents } = world();
    fake.redirectTo = 'https://evil.example/collect';
    const error = await documents.fetchPage(link('CLAIMS', '101')).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PortUnavailableError);
    expect(((error as PortUnavailableError).cause as Error).message).toMatch(/redirect/);
    expect(fake.requests.every((r) => r.url.startsWith(`${BASE}/`))).toBe(true);
  });

  it('refuses a body larger than it will read without holding it, and quotes nothing of a bad answer', async () => {
    const { fake, documents } = world();
    fake.pageAnswer = () => new Response('x'.repeat(5_000_000), { status: 200 });
    await expect(documents.fetchPage(link('CLAIMS', '101'))).rejects.toMatchObject({ code: 'too_large' });
    fake.pageAnswer = () => new Response(`<html>${TOKEN} login</html>`, { status: 200 });
    const error = await documents.fetchPage(link('CLAIMS', '101')).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PortUnavailableError);
    expect(JSON.stringify([String(error), (error as Error).cause?.toString()])).not.toContain(TOKEN);
  });

  it('says what an error status means without repeating what the site said', async () => {
    const { fake, documents } = world();
    for (const [status, pattern] of [
      [401, /credentials/],
      [403, /credentials|may not/],
      [500, /500/],
      [429, /429/],
    ] as const) {
      fake.pageAnswer = () => new Response(`secret detail ${TOKEN}`, { status });
      const error = await documents.fetchPage(link('CLAIMS', '101')).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(PortUnavailableError);
      const cause = ((error as PortUnavailableError).cause as Error).message;
      expect(cause).toMatch(pattern);
      expect(cause).not.toContain('secret detail');
    }
  });

  it('a title is one bounded line of plain text', async () => {
    const fake = fakeConfluence(BASE, [
      { id: '7', title: `Line one\nline two \u202e${'t'.repeat(500)}`, spaceKey: 'CLAIMS', body: '<p>x</p>' },
    ]);
    const documents = new ConfluenceDocuments(config, { email: 'e@example.test', token: TOKEN }, fake);
    const page = await documents.fetchPage(link('CLAIMS', '7'));
    expect(page.title).toMatch(/^Line one line two t+…$/);
    expect(page.title.length).toBeLessThanOrEqual(300);
  });

  it('refusals are DocumentRefusedError, with a fixed phrase', async () => {
    const { documents } = world();
    const error = await documents
      .fetchPage('https://evil.example/wiki/spaces/CLAIMS/pages/101')
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DocumentRefusedError);
    expect((error as Error).message).toBe('That link is not to a page in a space this deployment may read.');
  });
});

describe('ConfluenceConfigSchema', () => {
  const base = { kind: 'confluence', baseUrl: BASE, emailEnv: 'E', tokenEnv: 'T', allowedSpaces: ['A'] };
  it('takes a site address only, names secrets by variable, and needs at least one space', () => {
    expect(ConfluenceConfigSchema.parse(base).baseUrl).toBe(BASE);
    for (const bad of [
      { ...base, baseUrl: 'http://docs.example.test' },
      { ...base, baseUrl: 'https://docs.example.test/wiki' },
      { ...base, baseUrl: 'https://user:pw@docs.example.test' },
      { ...base, tokenEnv: 'tok-3n value!' },
      { ...base, emailEnv: 'bot@example.test' },
      { ...base, allowedSpaces: [] },
      { ...base, allowedSpaces: ['A/B'] },
      { ...base, allowedSpaces: ['*'] },
      { ...base, allowedSpaces: ['A', 'A'] },
      { ...base, extra: true },
    ]) {
      expect(ConfluenceConfigSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });

  it('does not echo a secret pasted where a variable name belongs', () => {
    const result = ConfluenceConfigSchema.safeParse({ ...base, tokenEnv: 'tok-3n-Sup3rSecret!' });
    expect(JSON.stringify(result.error?.issues)).not.toContain('Sup3rSecret');
  });
});
