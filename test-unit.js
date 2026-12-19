/* Come Find Me unit tests — node test-unit.js */
const G = require("./site/geo.js");
let pass = 0, fail = 0;
function ok(name, cond) {
  if (cond) { pass++; console.log("PASS —", name); }
  else { fail++; console.log("FAIL —", name); }
}
function near(a, b, tol) { return Math.abs(a - b) <= tol; }

const lagos = { lat: 6.5244, lng: 3.3792 };
const abuja = { lat: 9.0765, lng: 7.3986 };
const ikeja = { lat: 6.6018, lng: 3.3515 };

// haversine
ok("Lagos–Abuja ~525 km", near(G.haversine(lagos, abuja), 525000, 15000));
ok("same point = 0", G.haversine(lagos, lagos) === 0);
ok("Lagos–Ikeja ~9 km", near(G.haversine(lagos, ikeja), 9200, 1200));
ok("symmetric", near(G.haversine(lagos, abuja), G.haversine(abuja, lagos), 0.001));

// bearing + compass
ok("Lagos→Abuja heads NE", G.compassPoint(G.bearing(lagos, abuja)) === "NE");
ok("due north bearing 0", near(G.bearing(lagos, { lat: 7.5, lng: 3.3792 }), 0, 0.5));
ok("due east bearing 90", near(G.bearing({ lat: 0, lng: 0 }, { lat: 0, lng: 1 }), 90, 0.5));
ok("compass wraps", G.compassPoint(359) === "N" && G.compassPoint(-10) === "N");

// destination + moveToward (demo movement)
const dest = G.destinationPoint(lagos, 0, 1000);
ok("1 km north moves ~0.009° lat", near(dest.lat - lagos.lat, 0.009, 0.001));
ok("destination distance round-trips", near(G.haversine(lagos, dest), 1000, 2));
const stepped = G.moveToward(lagos, ikeja, 500);
ok("moveToward steps 500 m", near(G.haversine(lagos, stepped), 500, 2));
ok("moveToward overshoot lands on target",
  G.haversine(G.moveToward(lagos, ikeja, 999999), ikeja) === 0);

// formatting + ETA
ok("format m", G.formatDistance(340) === "340 m");
ok("format km 1dp", G.formatDistance(5250) === "5.3 km");
ok("format km whole", G.formatDistance(525000) === "525 km");
ok("duration minutes", G.formatDuration(754) === "13 min");
ok("duration hours", G.formatDuration(5400) === "1 hr 30 min");
ok("ETA prefers route duration", G.etaSeconds(10000, 900, "walking") === 900);
ok("ETA walk fallback ~5 km/h", near(G.etaSeconds(5000, null, "walking"), 3571, 60));
ok("ETA drive faster than walk",
  G.etaSeconds(10000, null, "driving") < G.etaSeconds(10000, null, "walking"));

// proximity + radar
ok("arrived ≤25 m", G.proximityLevel(20) === "arrived");
ok("very close ≤60 m", G.proximityLevel(50) === "very-close");
ok("close ≤200 m", G.proximityLevel(150) === "close");
ok("far beyond 1 km", G.proximityLevel(5000) === "far");
ok("hotter when closing", G.hotterColder(200, 180) === "hotter");
ok("colder when retreating", G.hotterColder(180, 200) === "colder");
ok("steady within noise", G.hotterColder(200, 198) === "steady");
ok("vibrate faster when closer",
  G.vibrateIntervalMs(50) < G.vibrateIntervalMs(150) && G.vibrateIntervalMs(500) === 0);

// codes
ok("code is 6 chars from safe alphabet", /^[A-Z0-9]{6}$/.test(G.makeCode()));
ok("code avoids confusing chars", !/[01OIL]/.test(G.makeCode(() => 0.999)));
ok("normalize strips junk", G.normalizeCode(" ab-cd 12 ") === "ABCD12");
ok("peer id from code", G.peerIdFromCode("ABC123") === "come-find-me-abc123");
ok("valid code check", G.isValidCode("ABC123") && !G.isValidCode("ABC12"));

