import { randomBytes } from "node:crypto";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { AutoLoopManager } from "./auto-loop.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, "public");

const PORT = Number(process.env.PI_UI_PORT || process.argv.find((a) => a.startsWith("--port="))?.split("=")[1] || 3456);
const HOST = "127.0.0.1";

function loadUiConfig() {
  const cliCfg = process.argv.find((a) => a.startsWith("--config="))?.slice(9);
  const envCfg = (process.env.PI_STUDIO_CONFIG || "").trim();
  const cfgPath = cliCfg || envCfg || path.join(__dirname, "pi-studio.config.json");
  try {
    if (cfgPath && fs.existsSync(cfgPath)) {
      const parsed = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
      return parsed && typeof parsed === "object" ? parsed : {};
    }
  } catch {
    // Fall back to defaults on invalid config
  }
  return {};
}

const uiConfig = loadUiConfig();
const cliArgCwd = process.argv.find((a) => a.startsWith("--cwd="))?.slice(6);
const configuredBookmarks = Array.isArray(uiConfig.bookmarks)
  ? uiConfig.bookmarks.filter((b) => b && typeof b.name === "string" && typeof b.path === "string")
  : [];

let currentCwd =
  (cliArgCwd && fs.existsSync(cliArgCwd) ? cliArgCwd : null) ||
  configuredBookmarks.find((b) => fs.existsSync(b.path))?.path ||
  process.cwd();

const DEFAULT_BOOKMARKS =
  configuredBookmarks.length > 0
    ? configuredBookmarks
    : [{ name: path.basename(currentCwd) || "Workspace", path: currentCwd }];

function resolvePiEntrypoint() {
  const appData = process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming");
  const bundledCli = path.join(appData, "npm", "node_modules", "@earendil-works", "pi-coding-agent", "dist", "bundle", "cli.js");
  if (fs.existsSync(bundledCli)) {
    return { command: process.execPath, args: [bundledCli, "--mode", "rpc"], shell: false };
  }
  return { command: process.platform === "win32" ? "pi.cmd" : "pi", args: ["--mode", "rpc"], shell: process.platform === "win32" };
}

class PiRpcBridge {
  constructor() {
    this.proc = null;
    this.cwd = currentCwd;
    this.nextId = 1;
    this.pending = new Map();
    this.sseClients = new Set();
    this.stdoutBuf = "";
    this.status = "stopped";
    this.lastError = null;
  }

  addSseClient(res) {
    this.sseClients.add(res);
    this.sendSse(res, "bridge_status", {
      status: this.status,
      cwd: this.cwd,
      pid: this.proc?.pid ?? null,
      lastError: this.lastError,
      bookmarks: DEFAULT_BOOKMARKS.filter((b) => fs.existsSync(b.path)),
    });
  }

  removeSseClient(res) {
    this.sseClients.delete(res);
  }

  sendSse(res, event, data) {
    try {
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    } catch {
      this.sseClients.delete(res);
    }
  }

