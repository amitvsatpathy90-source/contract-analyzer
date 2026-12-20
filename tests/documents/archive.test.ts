import { describe, expect, it } from "vitest";

import { summarizeZip } from "@/server/documents/archive";

import { createZip } from "./support/fixtures";

describe("summarizeZip", () => {
  it("counts entries and sums declared sizes", () => {
    const archive = createZip([
      { name: "a.xml", declaredSize: 10 },
      { name: "b.xml", declaredSize: 25 },
    ]);

    expect(summarizeZip(archive, 100)).toEqual({
      entryCount: 2,
      declaredUncompressedBytes: 35,
    });
  });

  it("returns null for data that is not a ZIP", () => {
    expect(summarizeZip(new Uint8Array(100), 100)).toBeNull();
    expect(summarizeZip(new Uint8Array([0x50, 0x4b, 0x03, 0x04]), 100)).toBeNull();
  });

  it("stops early when there are more entries than allowed", () => {
    const archive = createZip([{ name: "a" }, { name: "b" }, { name: "c" }]);

    expect(summarizeZip(archive, 2)).toMatchObject({ entryCount: 3 });
  });

  it("returns null when the directory points outside the file", () => {
    const archive = createZip([{ name: "a.xml" }]);
    archive.set([0xff, 0xff, 0x00, 0x00], archive.length - 6); // corrupt directory offset

    expect(summarizeZip(archive, 100)).toBeNull();
  });
});
