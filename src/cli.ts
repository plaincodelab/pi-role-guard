#!/usr/bin/env node
import { join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { loadPolicy, lookup } from "./policy.ts";

const [option, file = join(getAgentDir(), "role-guard.json"), name, ...other] = process.argv.slice(2);
try {
  if (option !== "--policy" || other.length) throw new Error("Usage: pi-role-guard --policy [file [role]]");
  const policy = loadPolicy(file);
  const result = name ? lookup(policy, name) : policy;
  if (!result) throw new Error("Unknown role; all tools blocked");
  console.log(JSON.stringify(result, null, 2));
} catch (error) {
  console.error(error instanceof SyntaxError ? "Invalid policy JSON" : (error as Error).message);
  process.exitCode = 1;
}
