/**
 * Extracts the refused nicks from a raw ERR_MONLISTFULL (734) line.
 *
 * irc-framework maps 734 to a generic `"irc error"` event built from a
 * mapping table that only knows how to extract one param — the *last* one,
 * which for this numeric is the trailing human-readable reason
 * (`:Monitor list is full.`), not the refused nicks. Those live in the
 * numeric's third param instead: `734 <client> <limit> <targets> :reason`,
 * per irc-framework's own line parser (`irclineparser.js`), where `params`
 * excludes the command but includes the client's own nick as `params[0]`.
 * That data is not exposed by `"irc error"` at all, so this parses the raw
 * line itself off the `"raw"` event instead — irc-framework re-emits every
 * incoming line as `{line, from_server: true}` regardless of whether it
 * also handles that line internally.
 *
 * This is the only numeric in this codebase that needs a raw-line parser:
 * WATCH's numerics arrive already split into `{command, params}` via
 * irc-framework's `"unknown command"` event, since irc-framework has no
 * built-in handling for WATCH to consume them first.
 */
export function parseMonlistFull(line: string): string[] | null {
  let rest = line;
  if (rest.startsWith(":")) {
    const spaceIdx = rest.indexOf(" ");
    if (spaceIdx === -1) return null;
    rest = rest.slice(spaceIdx + 1);
  }

  const commandEnd = rest.indexOf(" ");
  if (commandEnd === -1) return null;
  const command = rest.slice(0, commandEnd);
  if (command !== "734") return null;

  const rawParams = rest.slice(commandEnd + 1);
  // The trailing parameter (if present) starts at " :" and may itself
  // contain spaces, so it is excluded from the plain space-split below.
  const trailingIdx = rawParams.indexOf(" :");
  const middle = trailingIdx === -1 ? rawParams : rawParams.slice(0, trailingIdx);
  const params = middle.split(" ").filter((p) => p.length > 0);

  // params[0] is the client's own nick, params[1] the limit, params[2] the
  // refused targets — comma separated, per the ERR_MONLISTFULL format.
  const targets = params[2];
  if (!targets) return null;
  return targets
    .split(",")
    .map((n) => n.trim())
    .filter(Boolean);
}
