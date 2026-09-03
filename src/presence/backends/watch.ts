import { Emitter } from "../emitter.js";
import { parseIrcLine } from "../irc-line.js";
import { parseLimit } from "../select.js";
import { parseWatchNumeric } from "../watch-parser.js";
import type { IrcClient, PresenceBackend } from "../types.js";

type RawLine = { line?: unknown; from_server?: unknown };

/**
 * WATCH backend, for UnrealIRCd/InspIRCd networks.
 *
 * irc-framework has no WATCH support, so these numerics arrive undecoded. We
 * read them off the `raw` event rather than `unknown command`, because that
 * event hands every listener the *same* message object and The Lounge's own
 * unhandled.js mutates it — `params.shift()`, to drop the client's own nick
 * before display. It registers when the network connects, before any plugin,
 * so it always runs first: reading `params` positionally there yielded the
 * watched user's host instead of their nick, and the tracker silently dropped
 * every event. `raw` carries a string, which nothing can rewrite underneath us.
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

  const onRaw = (data: unknown) => {
    if (!running) return;
    const { line, from_server } = (data as RawLine) ?? {};
    if (from_server !== true || typeof line !== "string") return;

    const parsed = parseIrcLine(line);
    if (!parsed) return;

    const event = parseWatchNumeric(parsed.command, parsed.params);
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
      irc.on("raw", onRaw);
    },

    stop() {
      running = false;
      irc.removeListener("raw", onRaw);
    },

    on(event, listener) {
      emitter.on(event, listener);
    },
  };
}
