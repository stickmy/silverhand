import type { ReactNode } from "react";
import { AttachmentIcon, CloseIcon } from "@/icons";
import type { ArtifactPendingAttachment } from "@/features/artifacts/model/comment-draft-cache";
import { ApiError } from "@/lib/api";
import { describeApiError, parseApiErrorBody } from "@/lib/api-error-message";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";

export function describeArtifactActionError(err: unknown, actionLabel: string): string {
  return describeApiError(err, {
    backendUnreachableMessage: t("common.unreachable"),
    fallbackMessage: t("common.somethingWrong"),
    actionLabel,
  });
}

export function describeArtifactErrorDetail(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.kind === "backend_unreachable") {
      return t("common.unreachable");
    }
    const parsed = parseApiErrorBody(err.body);
    if (parsed.detail) {
      return parsed.code ? `${parsed.detail} (${parsed.code})` : parsed.detail;
    }
    const statusText = err.statusText.trim();
    return statusText ? `HTTP ${err.status} ${statusText}` : `HTTP ${err.status}`;
  }
  if (err instanceof Error && err.message.trim()) {
    return err.message.trim();
  }
  return t("common.somethingWrong");
}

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
