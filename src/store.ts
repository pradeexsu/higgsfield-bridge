import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

// Load node:sqlite via a computed specifier so the bundler (esbuild) can't
// rewrite it. `node:sqlite` has no bare `sqlite` alias, so esbuild's usual
// prefix-stripping would break the import at runtime.
const nodeRequire = createRequire(import.meta.url);
let DatabaseSync: typeof import("node:sqlite").DatabaseSync;
try {
  ({ DatabaseSync } = nodeRequire(["node", "sqlite"].join(":")) as typeof import("node:sqlite"));
} catch {
  console.error(
    `\nhiggsfield-bridge needs Node >= 22 for the built-in node:sqlite module.\n` +
      `You are running ${process.version}. Please run it with Node 22+ (24+ recommended).\n`,
  );
  process.exit(1);
}
type DatabaseSync = InstanceType<typeof DatabaseSync>;
import { config, dbPath, filesDir, servedUrl } from "./config.js";
import { isTerminal, type Status } from "./status.js";
import { sniffImageMime, isSafeRefUrl } from "./util.js";

// ── Types ───────────────────────────────────────────────────────────────────

/** A reference image the human sees while generating. `display` is what the
 * dashboard renders in an <img src> (a same-origin /files/… path, or a remote url). */
export interface RefImage {
  display: string;
  kind: "inline" | "path" | "url";
  note?: string;
}

/** A finished image the human returned. `rel` is data-dir-relative. */
export interface ResultImage {
  rel: string;
  mime: string;
  bytes: number;
}

export interface Job {
  id: string;
  status: Status;
  priority: number;
  prompt: string;
  negative_prompt: string | null;
  aspect_ratio: string | null;
  style_hints: string | null;
  num_variations: number;
  notes: string | null;
  refs: RefImage[];
  results: ResultImage[];
  human_note: string | null;
  reject_reason: string | null;
  requested_by: string | null;
  supersedes_job_id: string | null;
  idempotency_key: string | null;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
}

export interface CreateJobInput {
  prompt: string;
  negative_prompt?: string;
  aspect_ratio?: string;
  style_hints?: string;
  num_variations?: number;
  notes?: string;
  reference_images?: {
    url?: string;
    path?: string;
    data_base64?: string;
    mime?: string;
    note?: string;
  }[];
  requested_by?: string;
  supersedes_job_id?: string;
  idempotency_key?: string;
}

/** Public projection sent to the dashboard / MCP list (served URLs, no disk paths). */
export interface PublicJob {
  id: string;
  status: Status;
  priority: number;
  prompt: string;
  negative_prompt: string | null;
  aspect_ratio: string | null;
  style_hints: string | null;
  num_variations: number;
  notes: string | null;
  refs: RefImage[];
  results: { url: string; mime: string; bytes: number }[];
  human_note: string | null;
  reject_reason: string | null;
  requested_by: string | null;
  supersedes_job_id: string | null;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
}

// ── DB handle ─────────────────────────────────────────────────────────────────

let db: DatabaseSync;

export function init(): void {
  fs.mkdirSync(filesDir, { recursive: true });
  db = new DatabaseSync(dbPath);
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec(`
    CREATE TABLE IF NOT EXISTS jobs (
      id                TEXT PRIMARY KEY,
      status            TEXT NOT NULL DEFAULT 'queued',
      priority          REAL NOT NULL,
      prompt            TEXT NOT NULL,
      negative_prompt   TEXT,
      aspect_ratio      TEXT,
      style_hints       TEXT,
      num_variations    INTEGER NOT NULL DEFAULT 1,
      notes             TEXT,
      refs_json         TEXT NOT NULL DEFAULT '[]',
      results_json      TEXT NOT NULL DEFAULT '[]',
      human_note        TEXT,
      reject_reason     TEXT,
      requested_by      TEXT,
      supersedes_job_id TEXT,
      idempotency_key   TEXT UNIQUE,
      created_at        TEXT NOT NULL,
      updated_at        TEXT NOT NULL,
      completed_at      TEXT
    );
  `);
  // Restart reconciliation: no human is actually working on anything after a
  // restart, so a job left `in_progress` when the daemon died is a lie. Reset it
  // to `queued` so the dashboard is truthful and the human can re-claim it.
  const reset = db.prepare("UPDATE jobs SET status='queued', updated_at=? WHERE status='in_progress'").run(nowIso());
  if (reset.changes > 0) {
    console.log(`[store] reset ${reset.changes} in_progress job(s) to queued after restart`);
  }
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function nowIso(): string {
  return new Date().toISOString();
}

function newId(): string {
  return `job_${Date.now().toString(36)}_${crypto.randomBytes(4).toString("hex")}`;
}

const MIME_EXT: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/heic": "heic",
  "image/heif": "heif",
};

