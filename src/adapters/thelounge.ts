import type { IrcClient } from "../presence/types.js";

export interface NetworkHandle {
  uuid: string;
  name: string;
  irc: IrcClient;
  lobbyId: number | null;
}

type LooseClient = { client?: { networks?: unknown[] } };

/**
 * Reads the user networks off the internal client.
 *
 * The plugin API exposes no way to enumerate networks, so this reaches through
 * PublicClient into the real one, the same route thelounge-plugin-ntfy takes.
 * Kept here so an upstream change breaks in one file.
 */
export function networksOf(client: unknown): NetworkHandle[] {
  const networks = (client as LooseClient)?.client?.networks;
  if (!Array.isArray(networks)) return [];

  const handles: NetworkHandle[] = [];
  for (const net of networks) {
    const n = net as {
      uuid?: unknown;
      name?: unknown;
      irc?: unknown;
      getLobby?: () => { id?: unknown };
    };
    if (typeof n.uuid !== "string" || !n.irc) continue;

    let lobbyId: number | null = null;
    try {
      const id = n.getLobby?.()?.id;
      if (typeof id === "number") lobbyId = id;
    } catch {
      lobbyId = null;
    }

    handles.push({
      uuid: n.uuid,
      name: typeof n.name === "string" ? n.name : n.uuid,
      irc: n.irc as IrcClient,
      lobbyId,
    });
  }
  return handles;
}
