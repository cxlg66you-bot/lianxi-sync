const UPSTREAM = "https://lianxi-sync.xzx.workers.dev";

function apiPath(pathname) {
  if (pathname === "/api/sync") return "/";
  if (pathname.startsWith("/api/sync/")) {
    const rest = pathname.slice("/api/sync".length);
    return rest || "/";
  }
  return null;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = apiPath(url.pathname);
    if (path == null) {
      return env.ASSETS.fetch(request);
    }

    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: { "Cache-Control": "no-store" },
      });
    }

    const dest = new URL(path + url.search, UPSTREAM);
    const headers = new Headers();
    const auth = request.headers.get("Authorization");
    if (auth) headers.set("Authorization", auth);
    const ct = request.headers.get("Content-Type");
    if (ct) headers.set("Content-Type", ct);
    headers.set("Accept", request.headers.get("Accept") || "application/json");
    const ip = request.headers.get("CF-Connecting-IP");
    if (ip) headers.set("X-Forwarded-For", ip);

    const init = { method: request.method, headers };
    if (request.method !== "GET" && request.method !== "HEAD") {
      init.body = request.body;
    }

    let res;
    try {
      if (env.SYNC && typeof env.SYNC.fetch === "function") {
        res = await env.SYNC.fetch(new Request(dest.toString(), init));
      } else {
        res = await fetch(dest.toString(), init);
      }
    } catch {
      return new Response(JSON.stringify({ ok: false, error: "同步服务暂时不可用，请稍后再试。" }), {
        status: 502,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "no-store",
        },
      });
    }

    const out = new Headers();
    out.set("Content-Type", res.headers.get("Content-Type") || "application/json; charset=utf-8");
    out.set("Cache-Control", "no-store");
    return new Response(res.body, { status: res.status, headers: out });
  },
};
