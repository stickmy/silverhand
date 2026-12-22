import type { ClientPlatform, ClientAuthState } from "@silverhand/client";
import { classifyMeFetchOutcome } from "@silverhand/client";
import {
  ServerInfoSchema,
  UpgradeRequiredBodySchema,
  classifyDesktopServerApiCompatibility,
  DESKTOP_SERVER_API_EPOCH,
  MINIMUM_SERVER_API_EPOCH,
} from "@silverhand/shared";
import type { NativeBridge } from "./bridge";
import { decodeBase64Bytes } from "./bridge-helpers";
import { NativeEventSocket } from "./event-socket";
import { createIOSNavigation, createSerialBridgeQueue } from "./navigation";
import { createIOSPageBar } from "./page-bar";
import { createIOSBanner } from "./banner";
import { createIOSComposer } from "./composer";
import { createIOSFiles, encodeBytes } from "./files";
import { createIOSFilterSheet } from "./filter-sheet";
import { createIOSAvatarMaker } from "./avatar-maker";
import {
  createIOSAuthScreen,
  createIOSChannelHeader,
  createIOSChatList,
  createIOSMePage,
  createIOSMessageStream,
  createIOSNavRail,
  createIOSSelectionBar,
} from "./surfaces";
import {
  createIOSConfirmDialog,
  createIOSContextMenu,
  createIOSCreateSheet,
  createIOSModalSheet,
  createIOSProjectSettingsSheet,
  createIOSReleaseNotice,
  createIOSTitlebar,
  createIOSToast,
} from "./sheets";

function parse(text?: string): unknown {
  try {
    return JSON.parse(text ?? "");
  } catch {
    return null;
  }
}