function extFor(mime: string | undefined, fallbackFromPath?: string): string {
  if (mime && MIME_EXT[mime]) return MIME_EXT[mime];
  if (fallbackFromPath) {
    const e = path.extname(fallbackFromPath).replace(".", "").toLowerCase();
    if (e) return e;
  }
  return "bin";
}

function rowToJob(r: Record<string, unknown>): Job {
  return {
    id: r.id as string,
    status: r.status as Status,
    priority: r.priority as number,
    prompt: r.prompt as string,
    negative_prompt: (r.negative_prompt as string) ?? null,
    aspect_ratio: (r.aspect_ratio as string) ?? null,
    style_hints: (r.style_hints as string) ?? null,
    num_variations: r.num_variations as number,
    notes: (r.notes as string) ?? null,
    refs: JSON.parse((r.refs_json as string) || "[]") as RefImage[],
    results: JSON.parse((r.results_json as string) || "[]") as ResultImage[],
    human_note: (r.human_note as string) ?? null,
    reject_reason: (r.reject_reason as string) ?? null,
    requested_by: (r.requested_by as string) ?? null,
    supersedes_job_id: (r.supersedes_job_id as string) ?? null,
    idempotency_key: (r.idempotency_key as string) ?? null,
    created_at: r.created_at as string,
    updated_at: r.updated_at as string,
    completed_at: (r.completed_at as string) ?? null,
  };
}

export function toPublic(job: Job): PublicJob {
  return {
    id: job.id,
    status: job.status,
    priority: job.priority,
    prompt: job.prompt,
    negative_prompt: job.negative_prompt,
    aspect_ratio: job.aspect_ratio,
    style_hints: job.style_hints,
    num_variations: job.num_variations,
    notes: job.notes,
    refs: job.refs,
    results: job.results.map((r) => ({ url: servedUrl(r.rel), mime: r.mime, bytes: r.bytes })),
    human_note: job.human_note,
    reject_reason: job.reject_reason,
    requested_by: job.requested_by,
    supersedes_job_id: job.supersedes_job_id,
    created_at: job.created_at,
    updated_at: job.updated_at,
    completed_at: job.completed_at,
  };
}

// ── Reads ─────────────────────────────────────────────────────────────────────

export function getJob(id: string): Job | null {
  const r = db.prepare("SELECT * FROM jobs WHERE id = ?").get(id) as Record<string, unknown> | undefined;
  return r ? rowToJob(r) : null;
}

export function listJobs(status?: Status): Job[] {
  const rows = status
    ? (db.prepare("SELECT * FROM jobs WHERE status = ? ORDER BY priority DESC, created_at ASC").all(status) as Record<string, unknown>[])
    : (db.prepare("SELECT * FROM jobs ORDER BY priority DESC, created_at ASC").all() as Record<string, unknown>[]);
  return rows.map(rowToJob);
}

/** 1-based position of a queued job (1 = next up). Undefined if not queued. */
export function queuePosition(id: string): number | undefined {
  const job = getJob(id);
  if (!job || job.status !== "queued") return undefined;
  const row = db
    .prepare("SELECT COUNT(*) AS n FROM jobs WHERE status='queued' AND priority >= ?")
    .get(job.priority) as { n: number };
  return row.n;
}

// ── Create ────────────────────────────────────────────────────────────────────

/** Write agent-supplied reference images to files/<id>/ so the dashboard can
 * render them same-origin. Throws a friendly error on an oversize inline ref. */
