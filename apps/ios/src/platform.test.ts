import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { DESKTOP_SERVER_API_EPOCH, MINIMUM_SERVER_API_EPOCH } from "@silverhand/shared";
import { nativeProtocol, nativeProtocolJson } from "../native-protocol";
import { createIOSPlatform } from "./platform";
import type { NativeBridge } from "./bridge";

function harness() {
  const native = {
    navigationBadges: vi.fn(async () => {}),
    navigationCommand: vi.fn(async () => ({
      session: "s",
      revision: 1,
      tab: "chat" as const,
      activePageId: "p1",
      stack: [{ id: "p1", url: "/chat" }],
      keptPageIds: ["p1"],
      canBack: false,
      tabBarHeight: 0,
    })),
    navigationDidCommitPage: vi.fn(async () => {}),
    navigationReset: vi.fn<NativeBridge["navigationReset"]>(async () => {}),
    navigationAvatar: vi.fn(async () => {}),
    overlayCutouts: vi.fn(async () => {}),
    setLocale: vi.fn(async () => {}),
    titlebar: vi.fn(async () => {}),
    titlebarEndSearch: vi.fn(async () => {}),
    pageBar: vi.fn<NativeBridge["pageBar"]>(async () => {}),
    composerSync: vi.fn(async () => {}),
    composerRemove: vi.fn(async () => {}),
    composerSetText: vi.fn(async () => {}),
    composerReleaseFiles: vi.fn(async () => {}),
    selectionBarSync: vi.fn(async () => {}),
    selectionBarRemove: vi.fn(async () => {}),
    mePageSync: vi.fn(async () => {}),
    mePageRemove: vi.fn(async () => {}),
    navRailSync: vi.fn(async () => {}),
    navRailRemove: vi.fn(async () => {}),
    channelHeaderSync: vi.fn(async () => {}),
    channelHeaderRemove: vi.fn(async () => {}),
    bannerShow: vi.fn(async () => {}),
    toastShow: vi.fn(async () => {}),
    toastDismiss: vi.fn(async () => {}),
    releaseNoticeShow: vi.fn(async () => {}),
    releaseNoticeDismiss: vi.fn(async () => {}),
    getProfile: vi.fn(async () => ({ server_url: "https://server.example", updated_at: 1 })),
    authState: vi.fn(async () => ({
      serverUrl: "https://server.example",
      info: {
        status: 200,
        statusText: "OK",
        headers: {},
        bodyText: JSON.stringify({
          signup_enabled: true,
          desktop_api: {
            current_epoch: DESKTOP_SERVER_API_EPOCH,
            minimum_client_epoch: DESKTOP_SERVER_API_EPOCH,
          },
        }),
      },
    })),
    serverInfo: vi.fn(async () => ({
      status: 200,
      statusText: "OK",
      headers: {},
      bodyText: JSON.stringify({
        signup_enabled: true,
        desktop_api: {
          current_epoch: DESKTOP_SERVER_API_EPOCH,
          minimum_client_epoch: DESKTOP_SERVER_API_EPOCH,
        },
      }),
    })),
    saveProfile: vi.fn(),
    clearProfile: vi.fn(),
    request: vi.fn(),
    upload: vi.fn(async () => ({
      status: 201,
      headers: {},
      statusText: "Created",
      bodyText: "{}",
    })),
    authenticate: vi.fn(),
    passwordRecovery: vi.fn(),
    logout: vi.fn(),
    addListener: vi.fn(async () => ({ remove: vi.fn() })),
    saveAttachment: vi.fn(async () => ({ completed: true })),
    sharePng: vi.fn(async () => ({ completed: true })),
    previewPng: vi.fn(async () => ({ shared: true })),
    previewHtml: vi.fn(async () => {}),
    previewArtifactUrl: vi.fn(async () => {}),
    previewMedia: vi.fn(async () => {}),
    messageStreamLayout: vi.fn(async () => {}),
    messageStreamSync: vi.fn(async () => ({ revision: 1 })),
    messageStreamRemove: vi.fn(async () => {}),
    messageStreamSelectText: vi.fn(async () => {}),
    chatListSync: vi.fn(async () => {}),
    chatListRemove: vi.fn(async () => {}),
    avatarMakerEdit: vi.fn(async () => ({})),
    authScreenShow: vi.fn(async () => {}),
    authScreenHide: vi.fn(async () => {}),
    filterSheetShow: vi.fn(async () => {}),
    filterSheetHide: vi.fn(async () => {}),
    confirmDialogShow: vi.fn(async () => ({ confirmed: false })),
    createSheetShow: vi.fn(async () => {}),
    createSheetHide: vi.fn(async () => {}),
    projectSettingsSheetShow: vi.fn(async () => {}),
    projectSettingsSheetHide: vi.fn(async () => {}),
    modalSheetShow: vi.fn(async () => {}),
    modalSheetHide: vi.fn(async () => {}),
    contextMenuAvailable: vi.fn(async () => ({ available: true })),
    contextMenuShow: vi.fn(async () => ({})),
    openExternal: vi.fn(),
    appVersion: vi.fn(async () => ({ version: "1.0" })),
    openSocket: vi.fn(),
    sendSocket: vi.fn(),
    closeSocket: vi.fn(),
    previewInvite: vi.fn(async () => ({ status: 404, bodyText: '{"code":"invite_not_found"}' })),
    consumePendingDeepLink: vi.fn(async () => ({ url: null })),
    setPendingDeepLink: vi.fn(async () => {}),
  };
  const reset = vi.fn();
  return { native, reset, platform: createIOSPlatform(native as NativeBridge, reset) };
}

