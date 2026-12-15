#!/usr/bin/env node
// Rustudio MCP Server — a small, zero-dependency MCP (Streamable HTTP) server
// that sits in front of Rustudio's own local MCP endpoint (127.0.0.1:<port>/mcp)
// and makes it usable from Claude / ChatGPT connectors.
//
//   Claude  --HTTPS-->  [tunnel]  -->  this server  -->  127.0.0.1:44755/mcp (Rustudio)
//
// It replaces the localtunnel + Vercel relay chain: no database, no quota,
// no third-party relay. Run it next to Rustudio (Termux on the phone, or a PC)
// and expose it with any HTTPS tunnel (cloudflared recommended).

import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";

const VERSION = "1.0.0";
const PROTOCOLS = ["2025-06-18", "2025-03-26", "2024-11-05"];

// ---------------------------------------------------------------- config
function opt(name, env, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  if (i > 0 && process.argv[i + 1]) return process.argv[i + 1];
  return process.env[env] ?? fallback;
}

const HOME = os.homedir();
const CONFIG_HOME = process.env.XDG_CONFIG_HOME || path.join(HOME, ".config");
const CACHE_HOME = process.env.XDG_CACHE_HOME || path.join(HOME, ".cache");

const cfg = {
  listenPort: Number(opt("port", "PORT", "8787")),
  listenHost: opt("host", "HOST", "0.0.0.0"),
  rustudioHost: opt("rustudio-host", "RUSTUDIO_HOST", "127.0.0.1"),
  rustudioPort: opt("rustudio-port", "RUSTUDIO_PORT", ""),
  rustudioToken: opt("rustudio-token", "RUSTUDIO_TOKEN", ""),
  rustudioConfig: opt("rustudio-config", "RUSTUDIO_CONFIG", path.join(CONFIG_HOME, "rustudio", "mcp.json")),
  sessionsDir: opt("sessions", "RUSTUDIO_MCP_SESSIONS", path.join(CACHE_HOME, "rustudio", "mcp", "sessions")),
  stateDir: opt("state-dir", "RUSTUDIO_MCP_SERVER_HOME", path.join(CONFIG_HOME, "rustudio-mcp-server")),
  key: opt("key", "MCP_KEY", ""),
  timeoutMs: Number(opt("timeout", "UPSTREAM_TIMEOUT_MS", String(10 * 60 * 1000))),
};

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; }
}

/** The secret in the public URL. Generated once and kept, so the URL never changes. */
function loadKey() {
  if (cfg.key) return cfg.key;
  const file = path.join(cfg.stateDir, "key");
  try {
    const k = fs.readFileSync(file, "utf8").trim();
    if (/^[A-Za-z0-9_-]{32,128}$/.test(k)) return k;
  } catch { /* first run */ }
  const k = crypto.randomBytes(24).toString("base64url");
  try {
    fs.mkdirSync(cfg.stateDir, { recursive: true });
    fs.writeFileSync(file, k + "\n", { mode: 0o600 });
  } catch (e) {
    console.warn(`(could not save the key to ${file}: ${e.message}; it changes every start)`);
  }
  return k;
}
const KEY = loadKey();
if (!/^[A-Za-z0-9_-]{16,128}$/.test(KEY)) {
  console.error("MCP key must be 16-128 chars of A-Z a-z 0-9 _ -");
  process.exit(1);
}

