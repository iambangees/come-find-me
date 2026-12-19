/* Come Find Me — pure geo/session helpers (browser + Node tests). */
(function (root, factory) {
  if (typeof module !== "undefined" && module.exports) module.exports = factory();
  else root.CFMGeo = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";
  var R = 6371000;
  function rad(d) { return d * Math.PI / 180; }
  function deg(r) { return r * 180 / Math.PI; }

  function haversine(a, b) {
    var dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
    var s = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
  }
  function bearing(a, b) {
    var y = Math.sin(rad(b.lng - a.lng)) * Math.cos(rad(b.lat));
    var x = Math.cos(rad(a.lat)) * Math.sin(rad(b.lat)) -
      Math.sin(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.cos(rad(b.lng - a.lng));
    return (deg(Math.atan2(y, x)) + 360) % 360;
  }
  var POINTS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
  function compassPoint(brg) { return POINTS[Math.round(((brg % 360) + 360) % 360 / 45) % 8]; }

  function destinationPoint(a, brgDeg, distM) {
    var d = distM / R, br = rad(brgDeg), la1 = rad(a.lat), lo1 = rad(a.lng);
    var la2 = Math.asin(Math.sin(la1) * Math.cos(d) + Math.cos(la1) * Math.sin(d) * Math.cos(br));
    var lo2 = lo1 + Math.atan2(Math.sin(br) * Math.sin(d) * Math.cos(la1),
      Math.cos(d) - Math.sin(la1) * Math.sin(la2));
    return { lat: deg(la2), lng: ((deg(lo2) + 540) % 360) - 180 };
  }
  function moveToward(a, b, distM) {
    var total = haversine(a, b);
    if (total <= distM || total === 0) return { lat: b.lat, lng: b.lng };
    return destinationPoint(a, bearing(a, b), distM);
  }

  function formatDistance(m) {
    if (m == null || !isFinite(m)) return "—";
    if (m < 1000) return Math.round(m) + " m";
    if (m < 10000) return (m / 1000).toFixed(1) + " km";
    return Math.round(m / 1000) + " km";
  }
  function formatDuration(sec) {
    if (sec == null || !isFinite(sec)) return "—";
    if (sec < 60) return "under a minute";
    var min = Math.round(sec / 60);
    if (min < 60) return min + " min";
    var h = Math.floor(min / 60), r = min % 60;
    return h + " hr" + (r ? " " + r + " min" : "");
  }
  /* ETA seconds from route duration if present, else distance / typical speed. */
  function etaSeconds(distanceM, routeDurationSec, mode) {
    if (routeDurationSec && isFinite(routeDurationSec) && routeDurationSec > 0) return routeDurationSec;
    var speed = mode === "driving" ? 11.1 : 1.4; // 40 km/h city, 5 km/h walk
    return distanceM / speed;
  }

  function proximityLevel(m) {
    if (m <= 25) return "arrived";
    if (m <= 60) return "very-close";
    if (m <= 200) return "close";
    if (m <= 1000) return "nearby";
    return "far";
  }
  function hotterColder(prevM, nowM) {
    if (prevM == null) return "steady";
    var diff = prevM - nowM;
    if (diff > 3) return "hotter";
    if (diff < -3) return "colder";
    return "steady";
  }
  function vibrateIntervalMs(m) {
    if (m <= 25) return 0;
    if (m <= 60) return 700;
    if (m <= 120) return 1400;
    if (m <= 200) return 2400;
    return 0;
  }

  var CODE_CHARS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
  function makeCode(rand) {
    rand = rand || Math.random;
    var out = "";
    for (var i = 0; i < 6; i++) out += CODE_CHARS[Math.floor(rand() * CODE_CHARS.length)];
    return out;
  }
  function normalizeCode(s) {
    return String(s || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6);
  }
  function peerIdFromCode(code) { return "come-find-me-" + normalizeCode(code).toLowerCase(); }
  function isValidCode(code) { return /^[A-Z0-9]{6}$/.test(normalizeCode(code)); }

  function sessionRemainingMs(startedAt, expiryMin, now) {
    return startedAt + expiryMin * 60000 - now;
  }
  function isExpired(startedAt, expiryMin, now) {
    return sessionRemainingMs(startedAt, expiryMin, now) <= 0;
  }
  function formatCountdown(ms) {
    if (ms <= 0) return "expired";
    var s = Math.floor(ms / 1000), m = Math.floor(s / 60), h = Math.floor(m / 60);
    if (h > 0) return h + "h " + (m % 60) + "m left";
    if (m > 0) return m + "m " + (s % 60) + "s left";
    return s + "s left";
  }

  function movementStatus(speedMs, lastMoveAt, now) {
    if (speedMs != null && speedMs >= 0.8) return "moving";
    if (lastMoveAt && now - lastMoveAt < 20000) return "moving";
    return "still";
  }
  function agoText(ts, now) {
    var s = Math.max(0, Math.round((now - ts) / 1000));
    if (s < 3) return "just now";
    if (s < 60) return s + "s ago";
    return Math.round(s / 60) + "m ago";
  }

  /* Turn an OSRM route response into display steps. */
  function maneuverText(step) {
    var m = (step && step.maneuver) || {};
    var name = step && step.name ? step.name : "";
    var type = m.type || "", mod = m.modifier || "";
    var road = name ? " onto " + name : "";
    if (type === "depart") return "Head " + compassWord(mod) + road;
    if (type === "arrive") return "You have arrived";
    if (type === "turn") return "Turn " + mod + road;
    if (type === "new name") return "Continue" + road;
    if (type === "continue") return "Continue " + mod + road;
    if (type === "merge") return "Merge " + mod + road;
    if (type === "on ramp") return "Take the ramp " + mod + road;
    if (type === "off ramp") return "Take the exit " + mod + road;
    if (type === "fork") return "Keep " + mod + road;
    if (type === "end of road") return "At the end of the road, turn " + mod + road;
    if (type === "roundabout" || type === "rotary")
      return "At the roundabout, take exit " + (m.exit || "") + road;
    if (type === "roundabout turn") return "At the roundabout, turn " + mod + road;
    return ("Continue " + mod).trim() + road;
  }
  function compassWord(mod) {
    var map = { north: "north", south: "south", east: "east", west: "west",
      northeast: "northeast", northwest: "northwest", southeast: "southeast", southwest: "southwest" };
    return map[mod] || mod || "forward";
  }
  function parseRoute(json) {
    if (!json || json.code !== "Ok" || !json.routes || !json.routes[0]) return null;
    var r = json.routes[0];
    var steps = [];
    (r.legs || []).forEach(function (leg) {
      (leg.steps || []).forEach(function (s) {
        steps.push({
          text: maneuverText(s),
          distance: s.distance || 0,
          duration: s.duration || 0,
          type: (s.maneuver || {}).type || "",
          modifier: (s.maneuver || {}).modifier || "",
          location: s.maneuver && s.maneuver.location
            ? { lng: s.maneuver.location[0], lat: s.maneuver.location[1] } : null
        });
      });
    });
    var coords = (r.geometry && r.geometry.coordinates || []).map(function (c) {
      return { lat: c[1], lng: c[0] };
    });
    return { distance: r.distance || 0, duration: r.duration || 0, steps: steps, coords: coords };
  }
  /* Next meaningful step: first non-depart step whose maneuver point is ahead. */
  function nextStep(steps, myPos) {
    if (!steps || !steps.length) return null;
    for (var i = 0; i < steps.length; i++) {
      var s = steps[i];
      if (s.type === "depart") continue;
      if (!s.location || !myPos) return s;
      if (haversine(myPos, s.location) > 15) return s;
    }
    return steps[steps.length - 1];
  }
  function shouldReroute(lastRouteAt, lastFrom, lastTo, now, from, to) {
    if (!lastRouteAt) return true;
    if (now - lastRouteAt < 20000) return false;
    if (haversine(lastFrom, from) > 60) return true;
    if (haversine(lastTo, to) > 60) return true;
    if (now - lastRouteAt > 120000) return true;
    return false;
  }

  return {
    haversine: haversine, bearing: bearing, compassPoint: compassPoint,
    destinationPoint: destinationPoint, moveToward: moveToward,
    formatDistance: formatDistance, formatDuration: formatDuration,
    etaSeconds: etaSeconds, proximityLevel: proximityLevel,
    hotterColder: hotterColder, vibrateIntervalMs: vibrateIntervalMs,
    makeCode: makeCode, normalizeCode: normalizeCode,
    peerIdFromCode: peerIdFromCode, isValidCode: isValidCode,
    sessionRemainingMs: sessionRemainingMs, isExpired: isExpired,
    formatCountdown: formatCountdown, movementStatus: movementStatus,
    agoText: agoText, maneuverText: maneuverText, parseRoute: parseRoute,
    nextStep: nextStep, shouldReroute: shouldReroute
  };
});
