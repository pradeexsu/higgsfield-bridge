import type { IncomingMessage, ServerResponse } from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { config, filesDir } from "./config.js";
import * as store from "./store.js";
import { emitChange, addSseClient } from "./events.js";
import { readJson, sendJson, sendText, parseDataUrl, sniffImageMime } from "./util.js";
import { isStatus, type Status } from "./status.js";

const INDEX_HTML = fileURLToPath(new URL("../public/index.html", import.meta.url));

const CONTENT_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".heic": "image/heic",
  ".html": "text/html; charset=utf-8",
};

/** Handle every non-/mcp request. Returns true if it handled the request. */
export async function handleWeb(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = new URL(req.url ?? "/", `http://${config.host}:${config.port}`);
  const p = url.pathname;
  const method = req.method ?? "GET";

  try {
    if (method === "GET" && p === "/") return serveIndex(res);
    if (method === "GET" && p === "/api/health") {
      return sendJson(res, 200, { name: "higgsfield-bridge", version: config.version, port: config.port });
    }
    if (method === "GET" && p === "/events") return addSseClient(res);
    if (method === "GET" && p === "/api/jobs") return listJobs(url, res);
    if (method === "GET" && p.startsWith("/files/")) return serveFile(p, res);

    // POST /api/jobs/:id/:action
    const action = /^\/api\/jobs\/([^/]+)\/([a-z]+)$/.exec(p);
    if (method === "POST" && action) {
      return jobAction(decodeURIComponent(action[1]!), action[2]!, req, res);
    }

    sendText(res, 404, "not found");
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    sendJson(res, 500, { error: msg });
  }
}

// The dashboard's script + styles are inline (single self-contained file), so the
// policy allows 'unsafe-inline' for those but locks everything else down: images
// from self / https / data / blob (previews + remote refs), fetch+SSE to self only.
const CSP =
  "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; " +
  "img-src 'self' https: data: blob:; connect-src 'self'; base-uri 'none'; form-action 'none'";

function serveIndex(res: ServerResponse): void {
  fs.readFile(INDEX_HTML, (err, buf) => {
    if (err) return sendText(res, 500, "dashboard not found");
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": CSP });
    res.end(buf);
  });
}

function listJobs(url: URL, res: ServerResponse): void {
  const raw = url.searchParams.get("status") ?? undefined;
  const status: Status | undefined = raw && isStatus(raw) ? raw : undefined;
  const jobs = status ? store.listJobs(status) : store.listJobs();
  sendJson(res, 200, { jobs: jobs.map(store.toPublic) });
}

function serveFile(pathname: string, res: ServerResponse): void {
  // Path-traversal guard: the resolved file must stay inside filesDir.
  const rel = decodeURIComponent(pathname.replace(/^\/files\//, ""));
  const abs = path.resolve(filesDir, rel);
  if (abs !== filesDir && !abs.startsWith(filesDir + path.sep)) {
    return sendText(res, 403, "forbidden");
  }
  fs.readFile(abs, (err, buf) => {
    if (err) return sendText(res, 404, "not found");
    const ct = CONTENT_TYPES[path.extname(abs).toLowerCase()] ?? "application/octet-stream";
    res.writeHead(200, { "Content-Type": ct, "Cache-Control": "no-cache" });
    res.end(buf);
  });
}

async function jobAction(id: string, action: string, req: IncomingMessage, res: ServerResponse): Promise<void> {
  switch (action) {
    case "claim": {
      const { ok, job } = store.claimJob(id);
      return finish(res, ok, job, "claim");
    }
    case "reject": {
      const body = await readJson<{ reason?: string }>(req, 64_000);
      const { ok, job } = store.rejectJob(id, body.reason?.trim() || "declined by human");
      return finish(res, ok, job, "reject");
    }
    case "cancel": {
      const { ok, job } = store.cancelJob(id);
      return finish(res, ok, job, "cancel");
    }
    case "bump": {
      const body = await readJson<{ dir?: "top" | "bottom" }>(req, 4_000);
      const { ok, job } = store.bumpJob(id, body.dir === "bottom" ? "bottom" : "top");
      return finish(res, ok, job, "bump");
    }
    case "complete": {
      const body = await readJson<{ note?: string; images?: string[] }>(req, config.maxUploadBytes);
      const dataUrls = body.images ?? [];
      if (dataUrls.length === 0) return sendJson(res, 400, { error: "no images provided" });
      const images: { base64: string; mime: string }[] = [];
      for (const [i, du] of dataUrls.entries()) {
        const parsed = parseDataUrl(du);
        if (!parsed) return sendJson(res, 400, { error: `image #${i} is not a data URL` });
        const buf = Buffer.from(parsed.base64, "base64");
        const sniffed = sniffImageMime(buf);
        if (!sniffed) return sendJson(res, 400, { error: `image #${i} is not a recognized image (png/jpeg/webp/gif)` });
        images.push({ base64: parsed.base64, mime: sniffed });
      }
      const { ok, job } = store.completeJob(id, images, body.note?.trim() || undefined);
      return finish(res, ok, job, "complete");
    }
    default:
      return sendText(res, 404, "unknown action");
  }
}

function finish(res: ServerResponse, ok: boolean, job: store.Job | null, action: string): void {
  if (!job) return sendJson(res, 404, { error: "no such job" });
  if (!ok) {
    // The CAS lost: the job moved to a terminal state (e.g. cancelled by the
    // requester) before this action landed.
    return sendJson(res, 409, {
      error: `cannot ${action}: job is now '${job.status}'`,
      job: store.toPublic(job),
    });
  }
  emitChange(job, "updated");
  sendJson(res, 200, { job: store.toPublic(job) });
}
