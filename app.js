/* Come Find Me — temporary, mutual, consent-first live location.
   Location travels phone-to-phone over WebRTC when the networks allow it
   (multi-STUN ICE). If carrier NAT blocks the direct path, an ephemeral
   relay carries positions briefly and deletes them after — the UI always
   says which transport is live. No location history is ever stored. */
(function () {
  "use strict";
  var G = window.CFMGeo, I = window.CFMIcons, C = window.CFMConn;
  function $(id) { return document.getElementById(id); }
  I.hydrate(document);

  var COLOURS = ["#2dd4bf", "#f59e0b", "#fb7185", "#60a5fa", "#a78bfa", "#4ade80"];
  var state = {
    mode: null,            // 'host' | 'guest' | 'demo'
    name: localStorage.getItem("cfm-name") || "",
    colour: localStorage.getItem("cfm-colour") || COLOURS[0],
    expiryMin: 60,
    code: null, token: null, startedAt: null,
    peer: null, conn: null, connected: false, // connected = P2P data channel open
    connState: "idle", transport: null,      // 'p2p' | 'relay' | null
    themPeerId: null, lastSeenAt: null, seenOther: false,
    dialAttempt: 0, dialTimer: null, dialTimeout: null,
    heartbeatTimer: null, fallbackTimer: null,
    relayActive: false, relayTimer: null, relaySeenAt: null, relayOkAt: null, relayErr: null,
    sessionStartAt: null, ended: false,
    me: null, them: null,  // {lat,lng,acc,speed,ts,name,colour}
    themName: "Friend", themColour: COLOURS[1],
    watchId: null, demoTimer: null, tickTimer: null, vibTimer: null,
    travelMode: "walking", voice: false,
    route: null, lastRouteAt: 0, lastRouteFrom: null, lastRouteTo: null,
    prevDist: null, arrived: false, arrivalDismissed: false,
    heading: null, lastSpokenStep: "", wakeLock: null,
    demoYou: null, demoThem: null, demoSpeed: 14 // m/s simulated approach
  };

  var diag = C.makeDiagLog(90);
  function dlog(msg) { diag.add(msg); }
  dlog("app loaded");

  /* ---------- small UI helpers ---------- */
  var toastTimer = null;
  function toast(msg) {
    var t = $("toast"); t.textContent = msg; t.classList.remove("hidden");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.classList.add("hidden"); }, 3400);
  }
  function show(id) {
    ["screenHome", "screenWait", "screenLive"].forEach(function (s) {
      $(s).classList.toggle("hidden", s !== id);
    });
    window.scrollTo(0, 0);
  }
  function initials(name) {
    var p = String(name || "?").trim().split(/\s+/);
    return ((p[0] || "?")[0] + (p[1] ? p[1][0] : "")).toUpperCase();
  }
  function speak(text) {
    if (!state.voice || !("speechSynthesis" in window)) return;
    try {
      speechSynthesis.cancel();
      var u = new SpeechSynthesisUtterance(text);
      u.rate = 1.02; speechSynthesis.speak(u);
    } catch (e) { /* voice is best-effort */ }
  }

  /* ---------- home setup ---------- */
  var colourRow = $("colourRow");
  COLOURS.forEach(function (c) {
    var b = document.createElement("button");
    b.type = "button"; b.className = "swatch" + (c === state.colour ? " selected" : "");
    b.style.background = c; b.setAttribute("role", "radio");
    b.setAttribute("aria-label", "Colour " + c);
    b.setAttribute("aria-checked", c === state.colour ? "true" : "false");
    b.onclick = function () {
      state.colour = c; localStorage.setItem("cfm-colour", c);
      colourRow.querySelectorAll(".swatch").forEach(function (s) {
        s.classList.toggle("selected", s === b);
        s.setAttribute("aria-checked", s === b ? "true" : "false");
      });
    };
    colourRow.appendChild(b);
  });
  $("nameInput").value = state.name;
  $("nameInput").addEventListener("input", function () {
    state.name = this.value.trim(); localStorage.setItem("cfm-name", state.name);
  });
  $("expiryRow").querySelectorAll(".chip").forEach(function (chip) {
    chip.onclick = function () {
      state.expiryMin = +chip.getAttribute("data-expiry");
      $("expiryRow").querySelectorAll(".chip").forEach(function (c) {
        c.classList.toggle("selected", c === chip);
      });
    };
  });
  function myName() { return state.name || "Me"; }

  /* ---------- geolocation ---------- */
  function startWatching(onFix, onError) {
    if (!("geolocation" in navigator)) { onError("This browser has no GPS access."); return; }
    state.watchId = navigator.geolocation.watchPosition(function (pos) {
      onFix({
        lat: pos.coords.latitude, lng: pos.coords.longitude,
        acc: Math.round(pos.coords.accuracy || 0),
        speed: pos.coords.speed, ts: Date.now()
      });
    }, function (err) {
      onError(err.code === 1
        ? "Location permission denied. Allow location so you can be found."
        : "GPS signal weak right now — keep trying outdoors.");
    }, { enableHighAccuracy: true, maximumAge: 3000, timeout: 20000 });
  }
  function stopWatching() {
    if (state.watchId != null) navigator.geolocation.clearWatch(state.watchId);
    state.watchId = null;
  }
  async function keepAwake() {
    try {
      if ("wakeLock" in navigator) state.wakeLock = await navigator.wakeLock.request("screen");
    } catch (e) { /* optional */ }
  }
  function releaseAwake() {
    if (state.wakeLock) { state.wakeLock.release().catch(function () {}); state.wakeLock = null; }
  }

  /* ---------- connection v2: P2P first, relay fallback ---------- */
  function loadPeerJS() {
    if (typeof Peer !== "undefined") return Promise.resolve();
    var urls = ["peerjs.min.js",
      "https://cdn.jsdelivr.net/npm/peerjs@1.5.5/dist/peerjs.min.js",
      "https://unpkg.com/peerjs@1.5.5/dist/peerjs.min.js"];
    return new Promise(function (resolve, reject) {
      var i = 0;
      (function next() {
        if (i >= urls.length) return reject(new Error("Connection library failed to load. Check your data and retry."));
        var s = document.createElement("script");
        s.src = urls[i++];
        s.onload = resolve; s.onerror = next;
        document.head.appendChild(s);
      })();
    });
  }
  function makeToken() {
    var bytes = new Uint8Array(16);
    (window.crypto || {}).getRandomValues
      ? crypto.getRandomValues(bytes)
      : bytes.forEach(function (_, i) { bytes[i] = Math.floor(Math.random() * 256); });
    return C.tokenFromBytes(bytes);
  }
  function setConnState(event) {
    state.connState = C.nextConnState(state.connState, event);
    renderConn();
  }
  function renderConn() {
    var label = C.connLabel(state.connState, state.themName);
    setConn(label.text, label.tone === "ok", label.sub);
    var ws = $("waitStatus");
    if (ws && !$("screenWait").classList.contains("hidden"))
      ws.innerHTML = '<span class="pulse-dot"></span> ' + label.text +
        (state.relayOkAt ? " Relay connected — they can join instantly."
         : state.relayErr ? " Relay unreachable, retrying… (tap for details)"
         : state.relayActive ? " Connecting relay…" : "");
  }
  function send(msg) {
    if (state.conn && state.conn.open) { try { state.conn.send(msg); } catch (e) {} }
  }
  function sendHello() {
    send({ t: "hello", name: myName(), colour: state.colour,
      expiryMin: state.expiryMin, startedAt: state.startedAt,
      peerId: state.peer && state.peer.id });
    if (state.me) sendLoc();
  }
  function sendLoc() {
    if (!state.me) return;
    if (state.connected) {
      send({ t: "loc", lat: state.me.lat, lng: state.me.lng, acc: state.me.acc,
        speed: state.me.speed, ts: state.me.ts });
    } else if (state.relayActive) {
      relayPost(); // throttled inside
    }
  }
  function onPeerMessage(msg) {
    if (!msg || !msg.t) return;
    state.lastSeenAt = Date.now();
    if (msg.t === "hello") {
      state.seenOther = true;
      state.themName = msg.name || "Friend";
      state.themColour = msg.colour || COLOURS[1];
      if (msg.peerId) state.themPeerId = msg.peerId;
      if (state.mode === "guest" && msg.startedAt) {
        state.startedAt = msg.startedAt; state.expiryMin = msg.expiryMin || state.expiryMin;
        persistSession();
      }
      refreshPeople(); renderConn();
      toast(state.themName + " joined");
    } else if (msg.t === "loc") {
      state.seenOther = true;
      state.them = { lat: msg.lat, lng: msg.lng, acc: msg.acc, speed: msg.speed, ts: msg.ts || Date.now() };
      onPositions();
    } else if (msg.t === "ping") {
      send({ t: "pong", ts: Date.now() });
    } else if (msg.t === "end") {
      toast(state.themName + " ended the session");
      endSession(false);
    }
  }
  function wireConn(conn) {
    if (state.conn && state.conn !== conn && state.conn.open) {
      try { conn.close(); } catch (e) {} // already have a live channel
      return;
    }
    state.conn = conn;
    conn.on("open", function () {
      dlog("direct P2P channel open");
      clearTimeout(state.dialTimeout);
      state.connected = true;
      state.transport = "p2p";
      state.dialAttempt = 0;
      state.lastSeenAt = Date.now();
      setConnState("conn-open");
      stopRelay(); // direct wins: stop posting positions to the relay
      sendHello();
      if (state.mode === "host") enterLive();
    });
    conn.on("data", onPeerMessage);
    conn.on("close", function () {
      dlog("P2P channel closed");
      if (state.conn === conn) state.conn = null;
      if (state.ended || state.mode === "demo") return;
      var wasConnected = state.connected;
      state.connected = false;
      if (state.transport === "p2p") state.transport = null;
      if (wasConnected || state.seenOther) setConnState("conn-close");
      startRelay(); // keep the session alive while P2P retries
      scheduleDial();
    });
    conn.on("error", function () { /* close handler drives recovery */ });
  }
  function dialTargetId() {
    if (state.mode === "guest") return G.peerIdFromCode(state.code);
    return state.themPeerId; // host can dial back once guest said hello
  }
  function dial() {
    if (state.ended || state.connected || !state.peer || state.peer.destroyed) return;
    var target = dialTargetId();
    if (!target) return;
    try { wireConn(state.peer.connect(target, { reliable: true })); }
    catch (e) { scheduleDial(); return; }
    clearTimeout(state.dialTimeout);
    state.dialTimeout = setTimeout(function () {
      if (!state.connected && state.conn) {
        try { state.conn.close(); } catch (e) {} // close handler reschedules
      }
    }, C.DIAL_TIMEOUT_MS);
  }
  function scheduleDial() {
    if (state.ended || state.connected || state.mode === "demo") return;
    clearTimeout(state.dialTimer);
    var wait = state.transport === "relay"
      ? 20000 + Math.random() * 5000   // relay works; retry direct gently
      : C.backoffMs(state.dialAttempt++, Math.random());
    state.dialTimer = setTimeout(dial, wait);
  }
  function friendlyPeerError(err) {
    var type = err && err.type;
    if (type === "peer-unavailable") return "They haven't opened the session yet — still trying…";
    if (type === "unavailable-id") return "Reclaiming your session code…";
    if (type === "network" || type === "server-error") return "Signalling unreachable — retrying. Check your data.";
    return "Connection hiccup — retrying…";
  }
  function createPeer(id) {
    var peer = id ? new Peer(id, C.peerOptions()) : new Peer(C.peerOptions());
    state.peer = peer;
    peer.on("open", function () {
      dlog("peer signalling open (" + state.mode + ")");
      state.dialAttempt = 0;
      if (state.mode === "guest") { enterLive(); dial(); }
      if (state.mode === "host" && state.seenOther) dial();
      renderConn();
    });
    peer.on("connection", function (conn) { wireConn(conn); });
    peer.on("disconnected", function () {
      if (!state.ended && state.peer && !state.peer.destroyed) {
        try { state.peer.reconnect(); } catch (e) {}
      }
    });
    peer.on("error", function (err) {
      var type = err && err.type;
      dlog("peer error: " + (type || "unknown"));
      if (state.ended) return;
      if (type === "peer-unavailable") {
        // Host not up yet (or refreshed): keep retrying, relay covers us.
        if (!state.seenOther) setConnState("timeout");
        startRelay();
        scheduleDial();
      } else if (type === "unavailable-id") {
        // Refresh rejoin: old registration may linger. Retry with backoff.
        toast(friendlyPeerError(err));
        var retryId = id;
        setTimeout(function () {
          if (!state.ended && state.mode === "host") createPeer(retryId);
        }, C.backoffMs(state.dialAttempt++, Math.random()));
      } else if (type === "network" || type === "server-error" || type === "socket-error" || type === "socket-closed") {
        toast(friendlyPeerError(err));
        startRelay();
        setTimeout(function () {
          if (state.ended) return;
          if (state.peer && !state.peer.destroyed) {
            try { state.peer.reconnect(); } catch (e) {}
          }
          scheduleDial();
        }, C.backoffMs(state.dialAttempt++, Math.random()));
      }
    });
    return peer;
  }
  function startHeartbeat() {
    clearInterval(state.heartbeatTimer);
    state.heartbeatTimer = setInterval(function () {
      if (state.ended || state.mode === "demo") return;
      if (state.connected) send({ t: "ping", ts: Date.now() });
      if (state.seenOther && C.isStale(state.lastSeenAt, Date.now()) &&
          state.transport === "p2p") {
        // Channel looks open but nobody's home: force recovery.
        state.connected = false; state.transport = null;
        if (state.conn) { try { state.conn.close(); } catch (e) {} }
        setConnState("stale");
        startRelay();
        scheduleDial();
      }
    }, C.HEARTBEAT_MS);
  }
  function armFallback() {
    clearTimeout(state.fallbackTimer);
    state.fallbackTimer = setTimeout(function () {
      if (C.shouldStartRelay({ mode: state.mode, relayActive: state.relayActive,
          p2pConnected: state.connected, startedAt: state.sessionStartAt,
          now: Date.now() })) startRelay();
    }, C.FALLBACK_AFTER_MS);
  }

  /* ---------- relay client (instant path; P2P upgrades when it can) ----------
     2026-12-19 debug: relay used to start after 12s, fetch had no timeout,
     a hung POST latched relayPostInFlight forever, and every error was
     swallowed while the UI claimed "Relay backup is on". Now: relay starts
     immediately, every fetch times out at 7s, errors are logged + shown,
     and one POST both sends our position and returns theirs. */
  var relayCycleInFlight = false, lastRelayPostAt = 0, relayFailStreak = 0, relayBaseIdx = 0;
  function relayFetch(path, opts) {
    opts = opts || {};
    opts.headers = Object.assign({ "Content-Type": "application/json",
      "x-cfm-token": state.token || "" }, opts.headers || {});
    var ctrl = ("AbortController" in window) ? new AbortController() : null;
    if (ctrl) {
      opts.signal = ctrl.signal;
      setTimeout(function () { try { ctrl.abort(); } catch (e) {} }, 7000);
    }
    var t0 = Date.now();
    return fetch(C.RELAY_BASES[relayBaseIdx % C.RELAY_BASES.length] + path, opts).then(function (r) {
      return r.json().catch(function () { return { ok: false }; })
        .then(function (j) {
          j._status = r.status; j._ms = Date.now() - t0;
          if (r.ok && j.ok) {
            if (!state.relayOkAt) dlog("relay reachable (" + j._ms + "ms)");
            state.relayOkAt = Date.now(); state.relayErr = null;
            relayFailStreak = 0;
          } else {
            state.relayErr = "HTTP " + r.status;
            dlog("relay " + path.split("?")[0] + " -> HTTP " + r.status +
              (j.error ? " " + j.error : ""));
          }
          return j;
        });
    }).catch(function (e) {
      state.relayErr = (e && e.name === "AbortError") ? "timeout" : "network";
      relayFailStreak++;
      if (relayFailStreak <= 3 || relayFailStreak % 10 === 0)
        dlog("relay " + path.split("?")[0] + " failed: " + state.relayErr +
          " (streak " + relayFailStreak + ")");
      if (relayFailStreak >= 3 && C.RELAY_BASES.length > 1) {
        relayBaseIdx = (relayBaseIdx + 1) % C.RELAY_BASES.length;
        relayFailStreak = 0;
        dlog("relay failing over to " + C.RELAY_BASES[relayBaseIdx].split("//")[1]);
      }
      renderConn();
      throw e;
    });
  }
  function startRelay() {
    if (state.relayActive || state.ended || state.mode === "demo" || !state.code) return;
    state.relayActive = true;
    dlog("relay starting (" + state.mode + ")");
    renderConn();
    relayCycle();
    clearInterval(state.relayTimer);
    state.relayTimer = setInterval(relayCycle, C.RELAY_POLL_MS);
  }
  function stopRelay() {
    if (state.relayActive) dlog("relay stopped (direct P2P live)");
    state.relayActive = false;
    clearInterval(state.relayTimer);
    if (state.transport === "relay") state.transport = null;
  }
  function relayPost() { relayCycle(); } // sendLoc hook; cycle does post+poll
  function handleRelayOther(j) {
    if (!j || !j.ok) return;
    if (j.ended) {
      toast(state.themName + " ended the session");
      endSession(false);
      return;
    }
    var other = j.other;
    if (!other) return;
    state.lastSeenAt = Date.now();
    state.relaySeenAt = Date.now();
    if (!state.seenOther) {
      state.seenOther = true;
      dlog("other person seen via relay");
      toast((other.name || "Friend") + " joined");
    }
    state.themName = other.name || state.themName;
    state.themColour = other.colour || state.themColour;
    if (other.peerId && other.peerId !== state.themPeerId) {
      state.themPeerId = other.peerId;
      if (!state.connected) dial(); // try upgrading to direct, either side
    }
    if (state.mode === "guest" && other.startedAt) {
      state.startedAt = other.startedAt;
      state.expiryMin = other.expiryMin || state.expiryMin;
      persistSession();
    }
    refreshPeople();
    if (other.lat != null && other.lng != null) {
      state.them = { lat: other.lat, lng: other.lng, acc: other.acc,
        speed: other.speed, ts: other.posTs || other.receivedAt };
    }
    if (!state.connected) {
      state.transport = "relay";
      setConnState("relay-ok");
      if (state.mode === "host") enterLive();
      onPositions();
    }
  }
  function relayCycle() {
    if (!state.relayActive || state.ended || relayCycleInFlight) return;
    if (Date.now() - lastRelayPostAt < 900) return;
    lastRelayPostAt = Date.now();
    relayCycleInFlight = true;
    var payload = C.relayPayload({
      code: state.code, mode: state.mode, token: state.token,
      name: myName(), colour: state.colour,
      startedAt: state.startedAt, expiryMin: state.expiryMin, me: state.me,
      peerId: state.peer && state.peer.id
    }, state.seenOther);
    relayFetch("/api/pos", { method: "POST", body: JSON.stringify(payload) })
      .then(function (j) {
        if (j && j.ok && !("other" in j)) {
          // Relay v2 (pre-deploy) doesn't return the other side on POST:
          // fall back to a GET poll so old/new combos always meet.
          return relayFetch("/api/pos?code=" + encodeURIComponent(state.code) +
            "&role=" + state.mode, { method: "GET" }).then(handleRelayOther);
        }
        handleRelayOther(j);
      })
      .catch(function () { /* logged in relayFetch; next cycle retries */ })
      .then(function () { relayCycleInFlight = false; });
  }
  function relayEnd() {
    if (!state.code || !state.token) return;
    relayFetch("/api/end", { method: "POST", body: JSON.stringify({
      code: state.code, role: state.mode, token: state.token }) })
      .catch(function () {});
  }

  /* ---------- session lifecycle ---------- */
  function persistSession() {
    if (state.mode === "demo" || !state.code) return;
    try {
      localStorage.setItem("cfm-session", C.serializeSession({
        mode: state.mode, code: state.code, token: state.token,
        startedAt: state.startedAt, expiryMin: state.expiryMin }));
    } catch (e) {}
  }
  function clearPersisted() {
    try { localStorage.removeItem("cfm-session"); } catch (e) {}
    var b = $("rejoinBanner"); if (b) b.classList.add("hidden");
  }
  function beginSession(mode, code, token, startedAt, expiryMin) {
    state.mode = mode; state.code = code; state.token = token || null;
    state.startedAt = startedAt || Date.now();
    if (expiryMin) state.expiryMin = expiryMin;
    state.sessionStartAt = Date.now();
    state.ended = false; state.seenOther = false; state.lastSeenAt = null;
    state.transport = null; state.connected = false; state.dialAttempt = 0;
    state.themPeerId = null; state.relayActive = false; state.relayOkAt = null; state.relayErr = null; relayFailStreak = 0;
    state.connState = mode === "host" ? "waiting" : mode === "demo" ? "demo" : "connecting";
    state.arrived = false; state.arrivalDismissed = false; state.prevDist = null;
    state.route = null; state.lastRouteAt = 0;
    keepAwake();
    clearInterval(state.tickTimer);
    state.tickTimer = setInterval(tick, 1000);
    if (mode !== "demo") { persistSession(); startHeartbeat(); startRelay(); }
    renderConn();
  }
  function endSession(notifyPeer) {
    if (notifyPeer) { send({ t: "end" }); relayEnd(); }
    state.ended = true;
    stopWatching(); stopRelay();
    clearInterval(state.demoTimer); clearInterval(state.tickTimer);
    clearInterval(state.vibTimer); clearInterval(state.heartbeatTimer);
    clearTimeout(state.dialTimer); clearTimeout(state.dialTimeout);
    clearTimeout(state.fallbackTimer);
    if (state.conn) { try { state.conn.close(); } catch (e) {} }
    if (state.peer) { try { state.peer.destroy(); } catch (e) {} }
    state.peer = null; state.conn = null; state.connected = false;
    state.me = null; state.them = null; state.mode = null; state.route = null;
    state.code = null; state.token = null; state.transport = null;
    state.connState = "idle"; state.seenOther = false;
    clearPersisted();
    releaseAwake();
    if ("speechSynthesis" in window) speechSynthesis.cancel();
    $("radarOverlay").classList.add("hidden");
    $("arrivalOverlay").classList.add("hidden");
    $("demoBadge").classList.add("hidden");
    show("screenHome");
  }
  function tick() {
    if (!state.startedAt) return;
    var remain = G.sessionRemainingMs(state.startedAt, state.expiryMin, Date.now());
    var clock = $("sessionClock");
    if (clock) clock.textContent = G.formatCountdown(remain);
    var we = $("waitExpiry");
    if (we && !$("screenWait").classList.contains("hidden"))
      we.textContent = "Session " + G.formatCountdown(remain) + " — then sharing stops automatically.";
    if (remain <= 0) { toast("Session expired — sharing stopped"); endSession(true); return; }
    refreshStatuses();
  }

  /* ---------- host / guest ---------- */
  function showWait(code, token) {
    $("shareCode").textContent = code;
    var link = location.origin + location.pathname + "?join=" + code + "&t=" + token;
    state.shareLink = link;
    $("qrBox").innerHTML = "";
    try {
      var qr = qrcode(0, "M");
      qr.addData(link); qr.make();
      $("qrBox").innerHTML = qr.createSvgTag({ cellSize: 5, margin: 10, scalable: true });
      dlog("invite QR rendered");
    } catch (e) {
      dlog("QR render failed: " + e.message);
      $("qrBox").textContent = "QR unavailable — use the link below";
    }
    var lf = $("shareLinkField");
    if (lf) lf.value = link;
    show("screenWait");
    renderConn();
  }
  function watchAndShare() {
    startWatching(function (fix) { state.me = fix; sendLoc(); onPositions(); },
      function (msg) { toast(msg); });
  }
  async function startHost(existing) {
    await loadPeerJS();
    var code = existing ? existing.code : G.makeCode();
    var token = existing ? existing.token : makeToken();
    beginSession("host", code, token,
      existing ? existing.startedAt : null,
      existing ? existing.expiryMin : null);
    showWait(code, token);
    watchAndShare();
    createPeer(G.peerIdFromCode(code));
  }
  $("btnHost").onclick = async function () {
    this.disabled = true;
    try { await startHost(null); }
    catch (e) { toast(e.message); endSession(false); }
    this.disabled = false;
  };
  $("btnCopyLink").onclick = async function () {
    try { await navigator.clipboard.writeText(state.shareLink); toast("Link copied"); }
    catch (e) { toast(state.shareLink); }
  };
  $("btnShareLink").onclick = async function () {
    var text = "Come find me — open this link and I'll guide you to me live: " + state.shareLink +
      " (code " + state.code + ")";
    if (navigator.share) { try { await navigator.share({ title: "Come Find Me", text: text }); } catch (e) {} }
    else { try { await navigator.clipboard.writeText(text); toast("Invite copied"); } catch (e) { toast(text); } }
  };
  $("btnCancelWait").onclick = function () { endSession(true); };
  $("btnWaitBack").onclick = function () { endSession(true); };

  async function startGuest(code, token, existing) {
    await loadPeerJS();
    beginSession("guest", code, token,
      existing ? existing.startedAt : null,
      existing ? existing.expiryMin : null);
    enterLive();
    watchAndShare();
    createPeer(null);
  }
  async function join(code, token) {
    code = G.normalizeCode(code);
    if (!G.isValidCode(code)) { toast("Enter the full 6-letter code"); return; }
    if (!C.isValidToken(token)) {
      toast("Open the full invite link they sent — the code alone can't join safely.");
      return;
    }
    $("btnJoin").disabled = true;
    try { await startGuest(code, token, null); }
    catch (e) { toast(e.message); endSession(false); }
    $("btnJoin").disabled = false;
  }
  $("btnJoin").onclick = function () { join($("joinCode").value, state.inviteToken); };
  $("joinCode").addEventListener("input", function () {
    this.value = G.normalizeCode(this.value);
  });

  /* ---------- demo ---------- */
  $("btnDemo").onclick = function () {
    beginSession("demo", null);
    state.themName = "Demo friend"; state.themColour = COLOURS[1];
    $("demoBadge").classList.remove("hidden");
    enterLive();
    renderConn();
    var started = false;
    function startDemo(you) {
      if (started) return; started = true;
      state.demoYou = you;
      state.me = { lat: you.lat, lng: you.lng, acc: 8, speed: 0, ts: Date.now() };
      // Friend starts ~1.4 km away, walks/drives the route toward you.
      state.demoThem = G.destinationPoint(you, 215, 1400);
      state.them = { lat: state.demoThem.lat, lng: state.demoThem.lng, acc: 10, speed: state.demoSpeed, ts: Date.now() };
      onPositions(true);
      clearInterval(state.demoTimer);
      state.demoTimer = setInterval(function () {
        var target = state.demoYou;
        var next = state.route && state.route.coords.length > 2
          ? stepAlongRoute(state.demoThem, state.demoSpeed)
          : G.moveToward(state.demoThem, target, state.demoSpeed);
        state.demoThem = next;
        state.them = { lat: next.lat, lng: next.lng, acc: 9, speed: state.demoSpeed, ts: Date.now() };
        if (G.haversine(next, target) < 4) clearInterval(state.demoTimer);
        onPositions();
      }, 1000);
    }
    // Use real GPS for "you" if allowed; else a labelled Lagos stand-in.
    var fallback = setTimeout(function () {
      startDemo({ lat: 6.5244, lng: 3.3792 });
      toast("Demo: using a Lagos stand-in for your position");
    }, 3500);
    if ("geolocation" in navigator) {
      navigator.geolocation.getCurrentPosition(function (pos) {
        clearTimeout(fallback);
        startDemo({ lat: pos.coords.latitude, lng: pos.coords.longitude });
      }, function () { /* fallback timer handles it */ },
      { enableHighAccuracy: true, timeout: 3000 });
    }
  };
  function stepAlongRoute(from, distM) {
    var coords = state.route.coords; // route runs me -> them; friend walks it backwards
    var remaining = distM, cur = from;
    for (var i = coords.length - 1; i > 0 && remaining > 0; i--) {
      var segEnd = coords[i - 1];
      var segLen = G.haversine(cur, segEnd);
      if (segLen <= remaining) { remaining -= segLen; cur = segEnd; }
      else { cur = G.moveToward(cur, segEnd, remaining); remaining = 0; }
    }
    return cur;
  }

  /* ---------- map ---------- */
  var map = null, meMarker = null, themMarker = null, meCircle = null, themCircle = null,
      routeLine = null, fittedOnce = false;
  function pinIcon(colour, label) {
    return L.divIcon({
      className: "cfm-marker", iconSize: [38, 38], iconAnchor: [19, 36],
      html: '<div class="marker-pin" style="background:' + colour + '"><span>' + label + "</span></div>"
    });
  }
  function ensureMap() {
    if (map) { setTimeout(function () { map.invalidateSize(); }, 60); return; }
    map = L.map("map", { zoomControl: false, attributionControl: true })
      .setView([6.5244, 3.3792], 13);
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
    }).addTo(map);
  }
  function enterLive() {
    show("screenLive");
    ensureMap();
    fittedOnce = false;
    refreshPeople();
    renderConn();
  }
  function upsertMarker(which, pos, colour, label) {
    var marker = which === "me" ? meMarker : themMarker;
    var circle = which === "me" ? meCircle : themCircle;
    if (!marker) {
      marker = L.marker([pos.lat, pos.lng], { icon: pinIcon(colour, label) }).addTo(map);
      circle = L.circle([pos.lat, pos.lng], {
        radius: pos.acc || 15, color: colour, weight: 1, fillColor: colour, fillOpacity: 0.14
      }).addTo(map);
      if (which === "me") { meMarker = marker; meCircle = circle; }
      else { themMarker = marker; themCircle = circle; }
    } else {
      marker.setLatLng([pos.lat, pos.lng]);
      marker.setIcon(pinIcon(colour, label));
      circle.setLatLng([pos.lat, pos.lng]);
      circle.setRadius(pos.acc || 15);
    }
  }

  /* ---------- routing ---------- */
  var routeInFlight = false;
  function fetchRoute() {
    if (!state.me || !state.them || routeInFlight) return;
    var now = Date.now();
    if (!G.shouldReroute(state.lastRouteAt, state.lastRouteFrom, state.lastRouteTo, now, state.me, state.them)) return;
    routeInFlight = true;
    var base = state.travelMode === "driving"
      ? "https://routing.openstreetmap.de/routed-car/route/v1/driving/"
      : "https://routing.openstreetmap.de/routed-foot/route/v1/driving/";
    var url = base + state.me.lng + "," + state.me.lat + ";" + state.them.lng + "," + state.them.lat +
      "?overview=full&geometries=geojson&steps=true";
    fetch(url).then(function (r) { return r.json(); }).then(function (json) {
      var route = G.parseRoute(json);
      if (route) {
        state.route = route;
        state.lastRouteAt = Date.now();
        state.lastRouteFrom = { lat: state.me.lat, lng: state.me.lng };
        state.lastRouteTo = { lat: state.them.lat, lng: state.them.lng };
        drawRoute(); refreshGuidance();
      }
    }).catch(function () { /* straight-line fallback stays */ })
      .then(function () { routeInFlight = false; });
  }
  function drawRoute() {
    if (!map || !state.route) return;
    var latlngs = state.route.coords.map(function (c) { return [c.lat, c.lng]; });
    if (routeLine) routeLine.setLatLngs(latlngs);
    else routeLine = L.polyline(latlngs, { color: "#2dd4bf", weight: 5, opacity: 0.9 }).addTo(map);
  }
  function refreshGuidance() {
    var banner = $("turnBanner");
    if (!state.me || !state.them) { banner.classList.add("hidden"); return; }
    var dist = G.haversine(state.me, state.them);
    banner.classList.remove("hidden");
    if (dist <= 25) {
      $("turnIcon").innerHTML = I.icon("flag", 30);
      $("turnText").textContent = "You're here — look around";
      $("turnSub").textContent = state.themName + " is within " + G.formatDistance(dist);
      return;
    }
    var step = state.route ? G.nextStep(state.route.steps, state.me) : null;
    if (step) {
      var icon = step.modifier && step.modifier.indexOf("left") > -1 ? "turnLeft"
        : step.modifier && step.modifier.indexOf("right") > -1 ? "turnRight" : "arrowUp";
      $("turnIcon").innerHTML = I.icon(icon, 30);
      $("turnText").textContent = step.text;
      var stepDist = step.location ? G.haversine(state.me, step.location) : step.distance;
      $("turnSub").textContent = "in " + G.formatDistance(stepDist) + " · " +
        G.formatDistance(state.route.distance) + " total";
      if (stepDist < 120 && state.lastSpokenStep !== step.text) {
        state.lastSpokenStep = step.text;
        speak(step.text + " in " + G.formatDistance(stepDist));
      }
    } else {
      $("turnIcon").innerHTML = I.icon("navigation", 30);
      $("turnText").textContent = "Head " + G.compassPoint(G.bearing(state.me, state.them)) +
        " toward " + state.themName;
      $("turnSub").textContent = G.formatDistance(dist) + " away (straight line)";
    }
    var list = $("stepsList");
    list.innerHTML = "";
    (state.route ? state.route.steps : []).forEach(function (s) {
      var li = document.createElement("li");
      li.innerHTML = "<b></b> · " + G.formatDistance(s.distance);
      li.querySelector("b").textContent = s.text;
      list.appendChild(li);
    });
  }

  /* ---------- live updates ---------- */
  function setConn(text, ok, sub) {
    var el = $("connStatus");
    el.innerHTML = '<span class="conn-dot"></span>';
    el.appendChild(document.createTextNode(text));
    el.className = "conn " + (ok ? "ok" : state.connState === "connecting" ||
      state.connState === "waiting" ? "wait" : "bad");
    var subEl = $("connSub");
    if (subEl) subEl.textContent = sub || "";
  }
  function refreshPeople() {
    $("meName").textContent = myName();
    $("themName").textContent = state.themName;
    var me = $("meAvatar"), them = $("themAvatar");
    me.textContent = initials(myName()); me.style.background = state.colour;
    them.textContent = initials(state.themName); them.style.background = state.themColour;
  }
  function statusText(pos) {
    if (!pos) return "waiting…";
    var move = G.movementStatus(pos.speed, null, Date.now());
    return (move === "moving" ? "Moving" : "Still") + " · ±" + (pos.acc || "?") + " m · " +
      G.agoText(pos.ts, Date.now());
  }
  function refreshStatuses() {
    if ($("screenLive").classList.contains("hidden")) return;
    $("meStatus").textContent = state.me ? statusText(state.me) : "locating…";
    $("themStatus").textContent = state.them ? statusText(state.them) : "waiting for location…";
  }
  function onPositions(forceFit) {
    if ($("screenLive").classList.contains("hidden")) return;
    ensureMap();
    if (state.me) upsertMarker("me", state.me, state.colour, initials(myName()));
    if (state.them) upsertMarker("them", state.them, state.themColour, initials(state.themName));
    if (state.me && state.them) {
      var dist = G.haversine(state.me, state.them);
      $("distText").textContent = G.formatDistance(dist);
      var eta = G.etaSeconds(state.route ? state.route.distance : dist,
        state.route ? state.route.duration : null, state.travelMode);
      $("etaText").textContent = dist <= 25 ? "arrived" :
        G.formatDuration(eta) + " · " + (state.travelMode === "driving" ? "drive" : "walk");
      if (!fittedOnce || forceFit) {
        fittedOnce = true;
        map.fitBounds(L.latLngBounds(
          [state.me.lat, state.me.lng], [state.them.lat, state.them.lng]).pad(0.25));
      }
      fetchRoute();
      refreshGuidance();
      updateRadar(dist);
      if (dist <= 25 && !state.arrived) {
        state.arrived = true;
        if (!state.arrivalDismissed) {
          $("arrivalTitle").textContent = "You found each other!";
          $("arrivalOverlay").classList.remove("hidden");
          if (navigator.vibrate) navigator.vibrate([120, 60, 120, 60, 240]);
          speak("You found each other");
        }
      }
      if (dist > 60) { state.arrived = false; }
      state.prevDist = dist;
    }
    refreshStatuses();
  }

  /* ---------- radar ---------- */
  function updateRadar(dist) {
    if ($("radarOverlay").classList.contains("hidden")) return;
    if (dist == null && state.me && state.them) dist = G.haversine(state.me, state.them);
    if (dist == null) return;
    $("radarDist").textContent = G.formatDistance(dist);
    var trend = G.hotterColder(state.prevDist, dist);
    $("radarHint").textContent = dist <= 25 ? "Right here — look up!"
      : trend === "hotter" ? "Getting hotter — keep going"
      : trend === "colder" ? "Colder — wrong way, turn around"
      : "Walk toward the arrow";
    if (state.me && state.them) {
      var brg = G.bearing(state.me, state.them);
      var rel = state.heading != null ? brg - state.heading : brg;
      $("radarArrow").style.transform =
        "translate(-50%,-130%) rotate(" + rel + "deg)";
    }
    clearInterval(state.vibTimer);
    var interval = G.vibrateIntervalMs(dist);
    if (interval && navigator.vibrate) {
      state.vibTimer = setInterval(function () { navigator.vibrate(60); }, interval);
    }
  }
  $("btnRadar").onclick = function () {
    $("radarOverlay").classList.remove("hidden");
    if (window.DeviceOrientationEvent && typeof DeviceOrientationEvent.requestPermission === "function") {
      DeviceOrientationEvent.requestPermission().catch(function () {});
    }
    updateRadar();
  };
  $("btnRadarClose").onclick = function () {
    $("radarOverlay").classList.add("hidden");
    clearInterval(state.vibTimer);
  };
  window.addEventListener("deviceorientationabsolute", function (e) {
    if (e.alpha != null) { state.heading = (360 - e.alpha) % 360; updateRadar(); }
  });
  window.addEventListener("deviceorientation", function (e) {
    if (e.webkitCompassHeading != null) { state.heading = e.webkitCompassHeading; updateRadar(); }
  });

  /* ---------- live controls ---------- */
  function setMode(mode) {
    state.travelMode = mode;
    $("modeWalk").classList.toggle("selected", mode === "walking");
    $("modeDrive").classList.toggle("selected", mode === "driving");
    $("modeWalk").setAttribute("aria-pressed", mode === "walking" ? "true" : "false");
    $("modeDrive").setAttribute("aria-pressed", mode === "driving" ? "true" : "false");
    state.lastRouteAt = 0; state.route = null;
    fetchRoute(); onPositions();
  }
  $("modeWalk").onclick = function () { setMode("walking"); };
  $("modeDrive").onclick = function () { setMode("driving"); };
  $("btnVoice").onclick = function () {
    state.voice = !state.voice;
    this.setAttribute("aria-pressed", state.voice ? "true" : "false");
    this.innerHTML = I.icon(state.voice ? "volume" : "volumeOff", 20);
    toast(state.voice ? "Voice guidance on" : "Voice guidance off");
    if (state.voice) speak("Voice guidance on");
  };
  $("btnSteps").onclick = function () {
    var p = $("stepsPanel");
    var open = p.classList.toggle("hidden") === false;
    this.setAttribute("aria-expanded", open ? "true" : "false");
    refreshGuidance();
  };
  $("btnRecentre").onclick = function () {
    if (map && state.me && state.them) {
      map.fitBounds(L.latLngBounds(
        [state.me.lat, state.me.lng], [state.them.lat, state.them.lng]).pad(0.25));
    } else if (map && state.me) map.setView([state.me.lat, state.me.lng], 16);
  };
  $("btnEnd").onclick = function () { toast("Session ended — sharing stopped"); endSession(true); };
  $("btnArrivalKeep").onclick = function () {
    state.arrivalDismissed = true;
    $("arrivalOverlay").classList.add("hidden");
  };
  $("btnArrivalEnd").onclick = function () { endSession(true); };

  /* ---------- deep link, refresh rejoin + PWA ---------- */
  var params = new URLSearchParams(location.search);
  var joinParam = params.get("join");
  state.inviteToken = params.get("t") || null;
  if (joinParam) {
    $("joinCode").value = G.normalizeCode(joinParam);
    $("joinHint").textContent = C.isValidToken(state.inviteToken)
      ? "Invite link recognised — joining you now…"
      : "This link is missing its invite key. Ask them to share the full link again, or scan their QR.";
    if (C.isValidToken(state.inviteToken)) {
      dlog("invite link opened, auto-joining");
      setTimeout(function () { join(joinParam, state.inviteToken); }, 350);
    }
  }
  // Refresh / accidental close: offer to rejoin the same session.
  var savedSession = null;
  try { savedSession = C.parseSession(localStorage.getItem("cfm-session"), Date.now()); }
  catch (e) {}
  if (savedSession && !joinParam) {
    var remain = G.formatCountdown(
      G.sessionRemainingMs(savedSession.startedAt, savedSession.expiryMin, Date.now()));
    $("rejoinText").textContent = "Session " + savedSession.code + " is still open (" +
      remain + "). Rejoin where you left off?";
    $("rejoinBanner").classList.remove("hidden");
    $("btnRejoin").onclick = async function () {
      $("rejoinBanner").classList.add("hidden");
      try {
        if (savedSession.mode === "host") await startHost(savedSession);
        else await startGuest(savedSession.code, savedSession.token, savedSession);
      } catch (e) { toast(e.message); endSession(false); }
    };
    $("btnDiscardSession").onclick = function () { clearPersisted(); };
  } else if (!savedSession) {
    try { localStorage.removeItem("cfm-session"); } catch (e) {}
  }
  if ("serviceWorker" in navigator && location.protocol.indexOf("http") === 0) {
    navigator.serviceWorker.register("sw.js", { updateViaCache: "none" }).then(function (r) { r.update().catch(function () {}); }).catch(function () {});
  }
  document.addEventListener("visibilitychange", function () {
    if (!document.hidden && state.mode) {
      keepAwake(); sendLoc();
      if (!state.connected && state.mode !== "demo") { dial(); relayCycle(); }
    }
  });
  window.addEventListener("online", function () {
    if (state.mode && state.mode !== "demo" && !state.connected) {
      dial(); relayCycle();
    }
  });

  /* ---------- diagnostics panel (tap connection status) ---------- */
  function openDiag() {
    var lines = diag.lines();
    $("diagLog").textContent = lines.length ? lines.join("\n") : "No events yet.";
    $("diagSummary").textContent =
      "State: " + state.connState + " · transport: " + (state.transport || "none") +
      " · relay: " + (state.relayOkAt ? "reachable" : state.relayErr || "not yet") +
      " · seen other: " + (state.seenOther ? "yes" : "no") +
      " · GPS: " + (state.me ? "±" + state.me.acc + "m" : "no fix");
    $("diagOverlay").classList.remove("hidden");
  }
  $("connStatus").addEventListener("click", openDiag);
  $("waitStatus").addEventListener("click", openDiag);
  $("btnDiagClose").onclick = function () { $("diagOverlay").classList.add("hidden"); };
  $("btnDiagCopy").onclick = async function () {
    var text = $("diagSummary").textContent + "\n" + diag.text();
    try { await navigator.clipboard.writeText(text); toast("Diagnostics copied"); }
    catch (e) { toast("Copy failed — screenshot this panel"); }
  };

  /* ---------- QR scanner (instant join) ---------- */
  var scanStream = null, scanTimer = null;
  function stopScanner() {
    clearInterval(scanTimer); scanTimer = null;
    if (scanStream) { scanStream.getTracks().forEach(function (t) { t.stop(); }); scanStream = null; }
    $("scanOverlay").classList.add("hidden");
  }
  function onScanned(text) {
    var invite = C.parseInvite(text);
    if (!invite) { $("scanHint").textContent = "That QR isn't a Come Find Me invite — try again."; return; }
    dlog("QR invite scanned, joining");
    stopScanner();
    toast("Invite recognised — joining…");
    join(invite.code, invite.token);
  }
  async function startScanner() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      toast("Camera not available here — open the invite link instead."); return;
    }
    $("scanOverlay").classList.remove("hidden");
    $("scanHint").textContent = "Point the camera at their QR code";
    try {
      scanStream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "environment" }, audio: false });
    } catch (e) {
      $("scanHint").textContent = "Camera permission denied. Allow camera, or open the invite link.";
      dlog("scanner camera denied");
      return;
    }
    var video = $("scanVideo");
    video.srcObject = scanStream;
    await video.play().catch(function () {});
    var detector = null;
    if ("BarcodeDetector" in window) {
      try { detector = new BarcodeDetector({ formats: ["qr_code"] }); } catch (e) {}
    }
    if (!detector && typeof jsQR === "undefined") {
      await new Promise(function (resolve) {
        var sc = document.createElement("script");
        sc.src = "jsqr.min.js"; sc.onload = resolve; sc.onerror = resolve;
        document.head.appendChild(sc);
      });
    }
    dlog("scanner running via " + (detector ? "BarcodeDetector" : "jsQR"));
    var canvas = document.createElement("canvas");
    scanTimer = setInterval(async function () {
      if (!scanStream || video.readyState < 2) return;
      try {
        if (detector) {
          var codes = await detector.detect(video);
          if (codes && codes.length) onScanned(codes[0].rawValue);
        } else if (typeof jsQR !== "undefined") {
          canvas.width = video.videoWidth; canvas.height = video.videoHeight;
          var ctx = canvas.getContext("2d", { willReadFrequently: true });
          ctx.drawImage(video, 0, 0);
          var img = ctx.getImageData(0, 0, canvas.width, canvas.height);
          var found = jsQR(img.data, img.width, img.height);
          if (found) onScanned(found.data);
        }
      } catch (e) { /* keep scanning */ }
    }, 250);
  }
  $("btnScan").onclick = startScanner;
  $("btnScanClose").onclick = stopScanner;

  /* test hooks */
  window.__cfm = { state: state, diag: diag, onScanned: onScanned, openDiag: openDiag, onPositions: onPositions, endSession: endSession,
    startRelay: startRelay, dial: dial, join: join };
})();

/* SW update: reload once when a new version takes over. */
if ("serviceWorker" in navigator && location.protocol.indexOf("http") === 0) {
  var __hadSW = !!navigator.serviceWorker.controller, __relSW = false;
  navigator.serviceWorker.addEventListener("controllerchange", function () {
    if (__hadSW && !__relSW) { __relSW = true; location.reload(); }
  });
}
