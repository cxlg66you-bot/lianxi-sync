import {
  APPS,
  mergeApp,
  normalizeCode,
  formatCode,
  isValidCode,
  generateCode,
  hashCode,
  timingSafeEqualHex,
} from "./merge.js";

const ALLOWED_ORIGINS = new Set([
  "https://schulte-lianxi.pages.dev",
  "https://shudu-lianxi.pages.dev",
  "https://guandan-xuetang.pages.dev",
]);

const MAX_PAYLOAD_BYTES = 200_000;
const REGISTER_LIMIT = 20;
const REGISTER_WINDOW_MS = 60 * 60 * 1000;
const AUTH_FAIL_LIMIT = 10;
const AUTH_FAIL_WINDOW_MS = 15 * 60 * 1000;
const API_LIMIT = 120;
const API_WINDOW_MS = 15 * 60 * 1000;

function corsHeaders(origin) {
  const headers = {
    "Access-Control-Allow-Methods": "GET, POST, PUT, OPTIONS",
    "Access-Control-Allow-Headers": "Authorization, Content-Type",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin",
  };
  if (origin && isAllowedOrigin(origin)) {
    headers["Access-Control-Allow-Origin"] = origin;
  }
  return headers;
}

function isAllowedOrigin(origin) {
  if (!origin) return false;
  if (ALLOWED_ORIGINS.has(origin)) return true;
  try {
    const u = new URL(origin);
    return u.protocol === "http:" && (u.hostname === "localhost" || u.hostname === "127.0.0.1");
  } catch {
    return false;
  }
}

function json(body, status, origin) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...corsHeaders(origin),
    },
  });
}

function clientIp(request) {
  return request.headers.get("CF-Connecting-IP") || request.headers.get("x-forwarded-for") || "unknown";
}

