// End-to-end smoke test: drives the bridge over MCP like a real agent would,
// simulates the human completing a job via the dashboard API, and verifies the
// result comes back as an inline image content block.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const PORT = process.env.HFBRIDGE_PORT ?? "7399";
const BASE = `http://127.0.0.1:${PORT}`;
// 1x1 red PNG
const PNG_B64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

const ok = (c, m) => console.log(`${c ? "✓" : "✗ FAIL"} ${m}`);
let failures = 0;
const check = (c, m) => { ok(c, m); if (!c) failures++; };

const client = new Client({ name: "smoke", version: "1.0.0" });
const transport = new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`));
await client.connect(transport);
console.log("connected to MCP\n");

// 1. tools/list
const tools = await client.listTools();
const names = tools.tools.map((t) => t.name).sort();
check(
  JSON.stringify(names) === JSON.stringify(["cancel_image_generation", "get_image_result", "list_pending_jobs", "request_image_generation"]),
  `tools/list returns the 4 tools: ${names.join(", ")}`,
);

// 2. request_image_generation → non-blocking job_id
const req = await client.callTool({
  name: "request_image_generation",
  arguments: {
    prompt: "a serene mountain lake at dawn, cinematic",
    aspect_ratio: "16:9",
    style_hints: "Higgsfield Soul, film grain",
    num_variations: 2,
    requested_by: "smoke-test",
    reference_images: [{ url: "https://example.com/ref.png", note: "mood" }],
  },
});
const reqOut = req.structuredContent;
const jobId = reqOut.job_id;
check(!!jobId && reqOut.status === "queued", `request_image_generation returned queued job_id=${jobId}`);
check(reqOut.dashboard_url?.includes(jobId), "response includes a dashboard_url deep-link");

// 3. idempotency: same key twice → same job, reused=true
const k = "idem-123";
const a = await client.callTool({ name: "request_image_generation", arguments: { prompt: "x", idempotency_key: k } });
const b = await client.callTool({ name: "request_image_generation", arguments: { prompt: "x", idempotency_key: k } });
check(a.structuredContent.job_id === b.structuredContent.job_id && b.structuredContent.reused === true,
  "idempotency_key returns the same job (reused=true)");

// 4. not_found is immediate + terminal
const nf = await client.callTool({ name: "get_image_result", arguments: { job_id: "job_does_not_exist" } });
check(nf.structuredContent.status === "not_found", "get_image_result on bad id → not_found");

// 5. long-poll wakes on completion: start poll, then complete via dashboard API
const t0 = Date.now();
const pollPromise = client.callTool({ name: "get_image_result", arguments: { job_id: jobId } });
await new Promise((r) => setTimeout(r, 600));
const compRes = await fetch(`${BASE}/api/jobs/${jobId}/complete`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ note: "used cinematic preset", images: [`data:image/png;base64,${PNG_B64}`] }),
});
check(compRes.ok, `dashboard complete API accepted the image (HTTP ${compRes.status})`);
const poll = await pollPromise;
const elapsed = Date.now() - t0;
check(poll.structuredContent.status === "completed", `long-poll returned completed in ${elapsed}ms (woke on change, not 25s timeout)`);
check(elapsed < 5000, "long-poll returned promptly (<5s), proving it woke on the change event");
const imgBlocks = (poll.content || []).filter((c) => c.type === "image");
check(imgBlocks.length === 1 && imgBlocks[0].mimeType === "image/png", "completed result includes an inline MCP image content block");
check(poll.structuredContent.results?.[0]?.path?.startsWith("/"), "completed result includes an absolute file path");
check(poll.structuredContent.returned_count === 1 && poll.structuredContent.requested_variations === 2,
  "reconciles returned_count(1) vs requested_variations(2)");

// 6. cancel is idempotent
const c1 = await client.callTool({ name: "request_image_generation", arguments: { prompt: "to cancel" } });
const cid = c1.structuredContent.job_id;
const cx = await client.callTool({ name: "cancel_image_generation", arguments: { job_id: cid } });
const cx2 = await client.callTool({ name: "cancel_image_generation", arguments: { job_id: cid } });
check(cx.structuredContent.status === "cancelled" && cx2.structuredContent.status === "cancelled",
  "cancel_image_generation is idempotent");

// 7. list_pending_jobs shows the idempotency 'x' job + the two default 'x' still queued
const list = await client.callTool({ name: "list_pending_jobs", arguments: {} });
check(Array.isArray(list.structuredContent.jobs), `list_pending_jobs → ${list.structuredContent.count} pending`);

// 8. security: a private/loopback reference URL is rejected (SSRF guard)
const ssrf = await client.callTool({
  name: "request_image_generation",
  arguments: { prompt: "ssrf", reference_images: [{ url: "http://127.0.0.1:6379/" }] },
});
check(ssrf.isError === true, "private reference URL is rejected (SSRF guard)");

// 9. security: a local non-image file path is rejected (no secret exfiltration)
const exfil = await client.callTool({
  name: "request_image_generation",
  arguments: { prompt: "exfil", reference_images: [{ path: "/etc/hosts" }] },
});
check(exfil.isError === true, "non-image local path is rejected (exfil guard)");

// 10. a public https reference URL is accepted
const okUrl = await client.callTool({
  name: "request_image_generation",
  arguments: { prompt: "ok ref", reference_images: [{ url: "https://example.com/pic.png", note: "ok" }] },
});
check(okUrl.structuredContent?.job_id != null && !okUrl.isError, "public https reference URL is accepted");

await client.close();
console.log(`\n${failures === 0 ? "ALL PASS" : failures + " FAILURE(S)"}`);
process.exit(failures === 0 ? 0 : 1);
