import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadPrintConfig } from "./config.mjs";
import { createPrintApi } from "./print-api.mjs";

const root = fileURLToPath(new URL("../dist/client/", import.meta.url));
const printApi = createPrintApi(await loadPrintConfig());
const contentTypes = { js: "text/javascript", css: "text/css", svg: "image/svg+xml", html: "text/html; charset=utf-8", config: "application/json" };

const server = createServer({ requestTimeout: 180_000 }, async (req, res) => {
  try {
    const path = req.url?.split("?")[0];
    if (!path) { res.writeHead(400).end(); return; }
    if (path.startsWith("/api/print/")) { await printApi(req, res, path); return; }
    if (path === "/healthz") {
      await stat(join(root, "index.html"));
      res.writeHead(200).end("ok");
      return;
    }
    if (!["GET", "HEAD"].includes(req.method)) { res.writeHead(405).end(); return; }
    const asset = path === "/" ? "/index.html" : path;
    if (!/^\/(?:index\.html|favicon\.svg|template\/project_settings\.config|assets\/[\w.-]+\.(?:js|css))$/.test(asset)) {
      res.writeHead(404).end();
      return;
    }
    const file = join(root, asset);
    const { size } = await stat(file);
    res.writeHead(200, {
      "Content-Type": contentTypes[asset.split(".").at(-1)],
      "Content-Length": size,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": asset.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-cache",
      "Referrer-Policy": "no-referrer",
    });
    if (req.method === "HEAD") { res.end(); return; }
    createReadStream(file).on("error", () => res.destroy()).pipe(res);
  } catch {
    if (!res.headersSent) res.writeHead(500).end();
    else res.destroy();
  }
});

server.listen(Number(process.env.PORT ?? 8080), process.env.HOST ?? "127.0.0.1");
