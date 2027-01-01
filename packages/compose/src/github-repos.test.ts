import { describe, expect, it } from 'vitest';
import { GithubListRefused, listGithubReposOfCandidate } from './status-map.js';

const candidate = { apiUrl: 'https://api.github.com/', tokenEnv: 'GH_TOKEN' };
const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('listGithubReposOfCandidate', () => {
  it('lists what the token can see, leaving out archived and disabled, sorted, and sends the token only as a header', async () => {
    const seen: { url: string; auth: string | null }[] = [];
    const fetchWith = (async (url: string, init?: RequestInit) => {
      seen.push({ url, auth: new Headers(init?.headers).get('authorization') });
      return reply(200, [
        { full_name: 'acme/web' },
        { full_name: 'acme/api' },
        { full_name: 'acme/old', archived: true },
        { full_name: 'acme/off', disabled: true },
        { full_name: 'not a repo' },
      ]);
    }) as unknown as typeof fetch;
    const got = await listGithubReposOfCandidate(candidate, { GH_TOKEN: 'tok' }, fetchWith);
    expect(got).toEqual({ repos: ['acme/api', 'acme/web'], cut: false });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.auth).toBe('Bearer tok');
    expect(seen[0]?.url).not.toContain('tok');
    expect(seen[0]?.url.startsWith('https://api.github.com/user/repos?')).toBe(true);
  });

  it('follows pages of 100 and says when it stopped before the end', async () => {
    const page = (n: number) =>
      Array.from({ length: 100 }, (_, i) => ({ full_name: `acme/r${n}-${String(i).padStart(3, '0')}` }));
    const fetchWith = (async (url: string) =>
      reply(200, page(Number(new URL(url).searchParams.get('page'))))) as unknown as typeof fetch;
    const got = await listGithubReposOfCandidate(candidate, { GH_TOKEN: 'tok' }, fetchWith);
    expect(got.cut).toBe(true);
    expect(got.repos).toHaveLength(1000);
  });

  it('says only the status when GitHub refuses, never what it said', async () => {
    const fetchWith = (async () => reply(401, { message: 'Bad credentials tok' })) as unknown as typeof fetch;
    const error = await listGithubReposOfCandidate(candidate, { GH_TOKEN: 'tok' }, fetchWith).catch((e) => e);
    expect(error).toBeInstanceOf(GithubListRefused);
    expect(JSON.stringify(error)).not.toContain('Bad credentials');
    expect(String(error.message)).not.toContain('tok');
  });

  it('refuses when the named secret is not set, without asking GitHub', async () => {
    let asked = false;
    const fetchWith = (async () => {
      asked = true;
      return reply(200, []);
    }) as unknown as typeof fetch;
    await expect(listGithubReposOfCandidate(candidate, {}, fetchWith)).rejects.toThrow(/GH_TOKEN/);
    expect(asked).toBe(false);
  });
});
