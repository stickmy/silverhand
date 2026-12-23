import { useEffect, useState, type FormEvent, type JSX } from "react";
import {
  ArchiveIcon,
  GeneralSettingsIcon,
  InviteLinkIcon,
  LeaveIcon,
  MembersIcon,
  ShieldCheckIcon,
  UnarchiveIcon,
} from "@/icons";
import type { AgentCapability } from "@silverhand/shared";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input, Label } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { cn } from "@/lib/cn";
import { SidebarRow } from "@/components/layout/sidebar-shared";
import { getOptionalPlatform } from "@/platform";
import { InviteLinkManager } from "@/features/invites/invite-link-manager";
import { canManageWorkspaceInvites } from "@/features/invites/invite-permissions";
import { AgentPermissionsPanel } from "./agent-permissions-panel";
import { WorkspaceMembersPanel } from "./manage-members-popover";
import { HumanRolesPanel } from "./human-roles-panel";
import { ProjectSettingsNativeSheet } from "./project-settings-native-sheet";
import { useWorkspaceGeneralModel } from "./workspace-settings-model";
import type { WorkspaceCapabilities } from "./workspace-capabilities";
import { t } from "@/lib/i18n";

type SettingsSection = "general" | "members" | "invites" | "agents";
type PermissionTab = "agents" | "human";

const permissionTabs = (): { id: PermissionTab; label: string }[] => [
  { id: "agents", label: t("workspaces.agents2") },
  { id: "human", label: t("workspaces.humans2") },
];

interface WorkspaceSettingsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workspaceId: string | null;
  workspaceName: string | null;
  /** What the container HAS, not what it is (#task:2066): the Permission
   *  section, the rename form and the lifecycle / leave blocks each key on one
   *  of these facts. Derived by `workspaceCapabilities` — this dialog never sees
   *  a workspace kind. */
  capabilities: WorkspaceCapabilities;
  /** epoch ms when archived; null for active workspaces. */
  archivedAt: number | null;
  onDeleted?: () => void;
  /** Deep-link: open straight to a section. Defaults to 'general'. The
   *  unified "open settings → Agent 权限" entry (channel jump today, future
   *  capability_denied notification) passes 'agents' + a focus agent. */
  initialSection?: SettingsSection;
  focusAgentId?: string | null;
  highlightCapability?: AgentCapability | null;
}

const navItems = (): { id: SettingsSection; label: string; icon: typeof GeneralSettingsIcon }[] => [
  { id: "general", label: t("workspaces.general"), icon: GeneralSettingsIcon },
  { id: "members", label: t("workspaces.members"), icon: MembersIcon },
  { id: "invites", label: t("invites.title"), icon: InviteLinkIcon },
  { id: "agents", label: t("workspaces.permission"), icon: ShieldCheckIcon },
];

export function WorkspaceSettingsDialog(props: WorkspaceSettingsDialogProps): JSX.Element | null {
  const nativeSheet = getOptionalPlatform()?.projectSettingsSheet;
  if (nativeSheet) {
    return <ProjectSettingsNativeSheet sheet={nativeSheet} {...props} />;
  }

  return <WebWorkspaceSettingsDialog {...props} />;
}

