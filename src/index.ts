import { handleOf, networksOf, type NetworkHandle } from "./adapters/thelounge.js";
import { sendPush } from "./adapters/push.js";
import { parseCommand } from "./notify/command.js";
import { createStore, type WatchStore } from "./notify/store.js";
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
  name?: string;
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
  /**
   * Whether a "registered" event has already triggered one rebuild since
   * this entry was created. See ensureNetworkTracker for why this matters.
   */
  rebuiltOnce: boolean;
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
 * channel happened to be open when some earlier command ran. Silently does
 * nothing if the lobby cannot currently be found — there is nowhere else
 * defensible to put it. */
function notifyLobby(client: LoungeClient, handle: NetworkHandle, text: string): void {
  const chan = handle.getLobbyChan();
  if (chan === null || chan === undefined) return;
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
      notifyLobby(client, fresh, fresh.name + " refused " + nick + ": its watch list is full.");
    },
  });

  tracker.on("online", ({ nick }) => {
    const fresh = handle.refresh() ?? handle;
    const text = nick + " is now online";
    notifyLobby(client, fresh, text);
    if (fresh.lobbyId !== null) {
      sendPush(client, { chanId: fresh.lobbyId, title: fresh.name, body: text });
    } else {
      api.Logger.warn("notify: " + fresh.name + " has no lobby channel; push skipped");
    }
  });

  tracker.on("offline", ({ nick }) => {
    const fresh = handle.refresh() ?? handle;
    notifyLobby(client, fresh, nick + " went offline");
  });

  for (const nick of seedNicks) tracker.watch(nick);
  return tracker;
}

/**
 * Gets (building if necessary) the tracker for one user's one network.
 *
 * Built eagerly rather than waiting for the network's "registered" event: on
 * the overwhelmingly common path — a command arrives on an already-connected
 * network — waiting for "registered" would mean waiting for the *next*
 * reconnect, which for a stable connection may be days away, silently
 * leaving the user unwatched in the meantime. Instead this builds
 * immediately with whatever backend `createTracker` currently selects, and
 * self-corrects at most once: the first "registered" seen after creation
 * triggers a full rebuild (recreating the tracker so backend selection is
 * re-derived from ISUPPORT, which may not have been known yet at creation
 * time — e.g. a command racing a reconnect). Every "registered" after that
 * first one is an ordinary reconnect and only needs `resubscribe()`.
 *
 * The tracker's `irc` object is not expected to change identity for the
 * life of a network in this Lounge version — confirmed by reading
 * server/models/network.ts: `createIrcFramework` (which does `this.irc = new
 * IrcFramework.Client(...)`) runs exactly once, in `connectToNetwork`, and
 * `Network.edit()` mutates the same instance in place without touching
 * `.irc`. So this does not defend against a swapped `irc` object; there is
 * no known path that produces one.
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
  if (existing) return existing.tracker;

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
      "Could not load your saved watch list for " + handle.name + "; starting empty.",
    );
  }

  const tracker = buildTracker(handle, client, api, seedNicks);
  trackers.set(k, { tracker, rebuiltOnce: false });

  handle.irc.on("registered", () => {
    const current = trackers.get(k);
    if (!current) return;

    if (current.rebuiltOnce) {
      current.tracker.resubscribe();
      return;
    }

    const fresh = handle.refresh();
    if (!fresh) return;
    const nicks = current.tracker.list().map((e) => e.nick);
    current.tracker.stop();
    const rebuilt = buildTracker(fresh, client, api, nicks);
    trackers.set(k, { tracker: rebuilt, rebuiltOnce: true });
  });

  handle.irc.on("close", () => {
    trackers.get(k)?.tracker.suspend();
  });

  return tracker;
}

export function onServerStart(api: PluginApi): void {
  const store = createStore(api.Config.getPersistentStorageDir());

  api.Commands.add("notify", {
    allowDisconnected: true,
    input(client: LoungeClient, target: CommandTarget, _cmd: string, args: string[]) {
      const user = client.name ?? "unknown";
      const parsed = parseCommand(args);
      const say = (text: string) => client.sendMessage(text, target.chan);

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
          store.add(user, network.uuid, parsed.nick);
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
        store.remove(user, network.uuid, parsed.nick);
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
