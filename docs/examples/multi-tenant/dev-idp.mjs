// A stand-in sign-in provider for trying multi-tenant Rangefinder on your own machine. NOT for
// real use: it signs an assertion for anyone who asks. It needs only Node (no packages).
//
// It serves, over https (Rangefinder only accepts an https key address):
//   GET /<name>/keys                    the public key (a JWKS) of the provider called <name>
//   GET /<name>/token?email=<address>   a signed assertion for that address, valid for an hour
// <name> is any word: each gets its own key, so one tenant's assertion is no good to another's.
// The issuer is https://localhost:<port>/<name> and the audience is "rangefinder-<name>".
//
// Usage: node dev-idp.mjs <cert.pem> <key.pem> [port]     (port defaults to 4500)
import { generateKeyPairSync, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:https';

const [certPath, keyPath, portArg] = process.argv.slice(2);
if (!certPath || !keyPath) {
  console.error('Usage: node dev-idp.mjs <cert.pem> <key.pem> [port]');
  process.exit(2);
}
const port = Number(portArg ?? 4500);
const b64u = (input) => Buffer.from(input).toString('base64url');

const providers = new Map();
function provider(name) {
  let found = providers.get(name);
  if (!found) {
    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const jwk = { ...publicKey.export({ format: 'jwk' }), kid: `${name}-1`, alg: 'ES256', use: 'sig' };
    found = { privateKey, jwk };
    providers.set(name, found);
  }
  return found;
}

function token(name, email) {
  const { privateKey, jwk } = provider(name);
  const now = Math.floor(Date.now() / 1000);
  const head = b64u(JSON.stringify({ alg: 'ES256', typ: 'JWT', kid: jwk.kid }));
  const body = b64u(
    JSON.stringify({
      iss: `https://localhost:${port}/${name}`,
      aud: `rangefinder-${name}`,
      sub: email,
      email,
      email_verified: true,
      name: email.split('@')[0],
      iat: now,
      exp: now + 3600,
    }),
  );
  const signature = sign('sha256', Buffer.from(`${head}.${body}`), {
    key: privateKey,
    dsaEncoding: 'ieee-p1363',
  });
  return `${head}.${body}.${b64u(signature)}`;
}

createServer({ cert: readFileSync(certPath), key: readFileSync(keyPath) }, (req, res) => {
  const url = new URL(req.url ?? '/', `https://localhost:${port}`);
  const [, name, what] = url.pathname.split('/');
  if (name && /^[a-z][a-z0-9-]{0,39}$/.test(name) && what === 'keys') {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ keys: [provider(name).jwk] }));
  } else if (
    name &&
    /^[a-z][a-z0-9-]{0,39}$/.test(name) &&
    what === 'token' &&
    url.searchParams.get('email')
  ) {
    res.setHeader('content-type', 'text/plain');
    res.end(token(name, url.searchParams.get('email')));
  } else {
    res.statusCode = 404;
    res.end('not found');
  }
}).listen(port, '127.0.0.1', () => console.log(`dev-idp listening on https://localhost:${port}`));
