import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { getClaudeStatus } from "./claude-cli.ts";
import { claudeCodeEnv, createClaudeCodeProvider } from "./provider.ts";
import { limitsFromRateLimit, rateLimitOf, USAGE_LIMITS_EVENT, USAGE_LIMITS_SOURCE, type UsageLimitsReport } from "./usage-limits.ts";

export default function claudeCodeExtension(pi: ExtensionAPI): void {
  pi.registerProvider(createClaudeCodeProvider());

  // Each answer carries the plan's usage windows Claude Code reported for it:
  // publish them for any UI that shows usage limits.
  pi.on("message_end", (event) => {
    const limits = limitsFromRateLimit(rateLimitOf(event.message));
    if (!limits) return;
    const report: UsageLimitsReport = { source: USAGE_LIMITS_SOURCE, limits };
    pi.events.emit(USAGE_LIMITS_EVENT, report);
  });

  pi.registerCommand("claude-code-status", {
    description: "Check the Claude Code executable and subscription login",
    handler: async (_args, ctx) => {
      const status = await getClaudeStatus(claudeCodeEnv(), ctx.signal);
      if (!status.available || !status.loggedIn) {
        ctx.ui.notify(status.detail ?? "Claude Code is not ready", "error");
        return;
      }
      const plan = status.plan ? ` (${status.plan})` : "";
      ctx.ui.notify(`Claude Code is installed and logged in${plan}`, "info");
    },
  });
}

export { createClaudeCodeProvider } from "./provider.ts";
export { USAGE_LIMITS_EVENT, type UsageLimit, type UsageLimitsReport } from "./usage-limits.ts";
export { streamClaudeCode } from "./stream.ts";
