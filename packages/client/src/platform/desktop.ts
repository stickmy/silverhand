/** Desktop (Electron) host-only capabilities: window/shell chrome, native
 *  OS notifications, menu bar unread list, app auto-updater, and boot state. */

export interface ShellCapability {
  setPinchZoom(enabled: boolean): void;
  onShutdownProgress(handler: (step: string) => void): () => void;
  onNavigateSettings(handler: () => void): () => void;
  onContextualClose(handler: (reqId: string) => void): () => void;
  respondContextualClose(reqId: string, outcome: "closed-panel" | "background-app"): void;
}

export interface NotificationCapability {
  showSystemNotification(opts: {
    title: string;
    /** macOS shows it under the title. */
    subtitle?: string;
    body?: string;
    /** Stacks alerts that share it into one group (macOS, Windows). */
    groupId?: string;
    force?: boolean;
    notificationId?: string;
  }): Promise<void>;
  onNotificationClicked(handler: (notificationId: string) => void): () => void;
  dismissSystemNotifications(notificationIds: string[]): Promise<void>;
  setBadgeCount(count: number): Promise<void>;
}

/** One conversation with unread messages, as the menu bar lists it. */
export interface MenuBarConversation {
  id: string;
  title: string;
  /** The project a channel belongs to; omitted for direct messages. */
  project?: string;
  count: number;
}

export interface MenuBarCapability {
  setConversations(items: MenuBarConversation[]): void;
  onOpenConversation(handler: (conversationId: string) => void): () => void;
}

/** A host whose startup can fail before any backend exists. While failed, the
 *  UI talks only to this capability and the connection profile. */
export interface BootCapability {
  getState(): Promise<BootState>;
  /** Restarts the whole app; startup runs again from the beginning. */
  relaunch(): Promise<void>;
  quit(): Promise<void>;
  revealLogs(): Promise<void>;
  copyDiagnostics(): Promise<void>;
  reportIssue(): Promise<void>;
}

export type AppUpdateInstallMode = "now" | "on-quit";

/** One app-wide update state; every entry point reads it and acts through the same capability. */
export type AppUpdateState =
  /** `currentVersion` is the running build, so "up to date" can say which one. */
  | { status: "idle"; currentVersion: string; lastCheckedAt: number | null }
  | { status: "checking" }
  | { status: "available"; version: string }
  | { status: "downloading"; version: string; transferred: number; total: number | null }
  | { status: "downloaded"; version: string }
  /** Staging the downloaded bundle for install (signature check happens here). */
  | { status: "installing"; version: string }
  /** Staged; the next normal quit installs it. */
  | { status: "scheduled"; version: string }
  | { status: "error"; message: string; version: string | null };

export interface AppUpdateCapability {
  /** Null when this build has no update channel. */
  getState(): Promise<AppUpdateState | null>;
  subscribe(handler: (state: AppUpdateState) => void): () => void;
  check(): Promise<void>;
  download(): Promise<void>;
  /** `now` restarts into the update; `on-quit` installs on the next normal quit. */
  install(mode: AppUpdateInstallMode): Promise<void>;
  /** Main asks the UI to show the update dialog (e.g. the app menu's Check for Updates). */
  onShowDialog(handler: () => void): () => void;
}

/** Why the desktop could not start. Codes are stable; wording belongs to the UI. */
export type BootFailureCode = "profile_invalid" | "remote_profile_required" | "startup_failed";

/** Desktop startup outcome. A failed boot still opens the main window on this state. */
export type BootState =
  | { kind: "ready" }
  | {
      kind: "failed";
      notice: { code: BootFailureCode; detail: string | null; profileUrl: string | null };
      /** `server_address` for address failures; never a switch to the embedded backend. */
      repair: "server_address" | "none";
      diagnostics: {
        version: string | null;
        commit: string;
        dirty: boolean;
        logsDir: string | null;
      };
    };
