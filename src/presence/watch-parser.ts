export type WatchEvent =
  | { type: "online"; nick: string }
  | { type: "offline"; nick: string }
  | { type: "full"; nick: string };

/**
 * Turns a WATCH numeric into a presence event.
 *
 * irc-framework implements MONITOR but not WATCH, so this is the one wire
 * format we parse ourselves. Params arrive as the server sent them, with our
 * own nick first: `600 <me> <nick> <user> <host> <time> :logged online`.
 *
 * 600/601 are transitions; 604/605 are the state the server volunteers when a
 * nick is added, which is why WATCH needs no priming sweep the way ISON does.
 */
export function parseWatchNumeric(
  numeric: string,
  params: string[],
): WatchEvent | null {
  const nick = params[1];
  if (!nick) {
    return null;
  }

  switch (numeric) {
    case "600": // RPL_LOGON
    case "604": // RPL_NOWON
      return { type: "online", nick };
    case "601": // RPL_LOGOFF
    case "605": // RPL_NOWOFF
      return { type: "offline", nick };
    case "512": // ERR_TOOMANYWATCH
      return { type: "full", nick };
    default:
      // 602 (watch removed), 603 (stats), 606/607 (list) carry no transition.
      return null;
  }
}
