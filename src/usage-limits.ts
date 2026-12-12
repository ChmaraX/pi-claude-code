/**
 * Publishes the plan's usage windows on Pi's extension event bus, so a UI
 * (a status line, a footer, herdr-chat) can show them without knowing about
 * Claude Code.
 *
 * The event is vendor-neutral: `usage:limits` with `{ source, limits }`, one
 * entry per window `{ id, label, usedPercent, resetsAt }` (`resetsAt` in ms
 * since the epoch, or null). Each report replaces the source's last one; an
 * empty `limits` clears it.
 */

import type { RateLimitInfo } from "./billing.ts";

export const USAGE_LIMITS_EVENT = "usage:limits";
export const USAGE_LIMITS_SOURCE = "claude-code";

export interface UsageLimit {
  id: string;
  label: string;
  /** Percent of the window used; can pass 100 when usage ran past the cap. */
  usedPercent: number;
  resetsAt: number | null;
}

export interface UsageLimitsReport {
  source: string;
  limits: UsageLimit[];
}

// Claude Code's window names, in the order a UI should show them.
const LABELS: Record<string, string> = {
  five_hour: "5h",
  seven_day: "week",
  seven_day_overage_included: "week (extra)",
};

/**
 * The windows in Claude Code's `rate_limit_info.unifiedWindows`, or undefined
 * when the record has none (an API key, or a Claude Code that predates them):
 * then there is nothing to replace the last report with. An empty object means
 * the account tracks no windows, which clears the report.
 */
export function limitsFromRateLimit(info: RateLimitInfo | undefined): UsageLimit[] | undefined {
  const windows = info?.unifiedWindows;
  if (!windows || typeof windows !== "object" || Array.isArray(windows)) return undefined;
  const ids = Object.keys(windows).sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  return ids.flatMap((id) => {
    const w = (windows as Record<string, unknown>)[id] as { utilization?: unknown; resetsAt?: unknown } | null;
    if (!w || typeof w.utilization !== "number" || !Number.isFinite(w.utilization)) return [];
    const resetsAt = typeof w.resetsAt === "number" && Number.isFinite(w.resetsAt) ? w.resetsAt * 1000 : null;
    return [{
      id,
      label: LABELS[id] ?? id.replace(/_/g, " "),
      usedPercent: Math.round(w.utilization * 1000) / 10,
      resetsAt,
    }];
  });
}

function rank(id: string): number {
  const i = Object.keys(LABELS).indexOf(id);
  return i < 0 ? Number.MAX_SAFE_INTEGER : i;
}

/** The rate-limit record the provider attached to an assistant message (`claude-code.rate-limit` diagnostic). */
export function rateLimitOf(message: unknown): RateLimitInfo | undefined {
  const m = message as { role?: unknown; diagnostics?: unknown } | null;
  if (!m || m.role !== "assistant" || !Array.isArray(m.diagnostics)) return undefined;
  let last: RateLimitInfo | undefined;
  for (const d of m.diagnostics as { type?: unknown; details?: unknown }[]) {
    if (d?.type === "claude-code.rate-limit" && d.details && typeof d.details === "object") last = d.details as RateLimitInfo;
  }
  return last;
}
