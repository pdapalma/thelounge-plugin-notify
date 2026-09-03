import { casemappingOf, foldNick } from "../casefold.js";
import { Emitter } from "../emitter.js";
import { nicksOf } from "../nicklist.js";
import type { IrcClient, PresenceBackend } from "../types.js";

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
 *
 * `watched`/`online` are keyed by an rfc1459/ascii-folded comparison key, not
 * the nick as given: a server can answer ISON with a nick in different case
 * than we asked for it in (`fulano` vs `Fulano`), and matching that against
 * an unfolded set would silently drop the reply. `watched` maps the folded
 * key back to whatever spelling `add()` was called with, so events keep
 * reporting a stable spelling rather than whatever the server happened to
 * echo back.
 */
export function createIsonBackend(
  irc: IrcClient,
  intervalMs = 30000,
): PresenceBackend {
  const casemapping = casemappingOf(irc);
  const fold = (nick: string) => foldNick(nick, casemapping);

  const emitter = new Emitter();
  const watched = new Map<string, string>();
  const online = new Set<string>();
  let timer: ReturnType<typeof setInterval> | null = null;
  let running = false;

  const onReply = (data: unknown) => {
    if (!running) return;
    const present = new Set(nicksOf(data).map(fold).filter((key) => watched.has(key)));

    for (const key of present) {
      if (!online.has(key)) {
        online.add(key);
        emitter.emit("online", { nick: watched.get(key)! });
      }
    }
    for (const key of [...online]) {
      if (!present.has(key)) {
        online.delete(key);
        emitter.emit("offline", { nick: watched.get(key)! });
      }
    }
  };

  const sweep = () => {
    if (watched.size === 0) return;
    irc.raw(`ISON ${[...watched.values()].join(" ")}`);
  };

  return {
    name: "ison",
    limit: null,

    add(nicks) {
      for (const nick of nicks) watched.set(fold(nick), nick);
    },

    remove(nicks) {
      for (const nick of nicks) {
        const key = fold(nick);
        watched.delete(key);
        // Drop the remembered state too, so re-adding reports afresh instead
        // of staying silent because we still think they are online.
        online.delete(key);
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
