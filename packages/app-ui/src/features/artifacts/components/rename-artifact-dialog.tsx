import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CreateSheetEvent, CreateSheetState } from "@silverhand/client";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useNativeSheetBridge } from "@/components/ui/native-sheet-bridge";
import { useRenameArtifact } from "@/features/artifacts/hooks/use-artifacts";
import { t, useLocale } from "@/lib/i18n";
import { toast } from "@/lib/toast";
import { getOptionalPlatform } from "@/platform";
import { describeArtifactActionError } from "@/features/artifacts/model/artifact-errors";

const ARTIFACT_TITLE_MAX_CHARS = 200;

export function RenameArtifactDialog({
  open,
  onOpenChange,
  artifactId,
  currentTitle,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  artifactId: string;
  currentTitle: string;
}): JSX.Element | null {
  const locale = useLocale();
  const createSheet = getOptionalPlatform()?.createSheet;
  const [title, setTitle] = useState(currentTitle);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const renameMutation = useRenameArtifact();

  useEffect(() => {
    if (!open) return;
    setTitle(currentTitle);
    setError(null);
    if (createSheet) return;
    const id = window.requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });
    return () => window.cancelAnimationFrame(id);
  }, [open, currentTitle, createSheet]);

  const trimmed = title.trim();
  const canSubmit =
    trimmed.length > 0 &&
    trimmed.length <= ARTIFACT_TITLE_MAX_CHARS &&
    trimmed !== currentTitle.trim() &&
    !renameMutation.isPending;

  const submitTitle = useCallback(
    (rawTitle: string) => {
      const next = rawTitle.trim();
      if (
        !next ||
        next.length > ARTIFACT_TITLE_MAX_CHARS ||
        next === currentTitle.trim() ||
        renameMutation.isPending
      ) {
        return;
      }
      setError(null);
      renameMutation.mutate(
        { artifactId, title: next },
        {
          onSuccess: () => {
            toast.success(t("conversationShell.artifactRenamed"));
            onOpenChange(false);
          },
          onError: (err) => {
            const msg = describeArtifactActionError(err, t("conversationShell.artifactRename"));
            setError(msg);
            if (!createSheet) {
              toast.error(msg);
            }
          },
        },
      );
    },
    [artifactId, createSheet, currentTitle, onOpenChange, renameMutation],
  );

  const sheetState = useMemo<CreateSheetState | null>(() => {
    void locale;
    if (!createSheet || !open) return null;
    return {
      kind: "rename-artifact",
      title: t("conversationShell.artifactRenameTitle"),
      cancelLabel: t("common.cancel"),
      submitLabel: t("common.save"),
      submittingLabel: t("common.save"),
      submitting: renameMutation.isPending,
      canSubmit,
      nameField: {
        label: "",
        placeholder: t("conversationShell.artifactRenamePlaceholder"),
        value: title,
        maxLength: ARTIFACT_TITLE_MAX_CHARS,
      },
      error: error ?? undefined,
    };
  }, [canSubmit, createSheet, error, locale, open, renameMutation.isPending, title]);

  const handleNativeEvent = (event: CreateSheetEvent): void => {
    if (event.kind === "nameChange") {
      setTitle(event.value);
      if (error) setError(null);
    } else if (event.kind === "submit") {
      setTitle(event.name);
      submitTitle(event.name);
    } else if (event.kind === "dismiss") {
      onOpenChange(false);
    }
  };

  if (useNativeSheetBridge(createSheet, open, sheetState, handleNativeEvent)) {
    return null;
  }

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    submitTitle(title);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>{t("conversationShell.artifactRenameTitle")}</DialogTitle>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="flex flex-col gap-(--space-surface)">
          <Input
            ref={inputRef}
            value={title}
            maxLength={ARTIFACT_TITLE_MAX_CHARS}
            onChange={(e) => setTitle(e.target.value)}
            placeholder={t("conversationShell.artifactRenamePlaceholder")}
            aria-label={t("conversationShell.artifactRenameTitle")}
            disabled={renameMutation.isPending}
          />
          <DialogFooter>
            <Button
              type="button"
              variant="cancel"
              size="sm"
              onClick={() => onOpenChange(false)}
              disabled={renameMutation.isPending}
            >
              {t("common.cancel")}
            </Button>
            <Button type="submit" variant="primary" size="sm" disabled={!canSubmit}>
              {t("common.save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
