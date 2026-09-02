import { Emitter } from "../emitter.js";
import { nicksOf } from "../nicklist.js";
import { parseMonlistFull } from "../monlistfull-parser.js";
import { parseLimit } from "../select.js";
import type { IrcClient, PresenceBackend } from "../types.js";

/**
 * MONITOR backend.
 *
 * irc-framework already decodes numerics 730/731 into `users online` and
 * `users offline`, so there is no parsing here — only subscription and
 * translation. The server reports current state when a nick is added, so no
 * priming sweep is needed.
 *
 * `onFull` exists because the advertised `MONITOR=<n>` ceiling is not
 * necessarily the server's real one. This does *not* use irc-framework's
 * `"irc error"` event for numeric 734 (ERR_MONLISTFULL): that event is built
 * by a generic mapper that only extracts the numeric's *last* raw param,
 * which for 734 is the trailing human message (`:Monitor list is full.`),
 * not the refused nicks — those live in an earlier param the mapper never
 * exposes. Confirmed via irc-framework's own line parser (`irclineparser.js`):
 * for `734 <client> <limit> <targets> :reason`, `params` excludes the
 * command but includes the client's own nick as `params[0]`, so the targets
 * are `params[2]`. This listens for `"raw"` instead — irc-framework
 * re-emits every incoming line as `{line, from_server: true}` regardless of
 * whether it also handles that line itself — and parses the line directly
 * with `parseMonlistFull`, which is exact rather than a guess. Given the
 * same `onFull` shape as WATCH, the tracker wires both through the same
 * forget()/onLimitReached path.
 */
export function createMonitorBackend(
  irc: IrcClient,
  onFull?: (nick: string) => void,
): PresenceBackend {
  const emitter = new Emitter();
  let running = false;

  const onOnline = (data: unknown) => {
    if (!running) return;
    for (const nick of nicksOf(data)) emitter.emit("online", { nick });
  };

  const onOffline = (data: unknown) => {
    if (!running) return;
    for (const nick of nicksOf(data)) emitter.emit("offline", { nick });
  };

  const onRaw = (data: unknown) => {
    if (!running) return;
    const { line, from_server } = (data as { line?: unknown; from_server?: unknown }) ?? {};
    if (from_server !== true || typeof line !== "string") return;
    const nicks = parseMonlistFull(line);
    if (!nicks) return;
    for (const nick of nicks) onFull?.(nick);
  };

  return {
    name: "monitor",
    limit: parseLimit(irc.network.supports("MONITOR")),

    add(nicks) {
      if (nicks.length === 0) return;
      irc.raw(`MONITOR + ${nicks.join(",")}`);
    },

    remove(nicks) {
      if (nicks.length === 0) return;
      irc.raw(`MONITOR - ${nicks.join(",")}`);
    },

    start() {
      if (running) return;
      running = true;
      irc.on("users online", onOnline);
      irc.on("users offline", onOffline);
      irc.on("raw", onRaw);
    },

    stop() {
      running = false;
      irc.removeListener("users online", onOnline);
      irc.removeListener("users offline", onOffline);
      irc.removeListener("raw", onRaw);
    },

    on(event, listener) {
      emitter.on(event, listener);
    },
  };
}
