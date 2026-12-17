import type { ClientPlatform } from "@silverhand/client";
import type { NativeBridge } from "./bridge";
import { createJsonSheet, subscribeBridgeEvent } from "./bridge-helpers";

/** Native iOS modal sheets, dialogs, menus, toast, and wide titlebar bridges. */

export function createIOSCreateSheet(
  bridge: NativeBridge,
): NonNullable<ClientPlatform["createSheet"]> {
  return createJsonSheet({
    show: (input) => bridge.createSheetShow(input),
    hide: () => bridge.createSheetHide(),
    listen: (handler) => bridge.addListener("createSheet", handler),
  });
}

export function createIOSModalSheet(
  bridge: NativeBridge,
): NonNullable<ClientPlatform["modalSheet"]> {
  return createJsonSheet({
    show: (input) => bridge.modalSheetShow(input),
    hide: () => bridge.modalSheetHide(),
    listen: (handler) => bridge.addListener("modalSheet", handler),
  });
}

export function createIOSProjectSettingsSheet(
  bridge: NativeBridge,
): NonNullable<ClientPlatform["projectSettingsSheet"]> {
  return createJsonSheet({
    show: (input) => bridge.projectSettingsSheetShow(input),
    hide: () => bridge.projectSettingsSheetHide(),
    listen: (handler) => bridge.addListener("projectSettingsSheet", handler),
  });
}

export function createIOSConfirmDialog(
  bridge: NativeBridge,
): NonNullable<ClientPlatform["confirmDialog"]> {
  return {
    show: async (options) => {
      const result = await bridge.confirmDialogShow(options);
      return result.confirmed === true;
    },
  };
}

export function createIOSContextMenu(
  bridge: NativeBridge,
): NonNullable<ClientPlatform["contextMenu"]> {
  return {
    show: async (menu) => {
      const { choice } = await bridge.contextMenuShow({ menu });
      return choice ?? null;
    },
  };
}

export function createIOSToast(bridge: NativeBridge): NonNullable<ClientPlatform["toast"]> {
  return {
    show: (notice) => bridge.toastShow(notice),
    dismiss: (id) => bridge.toastDismiss({ id }),
    subscribe: (handler) => subscribeBridgeEvent((cb) => bridge.addListener("toast", cb), handler),
  };
}

export function createIOSReleaseNotice(
  bridge: NativeBridge,
): NonNullable<ClientPlatform["releaseNotice"]> {
  return {
    show: (notice) => bridge.releaseNoticeShow(notice),
    dismiss: (id) => bridge.releaseNoticeDismiss({ id }),
    subscribe: (handler) =>
      subscribeBridgeEvent((cb) => bridge.addListener("releaseNotice", cb), handler),
  };
}

export function createIOSTitlebar(bridge: NativeBridge): NonNullable<ClientPlatform["titlebar"]> {
  return {
    sync: (state) => bridge.titlebar({ state }),
    endSearch: (input) => bridge.titlebarEndSearch(input),
    subscribe: (handler) =>
      subscribeBridgeEvent((cb) => bridge.addListener("titlebar", cb), handler),
  };
}