/** Sniff a buffer's image type, or throw a caller-facing error. Restricting to
 * real images means a `path`/`data_base64` reference can't be used to slurp
 * arbitrary secret files (which aren't valid images) back through /files. */
function ensureImageMime(buf: Buffer, label: string): string {
  const mime = sniffImageMime(buf);
  if (!mime) throw new Error(`reference ${label} is not a recognized image (png/jpeg/webp/gif); only image files are accepted.`);
  return mime;
}

function materializeRefs(id: string, input: CreateJobInput["reference_images"]): RefImage[] {
  const refs: RefImage[] = [];
  if (!input || input.length === 0) return refs;
  fs.mkdirSync(path.join(filesDir, id), { recursive: true });
  const cap = config.refInlineCapBytes;
  const capMb = (cap / 1e6).toFixed(0);

  const store = (i: number, buf: Buffer, mime: string, kind: RefImage["kind"], note?: string) => {
    const rel = path.join("files", id, `ref_${i}.${extFor(mime)}`);
    fs.writeFileSync(path.join(filesDir, id, `ref_${i}.${extFor(mime)}`), buf);
    refs.push({ display: servedUrl(rel), kind, note });
  };

  input.slice(0, 6).forEach((ref, i) => {
    if (ref.data_base64) {
      const buf = Buffer.from(ref.data_base64, "base64");
      if (buf.byteLength > cap) {
        throw new Error(`reference image #${i} is ${(buf.byteLength / 1e6).toFixed(1)} MB, over the ${capMb} MB cap — pass a smaller image or a public "url".`);
      }
      store(i, buf, ensureImageMime(buf, `#${i}`), "inline", ref.note);
    } else if (ref.path) {
      // A local file on THIS machine, re-served same-origin (browsers can't load
      // file://). Security: only *regular* *image* files are accepted — this rules
      // out device files (which would hang the copy) and non-image secrets.
      let st: fs.Stats;
      try {
        st = fs.statSync(ref.path);
      } catch {
        refs.push({ display: "", kind: "path", note: `unreadable local file: ${ref.path}` });
        return;
      }
      if (!st.isFile()) {
        refs.push({ display: "", kind: "path", note: `not a regular file: ${ref.path}` });
        return;
      }
      if (st.size > cap) {
        throw new Error(`reference image #${i} at ${ref.path} is ${(st.size / 1e6).toFixed(1)} MB, over the ${capMb} MB cap.`);
      }
      const buf = fs.readFileSync(ref.path);
      store(i, buf, ensureImageMime(buf, `#${i} (${path.basename(ref.path)})`), "path", ref.note ?? path.basename(ref.path));
    } else if (ref.url) {
      if (!isSafeRefUrl(ref.url)) {
        throw new Error(`reference URL #${i} is not allowed — it must be a public http(s) URL, not a localhost or private-network address.`);
      }
      refs.push({ display: ref.url, kind: "url", note: ref.note });
    }
  });
  return refs;
}

/** Create a job. If `idempotency_key` already exists, returns the existing job
 * (reused=true) instead of enqueuing a duplicate. */
