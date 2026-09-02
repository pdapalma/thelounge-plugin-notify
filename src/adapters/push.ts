type LooseClient = {
  client?: {
    manager?: { webPush?: { push?: (c: unknown, p: unknown, o: boolean) => void } };
  };
};

export interface PushPayload {
  chanId: number;
  title: string;
  body: string;
}

/**
 * Sends a push notification through the existing core layer.
 *
 * The Lounge already owns the VAPID keys, the browser subscriptions and the
 * service worker; it simply never fires them for anything but messages. We
 * reuse all of it and supply only the payload.
 *
 * onlyToOffline is true, matching what the core does for private messages: no
 * push while a browser is attached, since the lobby message is visible there.
 */
export function sendPush(client: unknown, payload: PushPayload): void {
  const webPush = (client as LooseClient)?.client?.manager?.webPush;
  const internal = (client as LooseClient)?.client;
  if (!webPush || typeof webPush.push !== "function" || !internal) return;

  webPush.push(
    internal,
    {
      type: "notification",
      chanId: payload.chanId,
      timestamp: Date.now(),
      title: payload.title,
      body: payload.body,
    },
    true,
  );
}
