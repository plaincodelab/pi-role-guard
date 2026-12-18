import { lstatSync, readFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

export interface Rule {
  tools: string[];
  writeUnder?: string[] | "*";
  denyShellWords?: string[];
}

export interface Policy {
  primary: Rule;
  agents: Record<string, Rule>;
}

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function strings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(item => typeof item === "string" && item.trim() !== "");
}

function validRule(value: unknown): value is Rule {
  if (!object(value) || Object.keys(value).some(k => !["tools", "writeUnder", "denyShellWords"].includes(k))) return false;
  const { tools, writeUnder, denyShellWords } = value;
  if (!strings(tools) || tools.some(t => !/^[\w.-]+$/.test(t))) return false;
  if (denyShellWords !== undefined && (!strings(denyShellWords) ||
      denyShellWords.some(words => !/^[\w.-]+( [\w.-]+)*$/.test(words)))) return false;
  if (writeUnder === undefined) return !tools.includes("edit") && !tools.includes("write");
  return writeUnder === "*" || (strings(writeUnder) && writeUnder.length > 0 &&
    writeUnder.every(dir => dir.split("/").every(part => /^[\w.-]+$/.test(part) && part !== "." && part !== "..")));
}

export function loadPolicy(file: string): Policy {
  const raw: unknown = JSON.parse(readFileSync(file, "utf8"));
  if (!object(raw) || Object.keys(raw).some(k => k !== "primary" && k !== "agents") ||
      !validRule(raw.primary) || !object(raw.agents)) throw new Error("Invalid primary or agents policy");
  for (const [name, rule] of Object.entries(raw.agents)) {
    if (!/^[\w.-]+$/.test(name) || name === "primary" || !validRule(rule)) {
      throw new Error(`Invalid agent policy: ${name}`);
    }
  }
  return raw as unknown as Policy;
}

// pi-subagents 0.27 sets both values before binding the child. Never let prompt
// text alone select a more capable agent, or a broken tag select the primary.
export function identify(prompt: string, sessionName?: string): string | undefined {
  const tags = prompt.match(/<active_agent\b/g)?.length ?? 0;
  if (!tags) return sessionName && /^[^\s#]+#[^\s]+$/.test(sessionName) ? undefined : "primary";
  const name = /^<active_agent name="([\w.-]+)"\/>$/m.exec(prompt)?.[1];
  if (!name || tags !== 1 || name === "primary") return;
  if (sessionName === name || sessionName?.startsWith(`${name}#`)) return name;
}

export function lookup(policy: Policy, name: string | undefined): Rule | undefined {
  if (name === "primary") return policy.primary;
  if (name && Object.hasOwn(policy.agents, name)) return policy.agents[name];
}

function canWrite(cwd: string, path: unknown, dirs: Rule["writeUnder"]): boolean {
  if (dirs === "*") return true;
  if (!dirs || typeof path !== "string" || process.platform === "win32") return false;
  // Match Pi's @ prefix. Reject alternate spellings that Pi would expand.
  const plain = path.replace(/^@/, "");
  if (/^(~|file:)|[\0\u00a0\u2000-\u200a\u202f\u205f\u3000]/.test(plain) || plain.split("/").includes("..")) return false;
  const rel = relative(cwd, resolve(cwd, plain));
  if (isAbsolute(rel) || !dirs.some(dir => rel.startsWith(dir + sep))) return false;
  let current = cwd;
  for (const part of rel.split(sep)) {
    current = join(current, part);
    // Missing components can be created. Broken links are links, not missing.
    const stat = lstatSync(current, { throwIfNoEntry: false });
    if (!stat) return true;
    if (stat.isSymbolicLink()) return false;
    if (current === join(cwd, rel)) return stat.isFile() && stat.nlink === 1;
    if (!stat.isDirectory()) return false;
  }
  return false;
}

export function denyReason(rule: Rule | undefined, tool: string, input: unknown, cwd: string): string | undefined {
  if (!rule?.tools.includes(tool)) return `Tool not allowed: ${tool}`;
  if (tool === "edit" || tool === "write") {
    if (!object(input) || !canWrite(cwd, input.path, rule.writeUnder)) return "Write outside allowed paths";
  }
  // An accident guard only. No shell is safe to grant to a read-only role.
  if ((tool === "bash" || tool === "powershell") && rule.denyShellWords?.length) {
    if (!object(input) || typeof input.command !== "string") return "Missing shell command";
    const words = ` ${input.command.toLowerCase().split(/[^\w.-]+/).join(" ")} `;
    if (rule.denyShellWords.some(s => words.includes(` ${s.toLowerCase()} `))) return "Blocked shell phrase";
  }
}
