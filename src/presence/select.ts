import type { BackendName, IrcClient } from "./types.js";

/**
 * Picks the presence mechanism for a network, best first.
 *
 * Measured on 2026-09-02: Libera advertises MONITOR=100, BrasIRC advertises
 * WATCH=30 and answers `421 MONITOR :Unknown command`. Both are common, which
 * is why polling is the floor rather than the fallback for everything but
 * IRCv3.
 */
export function selectBackendName(irc: IrcClient): BackendName {
  if (irc.network.supports("MONITOR")) {
    return "monitor";
  }
  if (irc.network.supports("WATCH")) {
    return "watch";
  }
  return "ison";
}

/**
 * ISUPPORT ceilings arrive as `MONITOR=100`. A token with no value means the
 * feature exists without a documented limit; anything unparseable is treated
 * the same way, since guessing a ceiling is worse than not enforcing one.
 */
export function parseLimit(value: string | boolean | undefined): number | null {
  if (typeof value !== "string" || value === "") {
    return null;
  }
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}