export function createJob(input: CreateJobInput): { job: Job; reused: boolean } {
  if (input.idempotency_key) {
    const existing = db
      .prepare("SELECT * FROM jobs WHERE idempotency_key = ?")
      .get(input.idempotency_key) as Record<string, unknown> | undefined;
    if (existing) return { job: rowToJob(existing), reused: true };
  }

  const id = newId();
  const refs = materializeRefs(id, input.reference_images);
  const now = nowIso();
  const priority = Date.now();

  try {
    db.prepare(
      `INSERT INTO jobs
        (id, status, priority, prompt, negative_prompt, aspect_ratio, style_hints,
         num_variations, notes, refs_json, requested_by, supersedes_job_id,
         idempotency_key, created_at, updated_at)
       VALUES (?, 'queued', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      priority,
      input.prompt,
      input.negative_prompt ?? null,
      input.aspect_ratio ?? null,
      input.style_hints ?? null,
      input.num_variations ?? 1,
      input.notes ?? null,
      JSON.stringify(refs),
      input.requested_by ?? null,
      input.supersedes_job_id ?? null,
      input.idempotency_key ?? null,
      now,
      now,
    );
  } catch (e) {
    // Race on the UNIQUE idempotency key: another call inserted it first.
    if (input.idempotency_key && e instanceof Error && /UNIQUE|constraint/i.test(e.message)) {
      const existing = db
        .prepare("SELECT * FROM jobs WHERE idempotency_key = ?")
        .get(input.idempotency_key) as Record<string, unknown> | undefined;
      if (existing) return { job: rowToJob(existing), reused: true };
    }
    throw e;
  }

  return { job: getJob(id)!, reused: false };
}

// ── Transitions (compare-and-swap) ────────────────────────────────────────────

/** Atomically move a job from one of `from` states to `to`, applying `patch`
 * columns. `ok` is false if the job was not in an allowed source state (someone
 * else moved it first). */
export function transition(
  id: string,
  from: Status[],
  to: Status,
  patch: Record<string, string | number | null> = {},
): { ok: boolean; job: Job | null } {
  const sets = ["status = ?", "updated_at = ?"];
  const params: (string | number | null)[] = [to, nowIso()];
  for (const [col, val] of Object.entries(patch)) {
    sets.push(`${col} = ?`);
    params.push(val);
  }
  const placeholders = from.map(() => "?").join(", ");
  params.push(id, ...from);
  const info = db
    .prepare(`UPDATE jobs SET ${sets.join(", ")} WHERE id = ? AND status IN (${placeholders})`)
    .run(...params);
  return { ok: info.changes > 0, job: getJob(id) };
}

export function claimJob(id: string) {
  return transition(id, ["queued"], "in_progress");
}

export function rejectJob(id: string, reason: string) {
  return transition(id, ["queued", "in_progress"], "rejected", { reject_reason: reason });
}

/** Idempotent: cancelling an already-cancelled job is a no-op success. */
export function cancelJob(id: string, reason?: string) {
  const job = getJob(id);
  if (job && job.status === "cancelled") return { ok: true, job };
  return transition(id, ["queued", "in_progress"], "cancelled", { reject_reason: reason ?? null });
}

/** Write result images to disk, then atomically complete the job. If the CAS
 * fails (job was cancelled/rejected meanwhile) the just-written files are removed
 * so nothing is orphaned, and ok=false is returned. */
export function completeJob(
  id: string,
  images: { base64: string; mime: string }[],
  note?: string,
): { ok: boolean; job: Job | null } {
  const dir = path.join(filesDir, id);
  fs.mkdirSync(dir, { recursive: true });
  const results: ResultImage[] = images.map((img, i) => {
    const buf = Buffer.from(img.base64, "base64");
    const ext = extFor(img.mime);
    const rel = path.join("files", id, `result_${i}.${ext}`);
    fs.writeFileSync(path.join(filesDir, id, `result_${i}.${ext}`), buf);
    return { rel, mime: img.mime, bytes: buf.byteLength };
  });
  const res = transition(id, ["queued", "in_progress"], "completed", {
    results_json: JSON.stringify(results),
    human_note: note ?? null,
    completed_at: nowIso(),
  });
  if (!res.ok) {
    // Lost the race (job was cancelled/rejected): don't leave orphan files behind.
    for (const r of results) {
      try {
        fs.unlinkSync(path.join(config.dataDir, r.rel));
      } catch {
        /* best-effort */
      }
    }
  }
  return res;
}

/** Move a queued job to the top or bottom of the queue. */
export function bumpJob(id: string, dir: "top" | "bottom"): { ok: boolean; job: Job | null } {
  const row = db.prepare("SELECT MAX(priority) AS mx, MIN(priority) AS mn FROM jobs WHERE status='queued'").get() as {
    mx: number | null;
    mn: number | null;
  };
  const newPriority = dir === "top" ? (row.mx ?? Date.now()) + 1000 : (row.mn ?? Date.now()) - 1000;
  const info = db
    .prepare("UPDATE jobs SET priority = ?, updated_at = ? WHERE id = ? AND status = 'queued'")
    .run(newPriority, nowIso(), id);
  return { ok: info.changes > 0, job: getJob(id) };
}

export { isTerminal };
