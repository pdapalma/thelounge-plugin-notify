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

  // NOTE (fix round 1, Important 1): this test's assertion changed from the
  // original brief. The original expected `online` to fire twice for
  // online -> offline -> (61s later) -> online, on the theory that 61s is
  // "long enough" for the second online to count as fresh. But the offline
  // in the middle was, under the pre-fix code, silently dropped — the trailing
  // recheck now correctly reports it once its window closes (since alice really
  // was offline for that whole 60s), which anchors a *new* window starting at
  // that report. The online 1s later is then correctly suppressed as a flap
  // against that fresh offline report, and is itself only reported once *its*
  // window closes — which, since she stays online, happens via a second
  // trailing recheck. Three genuine settled states (online, offline, online)
  // now correctly produce three notifications instead of two, with no state
  // ever silently lost in between. Keeping the old 2-call assertion here
  // would re-encode the very bug Important 1 fixed. See task-7-report.md fix
  // round 1 for the full trace (verified against Date.now() logging).
  it("reports the settled state once its window has passed, even through an intermediate flap", () => {
    const irc = new FakeIrc({ MONITOR: "100" });
    const tracker = createTracker(irc, { flapWindowMs: 60000 });
    const online = vi.fn();
    const offline = vi.fn();
    tracker.on("online", online);
    tracker.on("offline", offline);
    tracker.watch("alice");

    irc.fire("users online", { nicks: ["alice"] }); // t=0, announced online (online call #1)
    irc.fire("users offline", { nicks: ["alice"] }); // t=0, suppressed — she settles offline
    vi.advanceTimersByTime(60000); // window closes with her still offline: reported

    expect(offline).toHaveBeenCalledTimes(1);
    expect(online).toHaveBeenCalledTimes(1);

    irc.fire("users online", { nicks: ["alice"] }); // t=60000, right after that report: suppressed again
    vi.advanceTimersByTime(60000); // she stays online long enough for this window to close too

    expect(online).toHaveBeenCalledTimes(2);
    expect(offline).toHaveBeenCalledTimes(1);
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

  // --- Fix round 1: Critical 1 — ISON's own dedup set must not survive a reconnect ---

  it("re-learns state after a reconnect on ison, so an online nick is not shown offline forever", () => {
    const irc = new FakeIrc({});
    const tracker = createTracker(irc, { pollIntervalMs: 30000 });
    const online = vi.fn();
    tracker.on("online", online);
    tracker.watch("alice");

    vi.advanceTimersByTime(30000);
    irc.fire("users online", { nicks: ["alice"] });
    expect(online).toHaveBeenCalledTimes(1);
    expect(tracker.list()).toEqual([{ nick: "alice", online: true }]);

    tracker.suspend();
    tracker.resubscribe();

    vi.advanceTimersByTime(30000);
    irc.fire("users online", { nicks: ["alice"] });

    expect(online).toHaveBeenCalledTimes(2);
    expect(tracker.list()).toEqual([{ nick: "alice", online: true }]);
  });

  it("resubscribe() is correct on ison even without a preceding suspend()", () => {
    const irc = new FakeIrc({});
    const tracker = createTracker(irc, { pollIntervalMs: 30000 });
    const online = vi.fn();
    tracker.on("online", online);
    tracker.watch("alice");

    vi.advanceTimersByTime(30000);
    irc.fire("users online", { nicks: ["alice"] });
    expect(online).toHaveBeenCalledTimes(1);

    tracker.resubscribe();
    tracker.resubscribe();

    vi.advanceTimersByTime(30000);
    irc.fire("users online", { nicks: ["alice"] });

    expect(online).toHaveBeenCalledTimes(2);
    expect(tracker.list()).toEqual([{ nick: "alice", online: true }]);
  });

  // --- Fix round 1: Important 1 — a settled state must not be lost forever inside the flap window ---

  it("emits once when a suppressed transition has settled by the time the window expires", () => {
    const irc = new FakeIrc({ MONITOR: "100" });
    const tracker = createTracker(irc, { flapWindowMs: 60000 });
    const offline = vi.fn();
    tracker.on("offline", offline);
    tracker.watch("alice");

    irc.fire("users online", { nicks: ["alice"] }); // t=0, announced online
    irc.fire("users offline", { nicks: ["alice"] }); // t=0, suppressed; alice never comes back
    vi.advanceTimersByTime(60000);

    expect(offline).toHaveBeenCalledTimes(1);
    expect(offline).toHaveBeenCalledWith({ nick: "alice" });
  });

  it("emits nothing when a suppressed transition reverts before the window expires", () => {
    const irc = new FakeIrc({ MONITOR: "100" });
    const tracker = createTracker(irc, { flapWindowMs: 60000 });
    const online = vi.fn();
    const offline = vi.fn();
    tracker.on("online", online);
    tracker.on("offline", offline);
    tracker.watch("alice");

    irc.fire("users online", { nicks: ["alice"] }); // t=0, announced online
    irc.fire("users offline", { nicks: ["alice"] }); // t=0, suppressed
    vi.advanceTimersByTime(10000);
    irc.fire("users online", { nicks: ["alice"] }); // t=10000, still within window, suppressed
    vi.advanceTimersByTime(50000); // t=60000, trailing timer fires: back to the announced state

    expect(online).toHaveBeenCalledTimes(1);
    expect(offline).not.toHaveBeenCalled();
  });

  it("does not leave a pending flap timer after unwatch", () => {
    const irc = new FakeIrc({ MONITOR: "100" });
    const tracker = createTracker(irc, { flapWindowMs: 60000 });
    tracker.watch("alice");

    irc.fire("users online", { nicks: ["alice"] });
    irc.fire("users offline", { nicks: ["alice"] }); // suppressed, arms a trailing timer
    expect(vi.getTimerCount()).toBe(1);

    tracker.unwatch("alice");

    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not leave a pending flap timer after suspend", () => {
    const irc = new FakeIrc({ MONITOR: "100" });
    const tracker = createTracker(irc, { flapWindowMs: 60000 });
    tracker.watch("alice");

    irc.fire("users online", { nicks: ["alice"] });
    irc.fire("users offline", { nicks: ["alice"] });
    expect(vi.getTimerCount()).toBe(1);

    tracker.suspend();

    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not leave a pending flap timer after stop", () => {
    const irc = new FakeIrc({ MONITOR: "100" });
    const tracker = createTracker(irc, { flapWindowMs: 60000 });
    tracker.watch("alice");

    irc.fire("users online", { nicks: ["alice"] });
    irc.fire("users offline", { nicks: ["alice"] });
    expect(vi.getTimerCount()).toBe(1);

    tracker.stop();

    expect(vi.getTimerCount()).toBe(0);
  });

  // --- Fix round 1: Important 2 — stop() must be terminal; suspend() must stay reversible ---

  it("stop() then resubscribe() registers nothing on the client", () => {
    const irc = new FakeIrc({ MONITOR: "100" });
    const tracker = createTracker(irc, { pollIntervalMs: 30000 });
    tracker.watch("alice");
    tracker.stop();
    irc.sent.length = 0;

    tracker.resubscribe();
    vi.advanceTimersByTime(120000);

    expect(irc.listenerCount("users online")).toBe(0);
    expect(irc.listenerCount("users offline")).toBe(0);
    expect(irc.sent.length).toBe(0);
  });

  it("watch() after stop() is a harmless no-op", () => {
    const irc = new FakeIrc({ MONITOR: "100" });
    const tracker = createTracker(irc);
    tracker.stop();

    const result = tracker.watch("alice");

    expect(result).toEqual({ ok: true });
    expect(irc.sent).toEqual([]);
    expect(tracker.list()).toEqual([]);
  });
});
