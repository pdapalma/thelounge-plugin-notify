import { describe, expect, it } from "vitest";
import { parseCommand } from "../../src/notify/command.js";

describe("parseCommand", () => {
  it("treats no arguments as list", () => {
    expect(parseCommand([])).toEqual({ action: "list" });
  });

  it("parses list", () => {
    expect(parseCommand(["list"])).toEqual({ action: "list" });
  });

  it("parses add", () => {
    expect(parseCommand(["add", "alice"])).toEqual({ action: "add", nick: "alice" });
  });

  it("parses rm", () => {
    expect(parseCommand(["rm", "alice"])).toEqual({ action: "rm", nick: "alice" });
  });

  it("ignores case in the action", () => {
    expect(parseCommand(["ADD", "alice"])).toEqual({ action: "add", nick: "alice" });
  });

  it("keeps the nick's case, because IRC nicks display as written", () => {
    expect(parseCommand(["add", "AliCe"])).toEqual({ action: "add", nick: "AliCe" });
  });

  it("asks for a nick when add has none", () => {
    expect(parseCommand(["add"])).toEqual({
      action: "help",
      reason: "add needs a nick: /notify add <nick>",
    });
  });

  it("asks for a nick when rm has none", () => {
    expect(parseCommand(["rm"])).toEqual({
      action: "help",
      reason: "rm needs a nick: /notify rm <nick>",
    });
  });

  it("rejects an unknown action by name", () => {
    expect(parseCommand(["explode"])).toEqual({
      action: "help",
      reason: "unknown action 'explode'",
    });
  });

  it("rejects a nick containing a space", () => {
    expect(parseCommand(["add", "not a nick"])).toEqual({
      action: "help",
      reason: "'not a nick' is not a valid nick",
    });
  });
});
