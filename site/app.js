/* Come Find Me — temporary, mutual, consent-first live location.
   Location travels phone-to-phone over WebRTC (PeerJS signalling only
   introduces the peers). Nothing is stored on a server. */
(function () {
  "use strict";
  var G = window.CFMGeo, I = window.CFMIcons;
  function $(id) { return document.getElementById(id); }
  I.hydrate(document);

  var COLOURS = ["#2dd4bf", "#f59e0b", "#fb7185", "#60a5fa", "#a78bfa", "#4ade80"];
  var state = {
    mode: null,            // 'host' | 'guest' | 'demo'
    name: localStorage.getItem("cfm-name") || "",
    colour: localStorage.getItem("cfm-colour") || COLOURS[0],
    expiryMin: 60,
    code: null, startedAt: null,
    peer: null, conn: null, connected: false,
    me: null, them: null,  // {lat,lng,acc,speed,ts,name,colour}
    themName: "Friend", themColour: COLOURS[1],
    watchId: null, demoTimer: null, tickTimer: null, vibTimer: null,
    travelMode: "walking", voice: false,
    route: null, lastRouteAt: 0, lastRouteFrom: null, lastRouteTo: null,
    prevDist: null, arrived: false, arrivalDismissed: false,
    heading: null, lastSpokenStep: "", wakeLock: null,
    demoYou: null, demoThem: null, demoSpeed: 14 // m/s simulated approach
  };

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

  /* ---------- PeerJS ---------- */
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
  function send(msg) {
    if (state.conn && state.conn.open) { try { state.conn.send(msg); } catch (e) {} }
  }
  function sendHello() {
    send({ t: "hello", name: myName(), colour: state.colour,
      expiryMin: state.expiryMin, startedAt: state.startedAt });
    if (state.me) sendLoc();
  }
  function sendLoc() {
    if (!state.me) return;
    send({ t: "loc", lat: state.me.lat, lng: state.me.lng, acc: state.me.acc,
      speed: state.me.speed, ts: state.me.ts });
  }
  function wireConn(conn) {
    state.conn = conn;
    conn.on("open", function () {
      state.connected = true; setConn("Connected — sharing live", true);
      sendHello();
      if (state.mode === "host") enterLive();
    });
    conn.on("data", function (msg) {
      if (!msg || !msg.t) return;
      if (msg.t === "hello") {
        state.themName = msg.name || "Friend";
        state.themColour = msg.colour || COLOURS[1];
        if (state.mode === "guest" && msg.startedAt) {
          state.startedAt = msg.startedAt; state.expiryMin = msg.expiryMin || state.expiryMin;
        }
        refreshPeople(); toast(state.themName + " joined");
      } else if (msg.t === "loc") {
        state.them = { lat: msg.lat, lng: msg.lng, acc: msg.acc, speed: msg.speed, ts: msg.ts || Date.now() };
        onPositions();
      } else if (msg.t === "end") {
        toast(state.themName + " ended the session");
        endSession(false);
      }
    });
    conn.on("close", function () {
      state.connected = false;
      setConn("Connection lost — trying to reconnect…", false);
      if (state.mode === "guest" && state.code) setTimeout(dialHost, 2500);
    });
    conn.on("error", function () { setConn("Connection problem — retrying…", false); });
  }
  function dialHost() {
    if (!state.peer || state.peer.destroyed || state.connected) return;
    wireConn(state.peer.connect(G.peerIdFromCode(state.code), { reliable: true }));
  }
  function friendlyPeerError(err) {
    var type = err && err.type;
    if (type === "peer-unavailable") return "That code isn't live. Check it, or ask them to start a new session.";
    if (type === "unavailable-id") return "That code was just taken — tap Come find me again for a fresh one.";
    if (type === "network" || type === "server-error") return "Signalling unreachable. Check your data and retry.";
    return "Connection error. Check your data and retry.";
  }

  /* ---------- session lifecycle ---------- */
  function beginSession(mode, code) {
    state.mode = mode; state.code = code;
    state.startedAt = Date.now();
    state.arrived = false; state.arrivalDismissed = false; state.prevDist = null;
    state.route = null; state.lastRouteAt = 0;
    keepAwake();
    clearInterval(state.tickTimer);
    state.tickTimer = setInterval(tick, 1000);
  }
  function endSession(notifyPeer) {
    if (notifyPeer) send({ t: "end" });
    stopWatching();
    clearInterval(state.demoTimer); clearInterval(state.tickTimer); clearInterval(state.vibTimer);
    if (state.conn) { try { state.conn.close(); } catch (e) {} }
    if (state.peer) { try { state.peer.destroy(); } catch (e) {} }
    state.peer = null; state.conn = null; state.connected = false;
    state.me = null; state.them = null; state.mode = null; state.route = null;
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

  /* ---------- host ---------- */
  $("btnHost").onclick = async function () {
    this.disabled = true;
    try {
      await loadPeerJS();
      var code = G.makeCode();
      beginSession("host", code);
      state.peer = new Peer(G.peerIdFromCode(code));
      state.peer.on("open", function () {
        $("shareCode").textContent = code;
        var link = location.origin + location.pathname + "?join=" + code;
        state.shareLink = link;
        $("qrBox").innerHTML = "";
        try { new QRCode($("qrBox"), { text: link, width: 176, height: 176 }); }
        catch (e) { $("qrBox").textContent = link; }
        $("waitStatus").innerHTML = '<span class="pulse-dot"></span> Listening for them to join…';
        show("screenWait");
        startWatching(function (fix) { state.me = fix; sendLoc(); onPositions(); },
          function (msg) { toast(msg); });
      });
      state.peer.on("connection", function (conn) { wireConn(conn); });
      state.peer.on("disconnected", function () { if (state.peer) state.peer.reconnect(); });
      state.peer.on("error", function (err) {
        toast(friendlyPeerError(err));
        if (!$("screenLive").classList.contains("hidden")) return;
        endSession(false);
      });
    } catch (e) { toast(e.message); }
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

  /* ---------- guest ---------- */
  async function join(code) {
    code = G.normalizeCode(code);
    if (!G.isValidCode(code)) { toast("Enter the full 6-letter code"); return; }
    $("btnJoin").disabled = true;
    try {
      await loadPeerJS();
      beginSession("guest", code);
      state.peer = new Peer();
      state.peer.on("open", function () { enterLive(); dialHost(); });
      state.peer.on("disconnected", function () { if (state.peer) state.peer.reconnect(); });
      state.peer.on("error", function (err) {
        toast(friendlyPeerError(err));
        if (err && err.type === "peer-unavailable") endSession(false);
      });
      startWatching(function (fix) { state.me = fix; sendLoc(); onPositions(); },
        function (msg) { toast(msg); });
    } catch (e) { toast(e.message); }
    $("btnJoin").disabled = false;
  }
  $("btnJoin").onclick = function () { join($("joinCode").value); };
  $("joinCode").addEventListener("input", function () {
    this.value = G.normalizeCode(this.value);
  });

  /* ---------- demo ---------- */
  $("btnDemo").onclick = function () {
    beginSession("demo", null);
    state.themName = "Demo friend"; state.themColour = COLOURS[1];
    $("demoBadge").classList.remove("hidden");
    enterLive();
    setConn("Demo mode — simulated friend", true);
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
    setConn(state.mode === "demo" ? "Demo mode — simulated friend" :
      state.connected ? "Connected — sharing live" : "Connecting…", state.connected);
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
  function setConn(text, ok) {
    var el = $("connStatus");
    el.textContent = text;
    el.className = "conn " + (ok ? "ok" : "bad");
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

  /* ---------- deep link + PWA ---------- */
  var params = new URLSearchParams(location.search);
  var joinParam = params.get("join");
  if (joinParam) {
    $("joinCode").value = G.normalizeCode(joinParam);
    $("joinHint").textContent = "Code filled from your link. Tap Join — you'll both see each other, and either of you can end it anytime.";
  }
  if ("serviceWorker" in navigator && location.protocol.indexOf("http") === 0) {
    navigator.serviceWorker.register("sw.js").catch(function () {});
  }
  document.addEventListener("visibilitychange", function () {
    if (!document.hidden && state.mode) { keepAwake(); sendLoc(); }
  });

  /* test hooks */
  window.__cfm = { state: state, onPositions: onPositions, endSession: endSession };
})();
