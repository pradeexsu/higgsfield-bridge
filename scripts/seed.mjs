// Populate the dashboard with a few sample jobs so you can see the UI.
// Usage: start the daemon, then `node scripts/seed.mjs` (respects HFBRIDGE_PORT).
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const PORT = process.env.HFBRIDGE_PORT ?? "7391";
const BASE = `http://127.0.0.1:${PORT}`;
// A tiny valid 1x1 PNG, used to stand in for a "finished" image.
const PNG_B64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

const client = new Client({ name: "seed", version: "1.0.0" });
await client.connect(new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`)));

const req = async (args) =>
  (await client.callTool({ name: "request_image_generation", arguments: args })).structuredContent.job_id;

await req({
  prompt: "A cozy reading nook by a rain-streaked window, warm lamplight, a mug of tea, golden hour",
  aspect_ratio: "3:4",
  style_hints: "photographic, shallow depth of field, warm tones",
  num_variations: 2,
  requested_by: "example agent",
  notes: "For a blog header. Calm and inviting.",
});

await req({
  prompt: "Flat vector illustration of a paper plane leaving a dotted trail across a minimal map",
  aspect_ratio: "16:9",
  style_hints: "clean flat design, two-tone, lots of negative space",
  requested_by: "example agent",
  negative_prompt: "no text, no watermark, no photorealism",
});

const done = await req({
  prompt: "Abstract soft gradient background, slow-moving pastel waves",
  aspect_ratio: "16:9",
  requested_by: "example agent",
});
await fetch(`${BASE}/api/jobs/${done}/complete`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ note: "second variation", images: [`data:image/png;base64,${PNG_B64}`] }),
});

await client.close();
console.log("seeded 3 jobs (2 queued, 1 completed)");
