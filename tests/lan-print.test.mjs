import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdtemp, rm, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { strToU8, zipSync } from "fflate";
import { openPrinterMqtt } from "../server/bambu/mqtt.mjs";
import { submitProject } from "../server/bambu/printer.mjs";
import { validateProject } from "../server/bambu/project.mjs";
import { transferProject } from "../server/bambu/transfer.mjs";
import { isPrivateLan } from "../server/config.mjs";
import { createPrintApi } from "../server/print-api.mjs";

const project = { member: "Metadata/plate_2.gcode", md5: "sample-md5" };
const file = { size: 4, path: "/test/project.3mf", sha256: createHash("sha256").update("test").digest("hex") };
const printer = { ip: "192.168.12.7", serial: "H2DEXAMPLE", accessCode: "testcode", ftpsPort: 990, mqttPort: 8883 };
const signal = () => new AbortController().signal;
const options = { project, plate: 2, mapping: [5, 254] };
const slicedArchive = (text = "; start\nG1 X10 Y20\n") => zipSync({ [project.member]: strToU8(text) });

test("requires sliced G-code for the chosen plate", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "signage-fixture-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "sample.3mf");
  const gcode = "; start\nG1 X10 Y20\n";
  await writeFile(path, slicedArchive(gcode));
  assert.deepEqual(await validateProject(path, 2, signal()), {
    member: project.member, md5: createHash("md5").update(gcode).digest("hex"),
  });
  await assert.rejects(validateProject(path, 1, signal()));
  await writeFile(path, slicedArchive("; no motion\n"));
  await assert.rejects(validateProject(path, 2, signal()));
});

test("FTPS uses implicit TLS and verifies exact readback bytes", async () => {
  let progress;
  let closed = false;
  let bytes = "test";
  const makeClient = () => ({
    async access(opts) {
      assert.equal(opts.secure, "implicit");
      assert.equal(opts.port, 990);
      assert.equal(opts.user, "bblp");
    },
    async send(command) { assert.match(command, /^(PBSZ 0|PROT P)$/); },
    trackProgress(fn) { progress = fn; },
    async uploadFrom(path, name) {
      assert.equal(path, file.path);
      assert.equal(name, "job.3mf");
      progress({ bytes: file.size });
    },
    async downloadTo(writable, name) {
      assert.equal(name, "job.3mf");
      await new Promise((resolve) => writable.end(bytes, resolve));
    },
    close() { closed = true; },
  });
  const events = [];
  await transferProject(printer, file, "job.3mf", signal(), (event) => events.push(event.stage), makeClient);
  assert.deepEqual(events, ["uploading", "verifying"]);
  assert.ok(closed);
  bytes = "TEST";
  await assert.rejects(transferProject(printer, file, "job.3mf", signal(), () => {}, makeClient), /could not verify/);
});

function broker(onPrint, state = "IDLE") {
  const mock = new EventEmitter();
  const reports = `device/${printer.serial}/report`;
  const commands = `device/${printer.serial}/request`;
  const report = (print, retain = false) => mock.emit("message", reports, Buffer.from(JSON.stringify({ print })), { retain });
  mock.subscribe = (topic, _options, callback) => {
    assert.equal(topic, reports);
    callback(undefined, [{ topic, qos: 1 }]);
  };
  mock.end = () => mock.emit("close");
  mock.publish = (topic, message, { qos }, callback) => {
    assert.equal(topic, commands);
    const { print } = JSON.parse(message);
    callback();
    if (!print) return report({ command: "push_status", gcode_state: state });
    assert.equal(qos, 0);
    onPrint(print, report, mock);
  };
  return (p, abort) => openPrinterMqtt(p, abort, (settings) => {
    assert.equal(settings.protocol, "mqtts");
    assert.equal(settings.reconnectPeriod, 0);
    queueMicrotask(() => mock.emit("connect"));
    return mock;
  });
}