// session expiry
const t0 = 1000000;
ok("not expired inside window", !G.isExpired(t0, 60, t0 + 59 * 60000));
ok("expired after window", G.isExpired(t0, 15, t0 + 16 * 60000));
ok("countdown hours", G.formatCountdown(90 * 60000) === "1h 30m left");
ok("countdown expired", G.formatCountdown(-5) === "expired");

// status
ok("moving by speed", G.movementStatus(2.5, null, Date.now()) === "moving");
ok("still when slow", G.movementStatus(0.1, null, Date.now()) === "still");
ok("ago just now", G.agoText(1000, 2000) === "just now");
ok("ago seconds", G.agoText(0, 30000) === "30s ago");

// route parsing (OSRM fixture)
const fixture = {
  code: "Ok",
  routes: [{
    distance: 1520.4, duration: 1080,
    geometry: { coordinates: [[3.3792, 6.5244], [3.385, 6.53], [3.39, 6.535]] },
    legs: [{ steps: [
      { name: "Marina Road", distance: 400, duration: 300,
        maneuver: { type: "depart", modifier: "northeast", location: [3.3792, 6.5244] } },
      { name: "Broad Street", distance: 700, duration: 500,
        maneuver: { type: "turn", modifier: "left", location: [3.385, 6.53] } },
      { name: "", distance: 420.4, duration: 280,
        maneuver: { type: "arrive", modifier: "right", location: [3.39, 6.535] } }
    ] }]
  }]
};
const route = G.parseRoute(fixture);
ok("route parses distance/duration", route && route.distance === 1520.4 && route.duration === 1080);
ok("route coords flipped to lat/lng", route.coords[0].lat === 6.5244 && route.coords[0].lng === 3.3792);
ok("depart step text", route.steps[0].text === "Head northeast onto Marina Road");
ok("turn step text", route.steps[1].text === "Turn left onto Broad Street");
ok("arrive step text", route.steps[2].text === "You have arrived");
ok("bad route rejected", G.parseRoute({ code: "NoRoute", routes: [] }) === null);
ok("roundabout text", G.maneuverText({ name: "Ring Road",
  maneuver: { type: "roundabout", exit: 2 } }) === "At the roundabout, take exit 2 onto Ring Road");
ok("next step skips depart", G.nextStep(route.steps, lagos).text.indexOf("Turn left") === 0);

// reroute throttle
ok("first route always", G.shouldReroute(0, null, null, 1000, lagos, ikeja) === true);
ok("throttled under 20 s",
  G.shouldReroute(1000, lagos, ikeja, 10000, lagos, ikeja) === false);
ok("reroute when moved >60 m",
  G.shouldReroute(1000, lagos, ikeja, 30000,
    G.destinationPoint(lagos, 0, 200), ikeja) === true);
ok("no reroute when still",
  G.shouldReroute(1000, lagos, ikeja, 30000, lagos, ikeja) === false);
ok("reroute after 2 min regardless",
  G.shouldReroute(1000, lagos, ikeja, 200000, lagos, ikeja) === true);

// ---- connection v2 ----
const C = require("./site/connection.js");
ok("ICE has multiple STUN", C.ICE_SERVERS.length >= 4 &&
  C.ICE_SERVERS.every(s => s.urls.startsWith("stun:")));
ok("ICE includes Google + Cloudflare STUN",
  C.ICE_SERVERS.some(s => s.urls.includes("stun.l.google.com")) &&
  C.ICE_SERVERS.some(s => s.urls.includes("stun.cloudflare.com")));
ok("no dead TURN shipped", !C.ICE_SERVERS.some(s => s.urls.startsWith("turn")));
ok("peerOptions carries ICE config",
  C.peerOptions().config.iceServers === C.ICE_SERVERS);
ok("backoff 1s,2s,4s,8s then cap 15s",
  C.backoffMs(0) === 1000 && C.backoffMs(1) === 2000 &&
  C.backoffMs(2) === 4000 && C.backoffMs(3) === 8000 &&
  C.backoffMs(10) === 15000);
ok("backoff jitter bounded", C.backoffMs(0, 0.999) >= 1000 && C.backoffMs(0, 0.999) < 1500);

