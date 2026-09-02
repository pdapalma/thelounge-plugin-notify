import { Emitter } from "../emitter.js";
import { nicksOf } from "../nicklist.js";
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
 * necessarily the server's real one: irc-framework maps numeric 734
 * (ERR_MONLISTFULL) to an `irc error` event with `error: "monitor_list_full"`
 * (`commands/handlers/generics.js`), which this listens for so a nick that
 * never actually got subscribed does not sit in the caller's watched set
 * forever with no one told. Given the same `onFull` shape as WATCH, the
 * tracker wires both through the same forget()/onLimitReached path.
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

  const onIrcError = (data: unknown) => {
    if (!running) return;
    const err = data as { error?: unknown; reason?: unknown };
    if (err?.error !== "monitor_list_full") return;
    // irc-framework's generic error mapper hands back the numeric's last raw
    // param as `reason` without knowing what it means for this particular
    // numeric; for ERR_MONLISTFULL that is the refused nick(s), comma
    // separated. Not verified against a live "list actually full" reply —
    // see the report.
    const reason = typeof err.reason === "string" ? err.reason : "";
    for (const nick of reason.split(",").map((n) => n.trim()).filter(Boolean)) {
      onFull?.(nick);
    }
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
      irc.on("irc error", onIrcError);
    },

    stop() {
      running = false;
      irc.removeListener("users online", onOnline);
      irc.removeListener("users offline", onOffline);
      irc.removeListener("irc error", onIrcError);
    },

    on(event, listener) {
      emitter.on(event, listener);
    },
  };
}
