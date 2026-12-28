import { useLayoutEffect, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { AttachmentIcon, CloseIcon, MentionIcon } from "@/icons";
import type { ArtifactPendingAttachment } from "@/features/artifacts/model/comment-draft-cache";
import { COMPOSER_TOOL_CLASS } from "@/features/messages/components/composer";
import { PickerMenu } from "@/features/messages/components/composer-picker-menu";
import type { PickerItem } from "@/features/messages/model/composer-picker";
import type { PickerView } from "@/features/messages/model/composer-picker-rows";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";

export function ArtifactComposerShell({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}): JSX.Element {
  return (
    <div
      data-composer-shell
      className={cn(
        "flex flex-col overflow-hidden rounded-(--control-radius) border border-border-subtle bg-(--composer-bg) focus-within:border-border-focus",
        className,
      )}
    >
      {children}
    </div>
  );
}

export function ArtifactMentionButton({
  onClick,
  disabled,
  iconClassName = "size-4",
}: {
  onClick: () => void;
  disabled?: boolean;
  iconClassName?: string;
}): JSX.Element {
  return (
    <button
      type="button"
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
      disabled={disabled}
      title={t("messages.mentionAMember")}
      aria-label={t("messages.mentionAMember")}
      data-composer-tool="mention"
      className={COMPOSER_TOOL_CLASS}
    >
      <MentionIcon className={iconClassName} aria-hidden />
    </button>
  );
}

const PICKER_WIDTH = 256;
const PICKER_MARGIN = 8;
const PICKER_GAP = 6;
const PICKER_MIN_ABOVE = 220;

interface PortalAnchorStyle {
  left: number;
  top?: number;
  bottom?: number;
}

/**
 * Portals `PickerMenu` to `document.body` anchored to an artifact composer's
 * frame so it escapes `overflow-hidden` / `overflow-y-auto` ancestors, clamps
 * horizontally inside narrow drawers, and flips below near the top edge.
 */
export function ArtifactMentionPickerPortal({
  open,
  anchorRef,
  view,
  active,
  onPick,
  onHover,
  agentAvatarUrls,
  humanAvatarUrls,
}: {
  open: boolean;
  anchorRef: RefObject<HTMLElement | null>;
  view: PickerView;
  active: number;
  onPick: (item: PickerItem) => void;
  onHover: (index: number) => void;
  agentAvatarUrls: Map<string, string | null>;
  humanAvatarUrls: Map<string, string | null>;
}): JSX.Element | null {
  const [pos, setPos] = useState<PortalAnchorStyle | null>(null);

  useLayoutEffect(() => {
    if (!open) {
      setPos(null);
      return;
    }
    const update = () => {
      const el = anchorRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const width = Math.min(PICKER_WIDTH, vw - PICKER_MARGIN * 2);
      const left = Math.min(
        Math.max(PICKER_MARGIN, rect.left),
        Math.max(PICKER_MARGIN, vw - width - PICKER_MARGIN),
      );
      const spaceAbove = rect.top - PICKER_GAP - PICKER_MARGIN;
      const spaceBelow = vh - rect.bottom - PICKER_GAP - PICKER_MARGIN;
      const placeAbove = spaceAbove >= PICKER_MIN_ABOVE || spaceAbove >= spaceBelow;
      if (placeAbove) {
        setPos({ left, bottom: Math.max(PICKER_MARGIN, vh - rect.top + PICKER_GAP) });
      } else {
        setPos({ left, top: Math.max(PICKER_MARGIN, rect.bottom + PICKER_GAP) });
      }
    };
    update();
    window.addEventListener("resize", update);
    document.addEventListener("scroll", update, true);
    return () => {
      window.removeEventListener("resize", update);
      document.removeEventListener("scroll", update, true);
    };
  }, [open, anchorRef, view.rows.length]);

  if (!open || !pos) return null;

  return createPortal(
    <div
      style={{
        position: "fixed",
        left: pos.left,
        ...(pos.bottom !== undefined ? { bottom: pos.bottom } : { top: pos.top }),
      }}
      className="z-(--z-popover-nested) w-64 max-w-[calc(100vw-16px)]"
    >
      <PickerMenu
        view={view}
        active={active}
        onPick={onPick}
        onHover={onHover}
        agentAvatarUrls={agentAvatarUrls}
        humanAvatarUrls={humanAvatarUrls}
        className="static mb-0 w-full"
      />
    </div>,
    document.body,
  );
}

export function ArtifactPendingAttachments({
  attachments,
  onRemove,
  className,
}: {
  attachments: readonly ArtifactPendingAttachment[];
  onRemove: (id: string) => void;
  className?: string;
}): JSX.Element | null {
  if (attachments.length === 0) return null;

  const removeLabel = t("messages.removeAttachment");

  return (
    <div className={cn("flex flex-wrap gap-1.5 px-3 pt-2.5", className)}>
      {attachments.map((att) =>
        att.previewUrl ? (
          <div
            key={att.id}
            className="relative overflow-hidden rounded-(--chip-radius) border border-border-subtle bg-bg-inset"
          >
            <img src={att.previewUrl} alt={att.filename} className="size-11 object-cover" />
            <button
              type="button"
              onClick={() => onRemove(att.id)}
              className="absolute top-0.5 right-0.5 flex size-4 items-center justify-center rounded-full bg-bg-floating/90 text-text-primary shadow-xs hover:bg-bg-hover focus-outline"
              aria-label={removeLabel}
            >
              <CloseIcon className="size-2.5" aria-hidden />
            </button>
          </div>
        ) : (
          <div
            key={att.id}
            className="inline-flex max-w-full items-center gap-1.5 rounded-(--chip-radius) border border-border-subtle bg-bg-inset py-1 pl-2 pr-1 text-(length:--text-meta) text-text-secondary"
            title={att.filename}
          >
            <AttachmentIcon className="size-3 shrink-0 text-text-muted" aria-hidden />
            <span className="max-w-36 truncate">{att.filename}</span>
            <button
              type="button"
              onClick={() => onRemove(att.id)}
              className="flex size-4 shrink-0 items-center justify-center rounded-full text-text-muted hover:bg-bg-hover hover:text-text-primary focus-outline"
              aria-label={removeLabel}
            >
              <CloseIcon className="size-2.5" aria-hidden />
            </button>
          </div>
        ),
      )}
    </div>
  );
}
