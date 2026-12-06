import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  AutoLoopManager,
  detectNextRunNumber,
  parseAuditVerdict,
  summarizePiJsonEvent,
} from "../auto-loop.mjs";

function runUnitTests() {
  const startEv = JSON.stringify({
    type: "tool_execution_start",
    toolName: "bash",
    args: { command: "npm test" },
  });
  assert.deepEqual(summarizePiJsonEvent(startEv), {
    statusLine: "  [tool] bash: npm test",
    assistantText: null,
  });

  const endEv = JSON.stringify({
    type: "tool_execution_end",
    toolName: "bash",
    isError: false,
  });
  assert.deepEqual(summarizePiJsonEvent(endEv), {
    statusLine: "  [tool] bash -> ok",
    assistantText: null,
  });

  const msgEv = JSON.stringify({
    type: "message_end",
    message: { role: "assistant", content: [{ type: "text", text: "VERDICT: PASS_WITH_NOTES" }] },
  });
  assert.deepEqual(summarizePiJsonEvent(msgEv), {
    statusLine: null,
    assistantText: "VERDICT: PASS_WITH_NOTES",
  });

  assert.equal(parseAuditVerdict("Caveat.\nVERDICT: PASS_WITH_NOTES\n"), "PASS_WITH_NOTES");
  assert.equal(parseAuditVerdict("Bug.\nVERDICT: NEEDS_FIX\n- Fix test"), "NEEDS_FIX");
  assert.equal(parseAuditVerdict("No explicit verdict"), "PASS");
}

async function runLifecycleTests() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-studio-autoloop-"));
  try {
    assert.equal(detectNextRunNumber(tmpDir), 1);
    fs.writeFileSync(path.join(tmpDir, "RUN-001.md"), "# Run 1\n");
    assert.equal(detectNextRunNumber(tmpDir), 2);

    const events = [];
    const mockBridge = {
      cwd: tmpDir,
      broadcast(ev, data) {
        events.push({ ev, data });
      },
    };

    const manager = new AutoLoopManager({
      bridge: mockBridge,
      piRunner: async ({ workspace, prompt }) => {
        const m = prompt.match(/RUN-(\d+)/);
        const runId = m ? m[0] : "RUN-002";
        const num = runId.slice(4);
        if (prompt.includes("independent code and methodology auditor")) {
          const verdict = runId === "RUN-002" ? "NEEDS_FIX" : "PASS_WITH_NOTES";
          fs.writeFileSync(path.join(workspace, `AUDIT-${num}.md`), `# Audit ${num}\nVERDICT: ${verdict}\n`);
          return { exitCode: 0, stdout: `VERDICT: ${verdict}`, stderr: "", durationSec: 0.1, timedOut: false };
        }
        fs.writeFileSync(path.join(workspace, `${runId}.md`), `# ${runId}\nWorked on task.\n`);
        return { exitCode: 0, stdout: `AUTO_LOOP_DONE: ${runId}`, stderr: "", durationSec: 0.1, timedOut: false };
      },
      verifyRunner: async () => ({ ok: true, exitCode: 0, output: "all ok", durationSec: 0.05 }),
      gitCommitter: async () => ({ ok: true, message: "ok" }),
    });

    manager.start(tmpDir, {
      goal: "Test loop handoff",
      maxIterations: 2,
      verifyCommand: "npm test",
      audit: true,
    });
    const res = await manager.loopPromise;
    assert.equal(res.stopReason, "max_iterations");
    assert.equal(res.exitCode, 0);
    assert.equal(res.history[0].audit_verdict, "NEEDS_FIX");
    assert.equal(res.history[1].audit_verdict, "PASS_WITH_NOTES");
    assert.equal(fs.existsSync(path.join(tmpDir, "NEXT-ACTION.md")), false);
    assert.equal(
      fs.existsSync(path.join(tmpDir, ".auto_loop", "archive", "RUN-003_NEXT-ACTION.md")),
      true
    );

    // Consecutive NEEDS_FIX should pause
    const fixManager = new AutoLoopManager({
      bridge: mockBridge,
      piRunner: async ({ workspace, prompt }) => {
        const m = prompt.match(/RUN-(\d+)/);
        const runId = m ? m[0] : "RUN-004";
        const num = runId.slice(4);
        if (prompt.includes("independent code and methodology auditor")) {
          fs.writeFileSync(path.join(workspace, `AUDIT-${num}.md`), `VERDICT: NEEDS_FIX\n- Still broken\n`);
          return { exitCode: 0, stdout: "VERDICT: NEEDS_FIX", stderr: "", durationSec: 0.1, timedOut: false };
        }
        fs.writeFileSync(path.join(workspace, `${runId}.md`), `# ${runId}\n`);
        return { exitCode: 0, stdout: `AUTO_LOOP_DONE: ${runId}`, stderr: "", durationSec: 0.1, timedOut: false };
      },
      gitCommitter: async () => ({ ok: true, message: "ok" }),
    });
    fixManager.start(tmpDir, { maxIterations: 5, maxConsecutiveFixes: 2, audit: true });
    const fixRes = await fixManager.loopPromise;
    assert.equal(fixRes.stopReason, "consecutive_needs_fix");
    assert.equal(fixRes.exitCode, 1);
    assert.equal(fs.existsSync(path.join(tmpDir, "NEXT-ACTION.md")), true);

    // STOP-AUTO.txt written during iteration 1 halts before iteration 2
    const stopDir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-studio-autostop-"));
    try {
      let workerCalls = 0;
      const stopManager = new AutoLoopManager({
        bridge: mockBridge,
        piRunner: async ({ workspace, prompt }) => {
          workerCalls += 1;
          const m = prompt.match(/RUN-(\d+)/);
          const runId = m ? m[0] : "RUN-001";
          fs.writeFileSync(path.join(workspace, `${runId}.md`), `# ${runId}\n`);
          fs.writeFileSync(path.join(workspace, "STOP-AUTO.txt"), "stop\n");
          return { exitCode: 0, stdout: `AUTO_LOOP_DONE: ${runId}`, stderr: "", durationSec: 0.05, timedOut: false };
        },
        gitCommitter: async () => ({ ok: true, message: "ok" }),
      });
      stopManager.start(stopDir, { maxIterations: 5, audit: false });
      const stopRes = await stopManager.loopPromise;
      assert.equal(stopRes.stopReason, "stop_file");
      assert.equal(workerCalls, 1);
    } finally {
      fs.rmSync(stopDir, { recursive: true, force: true });
    }
    assert.ok(events.some((e) => e.ev === "auto_loop_status"));

    console.log("PI STUDIO AUTO-LOOP TESTS PASSED");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

runUnitTests();
runLifecycleTests().catch((err) => {
  console.error("AUTO-LOOP TEST FAILED:", err);
  process.exit(1);
});
