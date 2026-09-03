import { describe, expect, it } from "vitest";
import { parseIrcLine } from "../../src/presence/irc-line.js";

describe("parseIrcLine", () => {
  it("splits a numeric with a server prefix and a trailing parameter", () => {
    expect(
      parseIrcLine(
        ":irc.brasirc.com.br 604 arthur rockcavera host host 1788398577 :is online",
      ),
    ).toEqual({
      command: "604",
      params: ["arthur", "rockcavera", "host", "host", "1788398577", "is online"],
    });
  });

  it("keeps spaces inside the trailing parameter", () => {
    expect(parseIrcLine(":srv 734 arthur 100 a,b :Monitor list is full.")).toEqual({
      command: "734",
      params: ["arthur", "100", "a,b", "Monitor list is full."],
    });
  });

  it("reads a line with no prefix", () => {
    expect(parseIrcLine("605 arthur someone * * 0 :is offline")).toEqual({
      command: "605",
      params: ["arthur", "someone", "*", "*", "0", "is offline"],
    });
  });

  it("skips IRCv3 message tags", () => {
    expect(parseIrcLine("@time=2026-09-02T00:00:00Z :srv 600 arthur bob :logged on")).toEqual({
      command: "600",
      params: ["arthur", "bob", "logged on"],
    });
  });

  it("reads a line whose only parameter is trailing", () => {
    expect(parseIrcLine(":srv 303 arthur :rockcavera")).toEqual({
      command: "303",
      params: ["arthur", "rockcavera"],
    });
  });

  it("returns null for a line with no command", () => {
    expect(parseIrcLine(":srv")).toBeNull();
    expect(parseIrcLine("")).toBeNull();
  });

  it("does not mistake a colon inside a parameter for the trailing marker", () => {
    // Only " :" starts the trailing parameter; a bare colon is ordinary text.
    expect(parseIrcLine(":srv 600 arthur ni:ck :logged on")).toEqual({
      command: "600",
      params: ["arthur", "ni:ck", "logged on"],
    });
  });
});
