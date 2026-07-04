/**
 * The single source of truth for job status. Used verbatim by the DB, the MCP
 * tool descriptions, and the dashboard — so there is no description/code drift.
 *
 *   queued ─▶ in_progress ─▶ completed | rejected | cancelled
 *
 * Only `queued` and `in_progress` are non-terminal (pollable). Everything else
 * is terminal: the agent should stop polling.
 */
export const STATUSES = [
  "queued",
  "in_progress",
  "completed",
  "rejected",
  "cancelled",
] as const;

export type Status = (typeof STATUSES)[number];

export const TERMINAL: readonly Status[] = ["completed", "rejected", "cancelled"];
export const POLLABLE: readonly Status[] = ["queued", "in_progress"];

export function isTerminal(s: string): boolean {
  return (TERMINAL as readonly string[]).includes(s);
}

export function isStatus(s: string): s is Status {
  return (STATUSES as readonly string[]).includes(s);
}
