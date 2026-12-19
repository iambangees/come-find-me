/* Come Find Me browser test — mocked GPS, demo mode, routing fixture.
   Run: node test-browser.js */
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

(async () => {
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  const browser = await puppeteer.launch({ args: ["--no-sandbox", "--disable-dev-shm-usage"] });
  const page = await browser.newPage();
  await page.setViewport({ width: 412, height: 915 });
  const errors = [];
  page.on("pageerror", e => errors.push(String(e)));

  // Mock GPS: Lagos Island. Routing: fixture route. Tiles: blank PNG.
  await page.evaluateOnNewDocument(() => {
    const fix = { coords: { latitude: 6.5244, longitude: 3.3792, accuracy: 9, speed: 0 },
      timestamp: Date.now() };
    navigator.geolocation.getCurrentPosition = (okFn) => setTimeout(() => okFn(fix), 30);
    navigator.geolocation.watchPosition = (okFn) => { setTimeout(() => okFn(fix), 30); return 1; };
    navigator.geolocation.clearWatch = () => {};
  });
  const blankPng = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=",
    "base64");
  await page.setRequestInterception(true);
  page.on("request", req => {
    const url = req.url();
    if (url.startsWith("http://127.0.0.1")) return req.continue();
    if (url.includes("tile.openstreetmap.org"))
      return req.respond({ status: 200, contentType: "image/png", body: blankPng });
    if (url.includes("routing.openstreetmap.de")) {
      const m = url.match(/driving\/([-\d.]+),([-\d.]+);([-\d.]+),([-\d.]+)/);
      const a = [parseFloat(m[1]), parseFloat(m[2])], b = [parseFloat(m[3]), parseFloat(m[4])];
      const mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      return req.respond({ status: 200, contentType: "application/json",
        headers: { "Access-Control-Allow-Origin": "*" }, body: JSON.stringify({
        code: "Ok",
        routes: [{ distance: 1550, duration: 1100,
          geometry: { coordinates: [a, mid, b] },
          legs: [{ steps: [
            { name: "Marina Road", distance: 700, duration: 500,
              maneuver: { type: "depart", modifier: "southwest", location: a } },
            { name: "Broad Street", distance: 700, duration: 500,
              maneuver: { type: "turn", modifier: "left", location: mid } },
            { name: "", distance: 150, duration: 100,
              maneuver: { type: "arrive", modifier: "right", location: b } }
          ] }] }]
      }) });
    }
    req.abort();
  });

  await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: "networkidle0", timeout: 30000 })
    .catch(() => {});
  await sleep(600);

  ok("title", (await page.title()).includes("Come Find Me"));
  ok("home visible", await page.$eval("#screenHome", e => !e.classList.contains("hidden")));
  ok("6 colour swatches", (await page.$$eval(".swatch", e => e.length)) === 6);
  ok("3 expiry options", (await page.$$eval("#expiryRow .chip", e => e.length)) === 3);
  ok("hub footer link", await page.$eval(".foot a", e => e.href.includes("bangees-hub")));
  ok("honest limits present", (await page.$eval(".honest", e => e.textContent)).includes("screen on"));
  const emoji = await page.evaluate(() =>
    /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(document.body.innerText));
  ok("zero emoji in UI text", !emoji);
  await page.screenshot({ path: path.join(__dirname, "test-screenshot-home.png") });

  // expiry + colour selection
  await page.click('#expiryRow .chip[data-expiry="15"]');
  ok("expiry selectable", await page.evaluate(() => window.__cfm.state.expiryMin === 15));
  await page.type("#nameInput", "Bangees");

  // Demo mode
  await page.click("#btnDemo");
  await sleep(1600);
  ok("live screen in demo", await page.$eval("#screenLive", e => !e.classList.contains("hidden")));
  ok("demo badge labelled", await page.$eval("#demoBadge", e => !e.classList.contains("hidden")));
  ok("map rendered", await page.$eval("#map", e => e.classList.contains("leaflet-container")));
  ok("two markers", (await page.$$eval(".cfm-marker", e => e.length)) === 2);
  const dist1 = await page.$eval("#distText", e => e.textContent);
  ok("distance shown ~1.4 km", /1\.[0-9] km/.test(dist1), dist1);
  ok("ETA shown", (await page.$eval("#etaText", e => e.textContent)).includes("walk"));
  ok("turn banner shows guidance",
    (await page.$eval("#turnText", e => e.textContent)).length > 3);
  ok("route line drawn", await page.evaluate(() =>
    !!document.querySelector(".leaflet-overlay-pane path")));
  ok("friend status moving", (await page.$eval("#themStatus", e => e.textContent)).includes("Moving"));
  await page.screenshot({ path: path.join(__dirname, "test-screenshot-live.png") });

  // demo friend approaches
  const before = await page.evaluate(() =>
    window.__cfm.state.them && window.__cfm.state.me
      ? Math.round(CFMGeo.haversine(window.__cfm.state.me, window.__cfm.state.them)) : -1);
  await sleep(3200);
  const after = await page.evaluate(() =>
    Math.round(CFMGeo.haversine(window.__cfm.state.me, window.__cfm.state.them)));
  ok("demo friend moves closer", after < before - 20, before + " -> " + after);

  // steps panel
  await page.click("#btnSteps");
  await sleep(300);
  ok("steps listed", (await page.$$eval("#stepsList li", e => e.length)) === 3);
  ok("step text human", (await page.$eval("#stepsList", e => e.textContent)).includes("Turn left"));
  await page.click("#btnSteps");

  // travel mode toggle re-routes
  await page.click("#modeDrive");
  await sleep(700);
  ok("drive mode ETA", (await page.$eval("#etaText", e => e.textContent)).includes("drive"));
  await page.click("#modeWalk");

  // voice toggle
  await page.click("#btnVoice");
  ok("voice toggles on", await page.$eval("#btnVoice", e => e.getAttribute("aria-pressed") === "true"));
  await page.click("#btnVoice");

  // radar
  await page.click("#btnRadar");
  await sleep(500);
  ok("radar opens", await page.$eval("#radarOverlay", e => !e.classList.contains("hidden")));
  ok("radar distance", /km|m/.test(await page.$eval("#radarDist", e => e.textContent)));
  await page.screenshot({ path: path.join(__dirname, "test-screenshot-radar.png") });
  await page.click("#btnRadarClose");

  // arrival: teleport friend next to me
  await page.evaluate(() => {
    const s = window.__cfm.state;
    s.them = { lat: s.me.lat + 0.0001, lng: s.me.lng, acc: 8, speed: 0, ts: Date.now() };
    window.__cfm.onPositions();
  });
  await sleep(400);
  ok("arrival overlay fires <25 m",
    await page.$eval("#arrivalOverlay", e => !e.classList.contains("hidden")));
  await page.click("#btnArrivalKeep");
  ok("arrival dismissible", await page.$eval("#arrivalOverlay", e => e.classList.contains("hidden")));

  // end session returns home, sharing stopped
  await page.click("#btnEnd");
  await sleep(400);
  ok("end returns home", await page.$eval("#screenHome", e => !e.classList.contains("hidden")));
  ok("positions cleared on end", await page.evaluate(() =>
    window.__cfm.state.me === null && window.__cfm.state.them === null));

  // join code validation
  await page.type("#joinCode", "ab-12");
  ok("join code normalized", (await page.$eval("#joinCode", e => e.value)) === "AB12");

  // deep link prefill
  await page.goto(`http://127.0.0.1:${port}/?join=XYZ789`, { waitUntil: "domcontentloaded" });
  await sleep(500);
  ok("deep link prefills code", (await page.$eval("#joinCode", e => e.value)) === "XYZ789");

  // desktop screenshot
  await page.setViewport({ width: 1280, height: 800 });
  await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: "domcontentloaded" });
  await sleep(600);
  await page.screenshot({ path: path.join(__dirname, "test-screenshot-desktop.png") });
  const overflow = await page.evaluate(() =>
    document.documentElement.scrollWidth > document.documentElement.clientWidth + 1);
  ok("no horizontal overflow (desktop)", !overflow);
  await page.setViewport({ width: 360, height: 740 });
  await sleep(300);
  const overflowM = await page.evaluate(() =>
    document.documentElement.scrollWidth > document.documentElement.clientWidth + 1);
  ok("no horizontal overflow (360px)", !overflowM);
  await page.screenshot({ path: path.join(__dirname, "test-screenshot-mobile.png") });

  ok("zero page errors", errors.length === 0, errors.join(" | "));
  await browser.close();
  server.close();
  console.log("\n" + pass + " passed, " + fail + " failed");
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
