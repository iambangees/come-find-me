# Come Find Me

Two people find each other live. Temporary, mutual, consent-first — not a tracker.
Live: https://iambangees.github.io/come-find-me/

Host taps **Come find me** → gets a 6-letter code, share link (with a private
invite key) and QR. Guest opens the link and joins. Both share live GPS, see
each other on an OpenStreetMap map with a real route (OSRM via
routing.openstreetmap.de), distance + ETA, turn-by-turn steps, optional voice
guidance, a proximity radar for the last metres, and arrival detection.
Sessions expire (15 min / 1 hr / 3 hrs) or end instantly from either side.
No history is kept.

**Demo mode** simulates a friend walking to you so it can be tested solo —
clearly labelled, nothing shared.

## Connection (v2, 2026-12-19)

Direct phone-to-phone WebRTC (PeerJS signalling, multi-STUN ICE: Google ×2,
Cloudflare, Twilio) is always tried first. There is no genuinely free no-key
public TURN left (Metered Open Relay now needs an account API key; legacy
shared credentials are dead — checked 2026-12-19), so instead of shipping
dead TURN entries the app falls back after ~12 s (or immediately on
peer-unavailable/drop) to an ephemeral relay Worker in this repo
(`relay/worker.js`, Durable Object per session, positions in memory only,
90 s TTL, wiped on end/expiry, token-authenticated, rate-limited). The UI
always discloses the live transport ("Connected directly" vs "Connected via
relay — positions pass briefly through our relay and are deleted right
after") and keeps retrying direct in the background, switching back if it
connects. Heartbeat ping + stale detection, exponential-backoff redial
(guest retries until host appears; host can dial back), and refresh rejoin
(session code/role/token persisted locally, never positions).

Relay deploy is a one-time owner step — see `RELAY_SETUP.md`. Until then the
fallback can't answer and direct-only behaviour applies.

Honest limits (also in the UI): keep the screen on during a session (browsers
pause GPS when the phone locks), GPS accuracy is typically 5–20 m in a city,
mobile data is required, and routes come from OpenStreetMap — always watch
the real road.

## Run locally

Serve `site/` over http(s) (GPS + service worker need a secure context;
localhost works):

```
npx serve site
```

Tests: `node test-unit.js` (86), `node test-browser.js` (33, mocked GPS +
demo + routing), `node test-browser-conn.js` (23, mocked PeerJS + relay:
P2P success, fail→relay, drop→reconnect→direct, host incoming, refresh
rejoin), `node test-relay.mjs` (23, relay session state machine).

Leaflet, PeerJS and QRCode libraries are vendored in `site/`; map tiles,
routing, PeerJS signalling and (when needed) the relay are the live external
calls (OpenStreetMap attribution shown on the map).
