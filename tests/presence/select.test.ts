import { describe, expect, it } from "vitest";
import { parseLimit, selectBackendName } from "../../src/presence/select.js";
import type { IrcClient } from "../../src/presence/types.js";

function ircWith(supports: Record<string, string | boolean>): IrcClient {
  return {
    raw: () => undefined,
    on: () => undefined,
    removeListener: () => undefined,
    network: { supports: (name: string) => supports[name] },
  };
}

describe("selectBackendName", () => {
  it("prefers MONITOR when the network offers it", () => {
    expect(selectBackendName(ircWith({ MONITOR: "100" }))).toBe("monitor");
  });

  it("falls back to WATCH when MONITOR is absent", () => {
    expect(selectBackendName(ircWith({ WATCH: "30" }))).toBe("watch");
  });

  it("prefers MONITOR when a network somehow offers both", () => {
    expect(selectBackendName(ircWith({ MONITOR: "100", WATCH: "30" }))).toBe("monitor");
  });

  it("falls back to polling when neither exists", () => {
    expect(selectBackendName(ircWith({}))).toBe("ison");
  });
});

describe("parseLimit", () => {
  it("reads the numeric ceiling servers advertise", () => {
    expect(parseLimit("100")).toBe(100);
    expect(parseLimit("30")).toBe(30);
  });

  it("treats a valueless token as unlimited", () => {
    expect(parseLimit(true)).toBeNull();
    expect(parseLimit("")).toBeNull();
  });

  it("treats absent or unparseable values as unlimited", () => {
    expect(parseLimit(undefined)).toBeNull();
    expect(parseLimit("lots")).toBeNull();
  });
});
