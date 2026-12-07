"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";

const stageText: Record<string, string> = {
  queued: "Queued",
  connecting: "Checking that the printer is idle",
  uploading: "Uploading to the printer",
  verifying: "Verifying the file by reading it back",
  submitting: "Waiting for the printer to acknowledge the command",
  accepted: "Printer acknowledged the command. Waiting for job status.",
  preparing: "Printer is preparing this job",
  printing: "Printer confirmed this job is running",
  paused: "Printer reports this job is paused",
  finished: "Printer reports this job is complete",
  failed: "Print failed",
  unknown: "Print status unknown",
};

type Status = { id?: string; stage: string; done?: boolean; bytes?: number; total?: number; progress?: number; message?: string };

export default function LanPrint() {
  const [enabled, setEnabled] = useState(false);
  const [status, setStatus] = useState<Status>();
  const [busy, setBusy] = useState(false);
  const [received, setReceived] = useState<number>();
  const [message, setMessage] = useState("");
  const active = useRef<AbortController | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/print/config", { signal: controller.signal })
      .then((response) => response.ok ? response.json() : null)
      .then((config) => setEnabled(config?.enabled === true))
      .catch(() => {});
    return () => {
      controller.abort();
      active.current?.abort();
    };
  }, []);

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (active.current) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const file = fields.get("project");
    if (!(file instanceof File) || !file.name.toLowerCase().endsWith(".3mf") || !file.size || file.size > 128 * 1024 * 1024) {
      setMessage("Choose a sliced .3mf up to 128 MiB.");
      return;
    }
    const authorization = `Bearer ${fields.get("token")}`;
    const confirmation = form.elements.namedItem("confirm");
    if (confirmation instanceof HTMLInputElement) confirmation.checked = false;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setStatus(undefined);
    setMessage("Sending file to the local print server…");
    setReceived(0);
    let submitted = false;
    try {
      let job: Status = await new Promise((resolve, reject) => {
        const request = new XMLHttpRequest();
        request.open("POST", "/api/print/jobs");
        request.timeout = 185_000;
        request.setRequestHeader("Authorization", authorization);
        request.setRequestHeader("Content-Type", "application/octet-stream");
        request.setRequestHeader("X-Print-Plate", String(fields.get("plate")));
        request.setRequestHeader("X-AMS-Mapping", String(fields.get("mapping")).trim());
        request.setRequestHeader("X-Print-Confirmed", "yes");
        request.upload.onprogress = (progress) => setReceived(Math.floor(progress.loaded / file.size * 100));
        const stop = () => request.abort();
        const uncertain = () => reject(new Error("The server response was lost. Check the printer before submitting again."));
        request.onloadend = () => controller.signal.removeEventListener("abort", stop);
        request.onerror = request.ontimeout = request.onabort = uncertain;
        request.onload = () => {
          try {
            const response = JSON.parse(request.responseText);
            if (request.status === 202 && response.id) resolve(response);
            else reject(new Error(response.message || "Could not submit the print request."));
          } catch { uncertain(); }
        };
        controller.signal.addEventListener("abort", stop, { once: true });
        request.send(file);
      });
      submitted = true;
      const id = job.id;
      setStatus(job);
      setReceived(undefined);
      setMessage("");
      while (!job.done && !controller.signal.aborted) {
        await new Promise((resolve) => setTimeout(resolve, 1500));
        const response = await fetch(`/api/print/jobs/${id}`, {
          signal: controller.signal,
          headers: { Authorization: authorization },
          cache: "no-store",
        });
        if (!response.ok) throw new Error("Could not read job status.");
        job = await response.json();
        setStatus(job);
      }
    } catch (error) {
      if (!controller.signal.aborted) setMessage(submitted
        ? "Status tracking was interrupted. Check the printer before trying again."
        : error instanceof Error ? error.message : "Could not submit the print.");
    } finally {
      setReceived(undefined);
      setBusy(false);
      active.current = null;
    }
  }

  if (!enabled) return null;
  return (
    <section className="lan-print" aria-labelledby="lan-print-title">
      <h2 id="lan-print-title">Print a sliced 3MF over LAN</h2>
      <p>Use a file already sliced for the configured H2D. Confirm the build plate, filament, and printer are ready.</p>
      <form onSubmit={send}>
        <fieldset disabled={busy}>
          <label>Print submission token<input name="token" type="password" autoComplete="off" required /></label>
          <label>Sliced project<input name="project" type="file" accept=".3mf" required /></label>
          <label>Plate number<input name="plate" type="number" min="1" max="99" defaultValue="1" required /></label>
          <label>Filament mapping<input name="mapping" placeholder="0, 1" aria-describedby="mapping-help" required /></label>
          <p id="mapping-help">Enter slots in sliced filament order. Slots 0–15 are AMS trays, 254 is an external spool, and 255 marks an unused entry.</p>
          <label className="print-confirm"><input name="confirm" type="checkbox" required /> I’ve checked the selected plate and filament mapping and am ready to start the printer.</label>
          <button className="generate-button" type="submit">{busy ? "Print request in progress" : "Upload and start print"}</button>
        </fieldset>
      </form>
      <div role="status" aria-live="polite">
        {message && <p>{message}</p>}
        {received !== undefined && <progress aria-label="Send to server" max={100} value={received} />}
        {status && <p>{stageText[status.stage] ?? status.stage}{status.progress !== undefined && ` · ${status.progress}%`}{status.message && ` · ${status.message}`}</p>}
        {status?.stage === "uploading" && status.total && <progress aria-label="Upload to printer" max={status.total} value={status.bytes ?? 0} />}
      </div>
    </section>
  );
}
