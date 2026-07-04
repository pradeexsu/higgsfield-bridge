import os from "node:os";
import path from "node:path";

const HOME = os.homedir();

export const config = {
  /** Loopback host — the security boundary for this single-user local tool. */
  host: "127.0.0.1",
  /** Fixed port so the MCP client config and the human's bookmark stay stable. */
  port: Number(process.env.HFBRIDGE_PORT ?? 7391),
  /** Where the SQLite db + result/reference images live. Always absolute, so
   * the /files traversal guard and the MCP result `path` are reliable even if
   * HFBRIDGE_DATA_DIR is set to a relative path. */
  dataDir: path.resolve(process.env.HFBRIDGE_DATA_DIR ?? path.join(HOME, ".higgsfield-bridge")),
  /**
   * Result images at or under this size are delivered inline (as MCP image
   * content blocks / opt-in base64). Larger results are delivered by file path
   * only, so a huge PNG can never blow up the agent's context.
   */
  inlineCapBytes: 1_000_000, // ~1 MB binary
  /** Inline reference images larger than this are rejected (pass a path/url instead). */
  refInlineCapBytes: 8_000_000, // ~8 MB binary
  /** Max upload body for a job-complete request (guards a fumbled giant drop). */
  maxUploadBytes: 60_000_000,
  /** Max /mcp request body (inline base64 refs can be large-ish). */
  maxMcpBodyBytes: 80_000_000,
  /** How long get_image_result holds an open request waiting for a change. */
  longPollMs: 25_000,
  /** The Higgsfield web UI the human generates images in. */
  higgsfieldUrl: "https://higgsfield.ai/",
  version: "0.1.0",
};

export const dbPath = path.join(config.dataDir, "bridge.db");
export const filesDir = path.join(config.dataDir, "files");

/** Absolute path on disk for a data-dir-relative path (e.g. "files/<id>/result_0.png"). */
export function dataPath(rel: string): string {
  return path.join(config.dataDir, rel);
}

/** Same-origin URL the browser fetches a stored file from. */
export function servedUrl(rel: string): string {
  return "/" + rel.split(path.sep).join("/");
}
