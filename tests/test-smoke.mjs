import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      srv.close((err) => (err ? reject(err) : resolve(addr.port)));
    });
    srv.on("error", reject);
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForReady(url, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return res;
    } catch {
      // Server still starting
    }
    await sleep(100);
  }
  throw new Error(`Timed out waiting for ${url}`);
}

async function run() {
  const port = await getFreePort();
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-studio-smoke-"));
  const tempAllowlist = path.join(tempDir, "allowlist.json");

  fs.writeFileSync(path.join(tempDir, "README.md"), "# Smoke fixture");
  const child = spawn(process.execPath, [path.join(repoRoot, "server.mjs"), `--cwd=${tempDir}`], {
    cwd: repoRoot,
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      PI_UI_PORT: String(port),
      PI_STUDIO_NO_SPAWN: "1",
      PI_SAFE_DOCS_CONFIG: tempAllowlist,
    },
  });

  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (c) => {
    stderr += c;
  });

  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    const indexRes = await waitForReady(`${baseUrl}/`);
    assert.equal(indexRes.status, 200);
    const html = await indexRes.text();
    assert.ok(html.includes("<title>Pi Studio</title>"), "Index page should include Pi Studio title");

    const token = html.match(/name="pi-session" content="([a-f0-9]+)"/)[1];
    const ticket = html.match(/name="pi-events" content="([a-f0-9]+)"/)[1];
    const headers = { "X-Pi-Session": token, "Content-Type": "application/json" };
    const secondTab = await (await fetch(baseUrl)).text();
    assert.ok(secondTab.includes(token));
    for (const route of ["project-files", "events", "rag-status", "safe-docs/allowlist", "auto-loop/status"]) {
      assert.equal((await fetch(`${baseUrl}/api/${route}`)).status, 403);
    }
    const rpc = (extraHeaders, body) => fetch(`${baseUrl}/api/rpc`, {
      method: "POST", headers: extraHeaders, body: JSON.stringify(body),
    });
    assert.equal((await rpc({}, { type: "get_state" })).status, 403);
    assert.equal((await rpc({ ...headers, Origin: "https://example.invalid" }, { type: "get_state" })).status, 403);
    assert.equal((await rpc({ ...headers, "Content-Type": "text/plain" }, { type: "get_state" })).status, 415);
    assert.equal((await rpc(headers, { type: "unsupported_test_command" })).status, 403);
    const stream = await fetch(`${baseUrl}/api/events?ticket=${ticket}`);
    assert.equal(stream.status, 200);
    await stream.body.cancel();

    const jsRes = await fetch(`${baseUrl}/app.js`);
    assert.equal(jsRes.status, 200);

    const cssRes = await fetch(`${baseUrl}/styles.css`);
    assert.equal(cssRes.status, 200);

    const docsRes = await fetch(`${baseUrl}/api/project-files`, { headers });
    assert.equal(docsRes.status, 200);
    const docsJson = await docsRes.json();
    assert.equal(docsJson.success, true);
    assert.ok(docsJson.available.includes("README.md"), "Project files API should detect README.md");

    const allowRes = await fetch(`${baseUrl}/api/safe-docs/allowlist`, { headers });
    assert.equal(allowRes.status, 200);
    const allowJson = await allowRes.json();
    assert.equal(allowJson.ok, true);
    assert.ok(Array.isArray(allowJson.allowedDomains) && allowJson.allowedDomains.length > 0);
    assert.equal(allowJson.path, tempAllowlist);

    const autoRes = await fetch(`${baseUrl}/api/auto-loop/status`, { headers });
    assert.equal(autoRes.status, 200);
    const autoJson = await autoRes.json();
    assert.equal(autoJson.ok, true);
    assert.equal(autoJson.running, false);

    console.log("PI STUDIO SMOKE TESTS PASSED");
  } catch (err) {
    console.error("SMOKE TEST STDERR:", stderr);
    throw err;
  } finally {
    if (!child.killed) {
      child.kill("SIGTERM");
    }
    await sleep(150);
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error("TEST FAILED:", err);
  process.exit(1);
});
