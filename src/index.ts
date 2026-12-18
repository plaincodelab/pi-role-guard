import { getAgentDir, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { join } from "node:path";
import { gitInput, inspectGit } from "./git.ts";
import { denyReason, identify, loadPolicy, lookup, type Policy } from "./policy.ts";

export default function roleGuard(pi: ExtensionAPI) {
  const file = join(getAgentDir(), "role-guard.json");
  let policy: Policy | undefined;
  let bound: string | undefined;
  let locked = false;
  try {
    policy = loadPolicy(file);
  } catch {
    // Throwing from the extension factory could leave the session unguarded.
    pi.on("session_start", (_event, ctx) => {
      ctx.ui.notify(`Role Guard: missing or invalid ${file}; all tool calls blocked`, "error");
    });
  }

  function current(ctx: ExtensionContext) {
    const name = identify(ctx.getSystemPrompt(), pi.getSessionName());
    if (!name || (bound && name !== bound)) locked = true;
    bound ??= name;
    return policy && !locked ? lookup(policy, bound) : undefined;
  }

  pi.on("before_agent_start", (_event, ctx) => {
    const rule = current(ctx);
    const active = pi.getActiveTools();
    const visible = active.filter(name => rule?.tools.includes(name));
    if (visible.length !== active.length) pi.setActiveTools(visible);
  });

  // Tool visibility can change after the start of a turn. Always check dispatch.
  pi.on("tool_call", (event, ctx) => {
    try {
      const rule = current(ctx);
      const reason = denyReason(rule, event.toolName, event.input, ctx.cwd);
      if (reason) return { block: true, reason: `Role Guard (${bound ?? "unknown"}): ${reason}` };
      if (event.toolName === "Agent") {
        const { subagent_type, isolated, schedule } = event.input;
        if (!policy || typeof subagent_type !== "string" || !Object.hasOwn(policy.agents, subagent_type) ||
            isolated || schedule !== undefined) {
          return { block: true, reason: "Role Guard: require a configured, unscheduled agent with extensions enabled" };
        }
      }
    } catch {
      return { block: true, reason: "Role Guard: policy check failed" };
    }
  });

  pi.registerCommand("role-policy", {
    description: "Show this session's role, rule and active tools",
    async handler(_args, ctx) {
      const rule = current(ctx);
      ctx.ui.notify(JSON.stringify({ file, role: bound, rule: rule ?? "blocked", active: pi.getActiveTools() }, null, 2));
    },
  });
  pi.registerTool({
    name: "git_read",
    label: "Git inspection",
    description: "Git status, recent log, unstaged diff, staged diff or show. Use stat before large patches.",
    parameters: gitInput,
    async execute(_id, input, signal, _update, ctx) {
      if (!current(ctx)?.tools.includes("git_read")) throw new Error("Git inspection not allowed");
      const result = await inspectGit(input, ctx.cwd, signal);
      return { content: [{ type: "text", text: result || "(no output)" }], details: {} };
    },
  });
}
