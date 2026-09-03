import { describe, expect, it } from "vitest";
import type { PresenceBackend } from "../src/presence/types.js";

describe("scaffold", () => {
  it("exposes the backend contract", () => {
    const fake: PresenceBackend = {
      name: "ison",
      limit: null,
      add: () => undefined,
      remove: () => undefined,
      start: () => undefined,
      stop: () => undefined,
      on: () => undefined,
    };
    expect(fake.name).toBe("ison");
  });
});
