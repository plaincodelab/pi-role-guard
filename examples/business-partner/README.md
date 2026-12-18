# Business Partner example

This is a starting point for an existing Business Partner workspace. It assumes `AGENTS.md` and the role instructions in `.agents/agents/` already exist. Review differences against your operating agreement before enabling it.

1. Follow the [separate profile instructions](../../README.md#try-it-in-a-separate-pi-profile) with **this** `role-guard.json` instead of the generic sample. Skip copying the generic `examples/agents` directory.
2. Compare `agents/` with the workspace's `.pi/agents/` and [the shared routing settings](../subagents.json) with `.pi/subagents.json`. Merge deliberately. Keep `agentMentions: "off"` and `isolated: false`. The disabled Director profile prevents the shared role document from becoming a delegate. The primary follows the workspace instructions.
3. Check `/role-policy` and `/agents` in the intended profile. Confirm the four delegates, actual tools, provider and model. This example leaves model selection to the operator; it does not prevent provider fallback.

The primary can delegate through Pi. Return results natively, collect full evidence with `get_subagent_result` when a preview is incomplete, and keep the agent ID for a related follow-up. Don't give children terminal access to report results. A separate terminal or different host needs its own controls.

Reviewer and Investigator have no shell. Verifier can record evidence under `.verify/`, but has no browser or test runner. Engineer has a full shell; the `hc` and `git push` checks only catch literal phrases. Use a separately authorized route if a task needs different capabilities.
