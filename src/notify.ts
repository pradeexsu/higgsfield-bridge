import { spawn } from "node:child_process";
import type { Job } from "./store.js";

function truncate(s: string, n = 120): string {
  // Collapse whitespace/newlines so the notification is a clean single line.
  const clean = s.replace(/\s+/g, " ").trim();
  return clean.length > n ? clean.slice(0, n - 1) + "…" : clean;
}

// AppleScript that reads its text from arguments (`on run argv`) rather than
// string interpolation — so no prompt content can ever be interpreted as code.
const OSA_SCRIPT =
  'on run {t, s}\n  display notification t with title "Higgsfield bridge" subtitle s sound name "Glass"\nend run';

/**
 * Nudge the human out-of-browser when a new job lands — the whole bottleneck is
 * human attention, and in-browser signals only fire if a dashboard tab is already
 * open. Always logs a clickable URL to the daemon's stdout; on macOS also fires a
 * native notification (with the prompt passed as an argument, never injected).
 */
export function notifyNewJob(job: Job, dashboardUrl: string): void {
  console.log(`\n\u{1F5BC}  New image request  ${job.id}\n   ${truncate(job.prompt)}\n   → ${dashboardUrl}\n`);

  if (process.platform === "darwin") {
    try {
      const child = spawn("osascript", ["-e", OSA_SCRIPT, truncate(job.prompt), job.id], { stdio: "ignore" });
      child.on("error", () => {});
    } catch {
      /* best-effort */
    }
  }
}
