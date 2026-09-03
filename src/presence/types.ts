/** Which mechanism a backend speaks. Reported to the user by `/notify list`. */
export type BackendName = "monitor" | "watch" | "ison";

export type PresenceEvent = { nick: string };

export type PresenceEventName = "online" | "offline";

/**
 * The only thing we need from irc-framework. Declared structurally rather than
 * imported so the presence layer stays testable without the real client.
 */
export interface IrcClient {
  raw(line: string): void;
  on(event: string, listener: (data: unknown) => void): void;
  removeListener(event: string, listener: (data: unknown) => void): void;
  network: { supports(name: string): string | boolean | undefined };
}

/**
 * One way of learning who is online. Implementations differ in how they learn
 * it, never in what they report.
 */
export interface PresenceBackend {
  readonly name: BackendName;
  /** Maximum nicks the server accepts, or null when unlimited. */
  readonly limit: number | null;
  add(nicks: string[]): void;
  remove(nicks: string[]): void;
  start(): void;
  stop(): void;
  on(event: PresenceEventName, listener: (event: PresenceEvent) => void): void;
}
