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

console.log("\n" + pass + " passed, " + fail + " failed");
process.exit(fail ? 1 : 0);
