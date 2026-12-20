import { handleOf, networksOf, userNameOf, type NetworkHandle } from "./adapters/thelounge.js";
import { sendPush } from "./adapters/push.js";
import { parseCommand } from "./notify/command.js";
import { createStore, type WatchStore } from "./notify/store.js";
import { casemappingOf } from "./presence/casefold.js";
import { createTracker, type PresenceTracker } from "./presence/tracker.js";

type PluginApi = {
  Commands: { add: (name: string, cmd: unknown) => void };
  Config: { getPersistentStorageDir: () => string };
  Logger: {
    info: (...a: unknown[]) => void;
    error: (...a: unknown[]) => void;
    warn: (...a: unknown[]) => void;
  };
};

type LoungeClient = {
  sendMessage: (text: string, chan: unknown) => void;
};

/**
 * What a plugin command actually receives as its second argument.
 *
 * server/client.ts's `inputLine` dispatches external plugin commands as
 * `extPlugin.input(new PublicClient(...), {network: target.network, chan:
 * target.chan}, cmd, args)` — the network owning the current channel is
 * handed to us directly. There is nothing to search for: matching a channel
 * id against a lobby id (or worse, defaulting to the first network) would be
 * guessing at something The Lounge already knows for certain.
 */
type CommandTarget = { network: unknown; chan: unknown };

type TrackerEntry = {
  tracker: PresenceTracker;
  /** The irc object this tracker was built against, so a later command can
   * detect that it changed underneath us (see ensureNetworkTracker). */
  irc: NetworkHandle["irc"];
};

/**
 * One tracker per user per network, built the first time either is needed.
 * Module-level and never cleared: onServerStart is the only lifecycle hook
 * this plugin gets (there is no hook for a client or network appearing), so
 * this map's entries live for the process lifetime, same as the plugin
 * itself.
 */
const trackers = new Map<string, TrackerEntry>();

function key(user: string, uuid: string): string {
  return user + " " + uuid;
}

/** Delivers a plugin message into a network's own lobby, not into whatever
 * channel happened to be open when some earlier command ran. Logs a warning
 * and drops the message if the lobby cannot currently be found — there is
 * nowhere else defensible to put it, but a notification the user never sees
 * must not also be invisible to whoever operates the server. */
function notifyLobby(client: LoungeClient, handle: NetworkHandle, api: PluginApi, text: string): void {
  const chan = handle.getLobbyChan();
  if (chan === null || chan === undefined) {
    api.Logger.warn("notify: " + handle.name + " has no lobby channel; message dropped: " + text);
    return;
  }
  client.sendMessage(text, chan);
}

/**
 * Builds a tracker for one (user, network) pair and wires its notifications.
 *
 * `handle` is only used for the values current *right now* (building the
 * tracker itself). The online/offline/limit listeners close over `handle`
 * only to call `.refresh()` at delivery time, since the network's name and
 * lobby can change between when this tracker was built and when a presence
 * event actually fires.
 */
function buildTracker(
  handle: NetworkHandle,
  client: LoungeClient,
  api: PluginApi,
  seedNicks: string[],
): PresenceTracker {
  const tracker = createTracker(handle.irc, {
    onLimitReached: (nick) => {
      const fresh = handle.refresh() ?? handle;
      notifyLobby(client, fresh, api, fresh.name + " refused " + nick + ": its watch list is full.");
    },
  });

  tracker.on("online", ({ nick }) => {
    const fresh = handle.refresh() ?? handle;
    const text = nick + " is now online";
    const coloredText = "\x0303" + text + "\x0f";
    notifyLobby(client, fresh, api, coloredText);
    if (fresh.lobbyId !== null) {
      sendPush(client, { chanId: fresh.lobbyId, title: fresh.name, body: text });
    } else {
      api.Logger.warn("notify: " + fresh.name + " has no lobby channel; push skipped");
    }
  });

  tracker.on("offline", ({ nick }) => {
    const fresh = handle.refresh() ?? handle;
    const text = nick + " went offline";
    const coloredText = "\x0304" + text + "\x0f";
    notifyLobby(client, fresh, api, coloredText);
  });

  for (const nick of seedNicks) tracker.watch(nick);
  return tracker;
}