test("single upload and print command with status correlated to the submitted job", async () => {
  const stages = [];
  const openMqtt = broker((print, report) => {
    assert.equal(print.command, "project_file");
    assert.equal(print.param, project.member);
    assert.equal(print.url, `file:///media/usb0/${print.subtask_name}`);
    assert.deepEqual(print.ams_mapping2, [{ ams_id: 1, slot_id: 1 }, { ams_id: 254, slot_id: 0 }]);
    report({ command: "push_status", subtask_name: print.subtask_name, gcode_state: "RUNNING" }, true);
    report({ command: "push_status", subtask_name: "another-job", gcode_state: "RUNNING" });
    report({ command: "project_file", sequence_id: print.sequence_id, result: "SUCCESS" });
    report({ command: "push_status", gcode_state: "RUNNING" });
    report({ command: "push_status", subtask_name: print.subtask_name, gcode_state: "PREPARE" });
    report({ command: "push_status", gcode_state: "RUNNING", mc_percent: 35 });
    report({ command: "push_status", gcode_state: "FINISH", mc_percent: 100 });
  });
  await submitProject(printer, file, options, signal(), ({ stage }) => stages.push(stage), {
    openMqtt, transfer: async (_printer, _file, _name, _signal, update) => update({ stage: "verifying" }),
  });
  assert.deepEqual(stages, ["connecting", "uploading", "verifying", "submitting", "accepted", "preparing", "printing", "finished"]);
});

test("busy printer and transfer errors prevent submission", async () => {
  const neverPrint = () => assert.fail("print command sent unexpectedly");
  await assert.rejects(submitProject(printer, file, options, signal(), () => {}, {
    openMqtt: broker(neverPrint, "RUNNING"), transfer: neverPrint,
  }), /busy/);
  await assert.rejects(submitProject(printer, file, options, signal(), () => {}, {
    openMqtt: broker(neverPrint), transfer: async () => { throw new Error("readback failed"); },
  }), /readback/);
});

test("firmware authentication rejection is a failure, and disconnect after ack is unknown", async () => {
  const transfer = async () => {};
  await assert.rejects(submitProject(printer, file, options, signal(), () => {}, {
    transfer,
    openMqtt: broker((command, report) => report({
      command: "project_file", sequence_id: command.sequence_id, result: "FAILED", reason: "mqtt message verify failed",
    })),
  }), /authentication/);
  const stages = [];
  await submitProject(printer, file, options, signal(), ({ stage }) => stages.push(stage), {
    transfer,
    openMqtt: broker((command, report, mock) => {
      report({ command: "project_file", sequence_id: command.sequence_id, result: "SUCCESS" });
      mock.emit("close");
    }),
  });
  assert.deepEqual(stages.slice(-2), ["accepted", "unknown"]);
});

test("API authenticates, rejects unsliced input and submits the original bytes", async (t) => {
  const origin = "https://signage.example";
  const token = "example-test-token-with-32-characters";
  const body = slicedArchive();
  const api = createPrintApi({ origin, token, printer }, { submit: async (_printer, uploaded, job, _signal, update) => {
    assert.equal(job.plate, 2);
    assert.deepEqual(await readFile(uploaded.path), Buffer.from(body));
    update({ stage: "finished" });
  } });
  const server = createServer((req, res) => api(req, res, req.url));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const url = `http://127.0.0.1:${server.address().port}/api/print/jobs`;
  const headers = { authorization: `Bearer ${token}`, origin, "x-print-confirmed": "yes", "x-print-plate": "2",
    "x-ams-mapping": "0, 1", "content-type": "application/octet-stream" };
  assert.equal((await fetch(url, { method: "POST", headers: { ...headers, authorization: "" }, body })).status, 401);
  assert.equal((await fetch(url, { method: "POST", headers: { ...headers, origin: "https://other.example" }, body })).status, 403);
  assert.equal((await fetch(url, { method: "POST", headers: { ...headers, "x-print-plate": "1" }, body })).status, 422);
  const response = await fetch(url, { method: "POST", headers, body });
  assert.equal(response.status, 202);
  const { id } = await response.json();
  let status;
  for (let attempt = 0; attempt < 20 && !status?.done; attempt += 1) {
    const response = await fetch(`${url}/${id}`, { headers: { authorization: headers.authorization } });
    status = await response.json();
    if (!status.done) await delay(10);
  }
  assert.equal(status.stage, "finished");
  assert.equal(status.done, true);
});

test("printer host must be a configured private IPv4 address", () => {
  assert.equal(isPrivateLan("192.168.1.20"), true);
  for (const host of ["localhost", "127.0.0.1", "8.8.8.8", "169.254.169.254", "::1"]) {
    assert.equal(isPrivateLan(host), false);
  }
});
