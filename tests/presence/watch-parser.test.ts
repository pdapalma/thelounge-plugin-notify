import { describe, expect, it } from "vitest";
import { parseWatchNumeric } from "../../src/presence/watch-parser.js";

describe("parseWatchNumeric", () => {
  it("reads 600 as someone arriving", () => {
    expect(parseWatchNumeric("600", ["me", "alice", "u", "h", "1", "logged online"]))
      .toEqual({ type: "online", nick: "alice" });
  });

  it("reads 601 as someone leaving", () => {
    expect(parseWatchNumeric("601", ["me", "bob", "u", "h", "1", "logged offline"]))
      .toEqual({ type: "offline", nick: "bob" });
  });

  it("reads 604 as already online when we subscribe", () => {
    expect(parseWatchNumeric("604", ["me", "carol", "u", "h", "0", "is online"]))
      .toEqual({ type: "online", nick: "carol" });
  });

  it("reads 605 as already offline when we subscribe", () => {
    expect(parseWatchNumeric("605", ["me", "dave", "*", "*", "0", "is offline"]))
      .toEqual({ type: "offline", nick: "dave" });
  });

  it("reads 512 as the watch list being full", () => {
    expect(parseWatchNumeric("512", ["me", "erin", "Too many WATCH entries"]))
      .toEqual({ type: "full", nick: "erin" });
  });

  it("ignores numerics that carry no presence meaning", () => {
    expect(parseWatchNumeric("607", ["me", "End of WATCH list"])).toBeNull();
    expect(parseWatchNumeric("602", ["me", "alice", "u", "h", "1", "stopped watching"])).toBeNull();
    expect(parseWatchNumeric("999", ["me", "whatever"])).toBeNull();
  });

  it("returns null rather than throwing when the nick is missing", () => {
    expect(parseWatchNumeric("600", ["me"])).toBeNull();
  });
});
