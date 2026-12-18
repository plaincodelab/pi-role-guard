import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { devNull, tmpdir } from "node:os";
import { join } from "node:path";
import { test, after } from "node:test";
import { gitArgs, inspectGit } from "../src/git.ts";

const cwd = mkdtempSync(join(tmpdir(), "guard-git-"));
after(() => rmSync(cwd, { recursive: true, force: true }));
const git = (...args: string[]) => execFileSync("git", ["-c", `core.hooksPath=${devNull}`, ...args], {
  cwd, env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: devNull },
});
git("init", "-q");
writeFileSync(join(cwd, "a"), "original\n");
git("add", "a");
git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "seed");

test("timestamp-only changes never cause diff to refresh the index", async () => {
  git("config", "diff.autoRefreshIndex", "true");
  const index = join(cwd, ".git", "index");
  const before = readFileSync(index);
  utimesSync(join(cwd, "a"), 100, 100);
  assert.equal(await inspectGit({ action: "diff" }, cwd), "");
  assert.deepEqual(readFileSync(index), before);
});

test("subprocess errors do not echo the command, paths or unbounded stderr", async () => {
  await assert.rejects(inspectGit({ action: "show", revision: "deadbeef", path: "private".repeat(4000) }, cwd),
    (error: Error) => error.message.length < 200 && !error.message.includes("private"));
});

test("fixed operations work and paths stay literal; Git does not launch external helpers", async () => {
  writeFileSync(join(cwd, "a"), "updated\n");
  git("add", "a");
  writeFileSync(join(cwd, "a"), "working tree\n");
  git("config", "diff.external", "touch invoked");
  git("config", "core.fsmonitor", "touch invoked");
  assert.match(await inspectGit({ action: "log" }, cwd), /seed/);
  assert.match(await inspectGit({ action: "status" }, cwd), /MM a/);
  assert.match(await inspectGit({ action: "show", revision: "HEAD" }, cwd), /\+original/);
  assert.match(await inspectGit({ action: "staged", path: "a" }, cwd), /\+updated/);
  assert.match(await inspectGit({ action: "diff" }, cwd), /\+working tree/);
  assert.equal(await inspectGit({ action: "diff", path: "*" }, cwd), "");
  assert.equal(await inspectGit({ action: "diff", path: "--output=x" }, cwd), "");
  assert.equal(existsSync(join(cwd, "x")), false);
  assert.equal(existsSync(join(cwd, "invoked")), false);
  git("config", "filter.local.clean", "touch invoked");
  await assert.rejects(inspectGit({ action: "status" }, cwd), /filter/);
});

test("there is no arbitrary command, argument or revision interface", () => {
  for (const revision of ["--output=x", "-c", "HEAD:secret", "HEAD\nlog", "HEAD..main"]) {
    assert.throws(() => gitArgs({ action: "show", revision }));
  }
  assert.throws(() => gitArgs(JSON.parse('{"action":"config"}')));
  assert.throws(() => gitArgs({ action: "log", path: "../outside" }));
  assert.throws(() => gitArgs({ action: "diff", ...{ args: ["--output=x"] } }));
});
