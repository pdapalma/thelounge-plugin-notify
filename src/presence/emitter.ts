import type { PresenceEvent, PresenceEventName } from "./types.js";

/**
 * A listener registry. Node's EventEmitter would do, but this keeps the
 * presence layer free of Node built-ins so it can be lifted into a browser or
 * another runtime unchanged.
 */
export class Emitter {
  private listeners = new Map<PresenceEventName, ((e: PresenceEvent) => void)[]>();

  on(event: PresenceEventName, listener: (e: PresenceEvent) => void): void {
    const list = this.listeners.get(event) ?? [];
    list.push(listener);
    this.listeners.set(event, list);
  }

  emit(event: PresenceEventName, payload: PresenceEvent): void {
    for (const listener of this.listeners.get(event) ?? []) {
      listener(payload);
    }
  }
}
