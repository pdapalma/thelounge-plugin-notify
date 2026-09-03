export type IrcLine = { command: string; params: string[] };

/**
 * Splits a raw IRC line into its command and parameters.
 *
 * This exists because irc-framework's `"unknown command"` event hands every
 * listener the *same* message object, and The Lounge's own `unhandled.js`
 * mutates it: it calls `command.params.shift()` to drop the client's own nick
 * before display. Whichever listener runs first wins, and The Lounge's is
 * registered when the network connects — before any plugin's. A consumer
 * reading `params` positionally therefore sees every index shifted by one,
 * silently, and only when another listener happens to be present. Reading the
 * raw line instead removes the shared mutable state entirely: `"raw"` carries
 * a string, which nothing can rewrite underneath us.
 */
export function parseIrcLine(line: string): IrcLine | null {
  let rest = line;

  // IRCv3 message tags, if any, come before everything else.
  if (rest.startsWith("@")) {
    const spaceIdx = rest.indexOf(" ");
    if (spaceIdx === -1) return null;
    rest = rest.slice(spaceIdx + 1);
  }

  if (rest.startsWith(":")) {
    const spaceIdx = rest.indexOf(" ");
    if (spaceIdx === -1) return null;
    rest = rest.slice(spaceIdx + 1);
  }

  const commandEnd = rest.indexOf(" ");
  const command = commandEnd === -1 ? rest : rest.slice(0, commandEnd);
  if (command.length === 0) return null;
  if (commandEnd === -1) return { command, params: [] };

  const rawParams = rest.slice(commandEnd + 1);

  // The trailing parameter starts at " :" and may contain spaces, so it is
  // taken whole rather than split. A bare ":" inside a parameter is ordinary
  // text and must not be mistaken for it.
  const trailingIdx = rawParams.indexOf(" :");
  const head = trailingIdx === -1 ? rawParams : rawParams.slice(0, trailingIdx);
  const params = head.split(" ").filter((p) => p.length > 0);

  if (trailingIdx !== -1) {
    params.push(rawParams.slice(trailingIdx + 2));
  } else if (rawParams.startsWith(":")) {
    // A line whose only parameter is the trailing one.
    params.length = 0;
    params.push(rawParams.slice(1));
  }

  return { command, params };
}
