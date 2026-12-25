# Run it locally with two hosts

A step-by-step way to see several organisations ("tenants") served by one Rangefinder on your own machine, with no Docker, no real Jira or GitHub and no real sign-in provider. It uses the host names `acme.localhost`, `globex.localhost` and `platform.localhost`, which point at your own machine by themselves. The ideas are in [multi-tenancy.md](multi-tenancy.md); running it for real is in [deploy-multi-tenant.md](deploy-multi-tenant.md).

What you end up with:

- A tenant "acme", listed in a platform file, with its own settings store and its own sign-in.
- A tenant "globex", made through the platform admin API, with its own store and its own sign-in.
- The platform admin on `platform.localhost`, with its own sign-in.
- A stand-in for the sign-in provider ([the example's `dev-idp.mjs`](examples/multi-tenant/dev-idp.mjs)), which signs an assertion for anyone who asks. **It is for this walk-through only.** A tenant may not use the local sign-in that the demo uses, so something must sign people in; this is the smallest thing that does.

Both tenants use the sample data (an in-memory tracker), so every call stays on your machine. The commands were run against the built command line (see "What was checked" at the end).

## What you need

- Node 22 or later, `curl` (7.78 or later, which knows that `*.localhost` is your own machine) and `openssl`.
- The repository, built: `pnpm install --frozen-lockfile && pnpm build` (or just `npx tsc -b`, which is enough for these steps; `pnpm build` also builds the web app).

## 1. A working directory and the command

```bash
export RF=/path/to/rangefinder        # the repository
rf() { node "$RF/packages/cli/dist/bin.js" "$@"; }
mkdir rf-local && cd rf-local && mkdir data
```

## 2. The config files

The example's `local/` directory holds a platform file and one tenant config. Store paths must be absolute, so the copy fills in the directory you are in:

```bash
for f in platform acme; do sed "s#__DIR__#$PWD#g" "$RF/docs/examples/multi-tenant/local/$f.yaml" > "$f.yaml"; done
```

`platform.yaml` lists the platform admin (host `platform.localhost`, person `pat@example.com`) and one tenant, acme (host `acme.localhost`, config `acme.yaml`). The file also sets `limits.allowHosts: [localhost]`: limits are on by default for a platform deployment, and the deny list would otherwise refuse the stand-in sign-in provider, which is on `localhost`. `acme.yaml` is an ordinary config file: sample data, its own sign-in, its own admin `alice@acme.example`, its own store.

## 3. Keys

Each store has a key, and the platform has one that seals the tenants' keys. Keys go in environment variables, never in a file:

```bash
export RANGEFINDER_PLATFORM_KEY=$(rf store new-key)
export ACME_STORE_KEY=$(rf store new-key)
```

Keep these two in your shell for the rest of the steps. If you lose the platform key, make a new `data` directory and start again.

## 4. A certificate and the stand-in sign-in provider

A tenant fetches the public keys of its sign-in provider over https, so the stand-in needs a certificate that Rangefinder will trust. Make a throwaway one, and start the stand-in (leave it running; use a second terminal for the rest or run it with `&`):

```bash
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes \
  -keyout key.pem -out cert.pem -days 7 -subj /CN=localhost -addext subjectAltName=DNS:localhost
node "$RF/docs/examples/multi-tenant/dev-idp.mjs" cert.pem key.pem 4500 &
```

Each provider name is its own: `acme`, `globex` and `platform` each have their own key, so an assertion made for one is refused by the others. A helper to ask for one:

```bash
assert() { curl -sk "https://localhost:4500/$1/token?email=$2"; }   # assert <provider> <email>
```

## 5. Start the server

```bash
NODE_EXTRA_CA_CERTS="$PWD/cert.pem" rf serve --platform platform.yaml &
```

`NODE_EXTRA_CA_CERTS` makes this one process trust the throwaway certificate. It prints `Rangefinder is listening on http://127.0.0.1:4400`. Check it:

```bash
curl -s http://acme.localhost:4400/healthz       # {"status":"ok",...}: the process is up, on any host
curl -s http://acme.localhost:4400/readyz        # {"status":"ready",...}
curl -s http://nobody.localhost:4400/api/me      # {"error":"unknown_tenant"}: no host, no tenant
curl -s http://acme.localhost:4400/api/me        # {"error":"unauthenticated"}: nobody signed in
```

If your `curl` or your system does not resolve `*.localhost`, add `-H "Host: acme.localhost"` to the address `http://127.0.0.1:4400` instead: the server reads only the `Host` header.

## 6. Use the first tenant

Sign in as acme's admin and read the slices, write a setting, and read the audit:

```bash
A="x-proxy-assertion: $(assert acme alice@acme.example)"
curl -s -H "$A" http://acme.localhost:4400/api/me
curl -s -H "$A" http://acme.localhost:4400/api/slices | head -c 300; echo
curl -s -H "$A" -H 'content-type: application/json' -X PUT http://acme.localhost:4400/api/settings/board.limits \
  -d '{"value":{"ready":7,"in-build":4,"in-review":null,"handover":null,"in-testing":3}}' | head -c 120; echo
curl -s -H "$A" http://acme.localhost:4400/api/audit
```

The audit shows alice's change, and says `"tenant":"acme"`. The settings were written to `data/acme.db`, under acme's own key.

## 7. Make the second tenant as the platform admin

Sign in as `pat@example.com` on the platform host, and make globex: its host, its first admin, its sign-in (its own provider, `globex`) and its other settings. No secret is typed here; a setting names the variable that holds one. A tenant made here may name only the variables that `platform.passableEnv` in the platform file lists (none by default; globex below names none).

```bash
P="x-proxy-assertion: $(assert platform pat@example.com)"
curl -s -H "$P" http://platform.localhost:4400/platform-api/me
curl -s -H "$P" -H 'content-type: application/json' -X POST http://platform.localhost:4400/platform-api/tenants -d '{
  "id": "globex", "name": "Globex", "hosts": ["globex.localhost"], "admins": ["grace@globex.example"],
  "identity": {"kind": "trusted-proxy", "header": "x-proxy-assertion",
    "jwksUrl": "https://localhost:4500/globex/keys", "issuer": "https://localhost:4500/globex", "audience": "rangefinder-globex"},
  "config": {"tracker": {"kind": "memory"}, "sourceControl": {"kind": "memory"}, "modules": {"plan": false, "review": false, "boardSummary": true}}
}'; echo
G="x-proxy-assertion: $(assert globex grace@globex.example)"
curl -s -H "$G" http://globex.localhost:4400/api/me
```

No restart was needed: the new host is known at once. Globex has its own store, `data/tenants/globex.db`, and a key of its own, sealed under the platform key.

## 8. Check the walls

Each of these must be refused:

```bash
# acme's admin at globex's host, and the other way: a different provider, a different key.
curl -s -H "$A" http://globex.localhost:4400/api/me                  # {"error":"unauthenticated"}
curl -s -H "$G" http://acme.localhost:4400/api/me                    # {"error":"unauthenticated"}
# a tenant's admin on the platform host: not a platform admin.
curl -s -H "$A" http://platform.localhost:4400/platform-api/tenants  # {"error":"unauthenticated"}
# the platform API on a tenant's host does not exist; the tenant API is not on the platform host.
curl -s -H "$P" http://acme.localhost:4400/platform-api/tenants      # {"error":"not_found"}
curl -s -H "$P" http://platform.localhost:4400/api/me -o /dev/null -w '%{http_code}\n'   # 404
# globex has nothing of acme's settings or audit.
curl -s -H "$G" http://globex.localhost:4400/api/audit               # {"entries":[]}
```

And what the platform admin can see of a tenant is its record only: no slices, settings, secrets or admin addresses:

```bash
curl -s -H "$P" http://platform.localhost:4400/platform-api/tenants
curl -s -H "$P" http://platform.localhost:4400/platform-api/health
```

## 9. Suspend and resume

```bash
curl -s -H "$P" -X POST http://platform.localhost:4400/platform-api/tenants/globex/suspend >/dev/null
curl -s -i -H "$G" http://globex.localhost:4400/api/me | sed -n '1p;$p'     # 503 {"error":"tenant_suspended"}
curl -s -H "$A" http://acme.localhost:4400/api/me | head -c 80; echo        # acme is untouched
curl -s -H "$P" -X POST http://platform.localhost:4400/platform-api/tenants/globex/resume >/dev/null
curl -s -H "$G" http://globex.localhost:4400/api/me | head -c 80; echo      # back, with its data
curl -s -H "$P" "http://platform.localhost:4400/platform-api/audit?limit=5"
```

The platform audit log is also a file, `data/platform-audit.jsonl`. Acme is listed in the platform file, so it is changed by editing the file, not here: `POST .../tenants/acme/suspend` answers `listed_in_file`.

## 10. The command line sees the same

```bash
rf tenants list --platform platform.yaml
```

prints `acme` (from the config file) and `globex` (from the platform store), each with its hosts and whether it has its own store. It reads only the records.

## 11. Optional: let people sign up

To try self-service sign-up, add a section to `platform.yaml` (it needs the `platform` and `store` sections you already have):

```yaml
signup:
  enabled: true
  mode: open
  scheme: http # for this walk-through only
  baseDomain: rf.localhost # no port: see below
```

Host names have no port, so use a base domain that resolves to this machine without one, such as `rf.localhost` (browsers and many systems resolve `*.rf.localhost` to 127.0.0.1), set `host: join.rf.localhost`, and give `secretEnv` a variable holding a random string of 32 characters or more. Restart the server. Then, as a person the stand-in provider knows:

```bash
# the page's token, then the sign-up (csrf comes from the first answer)
curl -s -H "Host: join.rf.localhost" -H "x-proxy-assertion: $ADA" localhost:4400/signup-api/me
curl -s -H "Host: join.rf.localhost" -H "x-proxy-assertion: $ADA" -H "x-csrf-token: <csrf>" \
  -H "content-type: application/json" -d '{"name":"Initech","slug":"initech"}' localhost:4400/signup-api/signup
```

`initech.rf.localhost` is now a tenant with Ada as its first admin. In `approval` mode it answers `tenant_pending` until `rf tenants approve initech --platform platform.yaml`. This part was only run as the test `packages/cli/src/platform-signup-e2e.test.ts` does (fake sign-in, real listening server), not by hand.

## 12. Clean up

```bash
kill %1 %2        # the stand-in and the server, if you started them with & in this shell
cd .. && rm -rf rf-local
```

## Using a browser

The page needs the signed assertion on every request, which a browser does not add by itself: a real deployment has an identity-aware proxy that does it. For this walk-through use `curl`. To see the pages, build the web app (`pnpm build`), start the server with `RANGEFINDER_STATIC_DIR="$RF/packages/web/dist"`, and put something in front that adds the `x-proxy-assertion` header (a browser extension that sets a request header, for example). That was not tried.

## What was checked

The commands above were run, in this order, against the built command line on Linux with Node 22, in a clean directory. The same flow, with fake Jira and GitHub for each tenant, a real listening server and checks that nothing crosses between tenants at every step, is the test `packages/cli/src/platform-e2e.test.ts`. Not tried: a browser, macOS or Windows, a `curl` older than 7.78, and any real provider, proxy or certificate.
