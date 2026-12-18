import assert from "node:assert/strict";
import { linkSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, after } from "node:test";
import { denyReason, identify, loadPolicy, lookup } from "../src/policy.ts";

const cwd = mkdtempSync(join(tmpdir(), "guard-policy-"));
after(() => rmSync(cwd, { recursive: true, force: true }));
const policy = loadPolicy("examples/role-guard.json");
const tag = '<active_agent name="auditor"/>';

test("require an unambiguous tag and a matching session name", () => {
  assert.equal(identify("ordinary prompt"), "primary");
  assert.equal(identify("ordinary prompt", "Fix #123"), "primary");
  assert.equal(identify(tag, "auditor#123"), "auditor");
  assert.equal(identify(tag, "auditor"), "auditor");
  assert.equal(identify(tag), undefined);
  assert.equal(identify("", "auditor#123"), undefined);
  assert.equal(identify(tag, "scribe#123"), undefined);
  assert.equal(identify(`${tag}\n${tag}`, "auditor#123"), undefined);
  assert.equal(identify('<active_agent name="primary"/>', "primary#123"), undefined);
  assert.equal(identify('<active_agent name="scribe"/>\n' + tag, "scribe#123"), undefined);
  assert.equal(lookup(policy, "toString"), undefined);
  assert.equal(lookup(policy, "unlisted"), undefined);
});

test("unknown policy keys, missing bounds and wildcard tools are errors", () => {
  for (const rule of [{ tools: ["*"] }, { tools: ["write"] }, { tools: ["read"], writeIn: [] },
    { tools: ["edit"], writeUnder: ["reports/.."] }, { tools: ["read"], denyShellWords: "git" }]) {
    const file = join(cwd, "bad.json");
    writeFileSync(file, JSON.stringify({ primary: policy.primary, agents: { artist: rule } }));
    assert.throws(() => loadPolicy(file));
  }
});

test("scoped edits reject linked roots, nested links, dangling targets and hardlinks", () => {
  const allowed = (path: string) => !denyReason(policy.agents.scribe, "edit", { path }, cwd);
  const reports = join(cwd, "reports");
  const outside = join(cwd, "other");
  mkdirSync(outside);
  symlinkSync(outside, reports);
  assert.equal(allowed("reports/a"), false);
  rmSync(reports);
  mkdirSync(reports);
  symlinkSync(outside, join(reports, "link"));
  symlinkSync(join(outside, "missing"), join(reports, "dangling"));
  writeFileSync(join(outside, "target"), "");
  linkSync(join(outside, "target"), join(reports, "hardlink"));
  for (const path of ["reports/link/x", "reports/dangling", "reports/hardlink", "reports", "reports-old/x",
    "../other/x", "reports/../outside", "file:///reports/x", "reports/\u00a0"]) {
    assert.equal(allowed(path), false, path);
  }
  for (const path of ["reports/summary.md", "@reports/a b", join(reports, "new", "x")]) {
    assert.equal(allowed(path), true, path);
  }
});

test("shell phrase checks are limited to roles with explicitly granted shell access", () => {
  const { engineer, reviewer } = loadPolicy("examples/business-partner/role-guard.json").agents;
  for (const command of ["git push", "echo x && git push", "echo test\nhc ls", "/bin/hc send"]) {
    assert.ok(denyReason(engineer, "bash", { command }, cwd));
  }
  assert.equal(denyReason(engineer, "bash", { command: "git status" }, cwd), undefined);
  for (const tool of ["bash", "powershell", "edit", "write", "codemode", "tool_search", "Agent", "new_tool"]) {
    assert.ok(denyReason(reviewer, tool, { command: "git log\nother" }, cwd));
  }
});
