import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { t } from "@/lib/i18n";
import { InviteLinkManager } from "./invite-link-manager";

export function InviteLinkDialog({
  open,
  onOpenChange,
  workspaceId,
  conversationId = null,
  targetLabel,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workspaceId: string;
  conversationId?: string | null;
  targetLabel?: string;
}): JSX.Element {
  const title = conversationId ? t("invites.channelTitle") : t("invites.projectTitle");
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{targetLabel ? `${title} · ${targetLabel}` : title}</DialogTitle>
          <DialogDescription>{t("invites.emptyHint")}</DialogDescription>
        </DialogHeader>
        <div className="pt-2">
          <InviteLinkManager workspaceId={workspaceId} conversationId={conversationId} hideHeader />
        </div>
      </DialogContent>
    </Dialog>
  );
}
