import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "node:http";
import { spawn } from "node:child_process";

const COLLECTOR = fileURLToPath(new URL("../scripts/collect-military-flights.mjs", import.meta.url));

function startUpstream(handler) {
  const server = createServer(handler);
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

function runCollector({ output, upstreamUrl, extraEnv = {} }) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [COLLECTOR, "--output=" + output, "--timeout-ms=5000"], {
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, ADSB_MILITARY_URL: upstreamUrl, ...extraEnv },
    });
    let stdout = "", stderr = "";
    child.stdout.on("data", (c) => { stdout += c; });
    child.stderr.on("data", (c) => { stderr += c; });
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

const previous = {
  schemaVersion: 2, collectedAt: "2026-12-29T00:00:00.000Z", count: 1,
  source: { id: "adsb.lol" }, aircraft: [{ id: "abcac9", hex: "abcac9" }], warnings: [],
};

// 1. Upstream 429 with a previous snapshot: exit 0, latest.json untouched.
{
  const server = await startUpstream((_req, res) => { res.writeHead(429); res.end("{}"); });
  const port = server.address().port;
  try {
    const root = await mkdtemp(join(tmpdir(), "retain-429-"));
    const output = join(root, "output");
    await mkdir(output, { recursive: true });
    await writeFile(join(output, "latest.json"), JSON.stringify(previous), "utf8");
    const before = await readFile(join(output, "latest.json"), "utf8");
    const result = await runCollector({ output, upstreamUrl: `http://127.0.0.1:${port}/v2/mil` });
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /retained previous latest\.json/);
    assert.equal(await readFile(join(output, "latest.json"), "utf8"), before, "latest.json must be byte-identical");
    await rm(root, { recursive: true, force: true });
  } finally { server.close(); }
}

// 2. Upstream 429 with no previous snapshot: honest failure, exit 1.
{
  const server = await startUpstream((_req, res) => { res.writeHead(429); res.end("{}"); });
  const port = server.address().port;
  try {
    const root = await mkdtemp(join(tmpdir(), "retain-empty-"));
    const output = join(root, "output");
    const result = await runCollector({ output, upstreamUrl: `http://127.0.0.1:${port}/v2/mil` });
    assert.equal(result.code, 1);
    assert.match(result.stderr, /HTTP 429/);
    await rm(root, { recursive: true, force: true });
  } finally { server.close(); }
}

// 3. Healthy upstream still collects and writes (empty ac = no enrichment traffic).
{
  const server = await startUpstream((_req, res) => { res.writeHead(200, { "content-type": "application/json" }); res.end('{"ac":[]}'); });
  const port = server.address().port;
  try {
    const root = await mkdtemp(join(tmpdir(), "retain-ok-"));
    const output = join(root, "output");
    const result = await runCollector({ output, upstreamUrl: `http://127.0.0.1:${port}/v2/mil` });
    assert.equal(result.code, 0, result.stderr);
    const latest = JSON.parse(await readFile(join(output, "latest.json"), "utf8"));
    assert.equal(latest.count, 0);
    await rm(root, { recursive: true, force: true });
  } finally { server.close(); }
}

console.log("collector retain tests passed");
