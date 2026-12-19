/* Come Find Me connection v2 browser tests — mocked PeerJS + mocked relay.
   Scenarios: P2P success (ICE config passed, relay untouched), P2P fail ->
   relay fallback (disclosed), drop -> reconnect -> back to direct,
   host incoming connection, refresh rejoin banner.
   Run: node test-browser-conn.js */
const http = require("http"), fs = require("fs"), path = require("path");
const puppeteer = require("/home/hatch/workspace/demo-video/node_modules/puppeteer");
const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css",
  ".png": "image/png", ".webmanifest": "application/manifest+json" };
const siteDir = path.join(__dirname, "site");
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split("?")[0]); if (p === "/") p = "/index.html";
  fs.readFile(path.join(siteDir, p), (err, data) => {
    if (err) { res.writeHead(404); res.end("nf"); return; }
    res.writeHead(200, { "Content-Type": MIME[path.extname(p)] || "application/octet-stream" });
    res.end(data);
  });
});
let pass = 0, fail = 0;
function ok(n, c, extra) {
  if (c) { pass++; console.log("PASS —", n); }
  else { fail++; console.log("FAIL —", n, extra || ""); }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
const TOKEN = "ab".repeat(16);

/* Mock Peer injected before page scripts. Behaviour via localStorage
   cfm-mock-plan: JSON array consumed per connect() call:
   "open" (conn opens + hello/loc), "unavailable" (peer error), "hang".
   Host mode: cfm-mock-incoming=1 emits an incoming connection. */
const MOCK_PEER = `
window.__peerOpts = null; window.__connectCalls = 0; window.__mockConn = null;
(function () {
  function Emitter() { this.h = {}; }
  Emitter.prototype.on = function (e, cb) { (this.h[e] = this.h[e] || []).push(cb); };
  Emitter.prototype.emit = function (e, a) { (this.h[e] || []).forEach(cb => cb(a)); };
  function MockConn(peer) {
    Emitter.call(this); this.open = false; this.peer = peer; this.sent = [];
  }
  MockConn.prototype = Object.create(Emitter.prototype);
  MockConn.prototype.send = function (m) { this.sent.push(m); };
  MockConn.prototype.close = function () {
    if (this.open || true) { this.open = false; this.emit("close"); }
  };
  MockConn.prototype.simulateOpen = function () {
    const self = this;
    setTimeout(() => {
      self.open = true; self.emit("open");
      self.emit("data", { t: "hello", name: "Ada", colour: "#f59e0b",
        startedAt: Date.now(), expiryMin: 60, peerId: "mock-guest-id" });
      self.emit("data", { t: "loc", lat: 6.6018, lng: 3.3515, acc: 10, speed: 1.2, ts: Date.now() });
    }, 60);
  };
  window.Peer = function (id, opts) {
    if (typeof id === "object") { opts = id; id = null; }
    Emitter.call(this);
    this.id = id || "mock-random-id"; this.destroyed = false;
    window.__peerOpts = opts || null;
    const self = this;
    setTimeout(() => {
      self.emit("open", self.id);
      if (localStorage.getItem("cfm-mock-incoming") === "1") {
        const conn = new MockConn(self);
        window.__mockConn = conn;
        self.emit("connection", conn);
        conn.simulateOpen();
      }
    }, 40);
  };
  window.Peer.prototype = Object.create(Emitter.prototype);
  window.Peer.prototype.connect = function (target) {
    window.__connectCalls++;
    const plan = JSON.parse(localStorage.getItem("cfm-mock-plan") || '["open"]');
    const action = plan.length > 1 ? plan.shift() : plan[0];
    localStorage.setItem("cfm-mock-plan", JSON.stringify(plan));
    const conn = new MockConn(this);
    window.__mockConn = conn;
    if (action === "open") conn.simulateOpen();
    else if (action === "unavailable") {
      const self = this;
      setTimeout(() => self.emit("error", { type: "peer-unavailable" }), 60);
    }
    return conn;
  };
  window.Peer.prototype.reconnect = function () {};
  window.Peer.prototype.destroy = function () { this.destroyed = true; };
})();
const fix = { coords: { latitude: 6.5244, longitude: 3.3792, accuracy: 9, speed: 0 },
  timestamp: Date.now() };
navigator.geolocation.getCurrentPosition = okFn => setTimeout(() => okFn(fix), 20);
navigator.geolocation.watchPosition = okFn => { setTimeout(() => okFn(fix), 20); return 1; };
navigator.geolocation.clearWatch = () => {};
`;

function makeRelaySim(seedOther) {
  const sim = { calls: [], pos: { host: null, guest: null }, ended: false };
  if (seedOther) sim.pos.host = { role: "host", name: "Ada", colour: "#f59e0b",
    startedAt: Date.now(), expiryMin: 60, lat: 6.6018, lng: 3.3515,
    acc: 10, speed: 1.2, posTs: Date.now(), receivedAt: Date.now() };
  sim.handle = (req) => {
    const url = new URL(req.url());
    sim.calls.push(req.method() + " " + url.pathname);
    const cors = { "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Headers": "Content-Type,x-cfm-token",
      "Access-Control-Allow-Methods": "GET,POST,OPTIONS" };
    if (req.method() === "OPTIONS")
      return req.respond({ status: 200, headers: cors, contentType: "application/json", body: '{"ok":true}' });
    let body = {};
    try { body = JSON.parse(req.postData() || "{}"); } catch (e) {}
    if (url.pathname === "/api/session")
      return req.respond({ status: 200, headers: cors, contentType: "application/json", body: '{"ok":true}' });
    if (url.pathname === "/api/pos" && req.method() === "POST") {
      sim.pos[body.role] = Object.assign({}, body, { receivedAt: Date.now() });
      return req.respond({ status: 200, headers: cors, contentType: "application/json", body: '{"ok":true}' });
    }
    if (url.pathname === "/api/pos") {
      const role = url.searchParams.get("role");
      const other = sim.pos[role === "host" ? "guest" : "host"];
      if (other) other.receivedAt = Date.now(); // keep seeded peer fresh
      return req.respond({ status: 200, headers: cors, contentType: "application/json",
        body: JSON.stringify({ ok: true, other: other || null, ended: sim.ended, claimed: true }) });
    }
    if (url.pathname === "/api/end") {
      sim.ended = true;
      return req.respond({ status: 200, headers: cors, contentType: "application/json", body: '{"ok":true}' });
    }
    return req.respond({ status: 404, headers: cors, body: "{}" });
  };
  return sim;
}

(async () => {
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;
  const browser = await puppeteer.launch({ args: ["--no-sandbox", "--disable-dev-shm-usage"] });
  const blankPng = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=",
    "base64");

  async function newPage(relaySim) {
    const page = await browser.newPage();
    await page.setViewport({ width: 412, height: 915 });
    page.errors = [];
    page.on("pageerror", e => page.errors.push(String(e)));
    await page.evaluateOnNewDocument(MOCK_PEER);
    await page.setRequestInterception(true);
    page.on("request", req => {
      const url = req.url();
      if (url.startsWith(base)) return req.continue();
      if (url.includes("come-find-me-relay") || url.includes("come-find-me-api")) return relaySim.handle(req);
      if (url.includes("tile.openstreetmap.org"))
        return req.respond({ status: 200, contentType: "image/png", body: blankPng });
      if (url.includes("routing.openstreetmap.de"))
        return req.respond({ status: 200, contentType: "application/json",
          headers: { "Access-Control-Allow-Origin": "*" },
          body: JSON.stringify({ code: "Ok", routes: [{ distance: 9000, duration: 3600,
            geometry: { coordinates: [[3.3792, 6.5244], [3.3515, 6.6018]] },
            legs: [{ steps: [{ name: "Road", distance: 9000, duration: 3600,
              maneuver: { type: "depart", modifier: "north", location: [3.3792, 6.5244] } }] }] }] }) });
      req.abort();
    });
    return page;
  }

  /* ---- 1. Guest P2P success: ICE config, direct label, relay untouched ---- */
  {
    const relay = makeRelaySim(false);
    const page = await newPage(relay);
    await page.goto(`${base}/`, { waitUntil: "domcontentloaded" });
    await page.evaluate(() => localStorage.setItem("cfm-mock-plan", '["open"]'));
    await page.goto(`${base}/?join=ABC234&t=${TOKEN}`, { waitUntil: "domcontentloaded" });
    await sleep(1600);
    const connText = await page.$eval("#connStatus", e => e.textContent);
    ok("P2P success shows direct", /Connected directly/.test(connText), connText);
    ok("ICE servers passed to PeerJS", await page.evaluate(() =>
      window.__peerOpts && window.__peerOpts.config.iceServers.length >= 4 &&
      window.__peerOpts.config.iceServers.some(s => s.urls.includes("cloudflare"))));
    const relayCallsAtDirect = relay.calls.length;
    await sleep(3000);
    ok("relay stops once direct P2P live", relay.calls.length === relayCallsAtDirect,
      relay.calls.join(","));
    ok("friend position received", await page.evaluate(() =>
      window.__cfm.state.them && Math.abs(window.__cfm.state.them.lat - 6.6018) < 0.001));
    ok("session persisted for rejoin", await page.evaluate(() =>
      !!localStorage.getItem("cfm-session")));
    await page.screenshot({ path: path.join(__dirname, "test-screenshot-conn-direct.png") });

    /* ---- 2. Drop -> reconnecting/relay -> redial back to direct ---- */
    relay.pos.host = { role: "host", name: "Ada", colour: "#f59e0b",
      startedAt: Date.now(), expiryMin: 60, lat: 6.6018, lng: 3.3515,
      acc: 10, speed: 1.2, posTs: Date.now(), receivedAt: Date.now() };
    await page.evaluate(() => {
      localStorage.setItem("cfm-mock-plan", '["open"]');
      window.__mockConn.close();
    });
    await sleep(2500);
    const afterDrop = await page.$eval("#connStatus", e => e.textContent);
    ok("drop recovers (relay or direct)", /via relay|Connected directly/.test(afterDrop), afterDrop);
    ok("redial attempted after drop", await page.evaluate(() => window.__connectCalls >= 2));
    await sleep(2500);
    const recovered = await page.$eval("#connStatus", e => e.textContent);
    ok("back to direct after redial", /Connected directly/.test(recovered), recovered);
    ok("zero page errors (p2p scenario)", page.errors.length === 0, page.errors.join(" | "));
    await page.close();
  }

  /* ---- 3. Guest P2P fail -> relay fallback, disclosed ---- */
  {
    const relay = makeRelaySim(true);
    const page = await newPage(relay);
    await page.goto(`${base}/`, { waitUntil: "domcontentloaded" });
    await page.evaluate(() => localStorage.setItem("cfm-mock-plan", '["unavailable"]'));
    await page.goto(`${base}/?join=ABC234&t=${TOKEN}`, { waitUntil: "domcontentloaded" });
    await sleep(3500);
    const connText = await page.$eval("#connStatus", e => e.textContent);
    const connSub = await page.$eval("#connSub", e => e.textContent);
    ok("P2P fail falls back to relay", /Connected via relay/.test(connText), connText);
    ok("relay use disclosed with deletion note", /deleted/.test(connSub), connSub);
    ok("friend position via relay", await page.evaluate(() =>
      window.__cfm.state.them && Math.abs(window.__cfm.state.them.lat - 6.6018) < 0.001));
    ok("guest P2P retry scheduled in background (gentle while relay works)",
      await page.evaluate(() => window.__connectCalls >= 1 &&
        window.__cfm.state.dialTimer != null));
    ok("presence/position posted to relay", relay.calls.some(c => c.includes("POST /api/pos")));
    await page.screenshot({ path: path.join(__dirname, "test-screenshot-conn-relay.png") });
    ok("zero page errors (relay scenario)", page.errors.length === 0, page.errors.join(" | "));
    await page.close();
  }

  /* ---- 4. Host: wait screen, token link, incoming P2P ---- */
  {
    const relay = makeRelaySim(false);
    const page = await newPage(relay);
    await page.goto(`${base}/`, { waitUntil: "domcontentloaded" });
    await sleep(400);
    await page.evaluate(() => localStorage.setItem("cfm-mock-incoming", "1"));
    await page.click("#btnHost");
    await sleep(1500);
    ok("host goes live on incoming conn",
      await page.$eval("#screenLive", e => !e.classList.contains("hidden")));
    const connText = await page.$eval("#connStatus", e => e.textContent);
    ok("host direct label", /Connected directly/.test(connText), connText);
    ok("share link carries token", await page.evaluate(() =>
      /[?&]t=[a-f0-9]{32}/.test(window.__cfm.state.shareLink || "")));
    ok("zero page errors (host scenario)", page.errors.length === 0, page.errors.join(" | "));
    await page.close();
  }

  /* ---- 5. Refresh rejoin banner ---- */
  {
    const relay = makeRelaySim(false);
    const page = await newPage(relay);
    await page.goto(`${base}/`, { waitUntil: "domcontentloaded" });
    await sleep(300);
    await page.evaluate((tok) => {
      localStorage.setItem("cfm-mock-plan", '["open"]');
      localStorage.setItem("cfm-session", JSON.stringify({
        mode: "guest", code: "ABC234", token: tok,
        startedAt: Date.now() - 60000, expiryMin: 60 }));
    }, TOKEN);
    await page.reload({ waitUntil: "domcontentloaded" });
    await sleep(600);
    ok("rejoin banner after refresh",
      await page.$eval("#rejoinBanner", e => !e.classList.contains("hidden")));
    ok("rejoin banner shows code + time left",
      /ABC234/.test(await page.$eval("#rejoinText", e => e.textContent)));
    await page.click("#btnRejoin");
    await sleep(1500);
    ok("rejoin reconnects direct",
      /Connected directly/.test(await page.$eval("#connStatus", e => e.textContent)));
    ok("zero page errors (rejoin scenario)", page.errors.length === 0, page.errors.join(" | "));
    await page.close();
  }

  await browser.close();
  server.close();
  console.log("\n" + pass + " passed, " + fail + " failed");
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
