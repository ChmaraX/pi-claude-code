import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

// End to end through a real Pi: Pi runs this extension's provider against a fake
// Claude Code that reports plan windows, and a second extension listens on Pi's
// event bus the way a UI would. What it hears is what any listener gets.
const extension = fileURLToPath(new URL("../src/index.ts", import.meta.url));
const piCli = fileURLToPath(new URL("./cli.js", import.meta.resolve("@earendil-works/pi-coding-agent")));

const fakeClaude = String.raw`#!/usr/bin/env node
import readline from "node:readline";
if (process.argv.includes("auth") && process.argv.includes("status")) {
  console.log(JSON.stringify({loggedIn: true, authMethod: "claude.ai", subscriptionType: "max"}));
  process.exit(0);
}
const windows = JSON.parse(process.env.FAKE_WINDOWS);
let turn = 0;
const input = readline.createInterface({input: process.stdin, crlfDelay: Infinity});
for await (const line of input) {
  const frame = JSON.parse(line);
  if (frame.type !== "user") continue;
  const usage = {input_tokens: 3, output_tokens: 1};
  for (const event of [
    {type: "message_start", message: {id: "m" + turn, role: "assistant", content: [], usage}},
    {type: "content_block_start", index: 0, content_block: {type: "text", text: ""}},
    {type: "content_block_delta", index: 0, delta: {type: "text_delta", text: "ok"}},
    {type: "content_block_stop", index: 0},
    {type: "message_delta", delta: {stop_reason: "end_turn"}, usage},
    {type: "message_stop"},
  ]) console.log(JSON.stringify({type: "stream_event", event}));
  console.log(JSON.stringify({type: "assistant", message: {id: "m" + turn, role: "assistant", content: [{type: "text", text: "ok"}], stop_reason: "end_turn", usage}}));
  const info = {status: "allowed", rateLimitType: "five_hour", isUsingOverage: false};
  if (windows[turn] !== undefined) info.unifiedWindows = windows[turn];
  console.log(JSON.stringify({type: "rate_limit_event", rate_limit_info: info}));
  console.log(JSON.stringify({type: "result", subtype: "success", is_error: false, usage}));
  turn++;
}
`;

const listener = (out: string) => `
import { appendFileSync } from "node:fs";
export default function (pi) {
  pi.events.on("usage:limits", (report) => appendFileSync(${JSON.stringify(out)}, JSON.stringify(report) + "\\n"));
}
`;

test("publishes the plan's usage windows as usage:limits on Pi's event bus", { skip: process.platform === "win32" }, async (t) => {
  const root = await mkdtemp(join(tmpdir(), "pi-claude-code-limits-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const claude = join(root, "claude");
  await writeFile(claude, fakeClaude, "utf8");
  await chmod(claude, 0o755);
  const heard = join(root, "heard.jsonl");
  const listenerFile = join(root, "listener.ts");
  await writeFile(listenerFile, listener(heard), "utf8");

  const now = Math.floor(Date.now() / 1000);
  // Turn 1: two windows (out of order). Turn 2: no unifiedWindows (nothing to report).
  // Turn 3: an empty object (the account tracks none: clears).
  const windows = [
    { seven_day: { utilization: 0.57, resetsAt: now + 86_400 }, five_hour: { utilization: 0.123, resetsAt: now + 3_600 } },
    undefined,
    {},
  ];
  const run = spawnSync(process.execPath, [piCli,
    "--no-extensions", "--no-session", "-e", extension, "-e", listenerFile,
    "--model", "claude-code/claude-sonnet-5-5", "-p", "one", "two", "three",
  ], {
    cwd: root,
    encoding: "utf8",
    timeout: 60_000,
    env: { ...process.env, PI_CLAUDE_CODE_COMMAND: claude, FAKE_WINDOWS: JSON.stringify(windows), PI_CODING_AGENT_DIR: join(root, "agent") },
  });
  const reports = (await readFile(heard, "utf8").catch(() => "")).trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
  // The artifact: what the listener heard, kept for a look after the run.
  await writeFile(join(tmpdir(), "pi-claude-code-usage-limits.json"), JSON.stringify({ status: run.status, stderr: run.stderr.slice(-2000), reports }, null, 2));
  assert.equal(run.status, 0, run.stderr);

  assert.deepEqual(reports, [
    { source: "claude-code", limits: [
      { id: "five_hour", label: "5h", usedPercent: 12.3, resetsAt: (now + 3_600) * 1000 },
      { id: "seven_day", label: "week", usedPercent: 57, resetsAt: (now + 86_400) * 1000 },
    ] },
    { source: "claude-code", limits: [] },
  ]);
});
