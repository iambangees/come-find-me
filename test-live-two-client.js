/* Two-client end-to-end against the LIVE relay (fresh session).
   P2P is mocked to hang forever (carrier CGNAT simulation), so the relay
   path must carry both positions. Sandbox Chromium has no direct internet,
   so workers.dev + OSRM requests are intercepted and forwarded via Node.
   Run: node test-live-two-client.js */
const http = require("http"), fs = require("fs"), path = require("path");
const puppeteer = require("/home/hatch/workspace/demo-video/node_modules/puppeteer");
const MIME = { ".html":"text/html", ".js":"text/javascript", ".css":"text/css",
  ".png":"image/png", ".webmanifest":"application/manifest+json" };
const siteDir = path.join(__dirname, "site");
const server = http.createServer((req,res)=>{
  let p = decodeURIComponent(req.url.split("?")[0]); if (p==="/") p="/index.html";
  fs.readFile(path.join(siteDir,p),(e,d)=>{ if(e){res.writeHead(404);res.end();return;}
    res.writeHead(200,{"Content-Type":MIME[path.extname(p)]||"application/octet-stream"}); res.end(d); });
});
let pass=0, fail=0;
const ok=(n,c,x)=>{ if(c){pass++;console.log("PASS —",n);} else {fail++;console.log("FAIL —",n,x||"");} };
const sleep=ms=>new Promise(r=>setTimeout(r,ms));

/* Peer mock: signalling opens, dials hang (never open, never error) —
   exactly the CGNAT failure the owner hit. */
const MOCK_PEER = `
window.Peer = function(id, opts){ if(typeof id==="object"){opts=id;id=null;}
  this.id = id || "mock-"+Math.random().toString(36).slice(2,9);
  this.destroyed=false; this.h={};
  const self=this; setTimeout(()=>self.emit("open",self.id),50); };
window.Peer.prototype.on=function(e,cb){(this.h[e]=this.h[e]||[]).push(cb);};
window.Peer.prototype.emit=function(e,a){(this.h[e]||[]).forEach(cb=>cb(a));};
window.Peer.prototype.connect=function(){ const h={};
  return { open:false, on:(e,cb)=>{(h[e]=h[e]||[]).push(cb);},
    send(){}, close(){ (h.close||[]).forEach(cb=>cb()); } }; };
window.Peer.prototype.reconnect=function(){};
window.Peer.prototype.destroy=function(){ this.destroyed=true; };
`;

async function forward(req){
  const url = req.url();
  try{
    const r = await fetch(url, { method:req.method(),
      headers:req.headers(), body:req.postData() || undefined,
      signal:AbortSignal.timeout(15000) });
    const body = Buffer.from(await r.arrayBuffer());
    const headers = {}; r.headers.forEach((v,k)=>headers[k]=v);
    delete headers["content-encoding"]; delete headers["content-length"];
    await req.respond({ status:r.status, headers, body });
  }catch(e){ await req.abort("failed").catch(()=>{}); }
}