/**
 * Gets (building if necessary) the tracker for one user's one network.
 *
 * Built eagerly rather than waiting for a signal that registration finished:
 * on the overwhelmingly common path — a command arrives on an
 * already-connected network — waiting would mean waiting for the *next*
 * reconnect, which for a stable connection may be days away, silently
 * leaving the user unwatched in the meantime. Instead this builds
 * immediately with whatever backend `createTracker` currently selects, and
 * rebuilds unconditionally every time ISUPPORT is (re)parsed after that —
 * not just the first time. Backend selection may have been premature at
 * creation time (e.g. a command racing a reconnect), and ISUPPORT can
 * genuinely change *after* an earlier reconnect too (a server upgrade, a
 * `Network.edit()` to a different host, a round-robin DNS pool landing on a
 * differently-capable server): re-deriving it only once would leave that
 * later change pinned forever. `resubscribe()` already clears
 * `state`/`announced`/`lastReported` on every reconnect
 * (src/presence/tracker.ts), so for that bookkeeping and for backend
 * selection a full rebuild is behaviorally equivalent to it — one extra
 * allocation per reconnect, correct for every ordering.
 *
 * It is not equivalent for the watched-nick list, and that difference is
 * deliberate, not incidental: a rebuild always reseeds from the store
 * (the single source of truth) rather than the old tracker's `list()`,
 * whereas `resubscribe()` never touches `watched` at all. `watch()`/
 * `unwatch()` run before `store.add()`/`remove()`, so a store-write failure
 * — the "could not be saved" path — leaves the in-memory tracker and the
 * store disagreeing. Reseeding from the store on every reconnect means that
 * disagreement reverts at the *next* reconnect rather than surviving until
 * the next restart, including an unpersisted removal reappearing as
 * watched. That is more honest than the alternative: the user was already
 * told the change might not have been saved.
 *
 * I found no code path in this Lounge version that replaces a network's
 * `irc` object after creation (`createIrcFramework`, which does `this.irc =
 * new IrcFramework.Client(...)`, runs exactly once, in `connectToNetwork`,
 * and `Network.edit()` mutates the same instance without touching `.irc`) —
 * but this still guards against it: every command compares the tracked
 * entry's `irc` against the network's current one, and rebuilds immediately
 * on a mismatch rather than waiting for the next reconnect signal.
 */
function ensureNetworkTracker(
  user: string,
  handle: NetworkHandle,
  client: LoungeClient,
  api: PluginApi,
  store: WatchStore,
): PresenceTracker {
  const k = key(user, handle.uuid);
  const existing = trackers.get(k);

  if (existing) {
    if (existing.irc === handle.irc) return existing.tracker;
    existing.tracker.stop();
  }

  return buildAndTrack(k, user, handle, client, api, store);
}

/**
 * Builds a fresh tracker for (user, network), records it, and — since this
 * only ever runs for a network we have never seen before or whose `irc`
 * object just changed — wires the rebuild trigger and "close" onto that
 * (possibly new) irc object.
 *
 * The rebuild trigger is irc-framework's `"server options"` event, not
 * `"registered"`. Checked against irc-framework's own source
 * (`commands/handlers/registration.js`): `RPL_WELCOME` (001, which is what
 * fires `"registered"`) arrives *before* any `RPL_ISUPPORT` (005) line, so
 * rebuilding on `"registered"` would re-derive the backend from whatever
 * ISUPPORT tokens the *previous* session left behind — irc-framework never
 * resets `irc.network` between sessions — making the rebuild permanently one
 * reconnect behind, exactly the bug this rebuild exists to fix.
 * `RPL_ISUPPORT`'s handler emits `"server options"` once per 005 line *after*
 * updating `irc.network.options`, which is the actual signal to wait for.
 * A server can send several 005 lines in one burst, so this debounces via
 * `setImmediate`: each `"server options"` cancels and reschedules, and only
 * the last one in a burst actually triggers the rebuild, once the whole
 * burst has been applied. A pending rebuild is also cancelled on `"close"` —
 * no point rebuilding against ISUPPORT for a session that is already gone.
 */
