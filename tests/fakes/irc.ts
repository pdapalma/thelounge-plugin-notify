import type { IrcClient } from "../../src/presence/types.js";

/**
 * Stands in for irc-framework. Records what the backend sends and lets a test
 * push events back, which is all three backends need to be exercised.
 */
export class FakeIrc implements IrcClient {
  sent: string[] = [];
  private listeners = new Map<string, ((data: unknown) => void)[]>();
  private supported: Record<string, string | boolean>;

  constructor(supported: Record<string, string | boolean> = {}) {
    this.supported = supported;
  }

  raw(line: string): void {
    this.sent.push(line);
  }

  on(event: string, listener: (data: unknown) => void): void {
    const list = this.listeners.get(event) ?? [];
    list.push(listener);
    this.listeners.set(event, list);
  }

  removeListener(event: string, listener: (data: unknown) => void): void {
    const list = this.listeners.get(event) ?? [];
    this.listeners.set(event, list.filter((l) => l !== listener));
  }

  /** How many listeners are currently registered for an event. */
  listenerCount(event: string): number {
    return (this.listeners.get(event) ?? []).length;
  }

  network = {
    supports: (name: string): string | boolean | undefined => this.supported[name],
  };

  /** Deliver an event as irc-framework would. */
  fire(event: string, data: unknown): void {
    for (const listener of this.listeners.get(event) ?? []) {
      listener(data);
    }
  }

  /**
   * Deliver a numeric the framework does not handle itself.
   *
   * irc-framework emits *every* incoming line on `"raw"`, and additionally
   * emits `"unknown command"` for the ones it has no handler for — so this
   * fires both, in that order. Firing only the latter is what let a real bug
   * through: The Lounge's own `unhandled.js` mutates the shared message object
   * that `"unknown command"` carries, and a fake delivering it to a single
   * listener can never show that.
   */
  fireNumeric(numeric: string, params: string[]): void {
    this.fire("raw", { line: buildLine(numeric, params), from_server: true });
    this.fire("unknown command", { command: numeric, params: [...params] });
  }

  /** Deliver a raw line exactly as it came off the wire. */
  fireLine(line: string): void {
    this.fire("raw", { line, from_server: true });
  }
}

/** Renders params back into wire format, trailing parameter included. */
function buildLine(command: string, params: string[]): string {
  if (params.length === 0) return `:irc.test ${command}`;
  const head = params.slice(0, -1);
  const last = params[params.length - 1];
  const trailing = last === "" || last.includes(" ") ? `:${last}` : last;
  return `:irc.test ${command} ${[...head, trailing].join(" ")}`;
}
