import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createIsonBackend } from "../../../src/presence/backends/ison.js";
import { FakeIrc } from "../../fakes/irc.js";

describe("ison backend", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("reports its name and no limit", () => {
    const backend = createIsonBackend(new FakeIrc());
    expect(backend.name).toBe("ison");
    expect(backend.limit).toBeNull();
  });

  it("polls the watched nicks on the interval", () => {
    const irc = new FakeIrc();
    const backend = createIsonBackend(irc, 30000);
    backend.add(["alice", "bob"]);
    backend.start();

    vi.advanceTimersByTime(30000);

    expect(irc.sent).toEqual(["ISON alice bob"]);
  });

  it("does not poll when nothing is watched", () => {
    const irc = new FakeIrc();
    createIsonBackend(irc, 30000).start();
    vi.advanceTimersByTime(60000);
    expect(irc.sent).toEqual([]);
  });

  it("reports everyone present on the first sweep", () => {
    const irc = new FakeIrc();
    const backend = createIsonBackend(irc, 30000);
    const online = vi.fn();
    backend.on("online", online);
    backend.add(["alice", "bob"]);
    backend.start();

    vi.advanceTimersByTime(30000);
    irc.fire("users online", { nicks: ["alice"] });

    expect(online).toHaveBeenCalledWith({ nick: "alice" });
    expect(online).toHaveBeenCalledTimes(1);
  });

  it("stays quiet when the second sweep repeats the first", () => {
    const irc = new FakeIrc();
    const backend = createIsonBackend(irc, 30000);
    const online = vi.fn();
    backend.on("online", online);
    backend.add(["alice"]);
    backend.start();

    vi.advanceTimersByTime(30000);
    irc.fire("users online", { nicks: ["alice"] });
    vi.advanceTimersByTime(30000);
    irc.fire("users online", { nicks: ["alice"] });

    expect(online).toHaveBeenCalledTimes(1);
  });

  it("treats disappearance from the reply as going offline", () => {
    const irc = new FakeIrc();
    const backend = createIsonBackend(irc, 30000);
    const offline = vi.fn();
    backend.on("offline", offline);
    backend.add(["alice"]);
    backend.start();

    vi.advanceTimersByTime(30000);
    irc.fire("users online", { nicks: ["alice"] });
    vi.advanceTimersByTime(30000);
    irc.fire("users online", { nicks: [] });

    expect(offline).toHaveBeenCalledWith({ nick: "alice" });
  });

  it("ignores nicks it never asked about", () => {
    const irc = new FakeIrc();
    const backend = createIsonBackend(irc, 30000);
    const online = vi.fn();
    backend.on("online", online);
    backend.add(["alice"]);
    backend.start();

    vi.advanceTimersByTime(30000);
    irc.fire("users online", { nicks: ["alice", "stranger"] });

    expect(online).toHaveBeenCalledTimes(1);
    expect(online).toHaveBeenCalledWith({ nick: "alice" });
  });

  it("forgets state for nicks that are removed", () => {
    const irc = new FakeIrc();
    const backend = createIsonBackend(irc, 30000);
    const online = vi.fn();
    backend.on("online", online);
    backend.add(["alice"]);
    backend.start();

    vi.advanceTimersByTime(30000);
    irc.fire("users online", { nicks: ["alice"] });
    backend.remove(["alice"]);
    backend.add(["alice"]);
    vi.advanceTimersByTime(30000);
    irc.fire("users online", { nicks: ["alice"] });

    expect(online).toHaveBeenCalledTimes(2);
  });

  it("stops polling after stop", () => {
    const irc = new FakeIrc();
    const backend = createIsonBackend(irc, 30000);
    backend.add(["alice"]);
    backend.start();
    vi.advanceTimersByTime(30000);
    backend.stop();
    vi.advanceTimersByTime(120000);

    expect(irc.sent).toEqual(["ISON alice"]);
  });

  it("registers its listener on start and removes it on stop", () => {
    const irc = new FakeIrc();
    const backend = createIsonBackend(irc, 30000);

    expect(irc.listenerCount("users online")).toBe(0);

    backend.start();

    expect(irc.listenerCount("users online")).toBe(1);

    backend.stop();

    expect(irc.listenerCount("users online")).toBe(0);
  });

  it("goes quiet after stop even if a reply still arrives", () => {
    const irc = new FakeIrc();
    const backend = createIsonBackend(irc, 30000);
    const online = vi.fn();
    backend.on("online", online);
    backend.add(["alice"]);
    backend.start();
    backend.stop();

    irc.fire("users online", { nicks: ["alice"] });

    expect(online).not.toHaveBeenCalled();
  });
});
