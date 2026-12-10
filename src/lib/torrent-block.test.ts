import { describe, expect, it } from "vitest";
import { resolveTorrentBlock } from "@/lib/node-routing-store";

describe("torrent blocking resolution", () => {
  it("allows torrents by default when nothing is set", () => {
    expect(resolveTorrentBlock(undefined, undefined)).toBe(false);
    expect(resolveTorrentBlock(undefined, {})).toBe(false);
  });

  it("a server without its own setting follows the panel-wide switch", () => {
    expect(resolveTorrentBlock(undefined, { block: true })).toBe(true);
    expect(resolveTorrentBlock(undefined, { block: false })).toBe(false);
  });

  it("a server's own setting wins over the panel-wide switch", () => {
    expect(resolveTorrentBlock({ block: false }, { block: true })).toBe(false);
    expect(resolveTorrentBlock({ block: true }, { block: false })).toBe(true);
  });
});
