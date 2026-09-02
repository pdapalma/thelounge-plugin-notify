import { createIsonBackend } from "./backends/ison.js";
import { createMonitorBackend } from "./backends/monitor.js";
import { createWatchBackend } from "./backends/watch.js";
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
  | { ok: false; reason: "limit"; limit: number };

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
 * flap window is reported once rather than once per bounce.
 */
export function createTracker(
  irc: IrcClient,
  options: TrackerOptions = {},
): PresenceTracker {
  const now = options.now ?? Date.now;
  const flapWindowMs = options.flapWindowMs ?? 60000;
  const name = selectBackendName(irc);

  const backend =
    name === "monitor"
      ? createMonitorBackend(irc)
      : name === "watch"
        ? createWatchBackend(irc, (nick) => options.onLimitReached?.(nick))
        : createIsonBackend(irc, options.pollIntervalMs ?? 30000);

  const emitter = new Emitter();
  const watched = new Set<string>();
  const state = new Map<string, boolean>();
  const lastReported = new Map<string, number>();

  const handle = (event: PresenceEventName) => ({ nick }: PresenceEvent) => {
    if (!watched.has(nick)) return;

    const isOnline = event === "online";
    if (state.get(nick) === isOnline) return;
    state.set(nick, isOnline);

    const previous = lastReported.get(nick);
    if (previous !== undefined && now() - previous < flapWindowMs) {
      // State is recorded, but the user is not told again this soon.
      return;
    }
    lastReported.set(nick, now());
    emitter.emit(event, { nick });
  };

  backend.on("online", handle("online"));
  backend.on("offline", handle("offline"));
  backend.start();

  return {
    backend: name,

    watch(nick) {
      if (watched.has(nick)) return { ok: true };
      if (backend.limit !== null && watched.size >= backend.limit) {
        return { ok: false, reason: "limit", limit: backend.limit };
      }
      watched.add(nick);
      backend.add([nick]);
      return { ok: true };
    },

    unwatch(nick) {
      if (!watched.delete(nick)) return;
      state.delete(nick);
      lastReported.delete(nick);
      backend.remove([nick]);
    },

    list() {
      return [...watched].map((nick) => ({
        nick,
        online: state.get(nick) === true,
      }));
    },

    resubscribe() {
      // Subscriptions live in the IRC session, not on the server's disk, so a
      // reconnect loses them. Remembered state is dropped as well: after a
      // gap we no longer know who is online, and keeping it would swallow the
      // first report as "no change".
      state.clear();
      lastReported.clear();
      backend.start();
      if (watched.size > 0) backend.add([...watched]);
    },

    suspend() {
      // The network went away. Matters most for polling, which would keep
      // writing ISON into a dead socket; the push backends merely stop
      // listening. The watch list is kept for resubscribe().
      backend.stop();
    },

    stop() {
      backend.stop();
    },

    on(event, listener) {
      emitter.on(event, listener);
    },
  };
}
