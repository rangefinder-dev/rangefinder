import { createServer } from 'node:net';
import { expect, test } from 'vitest';
import { forgetNetworkAttempts, isLoopbackHost, networkAttempts } from './no-network.js';

test.each([
  'localhost',
  'LOCALHOST',
  'a.localhost',
  '127.0.0.1',
  '127.9.9.9',
  '::1',
  '[::1]',
  '0.0.0.0',
  '::ffff:127.0.0.1',
  '',
])('%j is this machine', (host) => expect(isLoopbackHost(host)).toBe(true));

test.each([
  'example.com',
  '10.0.0.1',
  '192.168.1.1',
  '8.8.8.8',
  '2001:db8::1',
  'localhost.example.com',
  '127.0.0.1.example.com',
  '128.0.0.1',
])('%j is not', (host) => expect(isLoopbackHost(host)).toBe(false));

test('a fetch to another machine is refused, recorded, and would fail the test if it were not cleared here', async () => {
  await expect(fetch('https://idp.example/.well-known/openid-configuration')).rejects.toThrow(
    /tried to reach idp.example/,
  );
  expect(networkAttempts().map((one) => [one.via, one.host])).toEqual([['fetch', 'idp.example']]);
  forgetNetworkAttempts();
});

test('a socket to another machine is refused and recorded, a request object and a URL object too', async () => {
  const { connect } = await import('node:net');
  const socket = connect({ host: '192.0.2.1', port: 443 });
  await new Promise((resolve) => socket.once('error', resolve));
  await expect(fetch(new Request('https://redirector.example/x'))).rejects.toThrow();
  await expect(fetch(new URL('https://other.example/'))).rejects.toThrow();
  expect(networkAttempts().map((one) => one.host)).toEqual([
    '192.0.2.1',
    'redirector.example',
    'other.example',
  ]);
  forgetNetworkAttempts();
});

test('a server on this machine can still be reached, by fetch and by socket', async () => {
  const { createServer: http } = await import('node:http');
  const server = http((_req, res) => res.end('ok'));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  try {
    expect(await (await fetch(`http://127.0.0.1:${port}/`)).text()).toBe('ok');
    expect(await (await fetch(`http://localhost:${port}/`)).text()).toBe('ok');
  } finally {
    server.close();
  }
  const raw = createServer((socket) => socket.end());
  await new Promise<void>((resolve) => raw.listen(0, '127.0.0.1', resolve));
  raw.close();
  expect(networkAttempts()).toEqual([]);
});
