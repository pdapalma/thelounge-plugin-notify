import { createIsonBackend } from "./backends/ison.js";
import { createMonitorBackend } from "./backends/monitor.js";
import { createWatchBackend } from "./backends/watch.js";
import { casemappingOf, foldNick } from "./casefold.js";
import { Emitter } from "./emitter.js";
import { selectBackendName } from "./select.js";
import type {
  BackendName,
  IrcClient,
  PresenceEvent,
  PresenceEventName,
} from "./types.js";

export type WatchResult =
  | { ok: true }
  | { ok: false; reason: "limit"; limit: number }
  | { ok: false; reason: "stopped" };

export interface PresenceTracker {
  readonly backend: BackendName;
  watch(nick: string): WatchResult;
  unwatch(nick: string): void;
  list(): { nick: string; online: boolean }[];
  /** Re-send every subscription. Call after the network reconnects. */
  resubscribe(): void;
  /** Stop reacting to the network without forgetting who is watched. */
  suspend(): void;
  stop(): void;
  on(event: PresenceEventName, listener: (e: PresenceEvent) => void): void;
}

export interface TrackerOptions {
  now?: () => number;
  flapWindowMs?: number;
  pollIntervalMs?: number;
  /**
   * Called when the server refuses a subscription because its list is full.
   * Not a presence event: the caller must tell the user, otherwise they wait
   * forever for an alert that can never arrive.
   */
  onLimitReached?: (nick: string) => void;
}

/**
 * Turns a backend into something safe to wire to notifications.
 *
 * The backends deliberately report whatever the server says. Everything that
 * protects the user lives here: only watched nicks are considered, a state
 * that did not change produces no event, and a nick that bounces within the
 * flap window is reported once rather than once per bounce — and, crucially,
 * a transition that settles *inside* the window still gets reported once the
 * window closes, rather than being lost because nothing further happened to
 * trigger a recheck.
 *
 * Every internal Map here is keyed by an rfc1459/ascii-folded comparison key,
 * not the nick as the caller wrote it: IRC nick comparison is case-insensitive
 * on the wire (`/notify add Fulano`, server reports `fulano`), and a server's
 * own canonical case need not match what the user typed. `watched` maps that
 * folded key back to the original spelling, which is what `list()` and every
 * emitted event report — folding is for matching only, never for display.
 */