async function hashText(text) {
  const data = new TextEncoder().encode(text);
  const buf = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function rateLimit(env, kind, ip, limit, windowMs) {
  const now = Date.now();
  const windowStart = Math.floor(now / windowMs) * windowMs;
  const ipHash = (await hashText("ip:" + ip)).slice(0, 24);
  const bucket = `${kind}:${ipHash}:${windowStart}`;
  const expires = windowStart + windowMs + 60_000;
  try {
    await env.DB.prepare("DELETE FROM rate_limits WHERE expires_at < ?").bind(now).run();
  } catch {
    // table may not exist yet on first boot; ignore
  }
  await env.DB.prepare(
    "INSERT INTO rate_limits (bucket, count, expires_at) VALUES (?, 1, ?) ON CONFLICT(bucket) DO UPDATE SET count = count + 1",
  )
    .bind(bucket, expires)
    .run();
  const row = await env.DB.prepare("SELECT count FROM rate_limits WHERE bucket = ?").bind(bucket).first();
  const count = row && Number(row.count) || 1;
  return { ok: count <= limit, count, retryAfterSec: Math.max(1, Math.ceil((windowStart + windowMs - now) / 1000)) };
}

function readBearer(request) {
  const h = request.headers.get("Authorization") || "";
  const m = /^Bearer\s+(.+)$/i.exec(h);
  return m ? m[1].trim() : "";
}

async function readJson(request) {
  const text = await request.text();
  if (!text) return {};
  if (text.length > MAX_PAYLOAD_BYTES + 4096) {
    const err = new Error("payload too large");
    err.status = 413;
    throw err;
  }
  try {
    const data = JSON.parse(text);
    if (!data || typeof data !== "object") return {};
    return data;
  } catch {
    const err = new Error("invalid json");
    err.status = 400;
    throw err;
  }
}

async function lookupAccount(env, code) {
  if (!isValidCode(code)) return null;
  const digest = await hashCode(code);
  const row = await env.DB.prepare(
    "SELECT id, code_hash, created_at, last_seen_at FROM accounts WHERE code_hash = ?",
  )
    .bind(digest)
    .first();
  if (!row) return null;
  if (!timingSafeEqualHex(String(row.code_hash), digest)) return null;
  return row;
}

async function touchAccount(env, id) {
  await env.DB.prepare("UPDATE accounts SET last_seen_at = ? WHERE id = ?").bind(Date.now(), id).run();
}

function appFromPath(pathname) {
  const parts = pathname.split("/").filter(Boolean);
  // /v1/data/:app
  if (parts.length >= 3 && parts[0] === "v1" && parts[1] === "data") {
    return parts[2];
  }
  return "";
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin");
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";

    if (request.method === "OPTIONS") {
      if (origin && !isAllowedOrigin(origin)) {
        return new Response(null, { status: 403, headers: corsHeaders(null) });
      }
      return new Response(null, { status: 204, headers: corsHeaders(origin) });
    }

    try {
      if (request.method === "GET" && (path === "/" || path === "/health")) {
        return json({ ok: true, service: "lianxi-sync" }, 200, origin);
      }

      const ip = clientIp(request);
      const apiGate = await rateLimit(env, "api", ip, API_LIMIT, API_WINDOW_MS);
      if (!apiGate.ok) {
        return json({ ok: false, error: "请求过于频繁，请稍后再试。", retryAfter: apiGate.retryAfterSec }, 429, origin);
      }

      if (request.method === "POST" && path === "/v1/register") {
        const gate = await rateLimit(env, "register", ip, REGISTER_LIMIT, REGISTER_WINDOW_MS);
        if (!gate.ok) {
          return json({ ok: false, error: "生成次数过多，请稍后再试。", retryAfter: gate.retryAfterSec }, 429, origin);
        }
        let code = "";
        let digest = "";
        let id = "";
        for (let i = 0; i < 5; i += 1) {
          code = generateCode();
          digest = await hashCode(code);
          id = crypto.randomUUID();
          try {
            const now = Date.now();
            await env.DB.prepare(
              "INSERT INTO accounts (id, code_hash, created_at, last_seen_at) VALUES (?, ?, ?, ?)",
            )
              .bind(id, digest, now, now)
              .run();
            return json({ ok: true, code: formatCode(code), createdAt: now }, 201, origin);
          } catch (e) {
            if (i === 4) throw e;
          }
        }
      }

      if (request.method === "POST" && path === "/v1/session") {
        const body = await readJson(request);
        const code = body.code || readBearer(request);
        const failGate = await rateLimit(env, "auth-try", ip, AUTH_FAIL_LIMIT * 5, AUTH_FAIL_WINDOW_MS);
        if (!failGate.ok) {
          return json({ ok: false, error: "尝试次数过多，请稍后再试。", retryAfter: failGate.retryAfterSec }, 429, origin);
        }
        const account = await lookupAccount(env, code);
        if (!account) {
          const fails = await rateLimit(env, "auth-fail", ip, AUTH_FAIL_LIMIT, AUTH_FAIL_WINDOW_MS);
          if (!fails.ok) {
            return json({ ok: false, error: "尝试次数过多，请稍后再试。", retryAfter: fails.retryAfterSec }, 429, origin);
          }
          return json({ ok: false, error: "同步码不正确或已失效。" }, 401, origin);
        }
        await touchAccount(env, account.id);
        const rows = await env.DB.prepare(
          "SELECT app, updated_at, revision FROM app_data WHERE account_id = ?",
        )
          .bind(account.id)
          .all();
        const apps = {};
        for (const row of rows.results || []) {
          apps[row.app] = { updatedAt: row.updated_at, revision: row.revision };
        }
        return json({
          ok: true,
          createdAt: account.created_at,
          lastSeenAt: Date.now(),
          apps,
        }, 200, origin);
      }

      if (path.startsWith("/v1/data/")) {
        const app = appFromPath(path);
        if (!APPS.includes(app)) {
          return json({ ok: false, error: "未知的应用。" }, 400, origin);
        }
        const body = request.method === "GET" ? {} : await readJson(request);
        const code = readBearer(request) || body.code;
        const account = await lookupAccount(env, code);
        if (!account) {
          const fails = await rateLimit(env, "auth-fail", ip, AUTH_FAIL_LIMIT, AUTH_FAIL_WINDOW_MS);
          if (!fails.ok) {
            return json({ ok: false, error: "尝试次数过多，请稍后再试。", retryAfter: fails.retryAfterSec }, 429, origin);
          }
          return json({ ok: false, error: "同步码不正确或已失效。" }, 401, origin);
        }
        await touchAccount(env, account.id);
        const stored = await env.DB.prepare(
          "SELECT payload, updated_at, revision FROM app_data WHERE account_id = ? AND app = ?",
        )
          .bind(account.id, app)
          .first();

        if (request.method === "GET") {
          return json({
            ok: true,
            app,
            payload: stored ? JSON.parse(stored.payload) : null,
            updatedAt: stored ? stored.updated_at : null,
            revision: stored ? stored.revision : 0,
          }, 200, origin);
        }

        if (request.method === "PUT") {
          if (body.payload == null || typeof body.payload !== "object") {
            return json({ ok: false, error: "缺少有效的成绩数据。" }, 400, origin);
          }
          const encoded = JSON.stringify(body.payload);
          if (new TextEncoder().encode(encoded).length > MAX_PAYLOAD_BYTES) {
            return json({ ok: false, error: "同步数据过大。" }, 413, origin);
          }
          let remote = null;
          if (stored && stored.payload) {
            try {
              remote = JSON.parse(stored.payload);
            } catch {
              remote = null;
            }
          }
          const merged = mergeApp(app, body.payload, remote);
          const mergedText = JSON.stringify(merged);
          const now = Date.now();
          const revision = stored ? Number(stored.revision) + 1 : 1;
          await env.DB.prepare(
            "INSERT INTO app_data (account_id, app, payload, updated_at, revision) VALUES (?, ?, ?, ?, ?) ON CONFLICT(account_id, app) DO UPDATE SET payload = excluded.payload, updated_at = excluded.updated_at, revision = excluded.revision",
          )
            .bind(account.id, app, mergedText, now, revision)
            .run();
          return json({ ok: true, app, payload: merged, updatedAt: now, revision }, 200, origin);
        }
      }

      return json({ ok: false, error: "找不到该接口。" }, 404, origin);
    } catch (err) {
      const status = err && err.status ? err.status : 500;
      const msg = status === 413 ? "同步数据过大。" : status === 400 ? "请求无效。" : "服务暂时不可用，请稍后再试。";
      return json({ ok: false, error: msg }, status, origin);
    }
  },
};
