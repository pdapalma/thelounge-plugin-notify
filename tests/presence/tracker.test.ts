import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTracker } from "../../src/presence/tracker.js";
import { FakeIrc } from "../fakes/irc.js";

describe("presence tracker", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("picks the backend the network supports", () => {
    const monitorTracker = createTracker(new FakeIrc({ MONITOR: "100" }));
    const watchTracker = createTracker(new FakeIrc({ WATCH: "30" }));
    // ISON polls on a setInterval; leaving it running would leak a timer past
    // this test, so every tracker here gets stopped before we're done.
    const isonTracker = createTracker(new FakeIrc({}));

    expect(monitorTracker.backend).toBe("monitor");
    expect(watchTracker.backend).toBe("watch");
    expect(isonTracker.backend).toBe("ison");

    monitorTracker.stop();
    watchTracker.stop();
    isonTracker.stop();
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

  it("delivers an online event when the server reports the nick in a different case", () => {
    const irc = new FakeIrc({ MONITOR: "100" });
    const tracker = createTracker(irc);
    const seen = vi.fn();
    tracker.on("online", seen);

    tracker.watch("Fulano");
    irc.fire("users online", { nicks: ["fulano"] });

    expect(seen).toHaveBeenCalledWith({ nick: "Fulano" });
    // list() reports the spelling the user typed, not the server's.
    expect(tracker.list()).toEqual([{ nick: "Fulano", online: true }]);
  });

  it("unwatches a nick added in a different case than it is removed with", () => {
    const irc = new FakeIrc({ MONITOR: "100" });
    const tracker = createTracker(irc);

    tracker.watch("Bob");
    irc.sent.length = 0;
    tracker.unwatch("bob");

    expect(irc.sent).toEqual(["MONITOR - Bob"]);
    expect(tracker.list()).toEqual([]);
  });

  it("treats an rfc1459 pair (nick[x] vs nick{x}) as the same nick by default", () => {
    const irc = new FakeIrc({ MONITOR: "100" });
    const tracker = createTracker(irc);
    const seen = vi.fn();
    tracker.on("online", seen);

    tracker.watch("nick[x]");
    irc.fire("users online", { nicks: ["nick{x}"] });

    expect(seen).toHaveBeenCalledWith({ nick: "nick[x]" });
  });

  it("does not fold an rfc1459 pair when the server advertises ascii casemapping", () => {
    const irc = new FakeIrc({ MONITOR: "100", CASEMAPPING: "ascii" });
    const tracker = createTracker(irc);
    const seen = vi.fn();
    tracker.on("online", seen);

    tracker.watch("nick[x]");
    irc.fire("users online", { nicks: ["nick{x}"] });

    expect(seen).not.toHaveBeenCalled();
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

  it("watch() after stop() is refused, not silently accepted", () => {
    // {ok: true} here would be a false success -- nothing is added and
    // nothing is sent, so the caller must be told the watch did not happen.
    const irc = new FakeIrc({ MONITOR: "100" });
    const tracker = createTracker(irc);
    tracker.stop();

    const result = tracker.watch("alice");

    expect(result).toEqual({ ok: false, reason: "stopped" });
    expect(irc.sent).toEqual([]);
    expect(tracker.list()).toEqual([]);
  });

  // --- Fix round 1 addendum: Important 3 — a server-refused nick must free its slot ---

  it("frees the slot when the server refuses a subscription, so it does not block later watches", () => {
    const irc = new FakeIrc({ WATCH: "2" });
    const onLimitReached = vi.fn();
    const tracker = createTracker(irc, { onLimitReached });

    expect(tracker.watch("a")).toEqual({ ok: true });
    expect(tracker.watch("b")).toEqual({ ok: true });
    // The server itself refuses "b" — the tracker must stop counting it
    // against the limit, or a nick nothing is watching blocks one that could
    // otherwise fit.
    irc.fireNumeric("512", ["me", "b", "Too many WATCH entries"]);

    expect(tracker.list()).toEqual([{ nick: "a", online: false }]);
    expect(onLimitReached).toHaveBeenCalledWith("b");

    // With "b" freed, a genuinely new nick fits within the limit of 2.
    expect(tracker.watch("c")).toEqual({ ok: true });
  });

  it("frees the slot when MONITOR refuses a subscription, mirroring WATCH", () => {
    // MONITOR's advertised limit is not necessarily the server's real one
    // (irc-framework's ERR_MONLISTFULL handling is parsed off the raw line —
    // see monitor.ts and monlistfull-parser.ts), so this is the same
    // "server refuses past what it advertised" case as WATCH above, just
    // reached through the raw event instead of an unknown-command numeric.
    const irc = new FakeIrc({ MONITOR: "2" });
    const onLimitReached = vi.fn();
    const tracker = createTracker(irc, { onLimitReached });

    expect(tracker.watch("a")).toEqual({ ok: true });
    expect(tracker.watch("b")).toEqual({ ok: true });
    irc.fire("raw", {
      line: ":irc.example.net 734 me 2 b :Monitor list is full.",
      from_server: true,
    });

    expect(tracker.list()).toEqual([{ nick: "a", online: false }]);
    expect(onLimitReached).toHaveBeenCalledWith("b");

    // With "b" freed, a genuinely new nick fits within the limit of 2.
    expect(tracker.watch("c")).toEqual({ ok: true });
  });

  // --- Fix round 1 addendum: minors ---

  it("uses the injected now(), not the system clock, to decide the flap window", () => {
    let clock = 0;
    const now = () => clock;
    const irc = new FakeIrc({ MONITOR: "100" });
    const tracker = createTracker(irc, { flapWindowMs: 60000, now });
    const online = vi.fn();
    const offline = vi.fn();
    tracker.on("online", online);
    tracker.on("offline", offline);
    tracker.watch("alice");

    irc.fire("users online", { nicks: ["alice"] }); // clock=0: announced
    irc.fire("users offline", { nicks: ["alice"] }); // clock=0: suppressed
    clock = 10000; // 10s later per the injected clock — still inside the window
    irc.fire("users online", { nicks: ["alice"] }); // suppressed again

    expect(online).toHaveBeenCalledTimes(1);
    expect(offline).not.toHaveBeenCalled();

    clock = 70000; // 70s later per the injected clock — outside the window
    irc.fire("users offline", { nicks: ["alice"] }); // reported: judged by now(), not the system clock

    expect(offline).toHaveBeenCalledTimes(1);

    tracker.stop();
  });

  it("watch() of an already-watched nick is a no-op that still reports ok", () => {
    const irc = new FakeIrc({ MONITOR: "100" });
    const tracker = createTracker(irc);
    tracker.watch("alice");
    irc.sent.length = 0;

    const result = tracker.watch("alice");

    expect(result).toEqual({ ok: true });
    expect(irc.sent).toEqual([]);
  });

  it("unwatch() of an unknown nick is a no-op", () => {
    const irc = new FakeIrc({ MONITOR: "100" });
    const tracker = createTracker(irc);

    tracker.unwatch("nobody");

    expect(irc.sent).toEqual([]);
    expect(tracker.list()).toEqual([]);
  });

  it("stop() is idempotent", () => {
    const irc = new FakeIrc({ MONITOR: "100" });
    const tracker = createTracker(irc);
    tracker.watch("alice");

    tracker.stop();
    tracker.stop();

    expect(irc.listenerCount("users online")).toBe(0);
    expect(irc.listenerCount("users offline")).toBe(0);
  });

  it("resubscribe() called twice in a row is safe", () => {
    const irc = new FakeIrc({ MONITOR: "100" });
    const tracker = createTracker(irc);
    tracker.watch("alice");
    irc.sent.length = 0;

    tracker.resubscribe();
    tracker.resubscribe();

    expect(irc.sent).toEqual(["MONITOR + alice", "MONITOR + alice"]);
    expect(irc.listenerCount("users online")).toBe(1);
    expect(irc.listenerCount("users offline")).toBe(1);
  });

  it("never refuses on a backend with no limit", () => {
    const irc = new FakeIrc({}); // ison: limit is null
    const tracker = createTracker(irc);

    for (let i = 0; i < 50; i++) {
      expect(tracker.watch(`nick${i}`)).toEqual({ ok: true });
    }

    tracker.stop();
  });
});