export function createTracker(
  irc: IrcClient,
  options: TrackerOptions = {},
): PresenceTracker {
  const now = options.now ?? (() => Date.now());
  const flapWindowMs = options.flapWindowMs ?? 60000;
  const name = selectBackendName(irc);
  const casemapping = casemappingOf(irc);
  const fold = (nick: string) => foldNick(nick, casemapping);

  const emitter = new Emitter();
  // Folded key -> the spelling the caller actually watched.
  const watched = new Map<string, string>();
  // What we currently believe the state to be, from the backend's raw events.
  const state = new Map<string, boolean>();
  // The last state we actually told the user about, and when.
  const announced = new Map<string, boolean>();
  const lastReported = new Map<string, number>();
  // At most one pending trailing recheck per nick, for a transition that was
  // suppressed by the flap window and might otherwise never be revisited.
  const flapTimers = new Map<string, ReturnType<typeof setTimeout>>();
  let stopped = false;

  function clearFlapTimer(key: string): void {
    const timer = flapTimers.get(key);
    if (timer !== undefined) {
      clearTimeout(timer);
      flapTimers.delete(key);
    }
  }

  function clearAllFlapTimers(): void {
    for (const timer of flapTimers.values()) clearTimeout(timer);
    flapTimers.clear();
  }

  function announce(key: string, isOnline: boolean): void {
    announced.set(key, isOnline);
    lastReported.set(key, now());
    emitter.emit(isOnline ? "online" : "offline", { nick: watched.get(key) ?? key });
  }

  /**
   * Drops every trace of a nick from the tracker's own bookkeeping. Shared by
   * unwatch() and the "list full" callbacks below: a nick the server refused
   * was never actually subscribed, so it must not keep occupying a slot in
   * the limit check or lingering in list() either. Returns the spelling that
   * was being watched, or undefined if the nick was not tracked at all — the
   * caller decides what (if anything) to do on the wire with that spelling.
   */
  function forget(nick: string): string | undefined {
    const key = fold(nick);
    const display = watched.get(key);
    if (display === undefined) return undefined;
    watched.delete(key);
    state.delete(key);
    announced.delete(key);
    lastReported.delete(key);
    clearFlapTimer(key);
    return display;
  }

  const backend =
    name === "monitor"
      ? createMonitorBackend(irc, (nick) => {
          const display = forget(nick) ?? nick;
          options.onLimitReached?.(display);
        })
      : name === "watch"
        ? createWatchBackend(irc, (nick) => {
            // The server never actually subscribed this nick — forget it
            // locally too, or it keeps consuming a slot in watch()'s limit
            // check forever while contributing nothing.
            const display = forget(nick) ?? nick;
            options.onLimitReached?.(display);
          })
        : createIsonBackend(irc, options.pollIntervalMs ?? 30000);

  const handle = (event: PresenceEventName) => ({ nick }: PresenceEvent) => {
    const key = fold(nick);
    if (!watched.has(key)) return;

    const isOnline = event === "online";
    if (state.get(key) === isOnline) return;
    state.set(key, isOnline);

    const previous = lastReported.get(key);
    if (previous !== undefined && now() - previous < flapWindowMs) {
      // Inside the flap window: recorded, but the user is not told yet. Arm
      // a trailing recheck for when the window closes, so a transition that
      // settles here — and nothing further happens to trigger a recheck —
      // still gets reported instead of being silently lost.
      if (!flapTimers.has(key)) {
        const remaining = previous + flapWindowMs - now();
        const timer = setTimeout(() => {
          flapTimers.delete(key);
          const current = state.get(key);
          if (current !== undefined && current !== announced.get(key)) {
            announce(key, current);
          }
        }, remaining);
        flapTimers.set(key, timer);
      }
      return;
    }

    clearFlapTimer(key);
    announce(key, isOnline);
  };

  backend.on("online", handle("online"));
  backend.on("offline", handle("offline"));
  backend.start();

  return {
    backend: name,

    watch(nick) {
      // A stopped tracker adds nothing and sends nothing, so telling the
      // caller {ok: true} here would be a false success — the exact thing
      // stop() being terminal was supposed to prevent.
      if (stopped) return { ok: false, reason: "stopped" };
      const key = fold(nick);
      if (watched.has(key)) return { ok: true };
      if (backend.limit !== null && watched.size >= backend.limit) {
        return { ok: false, reason: "limit", limit: backend.limit };
      }
      watched.set(key, nick);
      backend.add([nick]);
      return { ok: true };
    },

    unwatch(nick) {
      const display = forget(nick);
      if (display === undefined) return;
      backend.remove([display]);
    },

    list() {
      return [...watched.entries()].map(([key, display]) => ({
        nick: display,
        online: state.get(key) === true,
      }));
    },

    resubscribe() {
      if (stopped) return;
      // Subscriptions live in the IRC session, not on the server's disk, so a
      // reconnect loses them. Remembered state is dropped as well: after a
      // gap we no longer know who is online, and keeping it would swallow the
      // first report as "no change". Routing through backend.stop() before
      // backend.start() — rather than relying on start()'s own running guard
      // — makes this correct whether or not suspend() ran first, and lets
      // each backend drop its own internal dedup state (e.g. ISON's "who we
      // last saw online" set); skipping the stop() would leave that backend
      // still agreeing with the stale pre-reconnect view even though the
      // tracker's own state was just cleared, and the next real event would
      // look like "no change" and get dropped.
      state.clear();
      announced.clear();
      lastReported.clear();
      clearAllFlapTimers();
      backend.stop();
      backend.start();
      if (watched.size > 0) backend.add([...watched.values()]);
    },

    suspend() {
      // The network went away. Matters most for polling, which would keep
      // writing ISON into a dead socket; the push backends merely stop
      // listening. The watch list is kept for resubscribe(). Pending flap
      // timers are cleared too — they would otherwise fire while we can't
      // vouch for the nick's state, and resubscribe() re-derives everything
      // from scratch regardless.
      clearAllFlapTimers();
      backend.stop();
    },

    stop() {
      // Terminal, unlike suspend(): once stopped, the tracker does not come
      // back. watch()/unwatch()/resubscribe() become no-ops rather than
      // resurrecting it — this matters once resubscribe() is wired to the
      // network's `registered` event (Task 10), which could otherwise fire
      // after teardown and revive a tracker nothing holds a reference to
      // anymore.
      if (stopped) return;
      stopped = true;
      clearAllFlapTimers();
      backend.stop();
      watched.clear();
      state.clear();
      announced.clear();
      lastReported.clear();
    },

    on(event, listener) {
      emitter.on(event, listener);
    },
  };
}
