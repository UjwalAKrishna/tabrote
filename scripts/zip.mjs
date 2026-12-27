import { crc32 } from "node:zlib";

/** 1 January 1980, the earliest date the format can hold. */
const DOS_DATE = 0x0021;
const UTF8_NAMES = 0x0800;

/**
 * Builds a zip whose bytes depend only on names and contents: entries are sorted, carry a fixed
 * date and are stored without compression, because deflate output differs between zlib versions.
 *
 * @param {Map<string, Buffer>} files
 * @returns {Buffer}
 */
export function zip(files) {
  const names = [...files.keys()].sort();
  const parts = [];
  const directory = [];
  let offset = 0;
  for (const name of names) {
    const data = files.get(name);
    const encoded = Buffer.from(name, "utf8");
    const shared = Buffer.alloc(26);
    shared.writeUInt16LE(20, 0); // version needed
    shared.writeUInt16LE(UTF8_NAMES, 2);
    shared.writeUInt16LE(0, 4); // stored
    shared.writeUInt16LE(0, 6); // time
    shared.writeUInt16LE(DOS_DATE, 8);
    shared.writeUInt32LE(crc32(data), 10);
    shared.writeUInt32LE(data.length, 14);
    shared.writeUInt32LE(data.length, 18);
    shared.writeUInt16LE(encoded.length, 22);
    const local = Buffer.concat([Buffer.from("PK\x03\x04"), shared, encoded]);

    const entry = Buffer.alloc(14);
    entry.writeUInt32LE(offset, 10);
    directory.push(
      Buffer.from("PK\x01\x02"),
      Buffer.from([20, 0]), // made by
      shared,
      entry,
      encoded,
    );
    parts.push(local, data);
    offset += local.length + data.length;
  }
  const central = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.write("PK\x05\x06", "latin1");
  end.writeUInt16LE(names.length, 8);
  end.writeUInt16LE(names.length, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, central, end]);
}
