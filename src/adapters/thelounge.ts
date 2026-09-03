import type { IrcClient } from "../presence/types.js";

export interface NetworkHandle {
  uuid: string;
  name: string;
  irc: IrcClient;
  lobbyId: number | null;
  /** Fetches the current lobby channel object, fresh, for client.sendMessage. */
  getLobbyChan(): unknown;
  /**
   * Re-reads this handle from the same underlying network. `name` can change
   * (the user can rename a network) and the lobby can be recreated, so a
   * handle captured once must never be treated as good forever — callers
   * that hold on to a handle across an event (a presence update, a
   * reconnect) should re-derive it at delivery time instead of reusing the
   * one they captured when they started listening.
   */
  refresh(): NetworkHandle | null;
}

type LooseNetwork = {
  uuid?: unknown;
  name?: unknown;
  irc?: unknown;
  getLobby?: () => unknown;
};

type LooseClient = { client?: { networks?: unknown[]; name?: unknown } };

/**
 * Normalizes one internal network object into the shape the plugin needs.
 *
 * This is the routing primitive: The Lounge's command dispatch hands plugin
 * commands `{network, chan}` directly (server/client.ts's `inputLine`), so
 * the caller already knows which network a command belongs to and never
 * needs to search for it by matching a channel id against anything.
 */
export function handleOf(network: unknown): NetworkHandle | null {
  const n = network as LooseNetwork;
  if (!n || typeof n.uuid !== "string" || !n.irc) return null;

  const getLobby = () => {
    try {
      return n.getLobby?.() ?? null;
    } catch {
      return null;
    }
  };

  let lobbyId: number | null = null;
  const lobby = getLobby() as { id?: unknown } | null;
  if (lobby && typeof lobby.id === "number") lobbyId = lobby.id;

  return {
    uuid: n.uuid,
    name: typeof n.name === "string" ? n.name : n.uuid,
    irc: n.irc as IrcClient,
    lobbyId,
    getLobbyChan: getLobby,
    refresh: () => handleOf(network),
  };
}

/**
 * Reads all of a user's networks off the internal client.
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
    const handle = handleOf(net);
    if (handle) handles.push(handle);
  }
  return handles;
}

/**
 * Reads the logged-in user's name off the internal client.
 *
 * `PublicClient` — what a command's `input` actually receives — has exactly
 * two fields, `client` and `packageInfo` (verified against the running
 * v4.5.2 source), and no `name` of its own; the only `name` on it is
 * `packageInfo.name`, the plugin's own display name, not the user's. The
 * real `Client` does have `name` (`server/client.ts`), reached through the
 * same private `.client` property `networksOf` already uses. Returns null
 * — never a placeholder string — when it is missing or empty, since a
 * fabricated name would let two different users collide onto one identity.
 */
export function userNameOf(client: unknown): string | null {
  const name = (client as LooseClient)?.client?.name;
  return typeof name === "string" && name.length > 0 ? name : null;
}