describe("iOS platform", () => {
  it("saves arbitrary original bytes and filename, with silent cancellation and explicit failure", async () => {
    const { native, platform } = harness();
    const bytes = Uint8Array.from({ length: 20000 }, (_, i) => i % 256);
    const input = { filename: "报告.zip", bytes };
    expect(await platform.files.saveAttachment(input)).toEqual({ ok: true });
    const payload = native.saveAttachment.mock.calls[0] as unknown as [
      { filename: string; base64: string },
    ];
    expect(payload[0].filename).toBe(input.filename);
    expect(Uint8Array.from(atob(payload[0].base64), (c) => c.charCodeAt(0))).toEqual(bytes);
    native.saveAttachment.mockResolvedValueOnce({ completed: false });
    expect(await platform.files.saveAttachment(input)).toEqual({ ok: false, canceled: true });
    native.saveAttachment.mockRejectedValueOnce(new Error("Disk full"));
    expect(await platform.files.saveAttachment(input)).toEqual({ ok: false, reason: "Disk full" });
  });

  it("orders native navigation commands and continues after a failed command", async () => {
    const { native, platform } = harness();
    let rejectCommand!: (error: Error) => void;
    native.navigationCommand.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          rejectCommand = reject;
        }),
    );
    const navigation = platform.navigation!;
    expect(navigation.ownsPageStack).toBe(true);
    const cmd = navigation.command({
      kind: "bootstrap",
      session: "s",
      initialUrl: "/chat",
      initialPageId: "p1",
      tab: "chat",
      showsTabBar: true,
      compact: true,
      leaveGuarded: false,
      blocked: false,
      modalVersion: 0,
      dark: false,
    });
    const failed = expect(cmd).rejects.toThrow("host unavailable");
    const reset = navigation.reset("s");
    await Promise.resolve();
    expect(native.navigationCommand).toHaveBeenCalledOnce();
    expect(native.navigationReset).not.toHaveBeenCalled();

    rejectCommand(new Error("host unavailable"));
    await failed;
    await reset;
    expect(native.navigationReset).toHaveBeenCalledExactlyOnceWith({ session: "s" });
  });

  it("serializes pageBar updates with navigationReset and bootstrap so remount bars never overtake reset", async () => {
    const { native, platform } = harness();
    const order: string[] = [];
    let finishFirstBootstrap!: () => void;

    native.navigationCommand.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          order.push("command:bootstrap#1");
          finishFirstBootstrap = () =>
            resolve({
              session: "s",
              revision: 1,
              tab: "chat" as const,
              activePageId: "p1",
              stack: [{ id: "p1", url: "/chat" }],
              keptPageIds: ["p1"],
              canBack: false,
              tabBarHeight: 0,
            });
        }),
    );
    native.navigationCommand.mockImplementation(async () => {
      order.push("command:bootstrap#2");
      return {
        session: "s",
        revision: 1,
        tab: "chat" as const,
        activePageId: "p1",
        stack: [{ id: "p1", url: "/chat" }],
        keptPageIds: ["p1"],
        canBack: false,
        tabBarHeight: 0,
      };
    });
    native.navigationReset.mockImplementation(async ({ session }: { session: string }) => {
      order.push(`reset:${session}`);
    });
    native.pageBar.mockImplementation(
      async ({ pageKey, state }: { pageKey?: string; state: { title: string } | null }) => {
        order.push(state ? `pageBar:${pageKey ?? "root"}:${state.title}` : `pageBar:clear`);
      },
    );

    const bootstrapCmd = {
      kind: "bootstrap" as const,
      session: "s",
      initialUrl: "/chat",
      initialPageId: "p1",
      tab: "chat" as const,
      showsTabBar: true,
      compact: true,
      leaveGuarded: false,
      blocked: false,
      modalVersion: 0,
      dark: false,
    };
    const chatsBar = {
      title: "Chats",
      titleAction: null,
      titleIcon: { glyph: "chats" as const },
      back: null,
      actions: [[{ id: "search", label: "Search", icon: "search" as const }]],
      tabs: null,
      addTabs: null,
    };

    // Mount 1: bootstrap starts and stays in-flight across StrictMode cleanup + remount.
    const mount1Bar = platform.pageBar!.sync(chatsBar, "p1");
    await mount1Bar;
    const mount1Boot = platform.navigation!.command(bootstrapCmd);

    // Cleanup 1: reset + hub.clear() queue behind in-flight bootstrap #1.
    const cleanupReset = platform.navigation!.reset("s");
    const cleanupClear = platform.pageBar!.sync(null);

    // Remount 2: child pageBar sync + parent bootstrap #2 queue strictly behind reset.
    const remountBar = platform.pageBar!.sync(chatsBar, "p1");
    const remountBoot = platform.navigation!.command(bootstrapCmd);

    await Promise.resolve();
    expect(order).toEqual(["pageBar:p1:Chats", "command:bootstrap#1"]);

    finishFirstBootstrap();
    await Promise.all([mount1Boot, cleanupReset, cleanupClear, remountBar, remountBoot]);

    expect(order).toEqual([
      "pageBar:p1:Chats",
      "command:bootstrap#1",
      "reset:s",
      "pageBar:clear",
      "pageBar:p1:Chats",
      "command:bootstrap#2",
    ]);
  });

  it("offers image export through the share sheet only", () => {
    const { platform } = harness();
    expect(platform.files.sharePngExport).toBeTypeOf("function");
    expect(platform.files).not.toHaveProperty("copyPngExport");
    expect(platform.files).not.toHaveProperty("savePngExport");
  });

  it("shares exact image bytes and distinguishes cancellation and failure", async () => {
    const { native, platform } = harness();
    const pngBytes = Uint8Array.from({ length: 20000 }, (_, i) => i % 256);
    expect(await platform.files.sharePngExport!({ pngBytes })).toEqual({ ok: true });
    const encoded = native.sharePng.mock.calls[0] as unknown as [{ base64: string }];
    expect(Uint8Array.from(atob(encoded[0].base64), (c) => c.charCodeAt(0))).toEqual(pngBytes);
    native.sharePng.mockResolvedValueOnce({ completed: false });
    expect(await platform.files.sharePngExport!({ pngBytes })).toEqual({
      ok: false,
      canceled: true,
    });
    native.sharePng.mockRejectedValueOnce(new Error("Sharing unavailable"));
    expect(await platform.files.sharePngExport!({ pngBytes })).toEqual({
      ok: false,
      error: "Sharing unavailable",
    });
  });
  it("returns the native avatar editor's config and exact PNG bytes, or null when dismissed", async () => {
    const { native, platform } = harness();
    const config = { parts: { eyes: 2 }, bg: 1 };
    expect(await platform.avatarMaker!.edit({ config })).toBeNull();
    expect(native.avatarMakerEdit).toHaveBeenCalledWith({ config });

    const pngBytes = Uint8Array.from([137, 80, 78, 71, 0, 255]);
    native.avatarMakerEdit.mockResolvedValueOnce({
      config: { parts: { eyes: 3 }, bg: 0 },
      base64: btoa(String.fromCharCode(...pngBytes)),
    } as never);
    expect(await platform.avatarMaker!.edit({ config })).toEqual({
      config: { parts: { eyes: 3 }, bg: 0 },
      pngBytes,
    });
  });
  it("never advertises local host or desktop shell capabilities", async () => {
    const { platform } = harness();
    expect(platform.localHost).toBeUndefined();
    expect(platform.shell).toBeUndefined();
    expect(platform.notifications).toBeUndefined();
    expect(await platform.client.getConnectionInfo()).toEqual({
      url: "https://server.example",
      mode: "remote",
    });
    expect(await platform.client.getAuthState()).toEqual({ status: "unauthenticated" });
  });

  it("reads server info from the selected server and rejects a failed discovery", async () => {
    const { native, platform } = harness();
    native.serverInfo.mockResolvedValueOnce({
      status: 200,
      statusText: "OK",
      headers: {},
      bodyText: JSON.stringify({
        signup_enabled: true,
        features: { signup_enabled: false, account_deletion_enabled: true },
      }),
    });
    expect(await platform.client.getServerInfo()).toMatchObject({
      features: { signup_enabled: false, account_deletion_enabled: true },
    });
    native.serverInfo.mockResolvedValueOnce({
      status: 503,
      statusText: "Unavailable",
      headers: {},
      bodyText: "",
    });
    await expect(platform.client.getServerInfo()).rejects.toThrow("503");
  });

  it("routes password recovery natively without a session", async () => {
    const { native, platform } = harness();
    native.passwordRecovery.mockResolvedValue({ status: 202, bodyText: '{"ok":true}' });
    expect(
      await platform.client.passwordRecovery({
        action: "request",
        body: '{"email":"u@example.com"}',
      }),
    ).toEqual({ status: 202, bodyText: '{"ok":true}' });
    expect(native.passwordRecovery).toHaveBeenCalledWith({
      action: "request",
      body: '{"email":"u@example.com"}',
    });
  });

  it("does not reset UI if native secure profile commit fails", async () => {
    const { native, platform, reset } = harness();
    native.saveProfile.mockRejectedValue(new Error("Keychain failed"));
    expect(
      await platform.client.saveServerConnectionProfile({ serverUrl: "https://b.example" }),
    ).toMatchObject({ ok: false });
    expect(reset).not.toHaveBeenCalled();
  });

  it("resets all browser state after a successful native switch", async () => {
    const { native, platform, reset } = harness();
    native.saveProfile.mockResolvedValue({
      server_url: "https://b.example",
      updated_at: 2,
      info: { signup_enabled: true },
    });
    expect(
      await platform.client.saveServerConnectionProfile({ serverUrl: "https://b.example" }),
    ).toMatchObject({ ok: true });
    expect(reset).toHaveBeenCalledOnce();
  });

  it("routes login natively and never asks native to reveal a token", async () => {
    const { native, platform } = harness();
    native.authenticate.mockResolvedValue({ ok: true, user: { id: "u" } });
    await platform.client.login({ email: "u@example.com", password: "password" });
    expect(native.authenticate).toHaveBeenCalledWith({
      action: "login",
      body: '{"email":"u@example.com","password":"password"}',
    });
  });

  it("keeps binary bytes intact across JSON transport", async () => {
    const { native, platform } = harness();
    native.request.mockResolvedValue({
      status: 200,
      headers: {},
      statusText: "OK",
      bodyBase64: "AP+A",
    });
    expect(
      (await platform.client.backendRequest({ path: "/api/bytes", responseType: "arrayBuffer" }))
        .bodyBytes,
    ).toEqual(new Uint8Array([0, 255, 128]));
  });

  it("omits external attachment opening and sends uploads through the native session", async () => {
    const { native, platform } = harness();
    expect(platform.files.openAttachmentExternal).toBeUndefined();
    const response = await platform.client.backendUpload({
      path: "/api/upload",
      fields: [{ name: "payload", value: "{}" }],
      files: [
        {
          fieldName: "file",
          filename: "a.png",
          contentType: "image/png",
          bytes: new Uint8Array([0, 255, 128]),
        },
      ],
    });
    expect(response.status).toBe(201);
    expect(native.upload).toHaveBeenCalledWith({
      path: "/api/upload",
      fields: [{ name: "payload", value: "{}" }],
      files: [{ fieldName: "file", filename: "a.png", contentType: "image/png", base64: "AP+A" }],
    });

    await platform.client.backendUpload({
      path: "/api/upload",
      fields: [],
      files: [
        {
          fieldName: "file",
          filename: "clip.mp4",
          contentType: "video/mp4",
          nativeRef: "550e8400-e29b-41d4-a716-446655440000",
        },
      ],
    });
    expect(native.upload).toHaveBeenLastCalledWith({
      path: "/api/upload",
      fields: [],
      files: [
        {
          fieldName: "file",
          filename: "clip.mp4",
          contentType: "video/mp4",
          nativeRef: "550e8400-e29b-41d4-a716-446655440000",
        },
      ],
    });

    await platform.composer?.releaseFiles?.(["550e8400-e29b-41d4-a716-446655440000"]);
    expect(native.composerReleaseFiles).toHaveBeenCalledWith({
      refs: ["550e8400-e29b-41d4-a716-446655440000"],
    });
  });

  it("keeps native admission and route resource tied to shared authority", () => {
    const committed = readFileSync(
      new URL("../native/Sources/SilverhandNative/Resources/Protocol.json", import.meta.url),
      "utf8",
    );
    expect(committed).toBe(nativeProtocolJson());
    expect(nativeProtocol()).toMatchObject({
      desktopApi: DESKTOP_SERVER_API_EPOCH,
      desktopMinServer: MINIMUM_SERVER_API_EPOCH,
    });
  });

  it("bundles the same avatar part library the web editor draws from", () => {
    const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
    expect(read("../native/Sources/SilverhandNative/Resources/AvatarLibrary.json")).toBe(
      read("../../../packages/app-ui/src/features/avatar-maker/model/avatar-library.json"),
    );
  });

  it("has no remote WebView URL, wildcard navigation or relaxed TLS", () => {
    const config = readFileSync(new URL("../capacitor.config.ts", import.meta.url), "utf8");
    const plist = readFileSync(new URL("../ios/App/App/Info.plist", import.meta.url), "utf8");
    expect(config).not.toMatch(/server\s*:|allowNavigation|allowMixedContent/);
    expect(plist).not.toMatch(/NSAllowsArbitraryLoads|NSExceptionAllowsInsecureHTTPLoads/);
  });

  it("forwards releaseNotice show, dismiss, and events through the native bridge", async () => {
    const { native, platform } = harness();
    const notice = {
      id: "1.0",
      glyph: "changelog",
      title: "v1.0 更新日志",
      actionLabel: "查看",
      dismissLabel: "关闭",
      accentColor: "#0071e3",
    };

    await platform.releaseNotice?.show(notice);
    expect(native.releaseNoticeShow).toHaveBeenCalledWith(notice);

    await platform.releaseNotice?.dismiss("1.0");
    expect(native.releaseNoticeDismiss).toHaveBeenCalledWith({ id: "1.0" });

    const onEvent = vi.fn();
    const unsub = await platform.releaseNotice?.subscribe(onEvent);
    expect(native.addListener).toHaveBeenCalledWith("releaseNotice", expect.any(Function));
    const listener = (native.addListener.mock.calls as unknown[][]).find(
      ([ev]) => ev === "releaseNotice",
    )?.[1] as ((event: { kind: "open" | "dismiss"; id: string }) => void) | undefined;
    listener?.({ kind: "open", id: "1.0" });
    expect(onEvent).toHaveBeenCalledWith({ kind: "open", id: "1.0" });
    unsub?.();
  });

  it("keeps hot UIKit message cells free of markdown parsing or layout computation", () => {
    const cells = readFileSync(
      new URL("../ios/App/App/Surfaces/SilverhandMessageCells.swift", import.meta.url),
      "utf8",
    );
    expect(cells).not.toMatch(/\b(?:MessageMarkdownEngine|RowLayoutEngine)\b/);
  });
});
