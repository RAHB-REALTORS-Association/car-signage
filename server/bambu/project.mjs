import { createHash } from "node:crypto";
import { Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { crc32 } from "node:zlib";
import { openPromise } from "yauzl";

export async function validateProject(path, plate, signal) {
  const archive = await openPromise(path, { lazyEntries: true, autoClose: false });
  const member = `Metadata/plate_${plate}.gcode`;
  try {
    let selected;
    let checksums;
    if (archive.entryCount > 10_000) throw new Error("Too many archive entries");
    for await (const entry of archive.eachEntry()) {
      signal.throwIfAborted();
      if (entry.fileName === member) {
        if (selected) throw new Error("Duplicate plate");
        selected = entry;
      }
      if (entry.fileName === `${member}.md5`) checksums = entry;
    }
    if (!selected || !selected.uncompressedSize || selected.uncompressedSize > 256 * 1024 * 1024) {
      throw new Error("Missing or oversized G-code");
    }
    const md5 = createHash("md5");
    let bytes = 0;
    let crc = 0;
    let foundMotion = false;
    let trailing = "";
    // Look for a motion command without keeping the G-code in memory.
    await pipeline(await archive.openReadStreamPromise(selected), new Writable({
      write(chunk, _encoding, done) {
        bytes += chunk.length;
        crc = crc32(chunk, crc);
        if (!foundMotion) {
          const content = trailing + chunk.toString("latin1");
          const end = content.lastIndexOf("\n");
          if (end >= 0) foundMotion = /^G(?:0|1)\s+[^;\r\n]*[XY][-+]?\d/m.test(content.slice(0, end));
          trailing = content.slice(end + 1).slice(-1024);
        }
        md5.update(chunk);
        done();
      },
    }), { signal });
    const digest = md5.digest("hex");
    if ((!foundMotion && !/^G(?:0|1)\s+[^;\r\n]*[XY][-+]?\d/.test(trailing)) ||
        bytes !== selected.uncompressedSize || crc !== selected.crc32) throw new Error("Invalid G-code");
    if (checksums) {
      if (checksums.uncompressedSize > 256) throw new Error("Invalid checksum");
      let checksum = "";
      for await (const chunk of await archive.openReadStreamPromise(checksums)) checksum += chunk.toString("ascii");
      if (checksum.trim().split(/\s+/)[0].toLowerCase() !== digest) throw new Error("Checksum mismatch");
    }
    return { member, md5: digest };
  } finally {
    archive.close();
  }
}
