import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

const RUN_FILE_RE = /^RUN-(\d+)\.md$/i;
const RUN_ID_RE = /^RUN-(\d+)$/i;
const VERDICT_RE = /^\s*VERDICT\s*:\s*(PASS_WITH_NOTES|PASS|NEEDS_FIX)\b/gim;
const COMPLETE_RE = /^\s*AUTO_LOOP_COMPLETE\s*:/im;

export function resolvePiCliCommand() {
  const appData = process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming");
  const bundledCli = path.join(
    appData,
    "npm",
    "node_modules",
    "@earendil-works",
    "pi-coding-agent",
    "dist",
    "bundle",
    "cli.js"
  );
  if (fs.existsSync(bundledCli)) {
    return { command: process.execPath, prefixArgs: [bundledCli], shell: false };
  }
  return {
    command: process.platform === "win32" ? "pi.cmd" : "pi",
    prefixArgs: [],
    shell: process.platform === "win32",
  };
}

function extractToolPreview(args) {
  if (!args || typeof args !== "object") return "";
  for (const key of ["command", "path", "file_path", "query", "url", "collection"]) {
    const val = args[key];
    if (typeof val === "string" && val.trim()) {
      const single = val.replace(/\s+/g, " ").trim();
      return single.length > 80 ? `${single.slice(0, 77)}...` : single;
    }
  }
  for (const val of Object.values(args)) {
    if (typeof val === "string" && val.trim()) {
      const single = val.replace(/\s+/g, " ").trim();
      return single.length > 80 ? `${single.slice(0, 77)}...` : single;
    }
  }
  return "";
}

export function summarizePiJsonEvent(rawLine) {
  const stripped = String(rawLine || "").trim();
  if (!stripped) return { statusLine: null, assistantText: null };

  let ev;
  try {
    ev = JSON.parse(stripped);
  } catch {
    return { statusLine: stripped, assistantText: String(rawLine) };
  }

  if (!ev || typeof ev !== "object") return { statusLine: null, assistantText: null };

  if (ev.type === "tool_execution_start") {
    const toolName = String(ev.toolName || ev.name || "tool");
    const preview = extractToolPreview(ev.args);
    return {
      statusLine: preview ? `  [tool] ${toolName}: ${preview}` : `  [tool] ${toolName}`,
      assistantText: null,
    };
  }

  if (ev.type === "tool_execution_end") {
    const toolName = String(ev.toolName || ev.name || "tool");
    const status = ev.isError ? "ERROR" : "ok";
    return { statusLine: `  [tool] ${toolName} -> ${status}`, assistantText: null };
  }

  if (ev.type === "compaction_start") {
    return { statusLine: "  [pi] compacting context...", assistantText: null };
  }

  if (ev.type === "message_end" && ev.message?.role === "assistant") {
    const content = ev.message.content;
    if (typeof content === "string") {
      return { statusLine: null, assistantText: content || null };
    }
    if (Array.isArray(content)) {
      const text = content
        .filter((b) => b && typeof b === "object" && b.type === "text")
        .map((b) => String(b.text || ""))
        .filter(Boolean)
        .join("\n");
      return { statusLine: null, assistantText: text || null };
    }
  }

  return { statusLine: null, assistantText: null };
}

export function parseAuditVerdict(text) {
  const matches = [...String(text || "").matchAll(VERDICT_RE)];
  if (matches.length === 0) return "PASS";
  return String(matches[matches.length - 1][1]).toUpperCase();
}

export function detectNextRunNumber(workspace) {
  let maxNum = 0;
  try {
    for (const entry of fs.readdirSync(workspace, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const m = entry.name.match(RUN_FILE_RE);
      if (m) maxNum = Math.max(maxNum, Number.parseInt(m[1], 10));
    }
  } catch {}

  const statePath = path.join(workspace, ".auto_loop", "state.json");
  if (fs.existsSync(statePath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(statePath, "utf8"));
      for (const item of parsed?.history || []) {
        const m = String(item?.runId || "").match(RUN_ID_RE);
        if (m) maxNum = Math.max(maxNum, Number.parseInt(m[1], 10));
      }
    } catch {}
  }

  return maxNum + 1;
}

