import { describe, expect, it } from "vitest";
import { parseMonlistFull } from "../../src/presence/monlistfull-parser.js";

describe("parseMonlistFull", () => {
  it("extracts the refused nicks from a full 734 line with a trailing reason", () => {
    const line = ":irc.example.net 734 myself 100 dave,erin :Monitor list is full.";
    expect(parseMonlistFull(line)).toEqual(["dave", "erin"]);
  });

  it("extracts a single refused nick", () => {
    const line = ":irc.example.net 734 myself 100 dave :Monitor list is full.";
    expect(parseMonlistFull(line)).toEqual(["dave"]);
  });

  it("works without a server prefix", () => {
    const line = "734 myself 100 dave :Monitor list is full.";
    expect(parseMonlistFull(line)).toEqual(["dave"]);
  });

  it("works without a trailing reason", () => {
    const line = ":irc.example.net 734 myself 100 dave,erin";
    expect(parseMonlistFull(line)).toEqual(["dave", "erin"]);
  });

  it("returns null for a different numeric", () => {
    expect(parseMonlistFull(":irc.example.net 730 myself :dave")).toBeNull();
  });

  it("returns null for a malformed line missing the targets param", () => {
    expect(parseMonlistFull(":irc.example.net 734 myself")).toBeNull();
    expect(parseMonlistFull("")).toBeNull();
  });
});
