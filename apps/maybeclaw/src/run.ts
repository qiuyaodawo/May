import type { MaybeClawDependencies } from "./run-options.js";
import { GATEWAY_USAGE } from "./usage.js";

export const MAYBECLAW_USAGE = GATEWAY_USAGE;

export type { MaybeClawDependencies } from "./run-options.js";

export async function runMaybeClaw(args: readonly string[], deps: MaybeClawDependencies = {}): Promise<number> {
  const [first] = args;
  if (args.length === 1 && (first === "--help" || first === "-h")) {
    (deps.stdout ?? process.stdout).write(MAYBECLAW_USAGE);
    return 0;
  }
  const { runGatewayCommand } = await import("./gateway-run.js");
  if (first === undefined || first.startsWith("--"))
    return runGatewayCommand(["serve", ...args], deps, { openBrowser: true });
  return runGatewayCommand(args, deps);
}
