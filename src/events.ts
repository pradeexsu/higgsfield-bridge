import { EventEmitter } from "node:events";
import type { ServerResponse } from "node:http";
import { toPublic, type Job } from "./store.js";

type ChangeType = "created" | "updated";

const emitter = new EventEmitter();
emitter.setMaxListeners(0);

// Each connected dashboard maps to its own cleanup fn (clears heartbeat + removes
// it from the set), so a dead socket is torn down exactly once, from anywhere.
const sseClients = new Map<ServerResponse, () => void>();

function isDead(res: ServerResponse): boolean {
  return res.writableEnded || res.destroyed;
}

/** Notify long-poll waiters and every connected dashboard of a job change. */
export function emitChange(job: Job, type: ChangeType): void {
  emitter.emit(`change:${job.id}`);
  const payload = `data: ${JSON.stringify({ type, job: toPublic(job) })}\n\n`;
  for (const [res, cleanup] of sseClients) {
    if (isDead(res)) {
      cleanup();
      continue;
    }
    try {
      res.write(payload);
    } catch {
      cleanup();
    }
  }
}

/**
 * Resolve when the given job next changes, or after `timeoutMs`. Lets
 * get_image_result hold one open request instead of the agent hammering it —
 * and helps a "call once" agent still catch the completion.
 */
export function waitForJobChange(jobId: string, timeoutMs: number): Promise<void> {
  return new Promise((resolve) => {
    const evt = `change:${jobId}`;
    const done = () => {
      clearTimeout(timer);
      emitter.off(evt, done);
      resolve();
    };
    const timer = setTimeout(done, timeoutMs);
    emitter.once(evt, done);
  });
}

/** Register an SSE client (the /events route). Streams job changes until close. */
export function addSseClient(res: ServerResponse): void {
  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
  });
  res.write("retry: 3000\n\n");

  let ping: ReturnType<typeof setInterval>;
  const cleanup = () => {
    clearInterval(ping);
    sseClients.delete(res);
  };
  sseClients.set(res, cleanup);

  // Heartbeat so dead sockets are noticed and cleaned up.
  ping = setInterval(() => {
    if (isDead(res)) return cleanup();
    try {
      res.write(":ping\n\n");
    } catch {
      cleanup();
    }
  }, 15_000);

  res.on("close", cleanup);
  res.on("error", cleanup);
}
