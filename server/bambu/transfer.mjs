import { createHash } from "node:crypto";
import { Writable } from "node:stream";
import { Client } from "basic-ftp";

export async function transferProject(printer, file, remoteName, signal, update, makeClient = () => new Client(20_000)) {
  const client = makeClient();
  let phase = "connect";
  const abort = () => client.close();
  signal.throwIfAborted();
  signal.addEventListener("abort", abort, { once: true });
  try {
    await client.access({
      host: printer.ip, port: printer.ftpsPort, user: "bblp", password: printer.accessCode,
      secure: "implicit", secureOptions: printer.ftpsTls,
    });
    // Fail closed if the server refuses encrypted data transfers.
    await client.send("PBSZ 0");
    await client.send("PROT P");
    phase = "upload";
    client.trackProgress(({ bytes }) => update({ stage: "uploading", bytes, total: file.size }));
    await client.uploadFrom(file.path, remoteName);
    client.trackProgress();

    phase = "verify";
    update({ stage: "verifying" });
    const hash = createHash("sha256");
    let size = 0;
    await client.downloadTo(new Writable({
      write(chunk, _encoding, done) {
        size += chunk.length;
        if (size > file.size) return done(new Error("Readback exceeds upload size"));
        hash.update(chunk);
        done();
      },
    }), remoteName);
    if (size !== file.size || hash.digest("hex") !== file.sha256) {
      throw new Error("Readback differs from upload");
    }
  } catch {
    const messages = {
      connect: "FTPS connection failed. Check LAN reachability, USB storage, certificate trust, and access code.",
      upload: "FTPS upload failed. Check USB space and whether the passive TLS connection can resume its session.",
      verify: "FTPS readback could not verify the uploaded file. No print command was sent.",
    };
    throw new Error(messages[phase]);
  } finally {
    signal.removeEventListener("abort", abort);
    client.close();
  }
}
