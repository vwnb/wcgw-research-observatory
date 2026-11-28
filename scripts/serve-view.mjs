import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_DATA_FILE } from "../lib/observatory.mjs";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const viewRoot = path.join(projectRoot, "view");
const logoFile = path.join(projectRoot, "logo_naked1.png");
const fixtureDataFile = path.join(projectRoot, "fixtures", "data.js");
const host = "127.0.0.1";

async function resolveViewDataFile() {
  if (process.env.OBSERVATORY_DATA_FILE) return path.resolve(process.env.OBSERVATORY_DATA_FILE);
  try {
    await stat(DEFAULT_DATA_FILE);
    return DEFAULT_DATA_FILE;
  } catch {
    return fixtureDataFile;
  }
}

function sendText(res, status, text, contentType = "text/plain; charset=utf-8") {
  const body = Buffer.from(text);
  res.writeHead(status, {
    "Content-Type": contentType,
    "Content-Length": body.length,
    "Cache-Control": "no-store"
  });
  res.end(body);
}

async function sendFile(req, res, file, contentType) {
  try {
    const body = await readFile(file);
    res.writeHead(200, {
      "Content-Type": contentType,
      "Content-Length": body.length,
      "Cache-Control": "no-store"
    });
    if (req.method === "HEAD") res.end();
    else res.end(body);
  } catch {
    sendText(res, 404, "Not found\n");
  }
}

export function createViewServer(options = {}) {
  const dataFile = options.dataFile || DEFAULT_DATA_FILE;
  return createServer(async (req, res) => {
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.writeHead(405, { Allow: "GET, HEAD" });
      res.end();
      return;
    }
    let pathname;
    try {
      pathname = new URL(req.url || "/", "http://localhost").pathname;
    } catch {
      sendText(res, 400, "Bad request\n");
      return;
    }
    if (pathname === "/" || pathname === "/index.html") {
      await sendFile(req, res, path.join(viewRoot, "index.html"), "text/html; charset=utf-8");
      return;
    }
    if (pathname === "/data.js") {
      await sendFile(req, res, dataFile, "text/javascript; charset=utf-8");
      return;
    }
    if (pathname === "/logo_naked1.png") {
      await sendFile(req, res, logoFile, "image/png");
      return;
    }
    sendText(res, 404, "Not found\n");
  });
}

export async function startViewServer() {
  const port = Number.parseInt(process.env.OBSERVATORY_VIEW_PORT || "4173", 10);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("OBSERVATORY_VIEW_PORT must be an integer from 1 to 65535");
  }
  const dataFile = await resolveViewDataFile();
  const server = createViewServer({ dataFile });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.off("error", reject);
      resolve();
    });
  });
  console.error(`Observatory view: http://${host}:${port}/`);
  console.error(`Data file: ${dataFile}`);
  return server;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  startViewServer().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
