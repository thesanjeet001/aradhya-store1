// Local Node server. It uses the same worker code that runs on the host.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import worker from "./worker/index.js";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(ROOT, "public");

function loadEnv(file) {
  try {
    for (const line of readFileSync(file, "utf8").split("\n")) {
      const t = line.trim();
      if (!t || t.startsWith("#") || !t.includes("=")) continue;
      const i = t.indexOf("=");
      // The .env file wins over an inherited variable (for example a global PORT).
      process.env[t.slice(0, i).trim()] = t.slice(i + 1).trim().replace(/^["']|["']$/g, "");
    }
  } catch {
    // .env is optional when the variables come from the environment
  }
}

loadEnv(path.join(ROOT, ".env"));

const PORT = Number(process.env.PORT || 3100);

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
};

// Local stand-in for the host's static asset binding.
async function serveAsset(request) {
  const url = new URL(request.url);
  const relative = decodeURIComponent(url.pathname) === "/" ? "/index.html" : decodeURIComponent(url.pathname);
  const filePath = path.resolve(PUBLIC_DIR, "." + relative);

  if (!filePath.startsWith(PUBLIC_DIR + path.sep)) {
    return new Response("Forbidden", { status: 403 });
  }

  try {
    const file = await readFile(filePath);
    return new Response(file, {
      status: 200,
      headers: {
        "content-type": MIME[path.extname(filePath).toLowerCase()] || "application/octet-stream",
        "cache-control": "no-cache",
      },
    });
  } catch {
    return new Response("<h1>404 - Page not found</h1><p><a href=\"/\">Go to the shop</a></p>", {
      status: 404,
      headers: { "content-type": "text/html; charset=utf-8" },
    });
  }
}

const env = { ...process.env, ASSETS: { fetch: serveAsset } };

const server = createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = chunks.length ? Buffer.concat(chunks) : undefined;

  const request = new Request(`http://127.0.0.1:${PORT}${req.url}`, {
    method: req.method,
    headers: req.headers,
    body: req.method === "GET" || req.method === "HEAD" ? undefined : body,
  });

  const response = await worker.fetch(request, env);
  const buffer = Buffer.from(await response.arrayBuffer());
  res.writeHead(response.status, Object.fromEntries(response.headers));
  res.end(buffer);
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`Aradhya store is running at http://127.0.0.1:${PORT}`);
});
