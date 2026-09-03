import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { foldNick, type Casemapping } from "../presence/casefold.js";

export interface WatchStore {
  list(user: string, network: string): string[];
  add(user: string, network: string, nick: string, casemapping: Casemapping): void;
  remove(user: string, network: string, nick: string, casemapping: Casemapping): void;
}

/** On disk: { "<network uuid>": ["nick", ...] } */
type UserFile = Record<string, string[]>;

function isErrnoException(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error;
}

/**
 * Watch lists on disk, one JSON per user.
 *
 * Networks are keyed by uuid rather than name: the user can rename a network,
 * and a rename must not silently drop their list.
 *
 * A missing file (first run) or one that fails to parse (already-lost data)
 * is treated as empty. Any other read failure — a permission or I/O error —
 * propagates instead: a healthy file that is merely unreadable right now must
 * never be treated as empty, since the next write would silently overwrite it
 * with a fresh, near-empty one.
 *
 * `add`/`remove` take a `casemapping` because dedup has to use the same fold
 * `presence/` uses for matching: without it, `/notify add Bob` followed by
 * `/notify add bob` would persist both spellings as if they were different
 * people, and a later rebuild would reseed both — burning two slots against
 * the server's limit for one nick.
 */
export function createStore(dir: string): WatchStore {
  mkdirSync(dir, { recursive: true });

  const pathFor = (user: string) =>
    join(dir, `${user.replace(/[^\w.-]/g, "_")}.json`);

  const read = (user: string): UserFile => {
    let raw: string;
    try {
      raw = readFileSync(pathFor(user), "utf8");
    } catch (error) {
      if (isErrnoException(error) && error.code === "ENOENT") {
        return {};
      }
      throw error;
    }

    try {
      const parsed: unknown = JSON.parse(raw);
      return parsed && typeof parsed === "object" ? (parsed as UserFile) : {};
    } catch {
      return {};
    }
  };

  const write = (user: string, data: UserFile) => {
    writeFileSync(pathFor(user), `${JSON.stringify(data, null, 2)}\n`, {
      mode: 0o600,
    });
  };

  return {
    list(user, network) {
      const nicks = read(user)[network];
      return Array.isArray(nicks) ? nicks : [];
    },

    add(user, network, nick, casemapping) {
      const data = read(user);
      const nicks = Array.isArray(data[network]) ? data[network] : [];
      const key = foldNick(nick, casemapping);
      const exists = nicks.some((n) => foldNick(n, casemapping) === key);
      if (!exists) {
        data[network] = [...nicks, nick];
        write(user, data);
      }
    },

    remove(user, network, nick, casemapping) {
      const data = read(user);
      const nicks = Array.isArray(data[network]) ? data[network] : [];
      const key = foldNick(nick, casemapping);
      const filtered = nicks.filter((n) => foldNick(n, casemapping) !== key);
      if (filtered.length !== nicks.length) {
        data[network] = filtered;
        write(user, data);
      }
    },
  };
}
