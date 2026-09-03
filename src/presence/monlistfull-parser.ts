import { parseIrcLine } from "./irc-line.js";

/**
 * Extracts the refused nicks from a raw ERR_MONLISTFULL (734) line.
 *
 * irc-framework maps 734 to a generic `"irc error"` event built from a
 * mapping table that only knows how to extract one param — the *last* one,
 * which for this numeric is the trailing human-readable reason
 * (`:Monitor list is full.`), not the refused nicks. Those live in the
 * numeric's third param instead: `734 <client> <limit> <targets> :reason`.
 * That data is not exposed by `"irc error"` at all, so this reads the raw
 * line, which irc-framework re-emits for every incoming line regardless of
 * whether it also handles that line internally.
 *
 * Reading `raw` is the rule in this codebase rather than the exception: the
 * WATCH backend does the same, because `"unknown command"` hands every
 * listener one shared message object that The Lounge's unhandled.js mutates
 * before we ever see it.
 */
export function parseMonlistFull(line: string): string[] | null {
  const parsed = parseIrcLine(line);
  if (!parsed || parsed.command !== "734") return null;

  // params[0] is the client's own nick, params[1] the limit, params[2] the
  // refused targets — comma separated, per the ERR_MONLISTFULL format.
  const targets = parsed.params[2];
  if (!targets) return null;
  return targets
    .split(",")
    .map((n) => n.trim())
    .filter(Boolean);
}