export function buildWorkerPrompt({ runId, iterationNum, goal, hasNextAction, verifyCommand }) {
  const lines = [
    `You are running autonomous iteration ${iterationNum} (${runId}) in a fresh 0%-context session.`,
    "",
    `Goal: ${goal}`,
    "",
    "Workflow:",
    "1. Read `AGENTS.md`, `PROGRESS.md`, and/or `RESEARCH-SUMMARY.md` if they exist in this workspace.",
    hasNextAction
      ? "2. PRIORITY: Read `NEXT-ACTION.md` first and resolve every item listed there before starting new work."
      : "2. Pick the highest-priority remaining step for the goal based on workspace files.",
    `3. Execute the work directly and record concise findings/changes in \`${runId}.md\` (and update \`PROGRESS.md\` or \`RESEARCH-SUMMARY.md\` if present using edit/write, never truncating history).`,
  ];
  if (verifyCommand) {
    lines.push(`4. Run and pass the verification check: \`${verifyCommand}\`.`);
  }
  lines.push(
    "",
    `End your final response with \`AUTO_LOOP_COMPLETE: ${runId}\` ONLY if the overall goal is completely finished; otherwise end with \`AUTO_LOOP_DONE: ${runId}\`.`
  );
  return lines.join("\n");
}

export function buildAuditorPrompt({ runId, iterationNum, goal }) {
  const auditFile = `AUDIT-${String(iterationNum).padStart(3, "0")}.md`;
  return [
    `You are an independent code and methodology auditor reviewing ${runId} (iteration ${iterationNum}).`,
    "",
    `Goal under test: ${goal}`,
    "",
    "Inspect `AGENTS.md` (if present), `" + runId + ".md`, and any newly modified or created files/tests.",
    "Check for broken tests, bypassed assertions, statistical or logic flaws, regressions, or truncated summaries.",
    "",
    `Write a concise report to \`${auditFile}\` and end both the file and your final response with a standalone line:`,
    "- `VERDICT: PASS` if solid,",
    "- `VERDICT: PASS_WITH_NOTES` for minor caveats that should NOT block the next iteration, OR",
    "- `VERDICT: NEEDS_FIX` followed by concise bullets ONLY for concrete bugs the next iteration must fix first.",
  ].join("\n");
}