function safeEqual(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

// ------------------------------------------------------- rustudio upstream
/** Where Rustudio's MCP is right now: explicit settings, else its own files. */
function locate() {
  let port = cfg.rustudioPort ? Number(cfg.rustudioPort) : 0;
  let token = cfg.rustudioToken;
  const settings = readJson(cfg.rustudioConfig);
  if (!token && settings?.token) token = settings.token;
  const windows = [];
  try {
    for (const f of fs.readdirSync(cfg.sessionsDir)) {
      if (!f.endsWith(".json")) continue;
      const full = path.join(cfg.sessionsDir, f);
      const v = readJson(full);
      if (v?.port) windows.push({ ...v, _mtime: fs.statSync(full).mtimeMs });
    }
    windows.sort((a, b) => b._mtime - a._mtime);
  } catch { /* no sessions dir */ }
  if (!port) port = windows[0]?.port || settings?.port || 44755;
  return { port, token, windows };
}

class UpstreamError extends Error {}

class Upstream {
  session = null;
  initResult = null;
  lastKey = "";

  async raw(body, { session = true } = {}) {
    const { port, token } = locate();
    const id = `${port}`;
    if (this.lastKey !== id) { this.session = null; this.initResult = null; this.lastKey = id; }
    const headers = {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    };
    if (token) headers.authorization = `Bearer ${token}`;
    if (session && this.session) headers["mcp-session-id"] = this.session;
    let res;
    try {
      res = await fetch(`http://${cfg.rustudioHost}:${port}/mcp`, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(cfg.timeoutMs),
      });
    } catch (e) {
      throw new UpstreamError(
        `Cannot reach Rustudio at ${cfg.rustudioHost}:${port} (${e.cause?.code || e.message}). ` +
          `Open Rustudio and turn MCP ON (the MCP button in the top bar).`
      );
    }
    const sid = res.headers.get("mcp-session-id");
    if (sid) this.session = sid;
    const text = await res.text();
    if (res.status === 401) {
      throw new UpstreamError(
        "Rustudio refused the token. Set RUSTUDIO_TOKEN (copy it from Rustudio's MCP panel) or point RUSTUDIO_CONFIG at its mcp.json."
      );
    }
    if (res.status === 404 || res.status === 400) {
      const err = new UpstreamError(`Rustudio HTTP ${res.status}: ${text.slice(0, 200)}`);
      err.sessionLost = true;
      throw err;
    }
    if (!res.ok) throw new UpstreamError(`Rustudio HTTP ${res.status}: ${text.slice(0, 200)}`);
    return parseReply(text, res.headers.get("content-type") || "", body.id);
  }

  async ensure() {
    if (this.initResult) return this.initResult;
    const r = await this.raw(
      {
        jsonrpc: "2.0", id: "init", method: "initialize",
        params: { protocolVersion: PROTOCOLS[0], capabilities: {}, clientInfo: { name: "rustudio-mcp-server", version: VERSION } },
      },
      { session: false }
    );
    this.initResult = r?.result ?? {};
    await this.raw({ jsonrpc: "2.0", method: "notifications/initialized" }).catch(() => {});
    return this.initResult;
  }

  /** Sends one request (with an id) and returns the JSON-RPC reply. */
  async request(msg) {
    await this.ensure();
    try {
      return await this.raw(msg);
    } catch (e) {
      if (!e.sessionLost) throw e;
      this.session = null; this.initResult = null;
      await this.ensure();
      return await this.raw(msg);
    }
  }
}

/** Rustudio answers with JSON; also accept an SSE stream carrying the reply. */
function parseReply(text, contentType, id) {
  if (!text.trim()) return null;
  if (contentType.includes("text/event-stream")) {
    let found = null;
    for (const block of text.split(/\n\n+/)) {
      const data = block.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trimStart()).join("\n");
      if (!data) continue;
      try {
        const m = JSON.parse(data);
        if (m.id === id || (found === null && (m.result || m.error))) found = m;
      } catch { /* skip */ }
    }
    return found;
  }
  try { return JSON.parse(text); } catch { throw new UpstreamError(`Rustudio sent a reply that is not JSON: ${text.slice(0, 120)}`); }
}

const upstream = new Upstream();
let cachedTools = [];

// ------------------------------------------------------------- local tools
const LOCAL_TOOLS = [
  {
    name: "rustudio_status",
    description:
      "Checks the link to Rustudio: whether its MCP endpoint answers, which port and windows were found, and this server's version. Call it first when other tools fail.",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true },
  },
];

const textResult = (t, isError = false) => ({ content: [{ type: "text", text: t }], isError });

async function status() {
  const { port, token, windows } = locate();
  const out = {
    server: `rustudio-mcp-server ${VERSION}`,
    rustudio: `${cfg.rustudioHost}:${port}`,
    token_found: Boolean(token),
    windows: windows.map(({ _mtime, ...w }) => w),
  };
  try {
    const init = await upstream.ensure();
    out.reachable = true;
    out.rustudio_server = init.serverInfo ?? null;
    const list = await upstream.request({ jsonrpc: "2.0", id: "t", method: "tools/list" });
    out.tool_count = list?.result?.tools?.length ?? 0;
  } catch (e) {
    out.reachable = false;
    out.problem = e.message;
  }
  return textResult(JSON.stringify(out, null, 2), out.reachable === false);
}

// ----------------------------------------------------------- JSON-RPC glue
const rpcResult = (id, result) => ({ jsonrpc: "2.0", id, result });
const rpcError = (id, code, message) => ({ jsonrpc: "2.0", id, error: { code, message } });

const DEFAULT_INSTRUCTIONS =
  "Drives a live Rustudio window (a native Roblox Studio for Android): the place tree, properties, scripts, Luau, Output, screenshots, Play/Stop. " +
  "Call rustudio_status first if a tool fails.";

