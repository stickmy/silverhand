import type { ClientPlatform } from "@silverhand/client";
import type { NativeBridge } from "./bridge";
import { createKeyedJsonSurface, subscribeBridgeEvent } from "./bridge-helpers";

/** Native iOS full-pane surfaces and floating pane chrome bridges. */

export function createIOSChatList(bridge: NativeBridge): NonNullable<ClientPlatform["chatList"]> {
  return createKeyedJsonSurface({
    sync: (input) => bridge.chatListSync(input),
    remove: (input) => bridge.chatListRemove(input),
    listen: (handler) => bridge.addListener("chatList", handler),
  });
}

export function createIOSMePage(bridge: NativeBridge): NonNullable<ClientPlatform["mePage"]> {
  return createKeyedJsonSurface({
    sync: (input) => bridge.mePageSync(input),
    remove: (input) => bridge.mePageRemove(input),
    listen: (handler) => bridge.addListener("mePage", handler),
  });
}

export function createIOSChannelHeader(
  bridge: NativeBridge,
): NonNullable<ClientPlatform["channelHeader"]> {
  return createKeyedJsonSurface({
    sync: (input) => bridge.channelHeaderSync(input),
    remove: (input) => bridge.channelHeaderRemove(input),
    listen: (handler) => bridge.addListener("channelHeader", handler),
  });
}

export function createIOSNavRail(bridge: NativeBridge): NonNullable<ClientPlatform["navRail"]> {
  return {
    sync: (state) => bridge.navRailSync({ json: JSON.stringify(state) }),
    remove: () => bridge.navRailRemove(),
    subscribe: (handler) =>
      subscribeBridgeEvent((cb) => bridge.addListener("navRail", cb), handler),
  };
}

export function createIOSSelectionBar(
  bridge: NativeBridge,
): NonNullable<ClientPlatform["selectionBar"]> {
  return {
    sync: (state) => bridge.selectionBarSync({ state }),
    remove: (key) => bridge.selectionBarRemove({ key }),
    subscribe: (handler) =>
      subscribeBridgeEvent((cb) => bridge.addListener("selectionBar", cb), handler),
  };
}

export function createIOSMessageStream(
  bridge: NativeBridge,
): NonNullable<ClientPlatform["messageStream"]> {
  return {
    layout: (state) => bridge.messageStreamLayout(state),
    sync: (patch) => bridge.messageStreamSync({ json: JSON.stringify(patch) }),
    remove: (key) => bridge.messageStreamRemove({ key }),
    presentTextSelection: (input) => bridge.messageStreamSelectText(input),
    subscribe: (handler) =>
      subscribeBridgeEvent((cb) => bridge.addListener("messageStream", cb), handler),
  };
}

export function createIOSAuthScreen(
  bridge: NativeBridge,
): NonNullable<ClientPlatform["authScreen"]> {
  return {
    show: (state) => bridge.authScreenShow({ state }),
    hide: () => bridge.authScreenHide(),
    subscribe: (handler) =>
      subscribeBridgeEvent((cb) => bridge.addListener("authScreen", cb), handler),
  };
}
