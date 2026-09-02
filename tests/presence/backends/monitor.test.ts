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
    expect(irc.listenerCount("irc error")).toBe(0);

    backend.start();

    expect(irc.listenerCount("users online")).toBe(1);
    expect(irc.listenerCount("users offline")).toBe(1);
    expect(irc.listenerCount("irc error")).toBe(1);

    backend.stop();

    expect(irc.listenerCount("users online")).toBe(0);
    expect(irc.listenerCount("users offline")).toBe(0);
    expect(irc.listenerCount("irc error")).toBe(0);
  });

  it("strips a mask from an offline nick, in case a server sends one", () => {
    // irc-framework only strips a mask for RPL_MONONLINE (730), not
    // RPL_MONOFFLINE (731) — verified against its source. IRCv3 specifies a
    // bare nick for 731 too, so this only matters if a server doesn't
    // comply, but the failure mode (a lookup that silently never matches) is
    // bad enough to guard against unconditionally.
    const irc = new FakeIrc({ MONITOR: "100" });
    const backend = createMonitorBackend(irc);
    const seen = vi.fn();
    backend.on("offline", seen);
    backend.start();

    irc.fire("users offline", { nicks: ["carol!carol@example.com"] });

    expect(seen).toHaveBeenCalledWith({ nick: "carol" });
  });

  it("reports a monitor_list_full error through onFull", () => {
    const irc = new FakeIrc({ MONITOR: "100" });
    const onFull = vi.fn();
    const backend = createMonitorBackend(irc, onFull);
    backend.start();

    irc.fire("irc error", { error: "monitor_list_full", reason: "dave" });

    expect(onFull).toHaveBeenCalledWith("dave");
  });

  it("reports every refused nick when monitor_list_full names more than one", () => {
    const irc = new FakeIrc({ MONITOR: "100" });
    const onFull = vi.fn();
    const backend = createMonitorBackend(irc, onFull);
    backend.start();

    irc.fire("irc error", { error: "monitor_list_full", reason: "dave,erin" });

    expect(onFull).toHaveBeenCalledWith("dave");
    expect(onFull).toHaveBeenCalledWith("erin");
  });

  it("ignores an unrelated irc error", () => {
    const irc = new FakeIrc({ MONITOR: "100" });
    const onFull = vi.fn();
    const backend = createMonitorBackend(irc, onFull);
    backend.start();

    irc.fire("irc error", { error: "banned_from_network", reason: -1 });

    expect(onFull).not.toHaveBeenCalled();
  });

  it("does not report monitor_list_full after stop", () => {
    const irc = new FakeIrc({ MONITOR: "100" });
    const onFull = vi.fn();
    const backend = createMonitorBackend(irc, onFull);
    backend.start();
    backend.stop();

    irc.fire("irc error", { error: "monitor_list_full", reason: "dave" });

    expect(onFull).not.toHaveBeenCalled();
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
