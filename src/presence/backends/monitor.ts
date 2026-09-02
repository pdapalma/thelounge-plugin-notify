import { Emitter } from "../emitter.js";
import { parseLimit } from "../select.js";
import type { IrcClient, PresenceBackend } from "../types.js";

type NickList = { nicks?: unknown };

function nicksOf(data: unknown): string[] {
  const nicks = (data as NickList)?.nicks;
  return Array.isArray(nicks) ? nicks.filter((n): n is string => typeof n === "string") : [];
}

/**
 * MONITOR backend.
 *
 * irc-framework already decodes numerics 730/731 into `users online` and
 * `users offline`, so there is no parsing here — only subscription and
 * translation. The server reports current state when a nick is added, so no
 * priming sweep is needed.
 */
export function createMonitorBackend(irc: IrcClient): PresenceBackend {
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
    },

    stop() {
      running = false;
      irc.removeListener("users online", onOnline);
      irc.removeListener("users offline", onOffline);
    },

    on(event, listener) {
      emitter.on(event, listener);
    },
  };
}
