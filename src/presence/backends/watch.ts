import { Emitter } from "../emitter.js";
import { parseLimit } from "../select.js";
import { parseWatchNumeric } from "../watch-parser.js";
import type { IrcClient, PresenceBackend } from "../types.js";

type UnknownCommand = { command?: unknown; params?: unknown };

/**
 * WATCH backend, for UnrealIRCd/InspIRCd networks.
 *
 * irc-framework has no WATCH support, so we read the raw numerics off the
 * `unknown command` event — the same one The Lounge's unhandled.js listens to
 * — and decode them with parseWatchNumeric.
 *
 * `onFull` exists because a full list is not a presence event: the caller has
 * to tell the user their nick was never actually subscribed, rather than leave
 * them believing they are being watched.
 */
export function createWatchBackend(
  irc: IrcClient,
  onFull?: (nick: string) => void,
): PresenceBackend {
  const emitter = new Emitter();
  let running = false;

  const onCommand = (data: unknown) => {
    if (!running) return;
    const { command, params } = (data as UnknownCommand) ?? {};
    if (typeof command !== "string" || !Array.isArray(params)) return;

    const event = parseWatchNumeric(
      command,
      params.filter((p): p is string => typeof p === "string"),
    );
    if (!event) return;

    if (event.type === "full") {
      onFull?.(event.nick);
      return;
    }
    emitter.emit(event.type, { nick: event.nick });
  };

  return {
    name: "watch",
    limit: parseLimit(irc.network.supports("WATCH")),

    add(nicks) {
      if (nicks.length === 0) return;
      irc.raw(`WATCH ${nicks.map((n) => `+${n}`).join(" ")}`);
    },

    remove(nicks) {
      if (nicks.length === 0) return;
      irc.raw(`WATCH ${nicks.map((n) => `-${n}`).join(" ")}`);
    },

    start() {
      if (running) return;
      running = true;
      irc.on("unknown command", onCommand);
    },

    stop() {
      running = false;
      irc.removeListener("unknown command", onCommand);
    },

    on(event, listener) {
      emitter.on(event, listener);
    },
  };
}
