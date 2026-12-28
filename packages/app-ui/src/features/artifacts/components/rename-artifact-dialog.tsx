import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useRenameArtifact } from "@/features/artifacts/hooks/use-artifacts";
import { t } from "@/lib/i18n";
import { toast } from "@/lib/toast";
import { describeArtifactActionError } from "./artifact-composer-primitives";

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
}): JSX.Element {
  const [title, setTitle] = useState(currentTitle);
  const inputRef = useRef<HTMLInputElement>(null);
  const renameMutation = useRenameArtifact();

  useEffect(() => {
    if (!open) return;
    setTitle(currentTitle);
    const id = window.requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });
    return () => window.cancelAnimationFrame(id);
  }, [open, currentTitle]);

  const trimmed = title.trim();
  const canSubmit =
    trimmed.length > 0 &&
    trimmed.length <= ARTIFACT_TITLE_MAX_CHARS &&
    trimmed !== currentTitle.trim() &&
    !renameMutation.isPending;

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    if (!canSubmit) return;
    renameMutation.mutate(
      { artifactId, title: trimmed },
      {
        onSuccess: () => {
          toast.success(t("conversationShell.artifactRenamed"));
          onOpenChange(false);
        },
        onError: (err) => {
          toast.error(describeArtifactActionError(err, t("conversationShell.artifactRename")));
        },
      },
    );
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
