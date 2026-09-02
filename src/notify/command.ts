export type NotifyCommand =
  | { action: "add"; nick: string }
  | { action: "rm"; nick: string }
  | { action: "list" }
  | { action: "help"; reason: string };

/** Deliberately loose: servers disagree, and the server is the real judge. */
const VALID_NICK = /^[^\s,*?!@]+$/;

/**
 * Turns `/notify` arguments into an intent.
 *
 * Kept apart from execution so the rules can be tested without a client, a
 * network or a store. Every rejection carries a reason the user can act on,
 * rather than a generic usage dump.
 */
export function parseCommand(args: string[]): NotifyCommand {
  const [rawAction, rawNick] = args;
  const action = (rawAction ?? "list").toLowerCase();

  if (action === "list") {
    return { action: "list" };
  }

  if (action !== "add" && action !== "rm") {
    return { action: "help", reason: `unknown action '${rawAction}'` };
  }

  if (!rawNick) {
    return {
      action: "help",
      reason: `${action} needs a nick: /notify ${action} <nick>`,
    };
  }

  if (!VALID_NICK.test(rawNick)) {
    return { action: "help", reason: `'${rawNick}' is not a valid nick` };
  }

  // Nick case is preserved: IRC compares case-insensitively but displays as
  // written, and echoing back a lowercased nick reads as a bug.
  return { action, nick: rawNick };
}
