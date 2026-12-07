import { readFile } from "node:fs/promises";
import { isIPv4 } from "node:net";

export function isPrivateLan(ip) {
  if (typeof ip !== "string" || !isIPv4(ip)) return false;
  const [a, b] = ip.split(".").map(Number);
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

function port(value, fallback) {
  if (!value) return fallback;
  if (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > 65535) throw new Error("Invalid LAN service port.");
  return Number(value);
}

export async function loadPrintConfig(env = process.env) {
  if (env.BAMBU_LAN_PRINT !== "1") return undefined;
  if (env.MQTTJS_SOCKS_PROXY) throw new Error("Disable MQTT proxy configuration for direct LAN printing.");
  const { BAMBU_IP: ip, BAMBU_SERIAL: serial, BAMBU_ACCESS_CODE: accessCode, SIGNAGE_PRINT_TOKEN: token } = env;
  if (!isPrivateLan(ip) || !/^[A-Za-z0-9]{8,32}$/.test(serial ?? "") || !/^[A-Za-z0-9]{8}$/.test(accessCode ?? "")) {
    throw new Error("Configure a private IPv4 address, printer serial and eight-character LAN access code.");
  }
  if (!token || token.length < 32 || token.length > 256 || !/^[!-~]+$/.test(token)) {
    throw new Error("Configure a random print submission token of at least 32 characters.");
  }
  const origin = new URL(env.SIGNAGE_ORIGIN ?? "http://localhost:8080");
  if (origin.protocol !== "https:" && origin.origin !== "http://localhost:8080") {
    throw new Error("Configure the HTTPS site origin for LAN printing.");
  }
  const tlsOptions = async (service) => {
    const caFile = env[`BAMBU_${service}_CA_FILE`] ?? env.BAMBU_CA_FILE;
    const servername = env[`BAMBU_${service}_TLS_NAME`] ?? env.BAMBU_TLS_NAME ?? serial;
    if (!caFile || !/^[A-Za-z0-9.-]+$/.test(servername)) throw new Error("Configure the trusted printer certificate and TLS identity.");
    return { ca: await readFile(caFile), servername, rejectUnauthorized: true, minVersion: "TLSv1.2" };
  };
  return {
    token, origin: origin.origin,
    printer: {
      ip, serial, accessCode,
      ftpsPort: port(env.BAMBU_FTPS_PORT, 990),
      mqttPort: port(env.BAMBU_MQTT_PORT, 8883),
      ftpsTls: await tlsOptions("FTPS"), mqttTls: await tlsOptions("MQTT"),
    },
  };
}
