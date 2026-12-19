/* Come Find Me — ephemeral location relay (Cloudflare Worker + Durable Object).
 *
 * Why this exists: direct phone-to-phone WebRTC cannot always punch through
 * carrier-grade NAT (common on Nigerian mobile data) and there is no free
 * no-key TURN left. When the direct link fails, the app falls back here:
 * positions pass through briefly and are deleted right after.
 *
 * Design choices:
 * - One Durable Object per session code, state held IN MEMORY ONLY.
 *   Nothing is written to storage, so there is no location history to leak,
 *   and no KV eventual-consistency lag or free-tier write quota to hit.
 *   (KV was rejected: ~60s propagation + 1,000 writes/day free limit make
 *   3-second position updates unworkable.)
 * - Session claimed with a random 32-hex token (only its SHA-256 hash is
 *   kept, in memory). Every request must present the token.
 * - Positions expire after 90 s without refresh; the whole session is
 *   wiped on /api/end or when its expiry passes (alarm + lazy check).
 * - Rate limited per role; payloads validated and size-capped.
 *
 * API (JSON, CORS open — the token is the credential):
 *   GET  /                      health
 *   POST /api/session {code, token, expiryMin}          claim/refresh claim
 *   POST /api/pos     {code, role, token, name, colour, startedAt,
 *                      expiryMin, lat?, lng?, acc?, speed?, posTs?}
 *   GET  /api/pos?code=XXXXXX&role=host   (header x-cfm-token)
 *                      -> { ok, other: {...}|null, ended: bool }
 *   POST /api/end     {code, role, token}
 */

const CODE_RE = /^[A-Z0-9]{6}$/;
const TOKEN_RE = /^[a-f0-9]{32}$/;
const POS_TTL_MS = 90_000;
const MIN_POST_GAP_MS = 800;
const MAX_BODY = 2048;

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type,x-cfm-token",
      "Cache-Control": "no-store",
    },
  });
}

async function sha256Hex(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, "0")).join("");
}

function validPos(p) {
  if (p.lat == null && p.lng == null) return true; // presence-only post
  return Number.isFinite(p.lat) && Number.isFinite(p.lng) &&
    p.lat >= -90 && p.lat <= 90 && p.lng >= -180 && p.lng <= 180;
}

/* Pure session state machine — unit-tested in Node (test-relay.mjs).
   `now` is injected so tests control time. */
export class RelaySession {
  constructor() {
    this.tokenHash = null;
    this.expiresAt = 0;
    this.ended = false;
    this.pos = { host: null, guest: null };       // {..fields, receivedAt}
    this.lastPostAt = { host: 0, guest: 0 };
  }
  wipe() {
    this.tokenHash = null; this.expiresAt = 0; this.ended = false;
    this.pos = { host: null, guest: null };
    this.lastPostAt = { host: 0, guest: 0 };
  }
  expired(now) { return this.tokenHash && now > this.expiresAt; }

  async claim(token, expiryMin, now) {
    if (!TOKEN_RE.test(token || "")) return { status: 400, body: { ok: false, error: "bad token" } };
    const hash = await sha256Hex(token);
    if (this.tokenHash && !this.expired(now) && this.tokenHash !== hash)
      return { status: 403, body: { ok: false, error: "session claimed by another token" } };
    const mins = Math.min(Math.max(Number(expiryMin) || 60, 5), 180);
    if (!this.tokenHash || this.expired(now)) this.wipe();
    this.tokenHash = hash;
    this.expiresAt = Math.max(this.expiresAt, now + mins * 60000);
    return { status: 200, body: { ok: true, expiresAt: this.expiresAt } };
  }

  async authed(token, now) {
    if (!this.tokenHash || this.expired(now)) return false;
    if (!TOKEN_RE.test(token || "")) return false;
    return (await sha256Hex(token)) === this.tokenHash;
  }