(async()=>{
  await new Promise(r=>server.listen(0,r));
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}/`;
  const browser = await puppeteer.launch({args:["--no-sandbox"]});
  async function client(name, lat, lng){
    const ctx = await browser.createBrowserContext();
    const page = await ctx.newPage();
    await page.setViewport({width:360,height:740,isMobile:true,hasTouch:true});
    page.on("pageerror",e=>console.log(name,"PAGEERROR",e.message));
    await page.evaluateOnNewDocument(MOCK_PEER);
    await page.setRequestInterception(true);
    page.on("request",req=>{
      const u=req.url();
      if(u.includes("workers.dev")||u.includes("routing.openstreetmap.de")) forward(req);
      else if(u.includes("tile.openstreetmap.org")) req.abort("blockedbyclient").catch(()=>{});
      else req.continue().catch(()=>{});
    });
    await ctx.overridePermissions(base,["geolocation"]);
    await page.setGeolocation({latitude:lat,longitude:lng,accuracy:5});
    return page;
  }
  const host = await client("HOST",6.5244,3.3792);
  await host.goto(base,{waitUntil:"domcontentloaded"});
  await host.type("#nameInput","HostTest");
  await host.click("#btnHost");
  await sleep(1500);
  const link = await host.evaluate(()=>window.__cfm.state.shareLink);
  ok("host created invite link", !!link);
  const qr = await host.evaluate(()=>({
    svg: !!document.querySelector("#qrBox svg"),
    field: document.getElementById("shareLinkField").value,
    fieldOverflow: document.getElementById("shareLinkField").scrollWidth <=
      document.getElementById("shareLinkField").clientWidth + 2 ||
      getComputedStyle(document.getElementById("shareLinkField")).textOverflow === "ellipsis",
    waitText: document.getElementById("waitStatus").textContent }));
  ok("QR renders as SVG (was raw link text)", qr.svg);
  ok("link field holds link, truncated display", qr.field===link && qr.fieldOverflow);
  console.log("host wait status:", qr.waitText.trim());
  await host.screenshot({path:path.join(__dirname,"test-screenshot-wait-qr.png")});

  const guest = await client("GUEST",6.5310,3.3850);
  const guestLink = link.replace(/https?:\/\/[^/]+\/[^?]*\?/, base+"?");
  await guest.goto(guestLink,{waitUntil:"domcontentloaded"});
  // auto-join: no button tap
  let hs, gs, met=false;
  for(let i=0;i<15;i++){
    await sleep(2000);
    hs = await host.evaluate(()=>{const s=window.__cfm.state;return{conn:s.connState,transport:s.transport,seen:s.seenOther,them:s.them,relayOk:!!s.relayOkAt};});
    gs = await guest.evaluate(()=>{const s=window.__cfm.state;return{conn:s.connState,transport:s.transport,seen:s.seenOther,them:s.them,relayOk:!!s.relayOkAt,mode:s.mode};});
    console.log(`t+${(i+1)*2}s HOST`,JSON.stringify(hs),"GUEST",JSON.stringify(gs));
    if(hs.them && gs.them){ met=true; break; }
  }
  ok("guest auto-joined from link", gs.mode==="guest");
  ok("both see each other via live relay (P2P hung)", met);
  ok("transport disclosed as relay", hs.transport==="relay" && gs.transport==="relay");
  ok("positions are the real mocked GPS", met && Math.abs(hs.them.lat-6.531)<0.001 && Math.abs(gs.them.lat-6.5244)<0.001);
  await sleep(4000); // route fetch via OSRM forward
  const route = await guest.evaluate(()=>({hasRoute:!!window.__cfm.state.route,
    dist:document.getElementById("distText").textContent,
    conn:document.getElementById("connStatus").textContent}));
  console.log("guest route:",JSON.stringify(route));
  ok("route + distance shown", route.hasRoute && route.dist!=="—");
  const overflow = await guest.evaluate(()=>{
    const end=document.getElementById("btnEnd").getBoundingClientRect();
    return { endRight:end.right, innerWidth:window.innerWidth,
      docOverflow:document.documentElement.scrollWidth<=window.innerWidth+1 }; });
  ok("bottom bar fits 360px (End visible)", overflow.endRight<=overflow.innerWidth && overflow.docOverflow, JSON.stringify(overflow));
  const diag = await guest.evaluate(()=>{ window.__cfm.openDiag();
    return { open:!document.getElementById("diagOverlay").classList.contains("hidden"),
      log:document.getElementById("diagLog").textContent }; });
  ok("diagnostics panel opens with relay log", diag.open && /relay/.test(diag.log));
  console.log("--- guest diag ---\n"+diag.log);
  await guest.screenshot({path:path.join(__dirname,"test-screenshot-live-relay.png")});
  // clean end so live session is wiped
  await host.evaluate(()=>window.__cfm.endSession(true));
  await sleep(1500);
  await browser.close(); server.close();
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail?1:0);
})().catch(e=>{console.error("FATAL",e);process.exit(1);});