function killProcessTree(proc) {
  if (!proc || proc.killed) return;
  if (process.platform === "win32" && proc.pid) {
    try {
      spawn("taskkill", ["/PID", String(proc.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
    } catch {}
  }
  try {
    proc.kill("SIGTERM");
  } catch {}
}

function defaultPiRunner({ workspace, model, thinking, prompt, timeoutSec, logPath, onStatusLine, onSpawn }) {
  return new Promise((resolve) => {
    const cli = resolvePiCliCommand();
    const modelArg = model ? (thinking ? `${model}:${thinking}` : model) : "";
    const args = [...cli.prefixArgs, "-p", "--no-session", "--mode", "json"];
    if (modelArg) args.push("--model", modelArg);
    args.push(prompt);

    const startedAt = Date.now();
    const proc = spawn(cli.command, args, {
      cwd: workspace,
      shell: cli.shell,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, FORCE_COLOR: "0" },
    });
    if (onSpawn) onSpawn(proc);

    let timedOut = false;
    let buf = "";
    const rawLines = [];
    const assistantTexts = [];
    let stderr = "";

    const timer = setTimeout(() => {
      timedOut = true;
      killProcessTree(proc);
    }, Math.max(10, timeoutSec) * 1000);

    proc.stdout.setEncoding("utf8");
    proc.stdout.on("data", (chunk) => {
      buf += chunk;
      let idx;
      while ((idx = buf.indexOf("\n")) !== -1) {
        let line = buf.slice(0, idx);
        buf = buf.slice(idx + 1);
        if (line.endsWith("\r")) line = line.slice(0, -1);
        rawLines.push(line);
        const { statusLine, assistantText } = summarizePiJsonEvent(line);
        if (statusLine && onStatusLine) onStatusLine(statusLine);
        if (assistantText) assistantTexts.push(assistantText);
      }
    });

    proc.stderr.setEncoding("utf8");
    proc.stderr.on("data", (c) => {
      stderr += c;
    });

    const finalize = (code) => {
      clearTimeout(timer);
      if (buf.trim()) {
        rawLines.push(buf.trim());
        const { statusLine, assistantText } = summarizePiJsonEvent(buf);
        if (statusLine && onStatusLine) onStatusLine(statusLine);
        if (assistantText) assistantTexts.push(assistantText);
      }
      if (timedOut) stderr += `\n[TIMEOUT after ${timeoutSec}s]`;
      const stdout = assistantTexts.length > 0 ? assistantTexts.join("\n") : rawLines.join("\n");
      const durationSec = Number(((Date.now() - startedAt) / 1000).toFixed(2));
      const exitCode = timedOut && code === 0 ? 124 : (code ?? 1);

      if (logPath) {
        try {
          fs.mkdirSync(path.dirname(logPath), { recursive: true });
          fs.writeFileSync(
            logPath,
            [
              `timestamp=${new Date().toISOString()}`,
              `exitCode=${exitCode} durationSec=${durationSec} timedOut=${timedOut}`,
              "=== ASSISTANT / STDOUT ===",
              stdout,
              "=== RAW NDJSON ===",
              rawLines.join("\n"),
              "=== STDERR ===",
              stderr,
            ].join("\n"),
            "utf8"
          );
        } catch {}
      }

      resolve({ exitCode, stdout, stderr, durationSec, timedOut });
    };

    proc.on("error", (err) => {
      stderr += `\n[SPAWN ERROR] ${err.message}`;
      finalize(1);
    });
    proc.on("exit", (code) => finalize(code));
  });
}

function defaultVerifyRunner({ workspace, command, timeoutSec = 300, onSpawn }) {
  return new Promise((resolve) => {
    const startedAt = Date.now();
    const proc = spawn(command, {
      cwd: workspace,
      shell: true,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    if (onSpawn) onSpawn(proc);

    let timedOut = false;
    let out = "";
    const timer = setTimeout(() => {
      timedOut = true;
      killProcessTree(proc);
    }, Math.max(5, timeoutSec) * 1000);

    proc.stdout.setEncoding("utf8");
    proc.stdout.on("data", (c) => {
      out += c;
    });
    proc.stderr.setEncoding("utf8");
    proc.stderr.on("data", (c) => {
      out += c;
    });

    proc.on("error", (err) => {
      clearTimeout(timer);
      resolve({ ok: false, exitCode: 1, output: err.message, durationSec: Number(((Date.now() - startedAt) / 1000).toFixed(2)) });
    });
    proc.on("exit", (code) => {
      clearTimeout(timer);
      const rc = timedOut && code === 0 ? 124 : (code ?? 1);
      resolve({
        ok: rc === 0 && !timedOut,
        exitCode: rc,
        output: out.trim(),
        durationSec: Number(((Date.now() - startedAt) / 1000).toFixed(2)),
      });
    });
  });
}

function defaultGitCommitter(workspace, message) {
  return new Promise((resolve) => {
    if (!fs.existsSync(path.join(workspace, ".git"))) {
      return resolve({ ok: true, message: "Skipped git checkpoint (not a git repo)" });
    }
    const add = spawn("git", ["add", "-A"], { cwd: workspace, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let addErr = "";
    add.stderr.setEncoding("utf8");
    add.stderr.on("data", (c) => { addErr += c; });
    add.on("exit", (addCode) => {
      if (addCode !== 0) {
        return resolve({ ok: false, message: addErr.trim() || `git add exited ${addCode}` });
      }
      const commit = spawn("git", ["commit", "-m", message], { cwd: workspace, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
      let out = "";
      commit.stdout.setEncoding("utf8");
      commit.stdout.on("data", (c) => { out += c; });
      commit.stderr.setEncoding("utf8");
      commit.stderr.on("data", (c) => { out += c; });
      commit.on("exit", (code) => {
        const clean = out.trim();
        const ok = code === 0 || clean.toLowerCase().includes("nothing to commit");
        resolve({ ok, message: clean || `git commit exited ${code}` });
      });
    });
  });
}

export class AutoLoopManager {
  constructor({ bridge, onSyncRag = null, piRunner = null, verifyRunner = null, gitCommitter = null } = {}) {
    this.bridge = bridge;
    this.onSyncRag = onSyncRag;
    this.piRunner = piRunner || defaultPiRunner;
    this.verifyRunner = verifyRunner || defaultVerifyRunner;
    this.gitCommitter = gitCommitter || defaultGitCommitter;

    this.running = false;
    this.stopRequested = false;
    this.workspace = null;
    this.startedAt = null;
    this.stopReason = null;
    this.exitCode = null;
    this.config = null;
    this.activeChild = null;
    this.logs = [];
    this.loopPromise = null;
  }

  _broadcast(event, data) {
    if (this.bridge && typeof this.bridge.broadcast === "function") {
      this.bridge.broadcast(event, data);
    }
  }

  _pushLog(line) {
    const entry = { ts: new Date().toISOString(), line: String(line ?? "") };
    this.logs.push(entry);
    if (this.logs.length > 400) {
      this.logs.splice(0, this.logs.length - 400);
    }
    this._broadcast("auto_loop_log", entry);
  }

  _readDiskState(cwd) {
    if (!cwd) return null;
    const statePath = path.join(cwd, ".auto_loop", "state.json");
    if (!fs.existsSync(statePath)) return null;
    try {
      return JSON.parse(fs.readFileSync(statePath, "utf8"));
    } catch {
      return null;
    }
  }

  _writeDiskState(cwd, payload) {
    const dir = path.join(cwd, ".auto_loop");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "state.json"), JSON.stringify(payload, null, 2), "utf8");
  }

  getStatus(cwd = this.workspace || this.bridge?.cwd) {
    const activeWorkspace = this.running && this.workspace ? this.workspace : (cwd || this.bridge?.cwd || null);
    return {
      ok: true,
      running: this.running,
      stopRequested: this.stopRequested,
      workspace: activeWorkspace,
      startedAt: this.startedAt,
      stopReason: this.stopReason,
      exitCode: this.exitCode,
      config: this.config,
      state: this._readDiskState(activeWorkspace),
      logs: this.logs.slice(-200),
    };
  }

  start(cwd, opts = {}) {
    if (this.running) {
      const err = new Error("Auto Loop is already running");
      err.statusCode = 409;
      throw err;
    }
    if (!cwd || !fs.existsSync(cwd)) {
      const err = new Error(`Workspace directory not found: ${cwd}`);
      err.statusCode = 400;
      throw err;
    }

    const allowedThinking = new Set(["off", "minimal", "low", "medium", "high"]);
    const thinking = allowedThinking.has(String(opts.thinking || "")) ? String(opts.thinking) : "medium";
    const auditThinking = allowedThinking.has(String(opts.auditThinking || "")) ? String(opts.auditThinking) : thinking;
    const goal = typeof opts.goal === "string" && opts.goal.trim()
      ? opts.goal.trim()
      : "Continue the highest-priority open task in PROGRESS.md, RESEARCH-SUMMARY.md, or AGENTS.md.";

    const config = {
      goal,
      maxIterations: Math.min(50, Math.max(1, Number.parseInt(opts.maxIterations ?? 5, 10) || 5)),
      maxHours: Math.min(24, Math.max(0.1, Number.parseFloat(opts.maxHours ?? 4) || 4)),
      workerModel: typeof opts.workerModel === "string" ? opts.workerModel.trim() : "",
      auditorModel: typeof opts.auditorModel === "string" ? opts.auditorModel.trim() : "",
      thinking,
      auditThinking,
      audit: opts.audit !== false,
      verifyCommand: typeof opts.verifyCommand === "string" ? opts.verifyCommand.trim() : "",
      gitCheckpoint: opts.gitCheckpoint !== false,
      maxConsecutiveFixes: Math.min(5, Math.max(1, Number.parseInt(opts.maxConsecutiveFixes ?? 2, 10) || 2)),
      maxFailures: Math.min(5, Math.max(1, Number.parseInt(opts.maxFailures ?? 2, 10) || 2)),
      sessionTimeoutSec: Math.min(7200, Math.max(30, Number.parseInt(opts.sessionTimeoutSec ?? 1800, 10) || 1800)),
      auditTimeoutSec: Math.min(3600, Math.max(30, Number.parseInt(opts.auditTimeoutSec ?? 600, 10) || 600)),
    };

    const stopFile = path.join(cwd, "STOP-AUTO.txt");
    if (fs.existsSync(stopFile)) {
      try { fs.unlinkSync(stopFile); } catch {}
    }

    this.running = true;
    this.stopRequested = false;
    this.workspace = cwd;
    this.startedAt = new Date().toISOString();
    this.stopReason = null;
    this.exitCode = null;
    this.config = config;
    this.logs = [];
    this.activeChild = null;

    this._pushLog(`[Auto-Loop] Started (${config.maxIterations} max iterations, ${config.maxHours}h cap, thinking=${config.thinking}, audit=${config.audit})`);
    this._broadcast("auto_loop_status", this.getStatus(cwd));
    this.loopPromise = this._runLoop(cwd, config);
    return this.getStatus(cwd);
  }

  async _runLoop(workspace, cfg) {
    const autoDir = path.join(workspace, ".auto_loop");
    const logsDir = path.join(autoDir, "logs");
    const archiveDir = path.join(autoDir, "archive");
    fs.mkdirSync(logsDir, { recursive: true });
    fs.mkdirSync(archiveDir, { recursive: true });

    const existingState = this._readDiskState(workspace);
    const history = Array.isArray(existingState?.history) ? [...existingState.history] : [];
    const startMs = Date.now();
    let consecutiveFailures = 0;
    let consecutiveFixes = 0;
    let stopReason = "";

    try {
      for (let i = 0; i < cfg.maxIterations; i += 1) {
        const stopFile = path.join(workspace, "STOP-AUTO.txt");
        if (this.stopRequested || fs.existsSync(stopFile)) {
          stopReason = fs.existsSync(stopFile) ? "stop_file" : "stopped";
          this._pushLog(`[Auto-Loop] Stopping gracefully (${stopReason}).`);
          break;
        }

        const elapsedHours = (Date.now() - startMs) / 3600000;
        if (i > 0 && elapsedHours >= cfg.maxHours) {
          stopReason = "max_hours";
          this._pushLog(`[Auto-Loop] Reached max runtime (${elapsedHours.toFixed(2)}h >= ${cfg.maxHours}h).`);
          break;
        }

        const iterationNum = detectNextRunNumber(workspace);
        const runId = `RUN-${String(iterationNum).padStart(3, "0")}`;
        const nextActionPath = path.join(workspace, "NEXT-ACTION.md");
        const hasNextAction = fs.existsSync(nextActionPath);

        this._pushLog(`=== Starting ${runId} (iteration ${i + 1}/${cfg.maxIterations}) ===`);
        this._broadcast("auto_loop_status", this.getStatus(workspace));

        const workerPrompt = buildWorkerPrompt({
          runId,
          iterationNum,
          goal: cfg.goal,
          hasNextAction,
          verifyCommand: cfg.verifyCommand,
        });

        const workerRes = await this.piRunner({
          workspace,
          model: cfg.workerModel,
          thinking: cfg.thinking,
          prompt: workerPrompt,
          timeoutSec: cfg.sessionTimeoutSec,
          logPath: path.join(logsDir, `${runId}_worker.log`),
          onStatusLine: (line) => this._pushLog(line),
          onSpawn: (proc) => { this.activeChild = proc; },
        });
        this.activeChild = null;

        let verifyOk = true;
        let verifyOutput = "";
        if (cfg.verifyCommand && workerRes.exitCode === 0 && !this.stopRequested) {
          this._pushLog(`[Gatekeeper] Running check: ${cfg.verifyCommand}`);
          const vRes = await this.verifyRunner({
            workspace,
            command: cfg.verifyCommand,
            timeoutSec: 300,
            onSpawn: (proc) => { this.activeChild = proc; },
          });
          this.activeChild = null;
          verifyOk = vRes.ok;
          verifyOutput = vRes.output;
          this._pushLog(`[Gatekeeper] Check ${verifyOk ? "PASSED" : `FAILED (rc=${vRes.exitCode})`} (${vRes.durationSec}s)`);
        }

        const gateOk = workerRes.exitCode === 0 && verifyOk;
        const record = {
          run_id: runId,
          started_at: new Date().toISOString(),
          worker_duration_sec: workerRes.durationSec,
          worker_rc: workerRes.exitCode,
          gate_ok: gateOk,
          verify_ok: verifyOk,
          rag_ok: null,
          audit_verdict: null,
        };

        if (!gateOk) {
          consecutiveFailures += 1;
          this._pushLog(`[Gatekeeper] FAILED for ${runId} (rc=${workerRes.exitCode}, verifyOk=${verifyOk})`);
          if (verifyOutput) this._pushLog(`  ${verifyOutput.slice(0, 240)}`);
          history.push(record);
          this._writeDiskState(workspace, { updated_at: new Date().toISOString(), last_run: runId, consecutive_failures: consecutiveFailures, history });
          this._broadcast("auto_loop_status", this.getStatus(workspace));
          if (this.stopRequested) {
            stopReason = "stopped";
            break;
          }
          if (consecutiveFailures >= cfg.maxFailures) {
            stopReason = "consecutive_failures";
            this._pushLog(`[Auto-Loop] Stopping after ${consecutiveFailures} consecutive failures.`);
            break;
          }
          continue;
        }

        consecutiveFailures = 0;
        this._pushLog(`[Gatekeeper] PASSED for ${runId} (${workerRes.durationSec}s)`);

        if (typeof this.onSyncRag === "function") {
          try {
            const ragRes = await this.onSyncRag(workspace);
            if (ragRes && !ragRes.skipped) {
              record.rag_ok = Boolean(ragRes.ok);
              this._pushLog(`[RAG Sync] ${ragRes.ok ? "OK" : "WARN"}: ${ragRes.message || ""}`);
            }
          } catch (err) {
            record.rag_ok = false;
            this._pushLog(`[RAG Sync] WARN: ${err.message}`);
          }
        }

        const runMdPath = path.join(workspace, `${runId}.md`);
        const runMdText = fs.existsSync(runMdPath) ? fs.readFileSync(runMdPath, "utf8") : "";
        if (COMPLETE_RE.test(workerRes.stdout || "") || COMPLETE_RE.test(runMdText)) {
          if (cfg.gitCheckpoint) {
            const gRes = await this.gitCommitter(workspace, `Auto-loop: ${runId} complete`);
            this._pushLog(`[Git] ${gRes.ok ? "OK" : "WARN"}: ${gRes.message}`);
          }
          history.push(record);
          this._writeDiskState(workspace, { updated_at: new Date().toISOString(), last_run: runId, status: "goal_complete", history });
          stopReason = "goal_complete";
          this._pushLog(`[Auto-Loop] Goal marked complete at ${runId}.`);
          break;
        }

        if (cfg.audit && !this.stopRequested) {
          const auditFile = path.join(workspace, `AUDIT-${String(iterationNum).padStart(3, "0")}.md`);
          const auditorPrompt = buildAuditorPrompt({ runId, iterationNum, goal: cfg.goal });
          const auditRes = await this.piRunner({
            workspace,
            model: cfg.auditorModel || cfg.workerModel,
            thinking: cfg.auditThinking,
            prompt: auditorPrompt,
            timeoutSec: cfg.auditTimeoutSec,
            logPath: path.join(logsDir, `${runId}_auditor.log`),
            onStatusLine: (line) => this._pushLog(line),
            onSpawn: (proc) => { this.activeChild = proc; },
          });
          this.activeChild = null;

          const auditBody = fs.existsSync(auditFile)
            ? fs.readFileSync(auditFile, "utf8")
            : (auditRes.stdout || "");
          const verdict = parseAuditVerdict(auditBody);
          record.audit_verdict = verdict;
          this._pushLog(`[Auditor] ${runId} -> VERDICT: ${verdict} (${auditRes.durationSec}s)`);

          if (verdict === "NEEDS_FIX") {
            consecutiveFixes += 1;
            fs.writeFileSync(
              nextActionPath,
              [
                `# Fix Required From ${runId} (\`${path.basename(auditFile)}\`)`,
                "",
                `Audit for \`${runId}\` returned \`VERDICT: NEEDS_FIX\`. Resolve these findings before advancing:`,
                "",
                auditBody.trim(),
                "",
              ].join("\n"),
              "utf8"
            );
            if (consecutiveFixes >= cfg.maxConsecutiveFixes) {
              if (cfg.gitCheckpoint) {
                const gRes = await this.gitCommitter(workspace, `Auto-loop: ${runId} (NEEDS_FIX pause)`);
                this._pushLog(`[Git] ${gRes.ok ? "OK" : "WARN"}: ${gRes.message}`);
              }
              history.push(record);
              this._writeDiskState(workspace, {
                updated_at: new Date().toISOString(),
                last_run: runId,
                consecutive_failures: consecutiveFailures,
                consecutive_fixes: consecutiveFixes,
                status: "paused_needs_fix",
                history,
              });
              stopReason = "consecutive_needs_fix";
              this._pushLog(`[Auto-Loop] Pausing after ${consecutiveFixes} consecutive NEEDS_FIX verdicts (review NEXT-ACTION.md).`);
              break;
            }
          } else {
            consecutiveFixes = 0;
            if (fs.existsSync(nextActionPath)) {
              fs.renameSync(nextActionPath, path.join(archiveDir, `${runId}_NEXT-ACTION.md`));
            }
          }
        }

        if (cfg.gitCheckpoint) {
          const gRes = await this.gitCommitter(workspace, `Auto-loop: ${runId}`);
          this._pushLog(`[Git] ${gRes.ok ? "OK" : "WARN"}: ${gRes.message}`);
        }

        history.push(record);
        this._writeDiskState(workspace, {
          updated_at: new Date().toISOString(),
          last_run: runId,
          consecutive_failures: consecutiveFailures,
          consecutive_fixes: consecutiveFixes,
          history,
        });
        this._broadcast("auto_loop_status", this.getStatus(workspace));
      }

      if (!stopReason) {
        stopReason = "max_iterations";
      }
    } catch (err) {
      stopReason = "error";
      this._pushLog(`[Auto-Loop] Error: ${err.message}`);
    } finally {
      this.activeChild = null;
      this.running = false;
      this.stopRequested = false;
      this.stopReason = stopReason;
      this.exitCode = ["consecutive_failures", "consecutive_needs_fix", "error"].includes(stopReason) ? 1 : 0;
      this._pushLog(`[Auto-Loop] Finished: stop_reason=${stopReason} (exitCode=${this.exitCode})`);
      this._broadcast("auto_loop_status", this.getStatus(workspace));
    }
    return { stopReason, exitCode: this.exitCode, history };
  }

  stop({ force = false } = {}) {
    if (!this.running) {
      return this.getStatus();
    }
    this.stopRequested = true;
    if (!force && this.workspace) {
      try {
        fs.writeFileSync(path.join(this.workspace, "STOP-AUTO.txt"), "stop requested from Pi Studio\n", "utf8");
        this._pushLog("[Auto-Loop] Stop requested (will halt after current iteration completes).");
      } catch (err) {
        this._pushLog(`[Auto-Loop] Failed to write STOP-AUTO.txt: ${err.message}`);
      }
      this._broadcast("auto_loop_status", this.getStatus());
      return this.getStatus();
    }

    this._pushLog("[Auto-Loop] Force-killing active Auto-Loop process...");
    if (this.activeChild) {
      killProcessTree(this.activeChild);
      this.activeChild = null;
    }
    this._broadcast("auto_loop_status", this.getStatus());
    return this.getStatus();
  }
}
