import { describe, expect, it } from "vitest";
import { casemappingOf, foldNick } from "../../src/presence/casefold.js";
import { FakeIrc } from "../fakes/irc.js";

describe("casemappingOf", () => {
  it("defaults to rfc1459 when CASEMAPPING is absent", () => {
    expect(casemappingOf(new FakeIrc())).toBe("rfc1459");
  });

  it("defaults to rfc1459 for rfc1459-strict, or any other value", () => {
    expect(casemappingOf(new FakeIrc({ CASEMAPPING: "rfc1459-strict" }))).toBe("rfc1459");
    expect(casemappingOf(new FakeIrc({ CASEMAPPING: "something-else" }))).toBe("rfc1459");
  });

  it("reads ascii only when the server says exactly 'ascii'", () => {
    expect(casemappingOf(new FakeIrc({ CASEMAPPING: "ascii" }))).toBe("ascii");
  });

  it("reads ascii regardless of the value's case", () => {
    // irc-framework uppercases only the ISUPPORT token name, not its value,
    // so a server sending CASEMAPPING=ASCII must still be read as ascii.
    expect(casemappingOf(new FakeIrc({ CASEMAPPING: "ASCII" }))).toBe("ascii");
    expect(casemappingOf(new FakeIrc({ CASEMAPPING: "Ascii" }))).toBe("ascii");
  });
});

describe("foldNick", () => {
  it("folds A-Z to lowercase under both mappings", () => {
    expect(foldNick("ALICE", "rfc1459")).toBe("alice");
    expect(foldNick("ALICE", "ascii")).toBe("alice");
  });

  it("folds the rfc1459 pairs ([]\\~ <-> {}|^) under rfc1459", () => {
    expect(foldNick("nick[x]", "rfc1459")).toBe(foldNick("nick{x}", "rfc1459"));
    expect(foldNick("a\\b", "rfc1459")).toBe(foldNick("a|b", "rfc1459"));
    expect(foldNick("a^b", "rfc1459")).toBe(foldNick("a~b", "rfc1459"));
  });

  it("does not fold the rfc1459 pairs under ascii", () => {
    expect(foldNick("nick[x]", "ascii")).not.toBe(foldNick("nick{x}", "ascii"));
  });

  it("does not touch '_', which is outside both ranges", () => {
    expect(foldNick("nick_x", "rfc1459")).toBe("nick_x");
  });

  it("leaves an already-lowercase nick untouched", () => {
    expect(foldNick("fulano", "rfc1459")).toBe("fulano");
  });
});
