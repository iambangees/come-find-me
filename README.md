# Come Find Me

Two people find each other live. Temporary, mutual, consent-first — not a tracker.

Host taps **Come find me** → gets a 6-letter code, share link and QR. Guest opens
the link and joins. Both share live GPS phone-to-phone (WebRTC via PeerJS
signalling; location is never stored on a server), see each other on an
OpenStreetMap map with a real route (OSRM via routing.openstreetmap.de),
distance + ETA, turn-by-turn steps, optional voice guidance, a proximity radar
for the last metres, and arrival detection. Sessions expire (15 min / 1 hr /
3 hrs) or end instantly from either side. No history is kept.

**Demo mode** simulates a friend walking to you so it can be tested solo —
clearly labelled, nothing shared.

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

Tests: `node test-unit.js` (54) and `node test-browser.js` (33, mocked GPS +
demo mode + routing fixture).

## Publish steps (owner)

1. Create empty public GitHub repo **`come-find-me`** (no README).
2. Tell Muse "done" — it pushes `main` + `gh-pages` subtree, verifies
   https://iambangees.github.io/come-find-me/ live, and adds the hub entry
   (count 37 → 38) + services count.
3. Phone test: open the site, tap **Try the demo** first; then a real session
   with a second phone/person via code or link.

No backend, no secrets, no Worker needed — static site only. Leaflet, PeerJS
and QRCode libraries are vendored in `site/`; map tiles and routing are the
only live external calls (OpenStreetMap attribution shown on the map).
