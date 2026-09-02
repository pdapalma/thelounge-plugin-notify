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
    expect(irc.listenerCount("raw")).toBe(0);

    backend.start();

    expect(irc.listenerCount("users online")).toBe(1);
    expect(irc.listenerCount("users offline")).toBe(1);
    expect(irc.listenerCount("raw")).toBe(1);

    backend.stop();

    expect(irc.listenerCount("users online")).toBe(0);
    expect(irc.listenerCount("users offline")).toBe(0);
    expect(irc.listenerCount("raw")).toBe(0);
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

  // These fire "raw" with an actual 734 line rather than "irc error", and
  // deliberately do NOT also fire "irc error" alongside it: irc-framework's
  // own generic mapper for ERR_MONLISTFULL produces exactly
  // {error: "monitor_list_full", reason: <last raw param>} with no params
  // array at all (verified against commands/handlers/generics.js) — that
  // event is not usable here (the refused nicks are in an earlier param the
  // mapper never exposes), which is why this backend does not listen for it.
  // Pinning the "raw" route this way is what stops a future change from
  // silently reintroducing a dependency on that unusable event.
  it("reports the refused nick(s) parsed from a raw 734 line", () => {
    const irc = new FakeIrc({ MONITOR: "100" });
    const onFull = vi.fn();
    const backend = createMonitorBackend(irc, onFull);
    backend.start();

    irc.fire("raw", {
      line: ":irc.example.net 734 myself 100 dave,erin :Monitor list is full.",
      from_server: true,
    });

    expect(onFull).toHaveBeenCalledWith("dave");
    expect(onFull).toHaveBeenCalledWith("erin");
  });

  it("ignores an unrelated raw line", () => {
    const irc = new FakeIrc({ MONITOR: "100" });
    const onFull = vi.fn();
    const backend = createMonitorBackend(irc, onFull);
    backend.start();

    irc.fire("raw", { line: ":irc.example.net PRIVMSG #chan :hello", from_server: true });

    expect(onFull).not.toHaveBeenCalled();
  });

  it("ignores a raw line we sent ourselves", () => {
    const irc = new FakeIrc({ MONITOR: "100" });
    const onFull = vi.fn();
    const backend = createMonitorBackend(irc, onFull);
    backend.start();

    irc.fire("raw", { line: "MONITOR + dave", from_server: false });

    expect(onFull).not.toHaveBeenCalled();
  });

  it("does not report a full list after stop", () => {
    const irc = new FakeIrc({ MONITOR: "100" });
    const onFull = vi.fn();
    const backend = createMonitorBackend(irc, onFull);
    backend.start();
    backend.stop();

    irc.fire("raw", {
      line: ":irc.example.net 734 myself 100 dave :Monitor list is full.",
      from_server: true,
    });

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
