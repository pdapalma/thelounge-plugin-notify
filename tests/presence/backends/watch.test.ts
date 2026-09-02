import { describe, expect, it, vi } from "vitest";
import { createWatchBackend } from "../../../src/presence/backends/watch.js";
import { FakeIrc } from "../../fakes/irc.js";

describe("watch backend", () => {
  it("reports its name and the advertised limit", () => {
    const backend = createWatchBackend(new FakeIrc({ WATCH: "30" }));
    expect(backend.name).toBe("watch");
    expect(backend.limit).toBe(30);
  });

  it("subscribes each nick with a + prefix", () => {
    const irc = new FakeIrc({ WATCH: "30" });
    createWatchBackend(irc).add(["alice", "bob"]);
    expect(irc.sent).toEqual(["WATCH +alice +bob"]);
  });

  it("unsubscribes with a - prefix", () => {
    const irc = new FakeIrc({ WATCH: "30" });
    createWatchBackend(irc).remove(["alice"]);
    expect(irc.sent).toEqual(["WATCH -alice"]);
  });

  it("emits online for 600", () => {
    const irc = new FakeIrc({ WATCH: "30" });
    const backend = createWatchBackend(irc);
    const seen = vi.fn();
    backend.on("online", seen);
    backend.start();

    irc.fireNumeric("600", ["me", "alice", "u", "h", "1", "logged online"]);

    expect(seen).toHaveBeenCalledWith({ nick: "alice" });
  });

  it("emits offline for 601", () => {
    const irc = new FakeIrc({ WATCH: "30" });
    const backend = createWatchBackend(irc);
    const seen = vi.fn();
    backend.on("offline", seen);
    backend.start();

    irc.fireNumeric("601", ["me", "bob", "u", "h", "1", "logged offline"]);

    expect(seen).toHaveBeenCalledWith({ nick: "bob" });
  });

  it("treats 604 on subscribe as an online event, needing no priming sweep", () => {
    const irc = new FakeIrc({ WATCH: "30" });
    const backend = createWatchBackend(irc);
    const seen = vi.fn();
    backend.on("online", seen);
    backend.start();

    irc.fireNumeric("604", ["me", "carol", "u", "h", "0", "is online"]);

    expect(seen).toHaveBeenCalledWith({ nick: "carol" });
  });

  it("reports a full list to the caller instead of emitting presence", () => {
    const irc = new FakeIrc({ WATCH: "30" });
    const full = vi.fn();
    const online = vi.fn();
    const backend = createWatchBackend(irc, full);
    backend.on("online", online);
    backend.start();

    irc.fireNumeric("512", ["me", "erin", "Too many WATCH entries"]);

    expect(full).toHaveBeenCalledWith("erin");
    expect(online).not.toHaveBeenCalled();
  });

  it("ignores numerics with no presence meaning", () => {
    const irc = new FakeIrc({ WATCH: "30" });
    const backend = createWatchBackend(irc);
    const online = vi.fn();
    const offline = vi.fn();
    backend.on("online", online);
    backend.on("offline", offline);
    backend.start();

    irc.fireNumeric("607", ["me", "End of WATCH list"]);

    expect(online).not.toHaveBeenCalled();
    expect(offline).not.toHaveBeenCalled();
  });

  it("registers its listener on start and removes it on stop", () => {
    const irc = new FakeIrc({ WATCH: "30" });
    const backend = createWatchBackend(irc);

    expect(irc.listenerCount("unknown command")).toBe(0);

    backend.start();

    expect(irc.listenerCount("unknown command")).toBe(1);

    backend.stop();

    expect(irc.listenerCount("unknown command")).toBe(0);
  });

  it("goes quiet after stop", () => {
    const irc = new FakeIrc({ WATCH: "30" });
    const backend = createWatchBackend(irc);
    const seen = vi.fn();
    backend.on("online", seen);
    backend.start();
    backend.stop();

    irc.fireNumeric("600", ["me", "alice", "u", "h", "1", "logged online"]);

    expect(seen).not.toHaveBeenCalled();
  });
});