function buildAndTrack(
  k: string,
  user: string,
  handle: NetworkHandle,
  client: LoungeClient,
  api: PluginApi,
  store: WatchStore,
): PresenceTracker {
  let seedNicks: string[] = [];
  try {
    seedNicks = store.list(user, handle.uuid);
  } catch (error) {
    api.Logger.error(
      "notify: failed to load watch list for " + user + ": " + String(error),
    );
    notifyLobby(
      client,
      handle,
      api,
      "Could not load your saved watch list for " + handle.name + "; starting empty.",
    );
  }

  const tracker = buildTracker(handle, client, api, seedNicks);
  trackers.set(k, { tracker, irc: handle.irc });

  let pendingRebuild: NodeJS.Immediate | null = null;

  const rebuild = () => {
    pendingRebuild = null;
    const current = trackers.get(k);
    if (!current) return;

    const fresh = handle.refresh();
    if (!fresh) return;
    current.tracker.stop();

    let nicks: string[] = [];
    try {
      nicks = store.list(user, fresh.uuid);
    } catch (error) {
      api.Logger.error(
        "notify: failed to load watch list for " + user + ": " + String(error),
      );
    }
    const rebuilt = buildTracker(fresh, client, api, nicks);
    trackers.set(k, { tracker: rebuilt, irc: fresh.irc });
  };

  handle.irc.on("server options", () => {
    if (pendingRebuild) clearImmediate(pendingRebuild);
    pendingRebuild = setImmediate(rebuild);
  });

  handle.irc.on("close", () => {
    if (pendingRebuild) {
      clearImmediate(pendingRebuild);
      pendingRebuild = null;
    }
    trackers.get(k)?.tracker.suspend();
  });

  return tracker;
}

export function onServerStart(api: PluginApi): void {
  const store = createStore(api.Config.getPersistentStorageDir());

  api.Commands.add("notify", {
    allowDisconnected: true,
    input(client: LoungeClient, target: CommandTarget, _cmd: string, args: string[]) {
      const say = (text: string) => client.sendMessage(text, target.chan);

      // PublicClient (what `input` actually receives) has no name of its
      // own — see userNameOf. Refusing here rather than falling back to a
      // shared placeholder matters: a plugin that cannot tell users apart
      // must not write anyone's watch list, or every account on the
      // instance silently shares one.
      const user = userNameOf(client);
      if (!user) {
        api.Logger.error("notify: refusing /notify — could not determine the user's name");
        say("Could not identify your account; /notify was not run.");
        return;
      }

      const parsed = parseCommand(args);

      if (parsed.action === "help") {
        say(parsed.reason + ". Usage: /notify [list | add <nick> | rm <nick>]");
        return;
      }

      // Restores this user's entire watch list after a Lounge restart: the
      // first /notify of any kind, on any network, seeds every network the
      // user has, not only the one this particular command targets. There is
      // no plugin hook that runs at server start with access to clients or
      // networks (onServerStart receives only Commands/Config/Logger), so a
      // command is the earliest point this plugin can ever reach them —
      // watches stay inactive between a restart and that first command, and
      // there is no way to shorten that gap further from here.
      for (const net of networksOf(client)) {
        ensureNetworkTracker(user, net, client, api, store);
      }

      const network = handleOf(target.network);
      if (!network) {
        say("No network here to watch on.");
        return;
      }
      const tracker = ensureNetworkTracker(user, network, client, api, store);
      const casemapping = casemappingOf(network.irc);

      if (parsed.action === "list") {
        const entries = tracker.list();
        if (entries.length === 0) {
          say("Not watching anyone on " + network.name + " (using " + tracker.backend + ").");
          return;
        }
        const lines = entries
          .map((e) => e.nick + ": " + (e.online ? "online" : "offline"))
          .join(", ");
        say("Watching on " + network.name + " via " + tracker.backend + " - " + lines);
        return;
      }

      if (parsed.action === "add") {
        const result = tracker.watch(parsed.nick);
        if (!result.ok) {
          if (result.reason === "stopped") {
            // Terminal tracker state, not a refusal — do not invent a limit
            // number for it and do not call it a limit refusal.
            say(
              "Can't watch " + parsed.nick + " on " + network.name +
                ": notifications have stopped for this network.",
            );
          } else {
            say(network.name + " allows only " + result.limit +
                " watched nicks; " + parsed.nick + " was not added.");
          }
          return;
        }
        try {
          store.add(user, network.uuid, parsed.nick, casemapping);
        } catch (error) {
          api.Logger.error(
            "notify: failed to save watch list for " + user + ": " + String(error),
          );
          say(
            "Watching " + parsed.nick + " on " + network.name +
              ", but the change could not be saved and may be lost after a restart.",
          );
          return;
        }
        say("Watching " + parsed.nick + " on " + network.name + ".");
        return;
      }

      tracker.unwatch(parsed.nick);
      try {
        store.remove(user, network.uuid, parsed.nick, casemapping);
      } catch (error) {
        api.Logger.error(
          "notify: failed to save watch list for " + user + ": " + String(error),
        );
        say(
          "Stopped watching " + parsed.nick + " on " + network.name +
            ", but the change could not be saved and may be lost after a restart.",
        );
        return;
      }
      say("No longer watching " + parsed.nick + " on " + network.name + ".");
    },
  });
}

export default { onServerStart };
