import type { IrcClient } from "./types.js";

export type Casemapping = "rfc1459" | "ascii";

/**
 * Reads CASEMAPPING off ISUPPORT. Anything other than `"ascii"` —
 * including `"rfc1459-strict"`, any other value, or the token being absent —
 * defaults to `"rfc1459"`, the mapping IRC has assumed since before
 * CASEMAPPING existed and the one most networks still advertise.
 *
 * The value is lowercased before comparing: irc-framework uppercases only
 * the ISUPPORT token *name*, not its value (`registration.js`), so a server
 * sending `CASEMAPPING=ASCII` must still match — this is normalizing a
 * fixed protocol keyword, not folding a nick, so `toLowerCase()` is exactly
 * right here, unlike in `foldNick` below.
 */
export function casemappingOf(irc: IrcClient): Casemapping {
  const value = irc.network.supports("CASEMAPPING");
  return typeof value === "string" && value.toLowerCase() === "ascii" ? "ascii" : "rfc1459";
}

/**
 * Folds a nick to a comparison key — never for anything user-facing.
 *
 * Deliberately not `toLowerCase()`: that is Unicode-aware, so it can *collide*
 * genuinely distinct nicks (e.g. Turkish dotted/dotless I) as well as *miss*
 * the rfc1459-specific pairs (`[`/`{`, `\`/`|`, `]`/`}`, `^`/`~`) that
 * `toLowerCase` knows nothing about. Folded by character code instead,
 * exactly as the two mappings the wire actually defines: `rfc1459` folds
 * 0x41-0x5E (`A-Z` plus `[\]^`) down by 0x20 to `a-z` plus `{|}~`; `ascii`
 * folds only 0x41-0x5A (`A-Z`).
 */
export function foldNick(nick: string, casemapping: Casemapping): string {
  const upperBound = casemapping === "ascii" ? 0x5a : 0x5e;
  let folded = "";
  for (let i = 0; i < nick.length; i++) {
    const code = nick.charCodeAt(i);
    folded += code >= 0x41 && code <= upperBound ? String.fromCharCode(code + 0x20) : nick[i];
  }
  return folded;
}
