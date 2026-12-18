import { execFile } from "node:child_process";
import { devNull } from "node:os";
import { promisify } from "node:util";
import { Type, type Static } from "typebox";

const execute = promisify(execFile);
export const gitInput = Type.Object({
  action: Type.Union([
    Type.Literal("status"), Type.Literal("log"), Type.Literal("diff"),
    Type.Literal("staged"), Type.Literal("show"),
  ]),
  path: Type.Optional(Type.String({ description: "One literal path relative to the working directory" })),
  revision: Type.Optional(Type.String({ description: "HEAD, HEAD~N or a commit hash (show/log/diff)" })),
  stat: Type.Optional(Type.Boolean({ description: "Summary only (show/diff/staged)" })),
}, { additionalProperties: false });

export function gitArgs(input: Static<typeof gitInput>): string[] {
  const { action, revision, path, stat } = input;
  if (Object.keys(input).some(k => !["action", "revision", "path", "stat"].includes(k))) {
    throw new Error("Unsupported Git parameter");
  }
  if (revision !== undefined && (typeof revision !== "string" ||
      !/^(?:HEAD(?:~\d{1,6})?|[0-9a-fA-F]{7,64})$/.test(revision) ||
      !["log", "show", "diff"].includes(action))) throw new Error("Invalid revision");
  if (path !== undefined && (typeof path !== "string" || !path ||
      /^\/|[\0\r\n\\]/.test(path) || path.split("/").includes(".."))) throw new Error("Invalid Git path");
  if (stat !== undefined && (typeof stat !== "boolean" || !["diff", "show", "staged"].includes(action))) {
    throw new Error("Invalid stat option");
  }
  const args: string[] = [];
  if (action === "status") {
    args.push("status", "--short", "--ignore-submodules=all");
  } else {
    if (action === "staged") args.push("diff", "--cached");
    else if (action === "log" || action === "show" || action === "diff") args.push(action);
    else throw new Error("Unknown Git action");
    args.push("--no-ext-diff", "--no-textconv", "--no-color", "--ignore-submodules=all");
    if (action === "log" || action === "show") args.push("--format=%h %s", "--no-notes", "--no-show-signature");
    if (action === "log") args.push("-20");
    if (stat) args.push("--stat");
    if (revision) args.push(`${revision}^{commit}`);
  }
  return [...args, "--", ...(path ? [path] : [])];
}

export async function inspectGit(input: Static<typeof gitInput>, cwd: string, signal?: AbortSignal): Promise<string> {
  const args = gitArgs(input);
  const options = {
    cwd, signal, timeout: 10_000, maxBuffer: 1024 * 1024,
    env: {
      PATH: process.env.PATH, LC_ALL: "C", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: devNull,
      GIT_NO_LAZY_FETCH: "1", GIT_TERMINAL_PROMPT: "0", GIT_ALLOW_PROTOCOL: "",
    },
  };
  const fixed = [
    "--no-pager", "--no-optional-locks", "--literal-pathspecs", "--no-replace-objects",
    "-c", `core.hooksPath=${devNull}`, "-c", "core.fsmonitor=false",
    "-c", "core.untrackedCache=false", "-c", "log.showSignature=false",
    "-c", "diff.autoRefreshIndex=false",
  ];
  async function run(command: string[]) {
    try {
      return (await execute("git", [...fixed, ...command], options)).stdout;
    } catch (error) {
      signal?.throwIfAborted();
      // execFile's default error includes the entire command line and stderr.
      if ((error as NodeJS.ErrnoException).code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
        throw new Error("Git output too large; narrow the path or use stat");
      }
      throw new Error("Git inspection failed; check the repository, revision and path");
    }
  }
  // Even status can invoke a repository clean filter. Refuse configured drivers
  // rather than trying to interpret their commands or exposing their values.
  const config = await run(["config", "--name-only", "--list", "--null"]);
  if (config.split("\0").some(name => /^filter\..+\.(clean|process)$/i.test(name))) {
    throw new Error("Git inspection unavailable: repository uses a clean or process filter");
  }
  const stdout = await run(args);
  return stdout.length > 20_000 ? `${stdout.slice(0, 20_000)}\n[truncated; narrow the path or use stat]` : stdout;
}