function WebWorkspaceSettingsDialog({
  open,
  onOpenChange,
  workspaceId,
  workspaceName,
  capabilities,
  archivedAt,
  onDeleted,
  initialSection = "general",
  focusAgentId = null,
  highlightCapability = null,
}: WorkspaceSettingsDialogProps): JSX.Element {
  const [section, setSection] = useState<SettingsSection>(initialSection);
  // Sub-tab within the Permission section. Agent capabilities and human
  // roles are orthogonal permission models, so they live as sibling tabs
  // rather than one merged list. A deep-link that targets an agent
  // (focusAgentId) implies the Agents tab.
  const [permTab, setPermTab] = useState<PermissionTab>("agents");
  const [name, setName] = useState("");
  const [renameError, setRenameError] = useState<string | null>(null);
  const [confirmKind, setConfirmKind] = useState<"delete" | "leave" | null>(null);
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const general = useWorkspaceGeneralModel({
    workspaceId,
    workspaceName,
    archivedAt,
    onOpenChange,
    onDeleted,
  });
  const { canRename, canManageLifecycle, canLeave } = general.permissions;
  const { nameSettable, hasMembers, hasLifecycle } = capabilities;
  const { isArchived } = general;
  const canManageInvites = hasMembers && canManageWorkspaceInvites(general.viewerRole);
  // A container with no member set has no per-member permissions or invites to
  // show, and only owners/admins can manage invite links. Fall back to General
  // when a deep-linked or previously active section is unavailable.
  const visibleNavItems = navItems().filter((item) => {
    if (item.id === "general") return true;
    if (item.id === "invites") return canManageInvites;
    return hasMembers;
  });
  const invitesUnavailable =
    section === "invites" && !canManageInvites && !general.membersQuery.isLoading;
  const activeSection =
    (!hasMembers && section !== "general") || invitesUnavailable ? "general" : section;

  // Reset every time the dialog reopens for a (potentially different)
  // workspace.
  useEffect(() => {
    if (open) {
      setSection(hasMembers ? initialSection : "general");
      setPermTab("agents");
      setName(workspaceName ?? "");
      setRenameError(null);
      setConfirmKind(null);
      setConfirmError(null);
    }
  }, [open, workspaceId, workspaceName, initialSection, hasMembers]);

  const handleRename = async (e: FormEvent) => {
    e.preventDefault();
    setRenameError(null);
    const error = await general.rename(name);
    if (error) {
      setRenameError(error);
    }
  };

  const handleToggleArchive = general.toggleArchive;

  const openConfirm = (kind: "delete" | "leave") => {
    setConfirmError(null);
    setConfirmKind(kind);
  };

  const handleConfirmLifecycle = async () => {
    setConfirmError(null);
    try {
      if (confirmKind === "delete") {
        await general.deleteProject();
      } else if (confirmKind === "leave") {
        await general.leaveProject();
      }
      setConfirmKind(null);
    } catch (err) {
      setConfirmError(String(err));
    }
  };

  const renameDirty = name.trim() !== (workspaceName ?? "");
  const renameDisabled = !nameSettable || general.renamePending || !renameDirty || !workspaceId;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-4xl">
        <DialogHeader>
          <DialogTitle className="flex items-baseline gap-2">
            {t("workspaces.projectSettings")}
            {workspaceName ? (
              <span className="min-w-0 truncate text-sm font-normal text-text-muted">
                {workspaceName}
              </span>
            ) : null}
          </DialogTitle>
        </DialogHeader>

        {/* The only dialog body with a FIXED height, so it is the only one that
            can outgrow a top-anchored shell (#task:1829): a centred shell used
            to split the overflow across both edges, a top-anchored one puts all
            of it past the bottom — taking the footer with it. Capping against
            the viewport keeps 32rem as the intent and lets a short window
            shrink the body instead of hiding it. 65vh, not 70: the shell costs
            15vh above plus ~92px of chrome, so 65 keeps the footer on screen
            down to a ~460px-tall window — below that nothing in this app is
            usable anyway. */}
        <div data-project-settings-body className="flex h-[min(32rem,65vh)] gap-5">
          <nav data-project-settings-nav className="w-40 shrink-0">
            <ul className="flex flex-col gap-0.5">
              {visibleNavItems.map((item) => {
                const active = activeSection === item.id;
                const Icon = item.icon;
                return (
                  <SidebarRow
                    key={item.id}
                    icon={<Icon className="size-3.5 shrink-0" />}
                    title={item.label}
                    selected={active}
                    aria-current={active ? "page" : undefined}
                    onClick={() => setSection(item.id)}
                  />
                );
              })}
            </ul>
          </nav>

          <div className="scrollbar-hide -mx-3 -my-1 flex min-w-0 flex-1 flex-col overflow-y-auto px-3 py-1">
            {activeSection === "general" ? (
              <GeneralSection
                key={workspaceId}
                nameSettable={nameSettable}
                hasLifecycle={hasLifecycle}
                isArchived={isArchived}
                canRename={canRename}
                canManageLifecycle={canManageLifecycle}
                canLeave={canLeave}
                name={name}
                onNameChange={setName}
                onRename={handleRename}
                renameError={renameError}
                renameDisabled={renameDisabled}
                renamePending={general.renamePending}
                workspaceId={workspaceId}
                onToggleArchive={handleToggleArchive}
                archivePending={general.archivePending}
                onRequestDelete={() => openConfirm("delete")}
                deletePending={general.deletePending}
                onRequestLeave={() => openConfirm("leave")}
                leavePending={general.leavePending}
              />
            ) : activeSection === "members" && workspaceId ? (
              <WorkspaceMembersPanel
                key={workspaceId}
                workspaceId={workspaceId}
                onNavigate={() => onOpenChange(false)}
              />
            ) : activeSection === "invites" && workspaceId ? (
              <InviteLinkManager key={workspaceId} workspaceId={workspaceId} />
            ) : (
              <div className="flex flex-1 flex-col gap-4">
                {/* Permission sub-tabs: agent capabilities vs human roles.
                    Horizontal segmented control pinned above the active
                    panel. */}
                <div
                  role="tablist"
                  aria-label={t("workspaces.permissionTarget")}
                  className="flex shrink-0 items-center gap-1 border-b-(length:--control-border-width) border-border-subtle"
                >
                  {permissionTabs().map((tab) => {
                    const active = permTab === tab.id;
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        onClick={() => setPermTab(tab.id)}
                        className={cn(
                          "-mb-px border-b-2 px-3 py-1.5 text-sm transition-colors",
                          active
                            ? "border-border-focus font-medium text-text-primary"
                            : "border-transparent text-text-secondary hover:text-text-primary",
                        )}
                      >
                        {tab.label}
                      </button>
                    );
                  })}
                </div>

                {permTab === "agents" ? (
                  <AgentPermissionsPanel
                    workspaceId={workspaceId}
                    focusAgentId={focusAgentId}
                    highlightCapability={highlightCapability}
                  />
                ) : (
                  <HumanRolesPanel workspaceId={workspaceId} />
                )}
              </div>
            )}
          </div>
        </div>
      </DialogContent>
      <ConfirmDialog
        open={confirmKind === "delete"}
        onOpenChange={(next) => {
          if (!next) {
            setConfirmKind(null);
            setConfirmError(null);
          }
        }}
        title={t("workspaces.deleteProject")}
        description={t("workspaces.allChannelsThreadsAnd")}
        confirmLabel={t("workspaces.deletePermanently")}
        pendingLabel={t("workspaces.deleting")}
        variant="destructive"
        pending={general.deletePending}
        error={confirmError}
        onConfirm={handleConfirmLifecycle}
      />
      <ConfirmDialog
        open={confirmKind === "leave"}
        onOpenChange={(next) => {
          if (!next) {
            setConfirmKind(null);
            setConfirmError(null);
          }
        }}
        title={t("workspaces.leaveTitle", { name: workspaceName ?? "" })}
        description={t("workspaces.youLeaveThisProject")}
        confirmLabel={t("workspaces.leaveProject")}
        pendingLabel={t("workspaces.leaving")}
        variant="primary"
        confirmIcon={<LeaveIcon className="size-3.5" />}
        pending={general.leavePending}
        error={confirmError}
        onConfirm={handleConfirmLifecycle}
      />
    </Dialog>
  );
}

