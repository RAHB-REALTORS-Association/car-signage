import { randomInt, randomUUID } from "node:crypto";
import { openPrinterMqtt } from "./mqtt.mjs";
import { transferProject } from "./transfer.mjs";

const idle = new Set(["IDLE", "FINISH", "FAILED"]);
const nextSequence = () => String(randomInt(1, 2 ** 31));

export const h2dUsb = {
  filename: (id) => `car-signage-${id}.gcode.3mf`,
  command({ sequence, remoteName, project, plate, mapping }) {
    return {
      print: {
        sequence_id: sequence, command: "project_file", param: project.member, plate,
        url: `file:///media/usb0/${remoteName}`, subtask_name: remoteName, md5: project.md5,
        project_id: "0", profile_id: "0", task_id: "0", subtask_id: "0",
        task_type: 1, bed_type: "auto", timelapse: false, bed_leveling: true,
        flow_cali: true, vibration_cali: false, layer_inspect: true,
        auto_bed_leveling: 2, nozzle_offset_cali: 2, nozzle_mapping: [],
        toolhead_offset_cali: true, extrude_cali_flag: 2,
        use_ams: mapping.some((slot) => slot !== 254 && slot !== 255),
        ams_mapping: mapping,
        ams_mapping2: mapping.map((slot) => slot >= 254
          ? { ams_id: slot, slot_id: slot === 254 ? 0 : 255 }
          : { ams_id: Math.floor(slot / 4), slot_id: slot % 4 }),
      },
    };
  },
};

const statusReport = (report) => report.command === "push_status";

export function monitorJob(mqtt, { sequence, remoteName }, update, timeout = 12 * 60 * 60 * 1000) {
  const jobNames = new Set([remoteName, remoteName.replace(/\.gcode\.3mf$/, ""), remoteName.replace(/\.3mf$/, "")]);
  let currentJob = false;
  let acknowledged = false;
  let progress;
  let lastUpdate = "";
  return mqtt.until((report) => {
    if (report.command === "project_file" && String(report.sequence_id) === sequence) {
      if (typeof report.result !== "string") return;
      if (report.result.toUpperCase() !== "SUCCESS") {
        const requiresSigning = typeof report.reason === "string" && /sign|verif|authoriz/i.test(report.reason);
        throw new PrinterRejection(requiresSigning
          ? "Firmware rejected the command's authentication. Check the supported LAN Only Developer Mode settings."
          : "The printer rejected the print command. Check its display for details.");
      }
      if (!acknowledged && !currentJob) update({ stage: "accepted" });
      acknowledged = true;
      return;
    }
    if (!statusReport(report)) return;
    if (report.gcode_state === "IDLE") {
      currentJob = false;
      progress = undefined;
      return;
    }
    const names = [report.subtask_name, report.gcode_file].filter((value) => typeof value === "string" && value);
    if (names.length) {
      currentJob = names.some((name) => jobNames.has(name.split("/").at(-1)));
      if (!currentJob) progress = undefined;
    }
    if (!currentJob) return;
    if (Number.isFinite(report.mc_percent) && report.mc_percent >= 0 && report.mc_percent <= 100) progress = report.mc_percent;
    const stage = { PREPARE: "preparing", RUNNING: "printing", PAUSE: "paused", FINISH: "finished", FAILED: "failed" }[report.gcode_state];
    if (!stage) return;
    const key = `${stage}:${progress}`;
    if (key !== lastUpdate) update({ stage, progress });
    lastUpdate = key;
    if (stage === "failed" || stage === "finished") return stage;
  }, timeout, "Timed out monitoring the submitted job.");
}

class PrinterRejection extends Error {}

export async function submitProject(printer, file, options, signal, update, {
  transfer = transferProject, openMqtt = openPrinterMqtt, profile = h2dUsb,
} = {}) {
  let mqtt;
  let submitted = false;
  async function requireIdle() {
    const status = mqtt.until((report) => statusReport(report) && typeof report.gcode_state === "string" ? report : undefined,
      12_000, "No fresh printer status received. Check the configured serial number.");
    const [, report] = await Promise.all([
      mqtt.publish({ pushing: { sequence_id: nextSequence(), command: "pushall" } }), status,
    ]);
    if (!idle.has(report.gcode_state)) throw new Error("The printer is busy. Wait for it to finish before submitting a job.");
  }
  try {
    update({ stage: "connecting" });
    mqtt = openMqtt(printer, signal);
    await mqtt.ready;
    await requireIdle();

    const remoteName = profile.filename(randomUUID());
    update({ stage: "uploading", bytes: 0, total: file.size });
    await transfer(printer, file, remoteName, signal, update);
    await requireIdle();
    signal.throwIfAborted();
    const sequence = nextSequence();
    const command = profile.command({ ...options, sequence, remoteName });
    update({ stage: "submitting", remoteName });
    submitted = true;
    const tracked = monitorJob(mqtt, { sequence, remoteName }, update);
    // Start commands use QoS 0 and are sent once. Status reports are the confirmation.
    await Promise.all([mqtt.publish(command, 0), tracked]);
  } catch (error) {
    if (signal.aborted) return;
    if (submitted && !(error instanceof PrinterRejection)) {
      update({ stage: "unknown", message: "Lost confirmation after submission. Check the printer before trying again." });
      return;
    }
    throw error;
  } finally {
    mqtt?.close();
  }
}
