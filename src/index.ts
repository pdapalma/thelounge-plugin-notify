import { networksOf } from "./adapters/thelounge.js";
import { sendPush } from "./adapters/push.js";
import { parseCommand } from "./notify/command.js";
import { createStore } from "./notify/store.js";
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

/** One tracker per user per network, built the first time it is needed. */
const trackers = new Map<string, PresenceTracker>();

export function onServerStart(api: PluginApi): void {
  const store = createStore(api.Config.getPersistentStorageDir());

  api.Commands.add("notify", {
    allowDisconnected: true,
    input(client: LoungeClient, chan: { id: number }, _cmd: string, args: string[]) {
      const user = client.name ?? "unknown";
      const parsed = parseCommand(args);
      const say = (text: string) => client.sendMessage(text, chan);

      if (parsed.action === "help") {
        say(parsed.reason + ". Usage: /notify [list | add <nick> | rm <nick>]");
        return;
      }

      // The command applies to the network owning the current channel.
      // Defaulting to the first network would silently watch a nick on the
      // wrong server.
      const networks = networksOf(client);
      const network = networks.find((n) => n.lobbyId === chan.id) ?? networks[0];
      if (!network) {
        say("No network here to watch on.");
        return;
      }

      const key = user + " " + network.uuid;
      let tracker = trackers.get(key);
      if (!tracker) {
        tracker = createTracker(network.irc, {
          onLimitReached: (nick) =>
            say(
              network.name + " refused " + nick + ": its watch list is full.",
            ),
        });
        trackers.set(key, tracker);

        tracker.on("online", ({ nick }) => {
          const text = nick + " is now online";
          say(text);
          if (network.lobbyId !== null) {
            sendPush(client, {
              chanId: network.lobbyId,
              title: network.name,
              body: text,
            });
          }
        });
        tracker.on("offline", ({ nick }) => say(nick + " went offline"));

        // Subscriptions live in the IRC session, so a reconnect loses them,
        // and a dropped network must stop being polled.
        network.irc.on("registered", () => tracker!.resubscribe());
        network.irc.on("close", () => tracker!.suspend());

        // A read failure here is genuine (a missing file is already treated
        // as an empty list by the store) — surface it rather than silently
        // starting the tracker as if the user had never watched anyone.
        let initialNicks: string[] = [];
        try {
          initialNicks = store.list(user, network.uuid);
        } catch (error) {
          api.Logger.error(
            "notify: failed to load watch list for " + user + ": " + String(error),
          );
          say(
            "Could not load your saved watch list for " + network.name +
              "; starting empty.",
          );
        }
        for (const nick of initialNicks) {
          tracker.watch(nick);
        }
        api.Logger.info("watching on " + network.name + " via " + tracker.backend);
      }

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
