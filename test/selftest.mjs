// node test/selftest.mjs  — starts a fake Rustudio + this server and checks the flow.
import http from "node:http";
import { spawn } from "node:child_process";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const TOKEN = "fake-token-1234567890";
const KEY = "k".repeat(40);
let sse = false;
const seen = [];

// ---- fake Rustudio (same contract as src/mcp/server.rs)
const fake = http.createServer((req, res) => {
  let b = "";
  req.on("data", (c) => (b += c));
  req.on("end", () => {
    if (req.headers.authorization !== `Bearer ${TOKEN}`) { res.writeHead(401); return res.end("{}"); }
    const m = JSON.parse(b);
    seen.push({ method: m.method, session: req.headers["mcp-session-id"] || null });
    if (m.id === undefined) { res.writeHead(202); return res.end(); }
    let result;
    const headers = { "content-type": sse ? "text/event-stream" : "application/json" };
    if (m.method === "initialize") {
      headers["mcp-session-id"] = "sess-1";
      result = { protocolVersion: "2025-06-18", serverInfo: { name: "rustudio-fake" }, instructions: "fake instructions", capabilities: { tools: {} } };
    } else if (req.headers["mcp-session-id"] !== "sess-1") { res.writeHead(404); return res.end("no session"); }
    else if (m.method === "tools/list") result = { tools: [{ name: "get_tree", inputSchema: { type: "object" } }, { name: "run_luau", inputSchema: { type: "object" } }] };
    else if (m.method === "tools/call") result = { content: [{ type: "text", text: `ran ${m.params.name} ${JSON.stringify(m.params.arguments || {})}` }], isError: false };
    else { res.writeHead(200, headers); return res.end(JSON.stringify({ jsonrpc: "2.0", id: m.id, error: { code: -32601, message: "nope" } })); }
    const body = JSON.stringify({ jsonrpc: "2.0", id: m.id, result });
    res.writeHead(200, headers);
    res.end(sse ? `event: message\ndata: ${body}\n\n` : body);
  });
});
await new Promise((r) => fake.listen(0, "127.0.0.1", r));
const fakePort = fake.address().port;

// ---- our server
const OURS = 18787;
const child = spawn(process.execPath, [path.join(here, "..", "server.mjs")], {
  env: { ...process.env, PORT: String(OURS), HOST: "127.0.0.1", MCP_KEY: KEY, RUSTUDIO_PORT: String(fakePort), RUSTUDIO_TOKEN: TOKEN, RUSTUDIO_MCP_SESSIONS: "/nonexistent" },
  stdio: ["ignore", "pipe", "inherit"],
});
await new Promise((r) => child.stdout.on("data", (d) => String(d).includes("Public URL") && r()));

const url = `http://127.0.0.1:${OURS}/mcp/${KEY}`;
const rpc = async (body, u = url) => {
  const r = await fetch(u, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const t = await r.text();
  return { status: r.status, json: t ? JSON.parse(t) : null };
};

let ok = 0;
const check = (name, fn) => fn().then(() => { ok++; console.log("  ok  ", name); }, (e) => { console.error("  FAIL", name, "\n", e); process.exitCode = 1; });

await check("health", async () => assert.equal((await (await fetch(`http://127.0.0.1:${OURS}/health`)).json()).ok, true));
await check("wrong key -> 401", async () => assert.equal((await rpc({ jsonrpc: "2.0", id: 1, method: "ping" }, `http://127.0.0.1:${OURS}/mcp/${"x".repeat(40)}`)).status, 401));
await check("initialize uses Rustudio's instructions", async () => {
  const r = await rpc({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } });
  assert.equal(r.json.result.protocolVersion, "2025-06-18");
  assert.equal(r.json.result.instructions, "fake instructions");
});
await check("notification -> 202", async () => assert.equal((await rpc({ jsonrpc: "2.0", method: "notifications/initialized" })).status, 202));
await check("tools/list = Rustudio tools + rustudio_status", async () => {
  const names = (await rpc({ jsonrpc: "2.0", id: 2, method: "tools/list" })).json.result.tools.map((t) => t.name);
  assert.deepEqual(names, ["get_tree", "run_luau", "rustudio_status"]);
});
await check("tools/call is forwarded with the session", async () => {
  const r = await rpc({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "run_luau", arguments: { code: "print(1)" } } });
  assert.match(r.json.result.content[0].text, /ran run_luau/);
  assert.equal(r.json.id, 3);
  assert.equal(seen.filter((s) => s.method === "tools/call").at(-1).session, "sess-1");
});
await check("rustudio_status reports reachable", async () => {
  const r = await rpc({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "rustudio_status" } });
  assert.equal(JSON.parse(r.json.result.content[0].text).reachable, true);
});
await check("batch", async () => {
  const r = await rpc([{ jsonrpc: "2.0", id: 5, method: "ping" }, { jsonrpc: "2.0", id: 6, method: "tools/list" }]);
  assert.equal(r.json.length, 2);
});
await check("SSE replies from Rustudio are understood", async () => {
  sse = true;
  const r = await rpc({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "get_tree" } });
  assert.match(r.json.result.content[0].text, /ran get_tree/);
  sse = false;
});
await check("a later call keeps working", async () => {
  const r = await rpc({ jsonrpc: "2.0", id: 8, method: "tools/call", params: { name: "get_tree" } });
  assert.equal(r.json.result.isError, false);
});
await check("unknown method -> -32601", async () => assert.equal((await rpc({ jsonrpc: "2.0", id: 9, method: "foo/bar" })).json.error.code, -32601));

fake.close(); fake.closeAllConnections?.();
await new Promise((r) => setTimeout(r, 100));
await check("Rustudio offline -> readable tool error, tools/list still works", async () => {
  const call = await rpc({ jsonrpc: "2.0", id: 10, method: "tools/call", params: { name: "get_tree" } });
  assert.equal(call.json.result.isError, true);
  assert.match(call.json.result.content[0].text, /Cannot reach Rustudio|turn MCP ON/i);
  const list = await rpc({ jsonrpc: "2.0", id: 11, method: "tools/list" });
  assert.ok(list.json.result.tools.some((t) => t.name === "get_tree"), "cached list kept");
});

child.kill();
console.log(`\n${ok} checks passed`);
