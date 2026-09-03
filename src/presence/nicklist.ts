type NickListPayload = { nicks?: unknown };

/**
 * Reads the `{nicks: string[]}` shape irc-framework emits from RPL_ISON,
 * RPL_MONONLINE and RPL_MONOFFLINE. A contract with an external library —
 * concentrating knowledge of its exact payload shape in one place is this
 * codebase's own organizing principle, the one that justifies `adapters/`
 * existing for The Lounge; the same applies to irc-framework's payloads here.
 *
 * Every nick is mask-stripped (`nick!user@host` -> `nick`) unconditionally.
 * irc-framework only strips it for RPL_MONONLINE, not RPL_MONOFFLINE or
 * RPL_ISON — IRCv3 specifies bare nicks for those too, so this is normally a
 * no-op, but stripping here regardless is cheaper and safer than tracking
 * which numeric needs it, and than trusting every server to comply.
 */
export function nicksOf(data: unknown): string[] {
  const nicks = (data as NickListPayload)?.nicks;
  if (!Array.isArray(nicks)) return [];
  return nicks
    .filter((n): n is string => typeof n === "string")
    .map((n) => n.split("!")[0]);
}