export function createIOSPlatform(
  bridge: NativeBridge,
  resetApplication: () => void,
  /** Whether this iOS draws the system context menu; without it the page keeps its own. */
  { contextMenu = false }: { contextMenu?: boolean } = {},
): ClientPlatform {
  const epochHandlers = new Set<() => void>();
  let upgrade: ClientAuthState | undefined;
  const compatibility = (
    info: ReturnType<typeof ServerInfoSchema.parse>,
  ): ClientAuthState | undefined => {
    const serverEpoch = info.desktop_api?.current_epoch ?? 0;
    const minimumClient = info.desktop_api?.minimum_client_epoch ?? 0;
    const result = classifyDesktopServerApiCompatibility({
      clientEpoch: DESKTOP_SERVER_API_EPOCH,
      minimumClientEpoch: minimumClient,
      serverEpoch,
      minimumServerEpoch: MINIMUM_SERVER_API_EPOCH,
    });
    if (result === "client_too_old")
      return {
        status: "app_update_required",
        server_api_epoch: serverEpoch,
        minimum_client_epoch: minimumClient,
      };
    if (result === "server_too_old")
      return {
        status: "server_update_required",
        server_api_epoch: serverEpoch,
        client_api_epoch: DESKTOP_SERVER_API_EPOCH,
      };
  };

  const navigationQueue = createSerialBridgeQueue();

  return {
    setLocale: (locale) => void bridge.setLocale({ locale }),
    navigation: createIOSNavigation(bridge, navigationQueue),
    titlebar: createIOSTitlebar(bridge),
    pageBar: createIOSPageBar(bridge, navigationQueue),
    composer: createIOSComposer(bridge),
    messageStream: createIOSMessageStream(bridge),
    chatList: createIOSChatList(bridge),
    mePage: createIOSMePage(bridge),
    navRail: createIOSNavRail(bridge),
    channelHeader: createIOSChannelHeader(bridge),
    selectionBar: createIOSSelectionBar(bridge),
    banner: createIOSBanner(bridge),
    toast: createIOSToast(bridge),
    releaseNotice: createIOSReleaseNotice(bridge),
    avatarMaker: createIOSAvatarMaker(bridge),
    authScreen: createIOSAuthScreen(bridge),
    filterSheet: createIOSFilterSheet(bridge),
    confirmDialog: createIOSConfirmDialog(bridge),
    createSheet: createIOSCreateSheet(bridge),
    projectSettingsSheet: createIOSProjectSettingsSheet(bridge),
    modalSheet: createIOSModalSheet(bridge),
    contextMenu: contextMenu ? createIOSContextMenu(bridge) : undefined,
    client: {
      getConnectionPolicy: async () => ({ allow_insecure_remote: false }),
      getConnectionInfo: async () => {
        const profile = await bridge.getProfile();
        return profile.server_url ? { url: profile.server_url, mode: "remote" } : null;
      },
      getServerInfo: async () => {
        const response = await bridge.serverInfo();
        if (response.status !== 200)
          throw new Error(`Server discovery returned HTTP ${response.status}`);
        return ServerInfoSchema.parse(parse(response.bodyText));
      },
      getServerConnectionProfile: async () => {
        const profile = await bridge.getProfile();
        return "updated_at" in profile ? profile : null;
      },
      saveServerConnectionProfile: async ({ serverUrl }) => {
        try {
          const saved = await bridge.saveProfile({ serverUrl });
          // Native validates discovery before committing; no fallible second
          // validation may turn a committed switch into a reported test failure.
          const info = saved.info;
          resetApplication();
          return {
            ok: true,
            profile: saved,
            test: { ok: true, kind: "system_ca_verified", info, originUrl: saved.server_url },
          };
        } catch (error) {
          return {
            ok: false,
            phase: "test",
            test: { ok: false, kind: "network_failed", message: String(error) },
          };
        }
      },
      clearServerConnectionProfile: async () => {
        try {
          const result = await bridge.clearProfile();
          resetApplication();
          return { ok: true, ...result };
        } catch (error) {
          return { ok: false, reason: "unlink_failed", detail: String(error) };
        }
      },
      getAuthState: async () => {
        if (upgrade) return upgrade;
        let serverUrl = "";
        try {
          const state = await bridge.authState();
          serverUrl = state.serverUrl;
          if (state.info.status !== 200)
            throw new Error(`Server discovery returned HTTP ${state.info.status}`);
          const info = ServerInfoSchema.parse(parse(state.info.bodyText));
          const skew = compatibility(info);
          if (skew) return skew;
          const unauthenticated = { status: "unauthenticated" as const };
          if (!state.me) return unauthenticated;
          const result = classifyMeFetchOutcome({
            kind: "response",
            status: state.me.status,
            body: parse(state.me.bodyText),
          });
          if (result.kind === "valid") return { status: "authenticated", user: result.user };
          if (result.kind === "rejected") return unauthenticated;
          return { status: "backend_unreachable", server_url: serverUrl, message: result.message };
        } catch (error) {
          if (!serverUrl) {
            const profile = await bridge.getProfile().catch(() => null);
            serverUrl = profile?.server_url ?? "";
          }
          return { status: "backend_unreachable", server_url: serverUrl, message: String(error) };
        }
      },
      login: (input) => bridge.authenticate({ action: "login", body: JSON.stringify(input) }),
      signup: (input) => bridge.authenticate({ action: "signup", body: JSON.stringify(input) }),
      passwordRecovery: (input) => bridge.passwordRecovery(input),
      logout: async () => {
        await bridge.logout();
        resetApplication();
        return { ok: true };
      },
      previewInvite: async (input) => {
        try {
          return await bridge.previewInvite(input);
        } catch (error) {
          return {
            status: 0,
            bodyText: JSON.stringify({ error: "backend_unreachable", message: String(error) }),
          };
        }
      },
      backendRequest: async (input) => {
        const response = await bridge.request(input);
        if (
          response.status === 426 &&
          UpgradeRequiredBodySchema.safeParse(parse(response.bodyText)).success
        ) {
          try {
            const state = await bridge.authState();
            const advertised = ServerInfoSchema.safeParse(parse(state.info.bodyText));
            if (advertised.success) {
              upgrade = compatibility(advertised.data);
              if (upgrade) for (const handler of epochHandlers) handler();
            }
          } catch {
            /* A failed discovery probe cannot establish an upgrade requirement. */
          }
        }
        if (response.bodyBase64 !== undefined) {
          return {
            ...response,
            bodyBytes: decodeBase64Bytes(response.bodyBase64),
          };
        }
        return response;
      },
      backendUpload: (input) =>
        bridge.upload({
          path: input.path,
          fields: input.fields,
          files: input.files.map((file) =>
            "nativeRef" in file
              ? {
                  fieldName: file.fieldName,
                  filename: file.filename,
                  contentType: file.contentType,
                  nativeRef: file.nativeRef,
                }
              : {
                  fieldName: file.fieldName,
                  filename: file.filename,
                  contentType: file.contentType,
                  base64: encodeBytes(file.bytes),
                },
          ),
        }),
      recordEventWsDiagnostic: async () => {},
      onEpochUpdateRequired: (handler) => {
        epochHandlers.add(handler);
        return () => {
          epochHandlers.delete(handler);
        };
      },
      openEventSocket: (url) => new NativeEventSocket(bridge, url),
    },
    files: createIOSFiles(bridge),
    deepLink: {
      onDeepLink: (handler) => {
        let active = true;
        let removeHandle: (() => void) | undefined;
        void bridge
          .addListener("deepLink", ({ url }) => {
            if (active && typeof url === "string" && url.length > 0) {
              handler(url);
            }
          })
          .then((handle) => {
            if (active) {
              removeHandle = () => {
                void handle.remove();
              };
            } else {
              void handle.remove();
            }
          });
        return () => {
          active = false;
          removeHandle?.();
        };
      },
      consumePendingDeepLink: async () => {
        const res = await bridge.consumePendingDeepLink();
        return typeof res.url === "string" && res.url.length > 0 ? res.url : null;
      },
      setPendingDeepLink: async (url) => {
        await bridge.setPendingDeepLink({ url });
      },
    },
    storeUrl: "https://apps.apple.com/app/id6817665320",
    appPlatform: "ios",
    getAppVersion: async () => (await bridge.appVersion()).version,
  };
}