  async postPos(p, now) {
    if (p.role !== "host" && p.role !== "guest")
      return { status: 400, body: { ok: false, error: "bad role" } };
    if (!validPos(p)) return { status: 400, body: { ok: false, error: "bad position" } };
    // Auto-claim on first post so a relay that restarted mid-session heals.
    if (!this.tokenHash || this.expired(now)) {
      const c = await this.claim(p.token, p.expiryMin, now);
      if (c.status !== 200) return c;
    } else if (!(await this.authed(p.token, now))) {
      return { status: 403, body: { ok: false, error: "bad token for session" } };
    }
    if (now - this.lastPostAt[p.role] < MIN_POST_GAP_MS)
      return { status: 429, body: { ok: false, error: "slow down" } };
    this.lastPostAt[p.role] = now;
    this.pos[p.role] = {
      role: p.role,
      name: String(p.name || "Friend").slice(0, 24),
      colour: /^#[a-f0-9]{6}$/i.test(p.colour || "") ? p.colour : "#f59e0b",
      startedAt: Number(p.startedAt) || null,
      expiryMin: Number(p.expiryMin) || null,
      lat: p.lat ?? null, lng: p.lng ?? null,
      acc: Number.isFinite(p.acc) ? p.acc : null,
      speed: Number.isFinite(p.speed) ? p.speed : null,
      posTs: Number(p.posTs) || null,
      peerId: typeof p.peerId === "string" ? p.peerId.slice(0, 64) : null,
      receivedAt: now,
    };
    const other = this.pos[p.role === "host" ? "guest" : "host"];
    const fresh = other && (now - other.receivedAt) <= POS_TTL_MS ? other : null;
    return { status: 200, body: { ok: true, other: fresh, ended: this.ended } };
  }

  async getOther(role, token, now) {
    if (role !== "host" && role !== "guest")
      return { status: 400, body: { ok: false, error: "bad role" } };
    if (!this.tokenHash || this.expired(now))
      return { status: 200, body: { ok: true, other: null, ended: this.ended, claimed: false } };
    if (!(await this.authed(token, now)))
      return { status: 403, body: { ok: false, error: "bad token for session" } };
    const other = this.pos[role === "host" ? "guest" : "host"];
    const fresh = other && (now - other.receivedAt) <= POS_TTL_MS ? other : null;
    return { status: 200, body: { ok: true, other: fresh, ended: this.ended, claimed: true } };
  }

  async end(role, token, now) {
    if (this.tokenHash && !(await this.authed(token, now)))
      return { status: 403, body: { ok: false, error: "bad token for session" } };
    this.pos = { host: null, guest: null };
    this.ended = true;
    // Keep tokenHash briefly so the other side learns it ended, then the
    // alarm/expiry wipes everything. Shorten expiry to 2 minutes.
    this.expiresAt = Math.min(this.expiresAt || now + 120000, now + 120000);
    return { status: 200, body: { ok: true } };
  }
}

export class ComeFindMeRelay {
  constructor(ctx) {
    this.ctx = ctx;
    this.session = new RelaySession();
  }
  async fetch(request) {
    const url = new URL(request.url);
    const now = Date.now();
    let result;
    if (request.method === "POST") {
      const text = await request.text();
      if (text.length > MAX_BODY) return json({ ok: false, error: "too large" }, 413);
      let body;
      try { body = JSON.parse(text || "{}"); }
      catch { return json({ ok: false, error: "bad json" }, 400); }
      if (url.pathname === "/api/session")
        result = await this.session.claim(body.token, body.expiryMin, now);
      else if (url.pathname === "/api/pos")
        result = await this.session.postPos(body, now);
      else if (url.pathname === "/api/end")
        result = await this.session.end(body.role, body.token, now);
      else return json({ ok: false, error: "not found" }, 404);
    } else if (request.method === "GET" && url.pathname === "/api/pos") {
      result = await this.session.getOther(
        url.searchParams.get("role"),
        request.headers.get("x-cfm-token") || "",
        now);
    } else {
      return json({ ok: false, error: "not found" }, 404);
    }
    // Arm cleanup so an abandoned session wipes itself at expiry.
    if (this.session.expiresAt > now) {
      try { await this.ctx.storage.setAlarm(this.session.expiresAt + 1000); } catch {}
    }
    return json(result.body, result.status);
  }
  async alarm() { this.session.wipe(); }
}

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") return json({ ok: true });
    const url = new URL(request.url);
    if (url.pathname === "/")
      return json({ ok: true, service: "come-find-me-relay", version: 3 });
    // Route to the Durable Object for this session code.
    let code = url.searchParams.get("code") || "";
    if (request.method === "POST") {
      const clone = request.clone();
      try { code = (await clone.json()).code || code; } catch {}
    }
    code = String(code).toUpperCase();
    if (!CODE_RE.test(code)) return json({ ok: false, error: "bad code" }, 400);
    const id = env.RELAY.idFromName(code);
    return env.RELAY.get(id).fetch(request);
  },
};
