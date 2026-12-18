import assert from "node:assert/strict";
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  createAgentSession, DefaultResourceLoader, SessionManager, SettingsManager,
  type AgentSession, type ExtensionAPI,
} from "@earendil-works/pi-coding-agent";
import { runAgent, setRememberAgents } from "@tintinweb/pi-subagents/dist/agent-runner.js";
import { getAvailableTypes, registerAgents, setDefaultsDisabled } from "@tintinweb/pi-subagents/dist/agent-types.js";
import { loadCustomAgents } from "@tintinweb/pi-subagents/dist/custom-agents.js";
import { loadSettings } from "@tintinweb/pi-subagents/dist/settings.js";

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
  cpSync("examples/business-partner/agents", join(cwd, ".pi", "agents"), { recursive: true });
  cpSync("examples/subagents.json", join(agentDir, "subagents.json"));
  cpSync("examples/business-partner/role-guard.json", join(agentDir, "role-guard.json"));
  // Match a Git install: only Pi's own peer dependencies are available.
  const pkg = join(root, "package");
  cpSync("package.json", join(pkg, "package.json"));
  cpSync("src", join(pkg, "src"), { recursive: true });
  writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ packages: [pkg] }));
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
  const settings = loadSettings(cwd);
  assert.equal(settings.agentMentions, "off");
  assert.equal(settings.workflowsEnabled, false);
  assert.equal(settings.schedulingEnabled, false);
  assert.equal(settings.fallbackSubagent, "none");
  setDefaultsDisabled(settings.disableDefaultAgents === true);
  setRememberAgents(false);
  const profiles = loadCustomAgents(cwd, true);
  registerAgents(profiles);
  assert.deepEqual(getAvailableTypes().sort(), ["engineer", "investigator", "reviewer", "verifier"]);
  for (const name of getAvailableTypes()) assert.equal(profiles.get(name)?.isolated, false);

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
  // The same adapter works with arbitrary operator-defined roles, with no
  // project files. Each new child reads its own snapshot of the policy.
  rmSync(join(cwd, ".pi"), { recursive: true });
  cpSync("examples/agents", join(agentDir, "agents"), { recursive: true });
  cpSync("examples/role-guard.json", join(agentDir, "role-guard.json"));
  registerAgents(loadCustomAgents(cwd, true));
  assert.deepEqual(getAvailableTypes().sort(), ["auditor", "scribe"]);
  const scribe = await child("scribe");
  assert.ok(!await blocked(scribe, "write", { path: "reports/note" }));
  assert.ok(await blocked(scribe, "write", { path: "src/note" }));
  assert.ok(await blocked(await child("auditor"), "write", { path: "reports/note" }));
  writeFileSync(join(agentDir, "role-guard.json"), "invalid");
  assert.ok(await blocked(await child("auditor"), "read", { path: "file" }));
});
