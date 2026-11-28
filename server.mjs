import readline from "node:readline";
import { callTool, formatToolContent, TOOLS } from "./lib/tools.mjs";

const SERVER_INFO = {
  name: "research-observatory",
  version: "1.0.0",
};

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function sendError(id, code, message, data) {
  send({ jsonrpc: "2.0", id: id ?? null, error: { code, message, ...(data === undefined ? {} : { data }) } });
}

async function handle(message) {
  const id = message.id;
  const method = message.method;
  const params = message.params && typeof message.params === "object" ? message.params : {};

  if (id === undefined) return;

  if (method === "initialize") {
    return send({
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: typeof params.protocolVersion === "string" ? params.protocolVersion : "2025-06-18",
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO,
      },
    });
  }

  if (method === "ping") return send({ jsonrpc: "2.0", id, result: {} });

  if (method === "tools/list") return send({ jsonrpc: "2.0", id, result: { tools: TOOLS } });

  if (method === "tools/call") {
    try {
      if (typeof params.name !== "string") throw new Error("params.name must be a string");
      const args = params.arguments && typeof params.arguments === "object" ? params.arguments : {};
      const result = await callTool(params.name, args);
      return send({
        jsonrpc: "2.0",
        id,
        result: {
          content: [{ type: "text", text: formatToolContent(result) }],
          structuredContent: result,
          isError: false,
        },
      });
    } catch (error) {
      return send({
        jsonrpc: "2.0",
        id,
        result: {
          content: [{ type: "text", text: `ERROR: ${error instanceof Error ? error.message : String(error)}` }],
          isError: true,
        },
      });
    }
  }

  return sendError(id, -32601, `Method not found: ${method}`);
}

const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });

for await (const line of input) {
  if (!line.trim()) continue;
  let message;
  try {
    message = JSON.parse(line);
  } catch (error) {
    sendError(null, -32700, "Parse error", error instanceof Error ? error.message : String(error));
    continue;
  }
  if (!message || message.jsonrpc !== "2.0") {
    sendError(message?.id ?? null, -32600, "Invalid Request");
    continue;
  }
  try {
    await handle(message);
  } catch (error) {
    sendError(message.id ?? null, -32603, "Internal error", error instanceof Error ? error.message : String(error));
  }
}
