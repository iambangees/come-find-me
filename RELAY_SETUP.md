# Come Find Me relay — one-time setup (owner, ~3 minutes)

The app tries a direct phone-to-phone link first. When mobile-network NAT
blocks that, it falls back to a tiny relay Worker in this repo
(`relay/worker.js` + `wrangler.toml`). Until the Worker is deployed, the
fallback simply can't answer — direct connections still work, and the app
keeps retrying. Nothing breaks; the relay just isn't live yet.

No KV namespace to create, no secrets to set: positions live in the relay's
memory only and are wiped on session end/expiry.

## Steps

1. **Add the repo to the Cloudflare GitHub App** (this is the step that
   silently blocked DataCheck/EPL Banter auto-deploys):
   - Open https://github.com/settings/installations
   - Tap **Cloudflare Workers and Pages** → **Configure**
   - Under "Repository access" → "Only select repositories", tap
     **Select repositories** and tick **come-find-me**
   - Tap **Save** (GitHub may email a confirm-access code — enter it)
2. **Create the Worker from the repo** in Cloudflare:
   - Open https://dash.cloudflare.com → **Workers & Pages** → **Create**
   - Choose **Import a repository** / **Connect to Git**, pick
     **iambangees/come-find-me**, branch **main**
   - Worker name: **come-find-me-relay** (must match `wrangler.toml` and the
     app's relay address)
   - Deploy command: `npx wrangler deploy` (default is fine)
   - Tap **Save and Deploy**
3. **Verify**: open https://come-find-me-relay.iambangees.workers.dev/ —
   it should show `{"ok":true,"service":"come-find-me-relay","version":2}`.
   Tell Muse "relay done" and it will verify the endpoints live and run a
   two-session relay check.

After this, every push to `main` auto-deploys the relay. Never hand-paste
`relay/worker.js` into the dashboard editor (hand-entered code drifts).

## Optional but recommended: relay mirror on vercel.app

Some Nigerian carrier paths cannot reach `*.workers.dev` from a phone
(seen before in this project family). The app already fails over to
`https://come-find-me-api.vercel.app` after repeated relay failures.
To make that mirror real (one-time, ~2 min in the browser):

1. Vercel dashboard → Add New Project → import `iambangees/come-find-me`
   (or create an empty project named exactly `come-find-me-api`).
2. Add a rewrite/proxy so every path forwards to
   `https://come-find-me-relay.iambangees.workers.dev` preserving method,
   body and the `x-cfm-token` header (a tiny `api/[...path].js` proxy or
   `vercel.json` rewrites to the workers.dev URL both work; rewrites are
   simplest: `{ "rewrites": [{ "source": "/(.*)", "destination":
   "https://come-find-me-relay.iambangees.workers.dev/$1" }] }`).
3. Verify `https://come-find-me-api.vercel.app/` returns the relay health
   JSON. No code change needed — the app picks it up automatically.

Until the mirror exists, failover attempts simply fail and the app keeps
retrying the primary; diagnostics (tap connection status) show which
domain is being tried.
