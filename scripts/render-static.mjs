import { writeFile } from "node:fs/promises";
import worker from "../dist/server/index.js";

const response = await worker.fetch(
  new Request("http://localhost/", { headers: { accept: "text/html" } }),
  { ASSETS: { fetch: async () => new Response(null, { status: 404 }) } },
  { waitUntil() {}, passThroughOnException() {} },
);

if (!response.ok) throw new Error(`Could not render CAR Signage: HTTP ${response.status}`);
await writeFile(new URL("../dist/client/index.html", import.meta.url), await response.text());
