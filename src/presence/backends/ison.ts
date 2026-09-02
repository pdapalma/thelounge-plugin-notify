import { Emitter } from "../emitter.js";
import type { IrcClient, PresenceBackend } from "../types.js";

type NickList = { nicks?: unknown };

/**
 * ISON polling backend — the floor of the cascade.
 *
 * Two differences from the push backends shape this code. An ISON reply lists
 * only who is online, so a nick's absence is how the server says "offline".
 * And nothing arrives unprompted, so the first sweep is what establishes the
 * baseline rather than reporting a change.
 *
 * State is only kept for nicks we asked about: a reply may legitimately carry
 * names we no longer watch, and acting on those would leak events.
 */
export function createIsonBackend(
  irc: IrcClient,
  intervalMs = 30000,
): PresenceBackend {
  const emitter = new Emitter();
  const watched = new Set<string>();
  const online = new Set<string>();
  let timer: ReturnType<typeof setInterval> | null = null;
  let running = false;

  const onReply = (data: unknown) => {
    if (!running) return;
    const raw = (data as NickList)?.nicks;
    const present = new Set(
      (Array.isArray(raw) ? raw : [])
        .filter((n): n is string => typeof n === "string")
        .filter((n) => watched.has(n)),
    );

    for (const nick of present) {
      if (!online.has(nick)) {
        online.add(nick);
        emitter.emit("online", { nick });
      }
    }
    for (const nick of [...online]) {
      if (!present.has(nick)) {
        online.delete(nick);
        emitter.emit("offline", { nick });
      }
    }
  };

  const sweep = () => {
    if (watched.size === 0) return;
    irc.raw(`ISON ${[...watched].join(" ")}`);
  };

  return {
    name: "ison",
    limit: null,

    add(nicks) {
      for (const nick of nicks) watched.add(nick);
    },

    remove(nicks) {
      for (const nick of nicks) {
        watched.delete(nick);
        // Drop the remembered state too, so re-adding reports afresh instead
        // of staying silent because we still think they are online.
        online.delete(nick);
      }
    },

    start() {
      if (running) return;
      running = true;
      irc.on("users online", onReply);
      timer = setInterval(sweep, intervalMs);
    },

    stop() {
      running = false;
      irc.removeListener("users online", onReply);
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
      // A stopped backend remembers nothing. Without this, a reconnect that
      // finds a nick still online sees no *change* from this set's point of
      // view and stays silent — the tracker's own state was reset by the
      // reconnect, but this one wasn't, and the two disagreeing is exactly
      // what caused the notification to never fire.
      online.clear();
    },

    on(event, listener) {
      emitter.on(event, listener);
    },
  };
}
