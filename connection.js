/* Come Find Me — connection logic (browser + Node tests).
   Pure helpers for ICE config, reconnect backoff, the connection state
   machine, relay fallback timing and session persistence (refresh rejoin).

   TURN note (checked 2026-12-19): there is no genuinely free, no-key public
   TURN left that verifies — Metered Open Relay now needs an account API key
   and the legacy shared credentials are dead, freeturn.net is gone. Shipping
   dead TURN entries only slows ICE, so we run multi-STUN direct P2P and fall
   back to our own ephemeral relay (positions only, deleted after) when the
   direct path cannot punch through carrier NAT. */
(function (root, factory) {
  if (typeof module !== "undefined" && module.exports) module.exports = factory();
  else root.CFMConn = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  var ICE_SERVERS = [
    { urls: "stun:stun.l.google.com:19302" },
    { urls: "stun:stun1.l.google.com:19302" },
    { urls: "stun:stun.cloudflare.com:3478" },
    { urls: "stun:global.stun.twilio.com:3478" }
  ];
  function peerOptions() {
    return { config: { iceServers: ICE_SERVERS }, debug: 0 };
  }

  var RELAY_BASE = "https://come-find-me-relay.iambangees.workers.dev";
  var FALLBACK_AFTER_MS = 12000;   // no P2P in 12 s -> start relay
  var HEARTBEAT_MS = 4000;         // ping cadence on the live transport
  var STALE_MS = 13000;            // no sign of life -> treat as dropped
  var RELAY_POLL_MS = 3000;        // relay post+poll cadence
  var DIAL_TIMEOUT_MS = 10000;     // one dial attempt gets 10 s to open

  /* Exponential backoff with optional jitter. attempt 0,1,2... ->
     1s, 2s, 4s, 8s, then capped at 15s. rand in [0,1) adds up to 500ms. */
  function backoffMs(attempt, rand) {
    var base = Math.min(1000 * Math.pow(2, Math.max(0, attempt)), 15000);
    var jitter = Math.floor((rand || 0) * 500);
    return base + jitter;
  }

  /* Connection state machine. States:
     idle, connecting, waiting (host listening), connected-p2p,
     connected-relay, reconnecting, failed, demo, ended */
  var TRANSITIONS = {
    "idle":          { start: "connecting", host: "waiting", demo: "demo" },
    "connecting":    { "conn-open": "connected-p2p", "relay-ok": "connected-relay",
                       "conn-close": "reconnecting", timeout: "reconnecting",
                       fail: "failed", end: "ended" },
    "waiting":       { "conn-open": "connected-p2p", "relay-ok": "connected-relay",
                       end: "ended", fail: "failed" },
    "connected-p2p": { "conn-close": "reconnecting", stale: "reconnecting",
                       end: "ended" },
    "connected-relay": { "conn-open": "connected-p2p", "relay-lost": "reconnecting",
                         stale: "reconnecting", end: "ended" },
    "reconnecting":  { "conn-open": "connected-p2p", "relay-ok": "connected-relay",
                       fail: "failed", end: "ended" },
    "failed":        { start: "connecting", host: "waiting", end: "ended" },
    "demo":          { end: "ended" },
    "ended":         { start: "connecting", host: "waiting", demo: "demo" }
  };
  function nextConnState(current, event) {
    var row = TRANSITIONS[current];
    if (row && row[event]) return row[event];
    return current; // unknown event: stay put, never crash the UI
  }

  /* Plain-language label + tone for each state. Relay use is always
     disclosed, never hidden. */
  function connLabel(stateName, themName) {
    var them = themName || "them";
    switch (stateName) {
      case "connecting":
        return { text: "Connecting…", tone: "wait",
          sub: "Trying a direct phone-to-phone link first." };
      case "waiting":
        return { text: "Waiting for " + them + " to join…", tone: "wait",
          sub: "Share the code or link. Direct link preferred; relay backup arms itself if needed." };
      case "connected-p2p":
        return { text: "Connected directly — sharing live", tone: "ok",
          sub: "Phone-to-phone. Your location touches no server." };
      case "connected-relay":
        return { text: "Connected via relay — sharing live", tone: "ok",
          sub: "Direct link couldn't get through your networks, so positions pass briefly through our relay and are deleted right after. Still trying direct in the background." };
      case "reconnecting":
        return { text: "Connection dropped — reconnecting…", tone: "bad",
          sub: "Keep this screen open. It retries on its own and switches to the relay if direct stays blocked." };
      case "failed":
        return { text: "Couldn't connect", tone: "bad",
          sub: "Check mobile data on both phones, then end and start a fresh session." };
      case "demo":
        return { text: "Demo mode — simulated friend", tone: "ok", sub: "Nothing is shared." };
      default:
        return { text: "Not connected", tone: "wait", sub: "" };
    }
  }

  function shouldStartRelay(opts) {
    if (!opts || opts.mode === "demo" || opts.relayActive) return false;
    if (opts.p2pConnected) return false;
    if (!opts.startedAt) return false;
    return (opts.now - opts.startedAt) >= FALLBACK_AFTER_MS;
  }
  function isStale(lastSeenAt, now) {
    if (!lastSeenAt) return false; // never seen yet is "waiting", not stale
    return (now - lastSeenAt) > STALE_MS;
  }
  function otherRole(role) { return role === "host" ? "guest" : "host"; }

  /* Session token: 16 random bytes -> 32 hex chars. Bytes come from
     crypto.getRandomValues in the app; pure here for tests. */
  function tokenFromBytes(bytes) {
    var out = "";
    for (var i = 0; i < bytes.length; i++)
      out += ("0" + (bytes[i] & 255).toString(16)).slice(-2);
    return out;
  }
  function isValidToken(t) { return /^[a-f0-9]{32}$/.test(String(t || "")); }

  /* Persisted session for refresh rejoin. Never stores positions. */
  function serializeSession(s) {
    return JSON.stringify({
      mode: s.mode, code: s.code, token: s.token,
      startedAt: s.startedAt, expiryMin: s.expiryMin
    });
  }
  function parseSession(json, now) {
    if (!json) return null;
    var s;
    try { s = JSON.parse(json); } catch (e) { return null; }
    if (!s || (s.mode !== "host" && s.mode !== "guest")) return null;
    if (!/^[A-Z0-9]{6}$/.test(String(s.code || ""))) return null;
    if (!isValidToken(s.token)) return null;
    if (!s.startedAt || !s.expiryMin) return null;
    if (s.startedAt + s.expiryMin * 60000 <= now) return null; // expired
    return s;
  }

  /* Relay payload the client posts. Position is included only once the
     other person is known to be in the session (seenOther) — before that
     it is presence only, so a mistyped code never leaks a location. */
  function relayPayload(state, seenOther) {
    var p = {
      code: state.code, role: state.mode, token: state.token,
      name: state.name, colour: state.colour,
      startedAt: state.startedAt, expiryMin: state.expiryMin,
      ts: Date.now()
    };
    if (seenOther && state.me) {
      p.lat = state.me.lat; p.lng = state.me.lng;
      p.acc = state.me.acc; p.speed = state.me.speed;
      p.posTs = state.me.ts;
    }
    return p;
  }
  function isFreshRelayPos(pos, now) {
    return !!(pos && pos.receivedAt && (now - pos.receivedAt) < 20000);
  }

  return {
    ICE_SERVERS: ICE_SERVERS, peerOptions: peerOptions,
    RELAY_BASE: RELAY_BASE,
    FALLBACK_AFTER_MS: FALLBACK_AFTER_MS, HEARTBEAT_MS: HEARTBEAT_MS,
    STALE_MS: STALE_MS, RELAY_POLL_MS: RELAY_POLL_MS,
    DIAL_TIMEOUT_MS: DIAL_TIMEOUT_MS,
    backoffMs: backoffMs, nextConnState: nextConnState, connLabel: connLabel,
    shouldStartRelay: shouldStartRelay, isStale: isStale, otherRole: otherRole,
    tokenFromBytes: tokenFromBytes, isValidToken: isValidToken,
    serializeSession: serializeSession, parseSession: parseSession,
    relayPayload: relayPayload, isFreshRelayPos: isFreshRelayPos
  };
});
