import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { validateProject } from "./bambu/project.mjs";
import { submitProject } from "./bambu/printer.mjs";

const maxBytes = 128 * 1024 * 1024;
const json = (res, code, body) => {
  res.writeHead(code, { "Content-Type": "application/json", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
  res.end(JSON.stringify(body));
};
const digest = (value) => createHash("sha256").update(value).digest();

function optionsFrom(headers) {
  const plate = Number(headers["x-print-plate"]);
  if (!Number.isInteger(plate) || plate < 1 || plate > 99) throw new Error("Choose a plate from 1 to 99.");
  const raw = headers["x-ams-mapping"];
  if (typeof raw !== "string" || !/^\d{1,3}(?:\s*,\s*\d{1,3}){0,31}$/.test(raw)) {
    throw new Error("Enter a comma-separated AMS mapping in sliced filament order.");
  }
  const mapping = raw.split(",").map(Number);
  if (mapping.every((slot) => slot === 255) || mapping.some((slot) => slot > 15 && slot !== 254 && slot !== 255)) {
    throw new Error("Use AMS slots 0–15, 254 for an external spool, or 255 for an unused filament slot.");
  }
  return { plate, mapping };
}

export function createPrintApi(config, { submit = submitProject, validate = validateProject } = {}) {
  const jobs = new Map();
  let busy = false;
  return async (req, res, path) => {
    if (path === "/api/print/config" && req.method === "GET") {
      return json(res, 200, { enabled: Boolean(config) });
    }
    if (!config) return json(res, 503, { message: "LAN printing is disabled on this server." });
    const token = req.headers.authorization?.match(/^Bearer (.+)$/)?.[1];
    if (!token || !timingSafeEqual(digest(token), digest(config.token))) {
      return json(res, 401, { message: "Print submission token is incorrect." });
    }
    const match = path.match(/^\/api\/print\/jobs\/([a-f0-9-]{36})$/);
    if (req.method === "GET" && match) {
      const job = jobs.get(match[1]);
      return json(res, job ? 200 : 404, job ?? { message: "Job status has expired or this server restarted." });
    }
    if (req.method !== "POST" || path !== "/api/print/jobs") return json(res, 404, { message: "Unknown print endpoint." });
    if (req.headers.origin !== config.origin || req.headers["x-print-confirmed"] !== "yes") {
      return json(res, 403, { message: "Open the configured app URL and confirm the print preflight." });
    }
    if (busy) return json(res, 409, { message: "Another job is being submitted or monitored on this printer." });
    const expected = Number(req.headers["content-length"]);
    if (!Number.isSafeInteger(expected) || expected < 1 || expected > maxBytes || req.headers["content-type"] !== "application/octet-stream") {
      return json(res, 400, { message: "Choose a sliced .3mf up to 128 MiB." });
    }
    let options;
    try { options = optionsFrom(req.headers); }
    catch (error) { return json(res, 400, { message: error.message }); }

    busy = true;
    let dir;
    let job;
    const id = randomUUID();
    const receiveSignal = AbortSignal.timeout(180_000);
    try {
      dir = await mkdtemp(join(tmpdir(), "signage-print-"));
      const path = join(dir, "project.3mf");
      const hash = createHash("sha256");
      let size = 0;
      await pipeline(req, new Transform({
        transform(chunk, _encoding, done) {
          size += chunk.length;
          if (size > expected || size > maxBytes) return done(new Error("File too large"));
          hash.update(chunk);
          done(null, chunk);
        },
      }), createWriteStream(path, { flags: "wx", mode: 0o600 }), { signal: receiveSignal });
      if (size !== expected) throw new Error("Incomplete file");
      let project;
      try { project = await validate(path, options.plate, receiveSignal); }
      catch {
        await rm(dir, { recursive: true, force: true });
        dir = undefined;
        return json(res, 422, { message: "The selected plate must contain valid sliced G-code in a 3MF archive." });
      }
      job = { id, stage: "queued", done: false };
      jobs.set(id, job);
      json(res, 202, job);
      const controller = new AbortController();
      let sent = false;
      let running = false;
      let timer = setTimeout(() => controller.abort(), 15 * 60_000);
      try {
        await submit(config.printer, { path, size, sha256: hash.digest("hex") }, { ...options, project },
          controller.signal, (event) => {
            Object.assign(job, event);
            if (event.stage === "submitting") {
              sent = true;
              clearTimeout(timer);
              timer = setTimeout(() => controller.abort(), 3 * 60_000);
            }
            if (event.stage === "printing" && !running) {
              running = true;
              clearTimeout(timer);
              timer = setTimeout(() => controller.abort(), 12 * 60 * 60_000);
            }
          });
        if (controller.signal.aborted) {
          Object.assign(job, sent
            ? { stage: "unknown", message: "Timed out waiting for printer status. Check the printer before trying again." }
            : { stage: "failed", message: "Timed out before submitting the print." });
        }
      } catch (error) {
        Object.assign(job, { stage: "failed", message: error instanceof Error ? error.message : "Print submission failed." });
      } finally {
        clearTimeout(timer);
        job.done = true;
        setTimeout(() => jobs.delete(id), 30 * 60_000).unref();
      }
    } catch {
      if (!res.headersSent && !res.destroyed) json(res, 400, { message: "Could not receive the sliced project." });
    } finally {
      if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {});
      busy = false;
    }
  };
}
