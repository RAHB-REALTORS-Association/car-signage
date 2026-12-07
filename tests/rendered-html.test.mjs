import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

async function render() {
  const workerUrl = new URL("../dist/server/index.js", import.meta.url);
  workerUrl.searchParams.set("test", `${process.pid}-${Date.now()}`);
  const { default: worker } = await import(workerUrl.href);
  return worker.fetch(
    new Request("http://localhost/", { headers: { accept: "text/html" } }),
    { ASSETS: { fetch: async () => new Response("Not found", { status: 404 }) } },
    { waitUntil() {}, passThroughOnException() {} },
  );
}

test("server-renders the sign builder", async () => {
  const response = await render();
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /^text\/html\b/i);
  const html = await response.text();
  assert.match(html, /<title>CAR Signage<\/title>/i);
  for (const name of ["Ada Vale", "Maximilian Stone", "Alexandria Everbrook-Wintermere"]) {
    assert.ok(html.includes(name));
  }
  assert.match(html, /Add names/);
  assert.match(html, /Generate 3MF/);
  assert.match(html, /Local · nothing uploaded/);
  assert.doesNotMatch(html, /codex-preview|react-loading-skeleton/);
});

test("keeps the H2D project profile and generator contracts", async () => {
  const [page, layout, settings] = await Promise.all([
    readFile(new URL("../app/page.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/layout.tsx", import.meta.url), "utf8"),
    readFile(new URL("../public/template/project_settings.config", import.meta.url), "utf8"),
  ]);
  assert.match(page, /SIGN_WIDTH = 275/);
  assert.match(page, /SIGN_HEIGHT = 80/);
  assert.match(page, /Math\.ceil\(names\.length \/ 3\)/);
  assert.match(page, /"3D\/3dmodel\.model"/);
  assert.match(page, /"Metadata\/model_settings\.config"/);
  assert.match(page, /"Metadata\/project_settings\.config"/);
  assert.match(layout, /title: "CAR Signage"/);
  assert.match(settings, /"printer_model": "Bambu Lab H2D"/);
  assert.match(settings, /"filament_colour": \[\s*"#042F56",\s*"#FFFFFF"/);
});