  broadcast(event, data) {
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of this.sseClients) {
      try {
        res.write(payload);
      } catch {
        this.sseClients.delete(res);
      }
    }
  }

  start(cwd = this.cwd) {
    if (this.proc) {
      this.stop();
    }
    this.cwd = cwd;
    this.stdoutBuf = "";
    this.lastError = null;
    this.status = "starting";

    const entry = resolvePiEntrypoint();
    this.proc = spawn(entry.command, entry.args, {
      cwd: this.cwd,
      shell: entry.shell,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      env: { ...process.env, FORCE_COLOR: "0" },
    });

    const spawnedProc = this.proc;
    this.status = "running";
    this.broadcast("bridge_status", {
      status: this.status,
      cwd: this.cwd,
      pid: spawnedProc.pid ?? null,
      lastError: null,
      bookmarks: DEFAULT_BOOKMARKS.filter((b) => fs.existsSync(b.path)),
    });

    // Strict LF-only JSONL framing per Pi rpc.md (never split on U+2028/U+2029)
    spawnedProc.stdout.setEncoding("utf8");
    spawnedProc.stdout.on("data", (chunk) => {
      this.stdoutBuf += chunk;
      let idx;
      while ((idx = this.stdoutBuf.indexOf("\n")) !== -1) {
        let line = this.stdoutBuf.slice(0, idx);
        this.stdoutBuf = this.stdoutBuf.slice(idx + 1);
        if (line.endsWith("\r")) line = line.slice(0, -1);
        if (!line.trim()) continue;
        this.handleLine(line);
      }
    });

    spawnedProc.stderr.setEncoding("utf8");
    spawnedProc.stderr.on("data", (chunk) => {
      const text = chunk.toString();
      this.broadcast("stderr", { text });
    });

    spawnedProc.on("error", (err) => {
      this.lastError = err.message;
      this.status = "error";
      this.rejectAllPending(new Error(`Pi process error: ${err.message}`));
      this.broadcast("bridge_status", { status: this.status, cwd: this.cwd, pid: null, lastError: this.lastError });
    });

    spawnedProc.on("exit", (code, signal) => {
      if (this.proc === spawnedProc) {
        this.proc = null;
        this.status = "stopped";
        this.rejectAllPending(new Error(`Pi exited (code=${code}, signal=${signal})`));
        this.broadcast("bridge_status", {
          status: this.status,
          cwd: this.cwd,
          pid: null,
          exitCode: code,
          signal,
        });
      }
    });
  }

  stop() {
    if (!this.proc) return;
    const oldProc = this.proc;
    this.proc = null;
    this.rejectAllPending(new Error("Pi session restarted"));
    try {
      oldProc.stdin.end();
    } catch {}
    setTimeout(() => {
      try {
        if (!oldProc.killed) oldProc.kill("SIGTERM");
      } catch {}
    }, 800);
  }

  rejectAllPending(err) {
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(err);
    }
    this.pending.clear();
  }

  handleLine(line) {
    let record;
    try {
      record = JSON.parse(line);
    } catch {
      this.broadcast("stderr", { text: `[unparsed stdout] ${line}\n` });
      return;
    }

    if (record.type === "response" && record.id && this.pending.has(record.id)) {
      const entry = this.pending.get(record.id);
      this.pending.delete(record.id);
      clearTimeout(entry.timer);
      entry.resolve(record);
      return;
    }

    // Forward all Pi session events and extension UI records to SSE clients
    this.broadcast("pi_event", record);
  }

  sendRaw(obj) {
    if (!this.proc || !this.proc.stdin.writable) {
      throw new Error("Pi process is not running");
    }
    this.proc.stdin.write(JSON.stringify(obj) + "\n", "utf8");
  }

  request(commandObj, timeoutMs = 30000) {
    return new Promise((resolve, reject) => {
      if (!this.proc || !this.proc.stdin.writable) {
        return reject(new Error("Pi process is not running"));
      }
      const id = `ui-${this.nextId++}`;
      const payload = { ...commandObj, id };
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`RPC timeout for ${commandObj.type}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.proc.stdin.write(JSON.stringify(payload) + "\n", "utf8");
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err);
      }
    });
  }
}

const bridge = new PiRpcBridge();
if (process.env.PI_STUDIO_NO_SPAWN !== "1") {
  bridge.start(currentCwd);
}

const autoLoop = new AutoLoopManager({
  bridge,
  onSyncRag: async (workspace) => {
    if (!resolvePiRagCli()) {
      return { skipped: true };
    }
    const target = resolveWorkspaceRagTarget(workspace);
    const summary = await runPiRagIngest(target);
    const ok = Number(summary?.files_errored || 0) === 0;
    return {
      skipped: false,
      ok,
      message: `${summary?.collection || target.collection}: +${summary?.files_indexed || 0} indexed, ${summary?.files_skipped_unchanged || 0} unchanged`,
    };
  },
});

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
};

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > 25 * 1024 * 1024) {
        reject(new Error("Payload too large"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (e) {
        reject(new Error("Invalid JSON body"));
      }
    });
    req.on("error", reject);
  });
}

function sendJson(res, status, obj) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(obj));
}

function getSafeDocsAllowlistPath() {
  const raw = (process.env.PI_SAFE_DOCS_CONFIG || "").trim();
  return raw || path.join(os.homedir(), ".pi", "agent", "safe-docs-allowlist.json");
}

function normalizeAllowedDomain(raw) {
  let s = String(raw || "").trim();
  if (!s) {
    throw new Error("Domain cannot be empty.");
  }
  if (/^https?:\/\//i.test(s)) {
    s = s.replace(/^https?:\/\//i, "");
  } else if (/^[a-z0-9+.-]+:\/\//i.test(s)) {
    throw new Error("Only domain names or https:// URLs are supported.");
  }
  s = s.split(/[/?#]/, 1)[0].trim().toLowerCase().replace(/\.+$/, "");
  if (!s) {
    throw new Error("Invalid domain name.");
  }
  if (s.includes("@")) {
    throw new Error("Domain cannot contain userinfo.");
  }
  if (s.includes(":")) {
    throw new Error("Domain cannot contain a port or IPv6 literal.");
  }
  if (/^\d+(?:\.\d+){3}$/.test(s)) {
    throw new Error("Raw IP addresses are not allowed.");
  }
  if (
    s === "localhost" ||
    s.endsWith(".localhost") ||
    s.endsWith(".local") ||
    s.endsWith(".internal")
  ) {
    throw new Error("Local/internal hostnames are not allowed.");
  }
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(s)) {
    throw new Error(`Invalid domain hostname: '${s}'`);
  }
  return s;
}

function readSafeDocsAllowlist() {
  const cfgPath = getSafeDocsAllowlistPath();
  const defaults = {
    allowedDomains: [
      "en.wikipedia.org",
      "rosettacode.org",
      "arxiv.org",
      "export.arxiv.org",
      "docs.python.org",
      "numpy.org",
      "docs.scipy.org",
      "scikit-learn.org",
      "lightgbm.readthedocs.io",
      "xgboost.readthedocs.io",
      "catboost.ai",
      "pytorch.org",
      "pandas.pydata.org",
      "lancedb.github.io",
      "docs.lancedb.com",
      "developer.mozilla.org",
    ],
    maxResponseChars: 8000,
    maxBytes: 2097152,
    timeoutSeconds: 15,
  };
  try {
    if (!fs.existsSync(cfgPath)) return defaults;
    const parsed = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
    const domains = Array.isArray(parsed?.allowedDomains)
      ? [...new Set(parsed.allowedDomains.map((d) => String(d).trim().toLowerCase()).filter(Boolean))].sort()
      : defaults.allowedDomains;
    return {
      allowedDomains: domains,
      maxResponseChars: Number(parsed?.maxResponseChars) || defaults.maxResponseChars,
      maxBytes: Number(parsed?.maxBytes) || defaults.maxBytes,
      timeoutSeconds: Number(parsed?.timeoutSeconds) || defaults.timeoutSeconds,
    };
  } catch {
    return defaults;
  }
}

function writeSafeDocsAllowlist(cfg) {
  const cfgPath = getSafeDocsAllowlistPath();
  fs.mkdirSync(path.dirname(cfgPath), { recursive: true });
  const payload = {
    allowedDomains: [...new Set(cfg.allowedDomains.map((d) => String(d).trim().toLowerCase()).filter(Boolean))].sort(),
    maxResponseChars: cfg.maxResponseChars,
    maxBytes: cfg.maxBytes,
    timeoutSeconds: cfg.timeoutSeconds,
  };
  fs.writeFileSync(cfgPath, JSON.stringify(payload, null, 2) + "\n", "utf8");
  return payload;
}

function getRagConfig() {
  const defaults = {
    ollamaUrl: "http://127.0.0.1:11434",
    embedModel: "qwen3-embed-cpu",
    keepAlive: "5m",
    dbDir: path.join(os.homedir(), ".pi", "agent", "rag-db"),
  };
  try {
    const mcpPath = path.join(os.homedir(), ".pi", "agent", "mcp.json");
    if (!fs.existsSync(mcpPath)) return defaults;
    const parsed = JSON.parse(fs.readFileSync(mcpPath, "utf8"));
    const env = parsed?.mcpServers?.rag?.env;
    if (!env || typeof env !== "object") return defaults;
    return {
      ollamaUrl: String(env.PI_RAG_OLLAMA_URL || defaults.ollamaUrl).trim().replace(/\/+$/, ""),
      embedModel: String(env.PI_RAG_EMBED_MODEL || defaults.embedModel).trim(),
      keepAlive: String(env.PI_RAG_KEEP_ALIVE || defaults.keepAlive).trim(),
      dbDir: String(env.PI_RAG_DB_DIR || defaults.dbDir).trim(),
    };
  } catch {
    return defaults;
  }
}

function listLanceCollections(dbDir) {
  try {
    if (!dbDir || !fs.existsSync(dbDir)) return [];
    const entries = fs.readdirSync(dbDir, { withFileTypes: true });
    return entries
      .filter((d) => d.isDirectory() && d.name.endsWith(".lance"))
      .map((d) => d.name.slice(0, -".lance".length))
      .sort((a, b) => a.localeCompare(b));
  } catch {
    return [];
  }
}

function matchesModelName(candidateName, target) {
  if (!candidateName || !target) return false;
  const c = String(candidateName);
  const t = String(target);
  return c === t || c === `${t}:latest` || c.split(":")[0] === t.split(":")[0];
}

async function fetchOllamaJson(url, options = {}, timeoutMs = 3000) {
  const res = await fetch(url, {
    ...options,
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    json = null;
  }
  if (!res.ok) {
    const errMsg = json?.error || text || `HTTP ${res.status}`;
    const err = new Error(errMsg);
    err.status = res.status;
    throw err;
  }
  return json ?? {};
}

function slugifyRagName(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^[-_]+|[-_]+$/g, "");
}

function resolveWorkspaceRagTarget(cwd) {
  const resolved = path.resolve(cwd || process.cwd());
  const norm = process.platform === "win32" ? resolved.toLowerCase() : resolved;

  try {
    const cfgPath = path.join(os.homedir(), ".pi", "agent", "rag-workspaces.json");
    if (fs.existsSync(cfgPath)) {
      const parsed = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
      const mappings = Array.isArray(parsed?.mappings) ? parsed.mappings : [];
      for (const m of mappings) {
        if (!m?.path || !m?.collection) continue;
        const mRes = path.resolve(m.path).replace(/[\\/]+$/, "");
        const mNorm = process.platform === "win32" ? mRes.toLowerCase() : mRes;
        if (norm === mNorm || norm.startsWith(mNorm + path.sep)) {
          return {
            root: mRes,
            collection: slugifyRagName(m.collection) || "default",
            tags: String(m.tags || "").trim(),
          };
        }
      }
    }
  } catch {}

  const fallbackSlug = slugifyRagName(path.basename(resolved)) || "workspace";
  return {
    root: resolved,
    collection: fallbackSlug,
    tags: fallbackSlug,
  };
}

function resolvePiRagCli() {
  const configuredExe = String(uiConfig.piRagCliPath || process.env.PI_RAG_CLI || "").trim();
  let envVars = { ...process.env, PYTHONUTF8: "1" };
  let fallbackPython = null;

  try {
    const mcpPath = path.join(os.homedir(), ".pi", "agent", "mcp.json");
    if (fs.existsSync(mcpPath)) {
      const mcp = JSON.parse(fs.readFileSync(mcpPath, "utf8"));
      const ragCfg = mcp?.mcpServers?.rag;
      if (ragCfg?.env && typeof ragCfg.env === "object") {
        envVars = { ...envVars, ...ragCfg.env };
      }
      if (typeof ragCfg?.command === "string" && fs.existsSync(ragCfg.command)) {
        fallbackPython = ragCfg.command;
      }
    }
  } catch {}

  if (configuredExe && fs.existsSync(configuredExe)) {
    return { command: configuredExe, prefixArgs: [], env: envVars };
  }
  if (fallbackPython) {
    return { command: fallbackPython, prefixArgs: ["-m", "pi_rag.cli"], env: envVars };
  }
  return null;
}

let ragSyncInFlight = false;

function runPiRagIngest(target) {
  return new Promise((resolve, reject) => {
    const runner = resolvePiRagCli();
    if (!runner) {
      return reject(new Error("pi-rag CLI not found"));
    }
    const args = [...runner.prefixArgs, "ingest", target.root, "-c", target.collection];
    if (target.tags) {
      args.push("--tags", target.tags);
    }

    const child = spawn(runner.command, args, {
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      env: runner.env,
    });

    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {}
      reject(new Error("RAG sync timed out after 600s"));
    }, 600000);

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (c) => {
      stdout += c;
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (c) => {
      stderr += c;
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      try {
        const parsed = JSON.parse(stdout.trim());
        resolve(parsed);
      } catch {
        reject(new Error(stderr.trim() || stdout.trim() || `pi-rag exited with code ${code}`));
      }
    });
  });
}

async function inspectRagStatus() {
  const cfg = getRagConfig();
  const dbExists = Boolean(cfg.dbDir && fs.existsSync(cfg.dbDir));
  const collections = listLanceCollections(cfg.dbDir);
  const workspaceTarget = resolveWorkspaceRagTarget(bridge.cwd);

  let ollamaReachable = false;
  let modelInstalled = false;
  let loaded = false;
  let vramBytes = 0;
  let ramBytes = 0;
  let error = null;

  try {
    const tags = await fetchOllamaJson(`${cfg.ollamaUrl}/api/tags`, {}, 3000);
    ollamaReachable = true;
    const models = Array.isArray(tags?.models) ? tags.models : [];
    modelInstalled = models.some((m) => matchesModelName(m?.name || m?.model, cfg.embedModel));

    try {
      const ps = await fetchOllamaJson(`${cfg.ollamaUrl}/api/ps`, {}, 3000);
      const running = Array.isArray(ps?.models) ? ps.models : [];
      const active = running.find((m) => matchesModelName(m?.name || m?.model, cfg.embedModel));
      if (active) {
        loaded = true;
        ramBytes = Number(active.size) || 0;
        vramBytes = Number(active.size_vram) || 0;
      }
    } catch {
      // Non-fatal if /api/ps fails while /api/tags succeeded
    }
  } catch (err) {
    error = err?.message || String(err);
  }

  const cpuOnly = loaded ? vramBytes === 0 : true;
  return {
    ok: ollamaReachable && modelInstalled,
    ollamaReachable,
    ollamaUrl: cfg.ollamaUrl,
    model: cfg.embedModel,
    modelInstalled,
    loaded,
    cpuOnly,
    vramBytes,
    ramBytes,
    dbDir: cfg.dbDir,
    dbExists,
    collections,
    workspaceTarget,
    error,
  };
}

const sessionToken = randomBytes(32).toString("hex");
// EventSource cannot send custom headers. Its separate credential is read-only.
const eventsToken = randomBytes(32).toString("hex");
const uiCommands = new Set([
  "get_state", "get_available_models", "get_session_stats", "prompt", "steer",
  "abort", "set_model", "set_thinking_level", "new_session", "compact",
]);

const server = http.createServer(async (req, res) => {
  const port = req.socket.localPort;
  const host = req.headers.host;
  if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) {
    return sendJson(res, 403, { error: "Unexpected host" });
  }
  const origin = `http://${host}`;
  if ((req.headers.origin !== undefined && req.headers.origin !== origin) ||
      req.headers["sec-fetch-site"] === "cross-site") {
    return sendJson(res, 403, { error: "Unexpected request origin" });
  }
  let url;
  try {
    url = new URL(req.url, origin);
  } catch {
    return sendJson(res, 400, { error: "Invalid request URL" });
  }
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
  if (url.pathname.startsWith("/api/")) {
    res.setHeader("Cache-Control", "no-store");
    const isEventStream = req.method === "GET" && url.pathname === "/api/events";
    const authorized = isEventStream
      ? url.searchParams.get("ticket") === eventsToken
      : req.headers["x-pi-session"] === sessionToken;
    if (!authorized) return sendJson(res, 403, { error: "Reload Pi Studio to reconnect" });
    const acceptsJson = [
      "/api/rpc",
      "/api/workspace",
      "/api/rag-sync",
      "/api/safe-docs/allowlist",
      "/api/auto-loop/start",
      "/api/auto-loop/stop",
    ].includes(url.pathname);
    if (acceptsJson && ["POST", "DELETE"].includes(req.method) &&
        req.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json") {
      return sendJson(res, 415, { error: "Expected application/json" });
    }
  }
  if (req.method === "GET" && ["/", "/index.html"].includes(url.pathname)) {
    const html = fs.readFileSync(path.join(PUBLIC_DIR, "index.html"), "utf8");
    res.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store",
      "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    });
    return res.end(html.replace("</head>", `<meta name="pi-session" content="${sessionToken}"><meta name="pi-events" content="${eventsToken}"></head>`));
  }

  if (req.method === "GET" && url.pathname === "/api/events") {
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    });
    res.write(": connected\n\n");
    bridge.addSseClient(res);
    const keepalive = setInterval(() => {
      try {
        res.write(": ping\n\n");
      } catch {
        clearInterval(keepalive);
      }
    }, 20000);
    req.on("close", () => {
      clearInterval(keepalive);
      bridge.removeSseClient(res);
    });
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/rpc") {
    try {
      const body = await readBody(req);
      if (!uiCommands.has(body?.type)) {
        return sendJson(res, 403, { error: "Unsupported UI command" });
      }
      const timeout = body.type === "compact" ? 180000 : 30000;
      const response = await bridge.request(body, timeout);
      return sendJson(res, 200, response);
    } catch (err) {
      return sendJson(res, 500, { success: false, error: err.message });
    }
  }

  if (req.method === "POST" && url.pathname === "/api/workspace") {
    try {
      const body = await readBody(req);
      const target = (body.cwd || "").trim();
      if (!target || !fs.existsSync(target) || !fs.statSync(target).isDirectory()) {
        return sendJson(res, 400, { success: false, error: `Directory not found: ${target}` });
      }
      bridge.start(target);
      return sendJson(res, 200, { success: true, cwd: bridge.cwd });
    } catch (err) {
      return sendJson(res, 500, { success: false, error: err.message });
    }
  }

  if (req.method === "POST" && url.pathname === "/api/restart") {
    bridge.start(bridge.cwd);
    return sendJson(res, 200, { success: true, cwd: bridge.cwd });
  }

  if (req.method === "GET" && url.pathname === "/api/rag-status") {
    try {
      const status = await inspectRagStatus();
      return sendJson(res, 200, status);
    } catch (err) {
      return sendJson(res, 500, { ok: false, error: err?.message || String(err) });
    }
  }

  if (req.method === "POST" && url.pathname === "/api/rag-test") {
    const cfg = getRagConfig();
    const startedAt = Date.now();
    try {
      const data = await fetchOllamaJson(
        `${cfg.ollamaUrl}/api/embed`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            model: cfg.embedModel,
            input: "Pi Studio embedding health check",
            options: { num_gpu: 0 },
            keep_alive: cfg.keepAlive,
            truncate: true,
          }),
        },
        30000
      );
      const latencyMs = Date.now() - startedAt;
      const firstVec = Array.isArray(data?.embeddings) ? data.embeddings[0] : null;
      if (!Array.isArray(firstVec) || firstVec.length === 0) {
        return sendJson(res, 502, { ok: false, error: "Unexpected /api/embed response from Ollama" });
      }
      const status = await inspectRagStatus();
      return sendJson(res, 200, {
        ok: true,
        dimensions: firstVec.length,
        latencyMs,
        status,
      });
    } catch (err) {
      return sendJson(res, 502, { ok: false, error: err?.message || String(err) });
    }
  }

  if (req.method === "POST" && url.pathname === "/api/rag-sync") {
    if (ragSyncInFlight) {
      return sendJson(res, 409, { ok: false, error: "RAG sync already in progress" });
    }
    ragSyncInFlight = true;
    try {
      const body = await readBody(req);
      const requestedCwd = typeof body?.cwd === "string" && body.cwd.trim() ? body.cwd.trim() : bridge.cwd;
      if (!fs.existsSync(requestedCwd)) {
        return sendJson(res, 400, { ok: false, error: `Directory not found: ${requestedCwd}` });
      }
      const target = resolveWorkspaceRagTarget(requestedCwd);
      const summary = await runPiRagIngest(target);
      const status = await inspectRagStatus();
      return sendJson(res, 200, {
        ok: Number(summary?.files_errored || 0) === 0,
        target,
        summary,
        status,
      });
    } catch (err) {
      return sendJson(res, 500, { ok: false, error: err?.message || String(err) });
    } finally {
      ragSyncInFlight = false;
    }
  }

  if (url.pathname === "/api/safe-docs/allowlist") {
    if (req.method === "GET") {
      try {
        const cfg = readSafeDocsAllowlist();
        const sorted = [...cfg.allowedDomains].sort();
        return sendJson(res, 200, {
          ok: true,
          allowedDomains: sorted,
          count: sorted.length,
          path: getSafeDocsAllowlistPath(),
        });
      } catch (err) {
        return sendJson(res, 500, { ok: false, error: err?.message || String(err) });
      }
    }

    if (req.method === "POST") {
      try {
        const body = await readBody(req);
        const normalized = normalizeAllowedDomain(body?.domain);
        const cfg = readSafeDocsAllowlist();
        const alreadyPresent = cfg.allowedDomains.includes(normalized);
        if (!alreadyPresent) {
          cfg.allowedDomains.push(normalized);
        }
        const saved = writeSafeDocsAllowlist(cfg);
        return sendJson(res, 200, {
          ok: true,
          domain: normalized,
          alreadyPresent,
          allowedDomains: saved.allowedDomains,
          count: saved.allowedDomains.length,
        });
      } catch (err) {
        return sendJson(res, 400, { ok: false, error: err?.message || String(err) });
      }
    }

    if (req.method === "DELETE") {
      try {
        let rawDomain = url.searchParams.get("domain") || "";
        if (!rawDomain) {
          const body = await readBody(req);
          rawDomain = String(body?.domain || "");
        }
        const target = rawDomain.trim().toLowerCase();
        if (!target) {
          return sendJson(res, 400, { ok: false, error: "Missing domain to remove." });
        }
        const cfg = readSafeDocsAllowlist();
        const existed = cfg.allowedDomains.includes(target);
        cfg.allowedDomains = cfg.allowedDomains.filter((d) => d !== target);
        const saved = writeSafeDocsAllowlist(cfg);
        return sendJson(res, 200, {
          ok: true,
          removed: target,
          existed,
          allowedDomains: saved.allowedDomains,
          count: saved.allowedDomains.length,
        });
      } catch (err) {
        return sendJson(res, 500, { ok: false, error: err?.message || String(err) });
      }
    }
  }

  if (req.method === "GET" && url.pathname === "/api/auto-loop/status") {
    return sendJson(res, 200, autoLoop.getStatus(bridge.cwd));
  }

  if (req.method === "POST" && url.pathname === "/api/auto-loop/start") {
    try {
      const body = await readBody(req);
      const targetCwd = typeof body?.cwd === "string" && body.cwd.trim() ? body.cwd.trim() : bridge.cwd;
      const status = autoLoop.start(targetCwd, body);
      return sendJson(res, 200, status);
    } catch (err) {
      return sendJson(res, err?.statusCode || 400, { ok: false, error: err?.message || String(err) });
    }
  }

  if (req.method === "POST" && url.pathname === "/api/auto-loop/stop") {
    try {
      const body = await readBody(req);
      const status = autoLoop.stop({ force: Boolean(body?.force) });
      return sendJson(res, 200, status);
    } catch (err) {
      return sendJson(res, 500, { ok: false, error: err?.message || String(err) });
    }
  }

  if (req.method === "GET" && url.pathname === "/api/project-files") {
    try {
      const candidates =
        Array.isArray(uiConfig.docFiles) && uiConfig.docFiles.length > 0
          ? uiConfig.docFiles
          : ["README.md", "AGENTS.md", "CLAUDE.md", "PROGRESS.md", "NEXT-ACTION.md", "EXPERIMENTS.md", "AUDIT.md", "NOTES.md"];
      const available = candidates.filter((f) => fs.existsSync(path.join(bridge.cwd, f)));
      try {
        const dynamicRuns = fs
          .readdirSync(bridge.cwd)
          .filter((f) => /^(RUN|AUDIT)-(\d+)\.md$/i.test(f))
          .sort((a, b) => {
            const na = Number.parseInt(a.match(/(\d+)/)?.[1] || "0", 10);
            const nb = Number.parseInt(b.match(/(\d+)/)?.[1] || "0", 10);
            return nb - na || a.localeCompare(b);
          })
          .slice(0, 6);
        for (const f of dynamicRuns) {
          if (!available.includes(f)) available.push(f);
        }
      } catch {}
      const requested = url.searchParams.get("file");
      let content = null;
      let activeFile = null;
      if (requested && available.includes(requested)) {
        activeFile = requested;
        const full = path.join(bridge.cwd, requested);
        const raw = fs.readFileSync(full, "utf8");
        content = raw.length > 60000 ? raw.slice(-60000) : raw;
      } else if (available.length > 0) {
        activeFile = available[0];
        const raw = fs.readFileSync(path.join(bridge.cwd, activeFile), "utf8");
        content = raw.length > 60000 ? raw.slice(-60000) : raw;
      }
      return sendJson(res, 200, { success: true, cwd: bridge.cwd, available, activeFile, content });
    } catch (err) {
      return sendJson(res, 500, { success: false, error: err.message });
    }
  }

  // Static files
  let relPath = url.pathname === "/" ? "/index.html" : url.pathname;
  relPath = path.normalize(relPath).replace(/^(\.\.[/\\])+/, "");
  const filePath = path.join(PUBLIC_DIR, relPath);
  if (!filePath.startsWith(PUBLIC_DIR) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    res.writeHead(404, { "Content-Type": "text/plain" });
    res.end("Not found");
    return;
  }
  const ext = path.extname(filePath);
  res.writeHead(200, { "Content-Type": MIME_TYPES[ext] || "application/octet-stream", "Cache-Control": "no-store" });
  fs.createReadStream(filePath).pipe(res);
});

server.listen(PORT, HOST, () => {
  console.log(`Pi Web UI running at http://${HOST}:${PORT}`);
  console.log(`Workspace: ${bridge.cwd}`);
});

function shutdown() {
  autoLoop.stop({ force: true });
  bridge.stop();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
