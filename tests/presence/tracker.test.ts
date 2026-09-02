import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTracker } from "../../src/presence/tracker.js";
import { FakeIrc } from "../fakes/irc.js";

describe("presence tracker", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("picks the backend the network supports", () => {
    expect(createTracker(new FakeIrc({ MONITOR: "100" })).backend).toBe("monitor");
    expect(createTracker(new FakeIrc({ WATCH: "30" })).backend).toBe("watch");
    expect(createTracker(new FakeIrc({})).backend).toBe("ison");
  });

  it("subscribes a watched nick on the network", () => {
    const irc = new FakeIrc({ MONITOR: "100" });
    createTracker(irc).watch("alice");
    expect(irc.sent).toEqual(["MONITOR + alice"]);
  });

  it("refuses past the network limit and says what it is", () => {
    const irc = new FakeIrc({ WATCH: "2" });
    const tracker = createTracker(irc);
    expect(tracker.watch("a")).toEqual({ ok: true });
    expect(tracker.watch("b")).toEqual({ ok: true });
    expect(tracker.watch("c")).toEqual({ ok: false, reason: "limit", limit: 2 });
  });

  it("forwards an online event once", () => {
    const irc = new FakeIrc({ MONITOR: "100" });
    const tracker = createTracker(irc);
    const seen = vi.fn();
    tracker.on("online", seen);
    tracker.watch("alice");

    irc.fire("users online", { nicks: ["alice"] });

    expect(seen).toHaveBeenCalledWith({ nick: "alice" });
  });

  it("does not repeat an event for a state that did not change", () => {
    const irc = new FakeIrc({ MONITOR: "100" });
    const tracker = createTracker(irc);
    const seen = vi.fn();
    tracker.on("online", seen);
    tracker.watch("alice");

    irc.fire("users online", { nicks: ["alice"] });
    irc.fire("users online", { nicks: ["alice"] });

    expect(seen).toHaveBeenCalledTimes(1);
  });

  it("suppresses a flapping nick inside the window", () => {
    const irc = new FakeIrc({ MONITOR: "100" });
    const tracker = createTracker(irc, { flapWindowMs: 60000 });
    const online = vi.fn();
    tracker.on("online", online);
    tracker.watch("alice");

    irc.fire("users online", { nicks: ["alice"] });
    irc.fire("users offline", { nicks: ["alice"] });
    vi.advanceTimersByTime(10000);
    irc.fire("users online", { nicks: ["alice"] });

    expect(online).toHaveBeenCalledTimes(1);
  });

  it("reports again once the window has passed", () => {
    const irc = new FakeIrc({ MONITOR: "100" });
    const tracker = createTracker(irc, { flapWindowMs: 60000 });
    const online = vi.fn();
    tracker.on("online", online);
    tracker.watch("alice");

    irc.fire("users online", { nicks: ["alice"] });
    irc.fire("users offline", { nicks: ["alice"] });
    vi.advanceTimersByTime(61000);
    irc.fire("users online", { nicks: ["alice"] });

    expect(online).toHaveBeenCalledTimes(2);
  });

  it("ignores events for nicks nobody watches", () => {
    const irc = new FakeIrc({ MONITOR: "100" });
    const tracker = createTracker(irc);
    const seen = vi.fn();
    tracker.on("online", seen);

    irc.fire("users online", { nicks: ["stranger"] });

    expect(seen).not.toHaveBeenCalled();
  });

  it("lists what is watched and what is known to be online", () => {
    const irc = new FakeIrc({ MONITOR: "100" });
    const tracker = createTracker(irc);
    tracker.watch("alice");
    tracker.watch("bob");
    irc.fire("users online", { nicks: ["alice"] });

    expect(tracker.list()).toEqual([
      { nick: "alice", online: true },
      { nick: "bob", online: false },
    ]);
  });

  it("re-subscribes everything after a reconnect", () => {
    const irc = new FakeIrc({ MONITOR: "100" });
    const tracker = createTracker(irc);
    tracker.watch("alice");
    tracker.watch("bob");
    irc.sent.length = 0;

    tracker.resubscribe();

    expect(irc.sent).toEqual(["MONITOR + alice,bob"]);
  });

  it("forgets remembered state on reconnect so the first report is not swallowed", () => {
    const irc = new FakeIrc({ MONITOR: "100" });
    const tracker = createTracker(irc);
    const online = vi.fn();
    tracker.on("online", online);
    tracker.watch("alice");
    irc.fire("users online", { nicks: ["alice"] });

    tracker.resubscribe();
    irc.fire("users online", { nicks: ["alice"] });

    expect(online).toHaveBeenCalledTimes(2);
  });

  it("reports a server-side full list, so the user is not left believing", () => {
    // WATCH refuses past its ceiling. Without this the nick is silently never
    // subscribed and the user waits forever for an alert that cannot come.
    const irc = new FakeIrc({ WATCH: "30" });
    const onLimitReached = vi.fn();
    createTracker(irc, { onLimitReached });

    irc.fireNumeric("512", ["me", "erin", "Too many WATCH entries"]);

    expect(onLimitReached).toHaveBeenCalledWith("erin");
  });

  it("stops polling a network that dropped", () => {
    const irc = new FakeIrc({});
    const tracker = createTracker(irc, { pollIntervalMs: 30000 });
    tracker.watch("alice");
    vi.advanceTimersByTime(30000);
    const before = irc.sent.length;

    tracker.suspend();
    vi.advanceTimersByTime(120000);

    expect(irc.sent.length).toBe(before);
  });

  it("resumes from suspend when resubscribe runs", () => {
    const irc = new FakeIrc({ MONITOR: "100" });
    const tracker = createTracker(irc);
    tracker.watch("alice");
    tracker.suspend();
    irc.sent.length = 0;

    tracker.resubscribe();

    expect(irc.sent).toEqual(["MONITOR + alice"]);
  });

  it("stops watching a nick on request", () => {
    const irc = new FakeIrc({ MONITOR: "100" });
    const tracker = createTracker(irc);
    const seen = vi.fn();
    tracker.on("online", seen);
    tracker.watch("alice");
    tracker.unwatch("alice");
    irc.sent.length = 0;

    irc.fire("users online", { nicks: ["alice"] });

    expect(seen).not.toHaveBeenCalled();
    expect(tracker.list()).toEqual([]);
  });

  it("stop() releases the backend's listeners on the client", () => {
    const irc = new FakeIrc({ MONITOR: "100" });
    const tracker = createTracker(irc);
    tracker.watch("alice");

    tracker.stop();

    expect(irc.listenerCount("users online")).toBe(0);
    expect(irc.listenerCount("users offline")).toBe(0);
  });
});
