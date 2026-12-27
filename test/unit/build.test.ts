import assert from "node:assert/strict";
import { test } from "node:test";
import { zip } from "../../scripts/zip.mjs";

test("archives depend on names and contents only", () => {
  const a = Buffer.from("alpha");
  const b = Buffer.from("beta");
  const one = zip(
    new Map([
      ["b.txt", b],
      ["dir/a.txt", a],
    ]),
  );
  const two = zip(
    new Map([
      ["dir/a.txt", a],
      ["b.txt", b],
    ]),
  );
  assert.deepEqual(one, two);
  assert.equal(one.readUInt32LE(0), 0x04034b50);
  assert.equal(one.readUInt32LE(one.length - 22), 0x06054b50);
  assert.equal(one.readUInt16LE(one.length - 12), 2);
  assert.ok(one.includes("alpha"));
});
