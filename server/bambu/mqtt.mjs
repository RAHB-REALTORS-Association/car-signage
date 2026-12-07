import { EventEmitter } from "node:events";
import { connect } from "mqtt";

export function openPrinterMqtt(printer, signal, connectClient = connect) {
  signal.throwIfAborted();
  const reportTopic = `device/${printer.serial}/report`;
  const requestTopic = `device/${printer.serial}/request`;
  const client = connectClient({
    protocol: "mqtts", host: printer.ip, port: printer.mqttPort,
    username: "bblp", password: printer.accessCode,
    log: () => {},
    ...printer.mqttTls, protocolVersion: 4, reconnectPeriod: 0, connectTimeout: 10_000,
  });
  const reports = new EventEmitter();
  let failure;
  const fail = () => {
    if (failure) return;
    failure = new Error("MQTT connection closed or failed. Check LAN reachability, certificate trust, and access code.");
    reports.emit("failure", failure);
  };
  client.on("error", fail);
  client.on("close", fail);
  client.on("message", (topic, payload, packet) => {
    if (topic !== reportTopic || packet.retain || payload.length > 1024 * 1024) return;
    try {
      const print = JSON.parse(payload.toString())?.print;
      if (print && typeof print === "object") reports.emit("report", print);
    } catch { /* Ignore malformed reports. */ }
  });

  function wait(register, timeout, message) {
    return new Promise((resolve, reject) => {
      if (failure) return reject(failure);
      if (signal.aborted) return reject(signal.reason);
      let cleanup;
      let settled = false;
      const finish = (error, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reports.off("failure", finish);
        signal.removeEventListener("abort", abort);
        cleanup?.();
        if (error) reject(error);
        else resolve(value);
      };
      const abort = () => finish(signal.reason);
      const timer = setTimeout(() => finish(new Error(message)), timeout);
      reports.once("failure", finish);
      signal.addEventListener("abort", abort, { once: true });
      cleanup = register(finish);
      if (settled) cleanup?.();
    });
  }

  const ready = wait((finish) => {
    const subscribe = () => client.subscribe(reportTopic, { qos: 1 }, (error, grants) => {
      const granted = grants?.some(({ topic, qos }) => topic === reportTopic && qos <= 1);
      finish(error || !granted ? new Error("Printer refused the MQTT report subscription.") : undefined);
    });
    client.once("connect", subscribe);
    return () => client.off("connect", subscribe);
  }, 12_000, "Timed out connecting to the printer's MQTT service.");

  return {
    ready,
    async publish(message, qos = 1) {
      return wait((finish) => {
        client.publish(requestTopic, JSON.stringify(message), { qos }, (error) => {
          finish(error ? new Error("Unable to publish to the printer.") : undefined);
        });
      }, 10_000, "Timed out publishing to the printer.");
    },
    until(predicate, timeout, message) {
      return wait((finish) => {
        const listener = (report) => {
          try {
            const value = predicate(report);
            if (value !== undefined) finish(undefined, value);
          } catch (error) { finish(error); }
        };
        reports.on("report", listener);
        return () => reports.off("report", listener);
      }, timeout, message);
    },
    close: () => client.end(true),
  };
}
