import type { PluginListenerHandle } from "@capacitor/core";

/** Subscribes to a Capacitor plugin event and returns a synchronous unsubscribe function. */
export async function subscribeBridgeEvent<Event>(
  listen: (handler: (event: Event) => void) => Promise<PluginListenerHandle>,
  handler: (event: Event) => void,
): Promise<() => void> {
  const listener = await listen(handler);
  return () => {
    void listener.remove();
  };
}

/** Factory for keyed JSON-synced native surfaces (`chatList`, `mePage`, `channelHeader`). */
export function createKeyedJsonSurface<State, Event>(hooks: {
  sync: (input: { json: string }) => Promise<void>;
  remove: (input: { key: string }) => Promise<void>;
  listen: (handler: (event: Event) => void) => Promise<PluginListenerHandle>;
}) {
  return {
    sync: (state: State) => hooks.sync({ json: JSON.stringify(state) }),
    remove: (key: string) => hooks.remove({ key }),
    subscribe: (handler: (event: Event) => void) => subscribeBridgeEvent(hooks.listen, handler),
  };
}

/** Factory for JSON-serialized native SwiftUI modal sheets (`createSheet`, `modalSheet`, `projectSettingsSheet`). */
export function createJsonSheet<State, Event>(hooks: {
  show: (input: { json: string }) => Promise<void>;
  hide: () => Promise<void>;
  listen: (handler: (event: Event) => void) => Promise<PluginListenerHandle>;
}) {
  return {
    show: (state: State) => hooks.show({ json: JSON.stringify(state) }),
    hide: () => hooks.hide(),
    subscribe: (handler: (event: Event) => void) => subscribeBridgeEvent(hooks.listen, handler),
  };
}

export function decodeBase64Bytes(base64: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
}
