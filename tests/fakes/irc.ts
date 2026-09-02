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

  /** Deliver a numeric the framework does not handle itself. */
  fireNumeric(numeric: string, params: string[]): void {
    this.fire("unknown command", { command: numeric, params });
  }
}
