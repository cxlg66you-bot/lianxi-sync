#!/usr/bin/env node
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, extname } from "node:path";
import { fileURLToPath } from "node:url";

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".webmanifest": "application/manifest+json",
  ".json": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".ico": "image/x-icon",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
};

function walk(dir, files = []) {
  for (const name of readdirSync(dir)) {
    if (name === "." || name === "..") continue;
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) walk(full, files);
    else files.push(full);
  }
  return files;
}

const projectName = process.argv[2];
const root = process.argv[3];
const outPath = process.argv[4] || `/tmp/${projectName}-deploy-fn.js`;
const defaultWorker = join(dirname(fileURLToPath(import.meta.url)), "..", "pages", "_worker.js");
const workerPath = process.argv[5] || defaultWorker;
if (!projectName || !root) {
  console.error("usage: make-pages-deploy.mjs <projectName> <rootDir> [out.js] [worker.js]");
  process.exit(1);
}

const ALLOWED = new Set(["schulte-lianxi", "shudu-lianxi", "guandan-xuetang"]);
if (!ALLOWED.has(projectName)) {
  console.error("refusing unknown Pages project:", projectName);
  process.exit(1);
}

const accountId = "67bd8170e4bfd30f8f60085dcdd4cd8f";
const all = walk(root)
  .map((full) => {
    const rel = "/" + relative(root, full).replaceAll("\\", "/");
    const ext = extname(full).toLowerCase();
    const contentType = TYPES[ext] || (rel === "/_headers" ? "text/plain; charset=utf-8" : null);
    return { full, rel, contentType };
  })
  .filter((f) => {
    if (f.rel.includes("/layout-shots/")) return false;
    if (f.rel.includes("/scripts/")) return false;
    if (f.rel.includes("/test/")) return false;
    if (f.rel.endsWith("/README.md")) return false;
    if (f.rel.endsWith(".md")) return false;
    if (f.rel === "/_worker.js" || f.rel.endsWith("/_worker.js")) return false;
    if (f.rel === "/_routes.json") return false;
    return Boolean(f.contentType);
  })
  .sort((a, b) => a.rel.localeCompare(b.rel));

const files = all.map((f) => {
  const buf = readFileSync(f.full);
  return {
    path: f.rel,
    hash: createHash("md5").update(buf).digest("hex"),
    contentType: f.contentType,
    size: buf.length,
    base64: buf.toString("base64"),
  };
});

const fileLiteral = JSON.stringify(files, null, 2);
const workerJs = readFileSync(workerPath, "utf8");
const fn = `async () => {
  const accountId = ${JSON.stringify(accountId)};
  const projectName = ${JSON.stringify(projectName)};
  const files = ${fileLiteral};
  const workerJs = ${JSON.stringify(workerJs)};

  const got = await cloudflare.request({
    method: "GET",
    path: "/accounts/" + accountId + "/pages/projects/" + projectName,
  });
  const project = got.result;
  if (!project) throw new Error("project " + projectName + " not found; refusing to create a new one");
  if (project.name !== projectName) throw new Error("project name mismatch");

  const tokenRes = await cloudflare.request({
    method: "GET",
    path: "/accounts/" + accountId + "/pages/projects/" + projectName + "/upload-token",
  });
  const jwt = tokenRes && tokenRes.result && tokenRes.result.jwt;
  if (!jwt) throw new Error("upload-token response had no jwt");
  const auth = { Authorization: "Bearer " + jwt };
  const hashes = files.map((f) => f.hash);

  const missingRes = await cloudflare.request({
    method: "POST",
    path: "/pages/assets/check-missing",
    headers: auth,
    body: { hashes },
  });
  const missingList = missingRes.result || [];
  const missing = new Set(Array.isArray(missingList) ? missingList : missingList.hashes || []);

  const payload = [];
  const seen = new Set();
  for (const file of files) {
    if (!missing.has(file.hash) || seen.has(file.hash)) continue;
    seen.add(file.hash);
    payload.push({
      key: file.hash,
      value: file.base64,
      base64: true,
      metadata: { contentType: file.contentType },
    });
  }
  if (payload.length) {
    await cloudflare.request({
      method: "POST",
      path: "/pages/assets/upload",
      headers: auth,
      body: payload,
    });
  }

  await cloudflare.request({
    method: "POST",
    path: "/pages/assets/upsert-hashes",
    headers: auth,
    body: { hashes },
  });

  const manifest = {};
  for (const file of files) manifest[file.path] = file.hash;
  const boundary = "----LianxiPagesBoundary7f3a9c2e";
  const part = (name, content, type, filename) => {
    let head = "--" + boundary + "\\r\\nContent-Disposition: form-data; name=\\"" + name + "\\"";
        if (filename) head += "; filename=\\"" + filename + "\\"";
    if (type) head += "\\r\\nContent-Type: " + type;
    return head + "\\r\\n\\r\\n" + content + "\\r\\n";
  };
  const body =
    part("manifest", JSON.stringify(manifest), "application/json") +
    part("branch", "main") +
    part("_worker.js", workerJs, "application/javascript+module", "_worker.js") +
    "--" + boundary + "--\\r\\n";

  const deployed = await cloudflare.request({
    method: "POST",
    path: "/accounts/" + accountId + "/pages/projects/" + projectName + "/deployments",
    headers: { "Content-Type": "multipart/form-data; boundary=" + boundary },
    body,
  });
  const result = deployed.result || {};
  return {
    project_name: projectName,
    project_id: project.id,
    project_subdomain: project.subdomain,
    id: result.id,
    short_id: result.short_id,
    environment: result.environment,
    url: result.url,
    created_on: result.created_on,
    latest_stage: result.latest_stage,
    files: files.map((f) => ({ path: f.path, hash: f.hash, size: f.size })),
    uploaded: payload.length,
    missing_count: missing.size,
    has_worker: Boolean(workerJs && workerJs.length),
    worker_bytes: workerJs.length,
  };
}
`;

writeFileSync(outPath, fn);
console.log(JSON.stringify({
  projectName,
  root,
  outPath,
  fileCount: files.length,
  totalBytes: files.reduce((s, f) => s + f.size, 0),
  files: files.map((f) => ({ path: f.path, hash: f.hash, size: f.size })),
  fnBytes: fn.length,
  workerPath,
  workerBytes: workerJs.length,
}, null, 2));
