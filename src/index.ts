import http from "node:http";
import { randomUUID } from "node:crypto";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import { config } from "./config.js";
import * as store from "./store.js";
import { createMcpServer } from "./mcp.js";
import { handleWeb } from "./web.js";
import { readJson, sendJson } from "./util.js";

// One transport per MCP session. Job state lives in SQLite keyed by job id, not
// by session — so multiple client sessions share one queue with no split-brain.
const transports: Record<string, StreamableHTTPServerTransport> = {};

/** Reject requests whose Host header isn't loopback (cheap DNS-rebind defense). */
function hostAllowed(req: http.IncomingMessage): boolean {
  const host = req.headers.host;
  if (!host) return true; // some MCP clients omit it
  const name = host.split(":")[0];
  return name === "127.0.0.1" || name === "localhost" || name === "[::1]";
}

async function handleMcp(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  const sid = req.headers["mcp-session-id"] as string | undefined;
  const method = req.method ?? "GET";

  if (method === "GET" || method === "DELETE") {
    if (!sid || !transports[sid]) {
      res.writeHead(400).end("invalid or missing session id");
      return;
    }
    await transports[sid]!.handleRequest(req, res);
    return;
  }

  if (method !== "POST") {
    res.writeHead(405).end("method not allowed");
    return;
  }

  let body: unknown;
  try {
    body = await readJson(req, config.maxMcpBodyBytes);
  } catch (e) {
    sendJson(res, 400, { jsonrpc: "2.0", error: { code: -32700, message: String(e) }, id: null });
    return;
  }

  let transport: StreamableHTTPServerTransport;
  if (sid && transports[sid]) {
    transport = transports[sid]!;
  } else if (!sid && isInitializeRequest(body)) {
    transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      onsessioninitialized: (id) => {
        transports[id] = transport;
      },
    });
    transport.onclose = () => {
      if (transport.sessionId) delete transports[transport.sessionId];
    };
    const server = createMcpServer();
    await server.connect(transport);
  } else {
    sendJson(res, 400, {
      jsonrpc: "2.0",
      error: { code: -32000, message: "No valid session id, and not an initialize request" },
      id: null,
    });
    return;
  }

  await transport.handleRequest(req, res, body);
}

const server = http.createServer((req, res) => {
  if (!hostAllowed(req)) {
    res.writeHead(403).end("forbidden host");
    return;
  }
  const p = (req.url ?? "/").split("?")[0];
  if (p === "/mcp" || p?.startsWith("/mcp/")) {
    handleMcp(req, res).catch((e) => {
      if (!res.headersSent) res.writeHead(500);
      res.end(String(e instanceof Error ? e.message : e));
    });
    return;
  }
  handleWeb(req, res).catch((e) => {
    if (!res.headersSent) res.writeHead(500);
    res.end(String(e instanceof Error ? e.message : e));
  });
});

server.on("error", (err: NodeJS.ErrnoException) => {
  if (err.code === "EADDRINUSE") {
    // Is it OUR daemon already running, or a foreign process squatting the port?
    http.get(
      { host: config.host, port: config.port, path: "/api/health", timeout: 1500 },
      (r) => {
        const chunks: Buffer[] = [];
        r.on("data", (c) => chunks.push(c));
        r.on("end", () => {
          try {
            const j = JSON.parse(Buffer.concat(chunks).toString());
            if (j?.name === "higgsfield-bridge") {
              console.log(`✓ higgsfield-bridge already running at http://${config.host}:${config.port}/`);
              process.exit(0);
            }
          } catch {
            /* fall through */
          }
          console.error(`✗ port ${config.port} is in use by another process. Set HFBRIDGE_PORT to a free port.`);
          process.exit(1);
        });
      },
    ).on("error", () => {
      console.error(`✗ port ${config.port} is in use but not responding. Set HFBRIDGE_PORT to a free port.`);
      process.exit(1);
    });
    return;
  }
  console.error("server error:", err);
  process.exit(1);
});

function main(): void {
  store.init();
  server.listen(config.port, config.host, () => {
    console.log(`\nHiggsfield bridge running`);
    console.log(`  Dashboard:   http://${config.host}:${config.port}/`);
    console.log(`  MCP (http):  http://${config.host}:${config.port}/mcp`);
    console.log(`  Data dir:    ${config.dataDir}\n`);
  });
}

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 500).unref();
  });
}

main();
