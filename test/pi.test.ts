import assert from "node:assert/strict";
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import {
  createAgentSession, DefaultResourceLoader, SessionManager, SettingsManager,
  type AgentSession, type ExtensionAPI,
} from "@earendil-works/pi-coding-agent";
import { runAgent, setRememberAgents } from "@tintinweb/pi-subagents/dist/agent-runner.js";
import { registerAgents, setDefaultsDisabled } from "@tintinweb/pi-subagents/dist/agent-types.js";
import { loadCustomAgents } from "@tintinweb/pi-subagents/dist/custom-agents.js";

test("Pi discovers the package in real child sessions and enforces policy at dispatch, offline", async t => {
  const root = mkdtempSync(join(tmpdir(), "guard-sdk-"));
  const agentDir = join(root, "agent");
  const cwd = join(root, "project");
  const old = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  process.env.PI_OFFLINE = "1";
  t.after(() => {
    if (old) process.env.PI_CODING_AGENT_DIR = old;
    else delete process.env.PI_CODING_AGENT_DIR;
    rmSync(root, { recursive: true, force: true });
  });
  cpSync("examples/business-partner", join(cwd, ".pi"), { recursive: true });
  cpSync("examples/business-partner/role-guard.json", join(agentDir, "role-guard.json"));
  writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ packages: [resolve(".")] }));
  const settingsManager = SettingsManager.create(cwd, agentDir, { projectTrusted: false });
  let api: ExtensionAPI;
  const resourceLoader = new DefaultResourceLoader({
    cwd, agentDir, settingsManager, noSkills: true, noContextFiles: true,
    extensionFactories: [pi => { api = pi; }],
  });
  await resourceLoader.reload();
  const { session } = await createAgentSession({
    cwd, agentDir, resourceLoader, settingsManager, sessionManager: SessionManager.inMemory(cwd),
  });
  t.after(() => session.dispose());
  await session.bindExtensions({});
  const blocked = async (target: AgentSession, toolName: string, input: Record<string, unknown>) =>
    (await target.extensionRunner.emitToolCall({ type: "tool_call", toolCallId: "test", toolName, input }))?.block === true;
  assert.ok(await blocked(session, "write", { path: "x" }));
  assert.ok(await blocked(session, "Agent", { subagent_type: "unknown" }));
  assert.ok(await blocked(session, "Agent", { subagent_type: "reviewer", isolated: true }));
  assert.ok(!await blocked(session, "Agent", { subagent_type: "reviewer" }));
  setDefaultsDisabled(true);
  setRememberAgents(false);
  registerAgents(loadCustomAgents(cwd, true));

  // Stop after pi-subagents binds each child's extensions, before any provider request.
  async function child(type: string): Promise<AgentSession> {
    let captured: AgentSession | undefined;
    const stop = new Error("session captured");
    await assert.rejects(runAgent(session.extensionRunner.createContext(), type, "unused", {
      pi: api, agentId: "12345678",
      onSessionCreated(s) {
        captured = s;
        t.after(() => s.dispose());
        throw stop;
      },
    }), err => err === stop);
    assert.ok(captured);
    assert.ok(captured.getActiveToolNames().includes("git_read"));
    return captured;
  }
  const review = await child("reviewer");
  assert.ok(!await blocked(review, "git_read", { action: "log" }));
  assert.ok(await blocked(review, "write", { path: ".verify/file" }));
  assert.ok(await blocked(review, "bash", { command: "git status" }));
  const verify = await child("verifier");
  assert.ok(!await blocked(verify, "write", { path: ".verify/file" }));
  assert.ok(await blocked(verify, "write", { path: "source" }));
  const engineering = await child("engineer");
  assert.ok(!await blocked(engineering, "write", { path: "source" }));
  assert.ok(await blocked(engineering, "bash", { command: "git push" }));
  writeFileSync(join(agentDir, "role-guard.json"), "invalid");
  assert.ok(await blocked(await child("investigator"), "read", { path: "file" }));
});