async function handleOne(msg) {
  if (!msg || typeof msg !== "object" || msg.jsonrpc !== "2.0") return rpcError(msg?.id ?? null, -32600, "Invalid request");
  const { id, method, params = {} } = msg;
  if (id === undefined || id === null) return null; // notification

  switch (method) {
    case "initialize": {
      const asked = params.protocolVersion;
      const version = PROTOCOLS.includes(asked) ? asked : PROTOCOLS[0];
      let instructions = DEFAULT_INSTRUCTIONS;
      try { instructions = (await upstream.ensure()).instructions || instructions; } catch { /* offline: still initialise */ }
      return rpcResult(id, {
        protocolVersion: version,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "rustudio", title: "Rustudio", version: VERSION },
        instructions,
      });
    }
    case "ping": return rpcResult(id, {});
    case "resources/list": return rpcResult(id, { resources: [] });
    case "prompts/list": return rpcResult(id, { prompts: [] });
    case "tools/list": {
      try {
        const r = await upstream.request({ jsonrpc: "2.0", id, method: "tools/list" });
        if (r?.result?.tools) cachedTools = r.result.tools;
      } catch { /* offline: serve the last list we saw */ }
      return rpcResult(id, { tools: [...cachedTools, ...LOCAL_TOOLS] });
    }
    case "tools/call": {
      const name = params.name;
      if (name === "rustudio_status") return rpcResult(id, await status());
      try {
        const r = await upstream.request({ jsonrpc: "2.0", id, method: "tools/call", params });
        if (!r) return rpcResult(id, textResult("Rustudio sent an empty answer.", true));
        return { ...r, id };
      } catch (e) {
        // A tool failure, not a protocol failure: the model can read it and tell the person.
        return rpcResult(id, textResult(e.message, true));
      }
    }
    default: return rpcError(id, -32601, `Method not found: ${method}`);
  }
}

// -------------------------------------------------------------------- HTTP
const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, DELETE, OPTIONS",
  "access-control-allow-headers": "Content-Type, Authorization, Accept, Mcp-Session-Id, Last-Event-ID, MCP-Protocol-Version",
  "access-control-expose-headers": "Mcp-Session-Id, MCP-Protocol-Version",
};

function send(res, status, body, headers = {}) {
  const isObj = body !== undefined && typeof body === "object";
  res.writeHead(status, { ...CORS, ...(isObj ? { "content-type": "application/json" } : {}), ...headers });
  res.end(body === undefined ? undefined : isObj ? JSON.stringify(body) : body);
}

function readBody(req, limit = 25 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on("data", (c) => { size += c.length; if (size > limit) { reject(new Error("body too large")); req.destroy(); } else chunks.push(c); });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

/** Accepts the key in the path (/mcp/<key>) or as a Bearer token on /mcp. */
function authorised(req, pathname) {
  const m = pathname.match(/^\/mcp\/([^/]+)\/?$/);
  if (m) return safeEqual(m[1], KEY);
  if (/^\/mcp\/?$/.test(pathname)) {
    const h = String(req.headers.authorization || "");
    return safeEqual(h.replace(/^Bearer\s+/i, "").trim(), KEY);
  }
  return false;
}

const server = http.createServer(async (req, res) => {
  const { pathname } = new URL(req.url, "http://x");
  if (req.method === "OPTIONS") return send(res, 204);

  if (pathname === "/health" || pathname === "/") {
    return send(res, 200, { ok: true, name: "rustudio-mcp-server", version: VERSION });
  }
  if (!pathname.startsWith("/mcp")) return send(res, 404, { error: "not found" });
  if (!authorised(req, pathname)) return send(res, 401, rpcError(null, -32001, "Unauthorized: wrong or missing MCP key."), { "www-authenticate": "Bearer" });

  if (req.method === "GET") return send(res, 405, undefined, { allow: "POST, DELETE" });
  if (req.method === "DELETE") return send(res, 204);
  if (req.method !== "POST") return send(res, 405, undefined, { allow: "POST, DELETE" });

  let payload;
  try { payload = JSON.parse(await readBody(req)); }
  catch { return send(res, 400, rpcError(null, -32700, "Parse error")); }

  try {
    if (Array.isArray(payload)) {
      const replies = (await Promise.all(payload.map(handleOne))).filter(Boolean);
      return replies.length ? send(res, 200, replies) : send(res, 202);
    }
    const reply = await handleOne(payload);
    return reply ? send(res, 200, reply) : send(res, 202);
  } catch (e) {
    return send(res, 500, rpcError(payload?.id ?? null, -32603, `Internal error: ${e.message}`));
  }
});

server.requestTimeout = 0; // tool calls (Play, screenshots) can take minutes
server.headersTimeout = 60_000;

if (process.argv.includes("--print-config")) {
  console.log(JSON.stringify({ key: KEY, path: `/mcp/${KEY}`, rustudio: locate() }, null, 2));
  process.exit(0);
}

server.listen(cfg.listenPort, cfg.listenHost, () => {
  const loc = locate();
  console.log(`rustudio-mcp-server ${VERSION}`);
  console.log(`  listening      http://${cfg.listenHost}:${cfg.listenPort}`);
  console.log(`  local MCP URL  http://127.0.0.1:${cfg.listenPort}/mcp/${KEY}`);
  console.log(`  Rustudio       ${cfg.rustudioHost}:${loc.port}  (token ${loc.token ? "found" : "NOT found: set RUSTUDIO_TOKEN"})`);
  console.log(`\nPublic URL: run a tunnel, e.g.  cloudflared tunnel --url http://127.0.0.1:${cfg.listenPort}`);
  console.log(`then add  https://<tunnel-host>/mcp/${KEY}  as a custom connector in Claude.`);
});
