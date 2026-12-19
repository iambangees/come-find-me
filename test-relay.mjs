/* Come Find Me relay worker tests — node test-relay.mjs
   Exercises the RelaySession state machine directly (the Durable Object
   wrapper is a thin fetch/alarm shell around it). */
import { RelaySession } from "./relay/worker.js";

let pass = 0, fail = 0;
function ok(name, cond) {
  if (cond) { pass++; console.log("PASS —", name); }
  else { fail++; console.log("FAIL —", name); }
}
const TOK = "ab".repeat(16);
const TOK2 = "cd".repeat(16);
const t0 = 1_000_000;

const s = new RelaySession();
let r = await s.claim(TOK, 60, t0);
ok("claim ok", r.status === 200 && r.body.ok);
r = await s.claim(TOK2, 60, t0 + 1000);
ok("second token cannot steal session", r.status === 403);
r = await s.claim("not-a-token", 60, t0);
ok("bad token shape rejected", r.status === 400);
r = await s.claim(TOK, 60, t0 + 1000);
ok("same token re-claim ok (refresh)", r.status === 200);

// presence-only post, then position post
r = await s.postPos({ role: "host", token: TOK, name: "Bangees", colour: "#2dd4bf",
  startedAt: t0, expiryMin: 60 }, t0 + 2000);
ok("presence post ok", r.status === 200);
r = await s.getOther("guest", TOK, t0 + 2500);
ok("guest sees host presence, no position yet",
  r.body.other && r.body.other.name === "Bangees" && r.body.other.lat === null);
r = await s.postPos({ role: "host", token: TOK, lat: 6.5244, lng: 3.3792,
  acc: 9, speed: 0, posTs: t0 + 4000 }, t0 + 4000);
ok("position post ok", r.status === 200);
r = await s.getOther("guest", TOK, t0 + 4500);
ok("guest sees host position", r.body.other.lat === 6.5244 && r.body.other.receivedAt === t0 + 4000);
r = await s.getOther("host", TOK, t0 + 4500);
ok("host sees nobody yet", r.body.other === null);

// auth + validation
r = await s.getOther("guest", TOK2, t0 + 5000);
ok("wrong token cannot read", r.status === 403);
r = await s.postPos({ role: "guest", token: TOK2, lat: 6.6, lng: 3.3 }, t0 + 6000);
ok("wrong token cannot post", r.status === 403);
r = await s.postPos({ role: "guest", token: TOK, lat: 999, lng: 3.3 }, t0 + 6000);
ok("out-of-range position rejected", r.status === 400);
r = await s.postPos({ role: "spy", token: TOK, lat: 6.6, lng: 3.3 }, t0 + 6000);
ok("bad role rejected", r.status === 400);

// rate limit
r = await s.postPos({ role: "host", token: TOK, lat: 6.53, lng: 3.38 }, t0 + 4500);
ok("rapid repost rate-limited", r.status === 429);

// TTL: position older than 90 s is not served
r = await s.getOther("guest", TOK, t0 + 4000 + 91000);
ok("stale position (>90s) withheld", r.body.other === null);

// end wipes positions and flags ended
const s2 = new RelaySession();
await s2.claim(TOK, 60, t0);
await s2.postPos({ role: "guest", token: TOK, lat: 6.6, lng: 3.35 }, t0 + 2000);
r = await s2.end("guest", TOK, t0 + 4000);
ok("end ok", r.status === 200);
r = await s2.getOther("host", TOK, t0 + 5000);
ok("after end: no position, ended flag set", r.body.other === null && r.body.ended === true);
r = await s2.end("host", TOK2, t0 + 6000);
ok("wrong token cannot end", r.status === 403);

// expiry: session claim lapses, new token may claim (code reuse later)
const s3 = new RelaySession();
await s3.claim(TOK, 15, t0);
r = await s3.claim(TOK2, 15, t0 + 16 * 60000);
ok("expired session can be reclaimed", r.status === 200);
r = await s3.getOther("host", TOK, t0 + 16 * 60000 + 1000);
ok("old token dead after reclaim", r.status === 403);

// auto-claim heals a relay restart mid-session
const s4 = new RelaySession();
r = await s4.postPos({ role: "host", token: TOK, expiryMin: 60, lat: 6.5, lng: 3.3 }, t0);
ok("first post auto-claims", r.status === 200);
r = await s4.getOther("guest", TOK, t0 + 1000);
ok("auto-claimed session readable", r.body.other.lat === 6.5);

// wipe clears everything
s4.wipe();
r = await s4.getOther("guest", TOK, t0 + 2000);
ok("wipe clears session", r.body.other === null && r.body.claimed === false);

// v3: post returns the other side (one request post+poll), peerId passthrough
const s5 = new RelaySession();
await s5.claim(TOK, 60, t0);
await s5.postPos({ role: "host", token: TOK, lat: 6.5, lng: 3.3, peerId: "host-peer-1" }, t0 + 1000);
r = await s5.postPos({ role: "guest", token: TOK, lat: 6.6, lng: 3.4, peerId: "guest-peer-1" }, t0 + 2000);
ok("post returns other side with peerId", r.body.other && r.body.other.lat === 6.5 &&
  r.body.other.peerId === "host-peer-1");
r = await s5.postPos({ role: "host", token: TOK, lat: 6.51, lng: 3.31 }, t0 + 2900);
ok("900ms repost allowed (gap 800)", r.status === 200);

console.log("\n" + pass + " passed, " + fail + " failed");
process.exit(fail ? 1 : 0);
