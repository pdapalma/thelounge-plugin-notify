import { describe, expect, it, vi } from "vitest";
import { createMonitorBackend } from "../../../src/presence/backends/monitor.js";
import { FakeIrc } from "../../fakes/irc.js";

describe("monitor backend", () => {
  it("reports its name and the advertised limit", () => {
    const backend = createMonitorBackend(new FakeIrc({ MONITOR: "100" }));
    expect(backend.name).toBe("monitor");
    expect(backend.limit).toBe(100);
  });

  it("subscribes nicks in one command", () => {
    const irc = new FakeIrc({ MONITOR: "100" });
    createMonitorBackend(irc).add(["alice", "bob"]);
    expect(irc.sent).toEqual(["MONITOR + alice,bob"]);
  });

  it("unsubscribes nicks in one command", () => {
    const irc = new FakeIrc({ MONITOR: "100" });
    createMonitorBackend(irc).remove(["alice"]);
    expect(irc.sent).toEqual(["MONITOR - alice"]);
  });

  it("sends nothing when asked to add an empty list", () => {
    const irc = new FakeIrc({ MONITOR: "100" });
    createMonitorBackend(irc).add([]);
    expect(irc.sent).toEqual([]);
  });

  it("turns 'users online' into one event per nick", () => {
    const irc = new FakeIrc({ MONITOR: "100" });
    const backend = createMonitorBackend(irc);
    const seen = vi.fn();
    backend.on("online", seen);
    backend.start();

    irc.fire("users online", { nicks: ["alice", "bob"] });

    expect(seen).toHaveBeenCalledTimes(2);
    expect(seen).toHaveBeenCalledWith({ nick: "alice" });
    expect(seen).toHaveBeenCalledWith({ nick: "bob" });
  });

  it("turns 'users offline' into offline events", () => {
    const irc = new FakeIrc({ MONITOR: "100" });
    const backend = createMonitorBackend(irc);
    const seen = vi.fn();
    backend.on("offline", seen);
    backend.start();

    irc.fire("users offline", { nicks: ["carol"] });

    expect(seen).toHaveBeenCalledWith({ nick: "carol" });
  });

  it("registers its listeners on start and removes them on stop", () => {
    const irc = new FakeIrc({ MONITOR: "100" });
    const backend = createMonitorBackend(irc);

    expect(irc.listenerCount("users online")).toBe(0);
    expect(irc.listenerCount("users offline")).toBe(0);

    backend.start();

    expect(irc.listenerCount("users online")).toBe(1);
    expect(irc.listenerCount("users offline")).toBe(1);

    backend.stop();

    expect(irc.listenerCount("users online")).toBe(0);
    expect(irc.listenerCount("users offline")).toBe(0);
  });

  it("goes quiet after stop", () => {
    const irc = new FakeIrc({ MONITOR: "100" });
    const backend = createMonitorBackend(irc);
    const seen = vi.fn();
    backend.on("online", seen);
    backend.start();
    backend.stop();

    irc.fire("users online", { nicks: ["alice"] });

    expect(seen).not.toHaveBeenCalled();
  });
});