// state machine
ok("connecting -> p2p", C.nextConnState("connecting", "conn-open") === "connected-p2p");
ok("connecting -> relay", C.nextConnState("connecting", "relay-ok") === "connected-relay");
ok("relay upgrades to p2p", C.nextConnState("connected-relay", "conn-open") === "connected-p2p");
ok("p2p drop -> reconnecting", C.nextConnState("connected-p2p", "conn-close") === "reconnecting");
ok("stale -> reconnecting", C.nextConnState("connected-p2p", "stale") === "reconnecting");
ok("reconnecting -> relay", C.nextConnState("reconnecting", "relay-ok") === "connected-relay");
ok("waiting -> p2p", C.nextConnState("waiting", "conn-open") === "connected-p2p");
ok("unknown event stays", C.nextConnState("connected-p2p", "bogus") === "connected-p2p");
ok("relay label discloses relay", /via relay/.test(C.connLabel("connected-relay").text) &&
  /deleted/.test(C.connLabel("connected-relay").sub));
ok("p2p label says direct", /directly/.test(C.connLabel("connected-p2p").text));
ok("reconnecting label plain", /reconnecting/.test(C.connLabel("reconnecting").text));

// fallback timing
const t1 = 5000000;
ok("relay starts immediately (instant connect)", C.shouldStartRelay({ mode: "guest", relayActive: false,
  p2pConnected: false, startedAt: t1, now: t1 }));
ok("no relay when P2P connected", !C.shouldStartRelay({ mode: "guest", relayActive: false,
  p2pConnected: true, startedAt: t1, now: t1 + 60000 }));
ok("no relay in demo", !C.shouldStartRelay({ mode: "demo", relayActive: false,
  p2pConnected: false, startedAt: t1, now: t1 + 60000 }));
ok("stale detection", C.isStale(t1, t1 + 14000) && !C.isStale(t1, t1 + 5000) && !C.isStale(null, t1));

// token + persistence
ok("token from bytes hex", C.tokenFromBytes([0, 255, 16]) === "00ff10");
const tok = C.tokenFromBytes(new Array(16).fill(171));
ok("token valid shape", C.isValidToken(tok) && !C.isValidToken("xyz"));
const saved = C.serializeSession({ mode: "guest", code: "ABC234", token: tok,
  startedAt: t1, expiryMin: 60 });
ok("session round-trips", C.parseSession(saved, t1 + 60000).code === "ABC234");
ok("expired session rejected", C.parseSession(saved, t1 + 61 * 60000) === null);
ok("garbage session rejected", C.parseSession("{nope", t1) === null &&
  C.parseSession(JSON.stringify({ mode: "host", code: "ABC234", token: "bad",
    startedAt: t1, expiryMin: 60 }), t1) === null);
ok("persisted session has no position", !/lat|lng/.test(saved));

// relay payload privacy gate
const fakeState = { code: "ABC234", mode: "host", token: tok, name: "Bangees",
  colour: "#2dd4bf", startedAt: t1, expiryMin: 60,
  me: { lat: 6.5, lng: 3.3, acc: 9, speed: 0, ts: t1 } };
ok("position posted from first relay post (token-gated)", C.relayPayload(fakeState, false).lat === 6.5);
ok("position included after other seen", C.relayPayload(fakeState, true).lat === 6.5);
ok("fresh relay pos window", C.isFreshRelayPos({ receivedAt: t1 }, t1 + 5000) &&
  !C.isFreshRelayPos({ receivedAt: t1 }, t1 + 30000));
ok("other role flips", C.otherRole("host") === "guest" && C.otherRole("guest") === "host");

// invite parsing (QR scan / link)
const inv = C.parseInvite("https://iambangees.github.io/come-find-me/?join=abc234&t=" + tok);
ok("parseInvite full link", inv && inv.code === "ABC234" && inv.token === tok);
ok("parseInvite rejects junk", C.parseInvite("hello world") === null && C.parseInvite("") === null);
ok("parseInvite rejects code-only", C.parseInvite("ABC234") === null);
const dl = C.makeDiagLog(3);
dl.add("a", t1); dl.add("b", t1); dl.add("c", t1); dl.add("d", t1);
ok("diag log bounded ring", dl.lines().length === 3 && /d$/.test(dl.lines()[2]));

console.log("\n" + pass + " passed, " + fail + " failed");
process.exit(fail ? 1 : 0);
