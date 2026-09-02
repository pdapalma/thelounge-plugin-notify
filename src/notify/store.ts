import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface WatchStore {
  list(user: string, network: string): string[];
  add(user: string, network: string, nick: string): void;
  remove(user: string, network: string, nick: string): void;
}

/** On disk: { "<network uuid>": ["nick", ...] } */
type UserFile = Record<string, string[]>;

/**
 * Watch lists on disk, one JSON per user.
 *
 * Networks are keyed by uuid rather than name: the user can rename a network,
 * and a rename must not silently drop their list.
 *
 * A file that cannot be parsed is treated as empty. Losing a watch list is a
 * small harm; refusing to start the plugin is a larger one.
 */
export function createStore(dir: string): WatchStore {
  mkdirSync(dir, { recursive: true });

  const pathFor = (user: string) =>
    join(dir, `${user.replace(/[^\w.-]/g, "_")}.json`);

  const read = (user: string): UserFile => {
    try {
      const parsed: unknown = JSON.parse(readFileSync(pathFor(user), "utf8"));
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

    add(user, network, nick) {
      const data = read(user);
      const nicks = Array.isArray(data[network]) ? data[network] : [];
      if (!nicks.includes(nick)) {
        data[network] = [...nicks, nick];
        write(user, data);
      }
    },

    remove(user, network, nick) {
      const data = read(user);
      const nicks = Array.isArray(data[network]) ? data[network] : [];
      data[network] = nicks.filter((n) => n !== nick);
      write(user, data);
    },
  };
}
