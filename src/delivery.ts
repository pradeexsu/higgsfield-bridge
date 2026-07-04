import fs from "node:fs";
import { config, dataPath, servedUrl } from "./config.js";
import { queuePosition, type Job } from "./store.js";

type TextBlock = { type: "text"; text: string };
type ImageBlock = { type: "image"; data: string; mimeType: string };
export type ContentBlock = TextBlock | ImageBlock;

export interface ToolResult {
  content: ContentBlock[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
  // The SDK's CallToolResult carries a passthrough index signature.
  [key: string]: unknown;
}

function wrap(structured: Record<string, unknown>, extra: ImageBlock[] = []): ToolResult {
  return {
    structuredContent: structured,
    content: [{ type: "text", text: JSON.stringify(structured, null, 2) }, ...extra],
  };
}

/**
 * Build the get_image_result response from a job (or null for unknown id).
 *
 * Delivery contract:
 *  - `path` is always present and valid for a local agent to Read().
 *  - Result images <= inlineCapBytes are ALSO returned as MCP image content
 *    blocks so a multimodal agent actually sees them.
 *  - Raw base64 is added to the JSON only when include_base64 is true and the
 *    image is under the cap; larger images set base64_omitted so nothing
 *    explodes the agent's context.
 */
export function buildGetResultResponse(job: Job | null, jobId: string, includeBase64: boolean): ToolResult {
  if (!job) {
    return wrap({
      job_id: jobId,
      status: "not_found",
      hint: "No job with that id exists. This is terminal — stop polling.",
    });
  }

  if (job.status === "completed") {
    const images: ImageBlock[] = [];
    const results = job.results.map((r) => {
      const abs = dataPath(r.rel);
      const out: Record<string, unknown> = {
        path: abs,
        url: servedUrl(r.rel),
        mime: r.mime,
        bytes: r.bytes,
      };
      if (r.bytes <= config.inlineCapBytes) {
        const b64 = fs.readFileSync(abs).toString("base64");
        images.push({ type: "image", data: b64, mimeType: r.mime });
        if (includeBase64) out.base64 = b64;
      } else {
        out.base64_omitted = "too_large_use_path";
      }
      return out;
    });
    return wrap(
      {
        job_id: job.id,
        status: "completed",
        results,
        requested_variations: job.num_variations,
        returned_count: results.length,
        human_note: job.human_note,
        created_at: job.created_at,
        completed_at: job.completed_at,
      },
      images,
    );
  }

  if (job.status === "rejected") {
    return wrap({
      job_id: job.id,
      status: "rejected",
      reason: job.reject_reason ?? "(no reason given)",
      hint: "The human declined this request. Terminal — stop polling. You may rephrase and re-queue (optionally pass supersedes_job_id).",
    });
  }

  if (job.status === "cancelled") {
    return wrap({
      job_id: job.id,
      status: "cancelled",
      hint: "This request was cancelled. Terminal — stop polling.",
    });
  }

  // queued | in_progress
  const structured: Record<string, unknown> = {
    job_id: job.id,
    status: job.status,
    hint: "A human is producing this out-of-band. Keep polling every 5–10s.",
  };
  if (job.status === "queued") {
    const pos = queuePosition(job.id);
    if (pos !== undefined) structured.position_in_queue = pos;
  }
  return wrap(structured);
}