interface GeneralSectionProps {
  /** Structural: the name is the user's to set (false = derived from the owning
   *  agent). Orthogonal to `canRename`, which is the viewer's role. */
  nameSettable: boolean;
  /** Structural: the container has its own archive / delete / leave doors. */
  hasLifecycle: boolean;
  isArchived: boolean;
  /** Viewer may rename (owner|admin). When false, Name is shown read-only. */
  canRename: boolean;
  /** Viewer may archive/delete (owner). When false, both blocks are hidden. */
  canManageLifecycle: boolean;
  name: string;
  onNameChange: (v: string) => void;
  onRename: (e: FormEvent) => void;
  renameError: string | null;
  renameDisabled: boolean;
  renamePending: boolean;
  workspaceId: string | null;
  onToggleArchive: () => void;
  archivePending: boolean;
  onRequestDelete: () => void;
  deletePending: boolean;
  canLeave: boolean;
  onRequestLeave: () => void;
  leavePending: boolean;
}

function GeneralSection({
  nameSettable,
  hasLifecycle,
  isArchived,
  canRename,
  canManageLifecycle,
  name,
  onNameChange,
  onRename,
  renameError,
  renameDisabled,
  renamePending,
  workspaceId,
  onToggleArchive,
  archivePending,
  onRequestDelete,
  deletePending,
  canLeave,
  onRequestLeave,
  leavePending,
}: GeneralSectionProps): JSX.Element {
  // A derived name is immutable (it follows its agent); a settable one is
  // editable only for owner|admin. Everyone else sees the name read-only — the
  // value is still worth showing, but there is no Save affordance that would
  // 403.
  const nameEditable = nameSettable && canRename;

  return (
    <div className="flex flex-col gap-4">
      {!nameSettable ? (
        <p className="text-xs text-text-muted">
          {/* The one producer of a non-settable name today is an agent space, so
           * this says WHY it is fixed: the name IS its agent's handle, which the
           * agent cannot change either (#task:2044 — the space reads as its
           * agent's name). A second producer must carry its own reason. */}
          {t("workspaces.anAgentSpaceTakes")}
        </p>
      ) : null}

      {nameEditable ? (
        <form onSubmit={onRename} className="flex flex-col gap-1.5">
          <Label htmlFor="workspace-settings-name">{t("workspaces.name")}</Label>
          <div className="flex gap-2">
            <Input
              id="workspace-settings-name"
              value={name}
              onChange={(e) => onNameChange(e.target.value)}
              placeholder={t("workspaces.myFrontend")}
              autoFocus
              className="transition-colors hover:border-(--border-control-hover)"
            />
            <Button type="submit" variant="primary" disabled={renameDisabled}>
              {renamePending ? t("workspaces.saving") : t("common.save")}
            </Button>
          </div>
          {renameError ? <div className="text-xs text-error">{renameError}</div> : null}
        </form>
      ) : (
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="workspace-settings-name">{t("workspaces.name")}</Label>
          <Input
            id="workspace-settings-name"
            value={name}
            readOnly
            onFocus={(e) => e.currentTarget.select()}
          />
        </div>
      )}

      {hasLifecycle && canManageLifecycle ? (
        <>
          {/* Archive + Delete are owner-only administrative ACTIONS (gated on
              canManageLifecycle). Unlike Name, they carry no read value for a
              viewer who can't perform them — a disabled button + "owner required"
              caption would be pure noise and a false affordance — so they are
              hidden entirely rather than shown disabled (#task:1772).

              Administrative blocks are static panels, not controls: the only
              affordance is the Button inside, so neither this one nor the
              Delete block below reacts to hover (shiki 2026-07-27 — Archive
              used to light up its border while Delete stayed inert). A hover
              frame on a whole panel promises a click the panel does not
              honour, and the Delete block's `border-error/30` is identity
              (danger tint) that hover must not recolour anyway. */}
          <div
            data-project-settings-panel
            className="flex items-center justify-between gap-3 rounded-(--control-radius) border-(length:--control-border-width) border-border bg-bg-elevated/40 p-3"
          >
            <span className="text-sm font-medium text-text-primary">
              {isArchived ? t("common.archived") : t("workspaces.archiveProject")}
            </span>
            <Button
              type="button"
              variant="neutral"
              onClick={onToggleArchive}
              disabled={!workspaceId || archivePending}
            >
              {isArchived ? (
                <>
                  <UnarchiveIcon className="mr-1.5 size-3.5" />
                  {archivePending ? t("workspaces.working") : t("workspaces.unarchive")}
                </>
              ) : (
                <>
                  <ArchiveIcon className="mr-1.5 size-3.5" />
                  {archivePending ? t("workspaces.working") : t("workspaces.archive")}
                </>
              )}
            </Button>
          </div>

          <div
            data-project-settings-panel
            className="flex items-center justify-between gap-3 rounded-(--control-radius) border-(length:--control-border-width) border-border bg-bg-elevated/40 p-3"
          >
            <span className="text-sm font-medium text-text-primary">
              {t("workspaces.deleteProject")}
            </span>
            <Button
              type="button"
              variant="destructive-outline"
              onClick={onRequestDelete}
              disabled={!workspaceId || deletePending}
            >
              {deletePending ? t("workspaces.deleting") : t("workspaces.delete")}
            </Button>
          </div>
        </>
      ) : null}

      {/* Leave is the member/admin counterpart of the owner's Delete — the two
          are complementary over any role, so exactly one shows. Consequence
          copy is disclosed on the confirmation dialog rather than permanently
          under the row. Owner never reaches here (canLeave is false for owner). */}
      {hasLifecycle && canLeave ? (
        <div
          data-project-settings-panel
          className="flex items-center justify-between gap-3 rounded-(--control-radius) border-(length:--control-border-width) border-border bg-bg-elevated/40 p-3"
        >
          <span className="text-sm font-medium text-text-primary">
            {t("workspaces.leaveProject")}
          </span>
          <Button
            type="button"
            variant="neutral"
            onClick={onRequestLeave}
            disabled={!workspaceId || leavePending}
          >
            <LeaveIcon className="mr-1.5 size-3.5" />
            {leavePending ? t("workspaces.leaving") : t("workspaces.leave")}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
