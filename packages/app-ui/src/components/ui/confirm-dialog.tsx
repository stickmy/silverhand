import { useEffect, useRef, useState, type JSX, type ReactNode, type RefObject } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { SpinnerIcon, WarningIcon } from "@/icons";
import { t } from "@/lib/i18n";
import { toast } from "@/lib/toast";
import { getOptionalPlatform } from "@/platform";

type NativeConfirmPhase =
  | "idle"
  | "presenting"
  | "confirming"
  | "awaiting_promise"
  | "pending"
  | "settled";

export interface ConfirmDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  /** Plain description paragraph rendered on both web and native alert. */
  description?: string;
  /** Fact bullets rendered as a list on web and joined with `• ` lines on native. */
  bullets?: readonly string[];
  /** Wraps `bullets` in the tinted warning box on web (e.g. runtime switch). */
  bulletsTone?: "default" | "warning";
  /** Renders the web dialog title in error tone with a leading warning glyph. */
  warningTitle?: boolean;
  confirmLabel: string;
  pendingLabel?: string;
  cancelLabel?: string;
  variant?: "primary" | "destructive";
  /** Optional leading icon on the web confirm button (replaced by spinner while pending). */
  confirmIcon?: ReactNode;
  confirmAriaLabel?: string;
  confirmDisabled?: boolean;
  pending?: boolean;
  error?: string | null;
  /** Restores focus when a programmatically opened web dialog closes. */
  returnFocusRef?: RefObject<HTMLElement | null>;
  onConfirm: () => void | Promise<unknown>;
}

function buildNativeMessage(description?: string, bullets?: readonly string[]): string | undefined {
  const bulletText =
    bullets && bullets.length > 0 ? bullets.map((line) => `• ${line}`).join("\n") : undefined;

  if (description && bulletText) {
    return `${description}\n\n${bulletText}`;
  }

  return description ?? bulletText;
}

/**
 * Single confirmation primitive across platforms: renders a native system alert
 * (`UIAlertController` on iOS) when the host platform provides `confirmDialog`,
 * and falls back to the web `<Dialog>` on desktop/browser. Callers declare copy,
 * state, and `onConfirm` once without platform branching.
 */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  bullets,
  bulletsTone = "default",
  warningTitle = false,
  confirmLabel,
  pendingLabel,
  cancelLabel,
  variant = "primary",
  confirmIcon,
  confirmAriaLabel,
  confirmDisabled = false,
  pending = false,
  error = null,
  returnFocusRef,
  onConfirm,
}: ConfirmDialogProps): JSX.Element | null {
  const confirmDialog = getOptionalPlatform()?.confirmDialog;
  const resolvedCancelLabel = cancelLabel ?? t("common.cancel");
  const [nativePhase, setNativePhase] = useState<NativeConfirmPhase>("idle");

  const mountedRef = useRef(true);
  const presentedRef = useRef(false);
  const latestRef = useRef({
    title,
    message: buildNativeMessage(description, bullets),
    confirmLabel,
    cancelLabel: resolvedCancelLabel,
    destructive: variant === "destructive",
    onConfirm,
    onOpenChange,
  });
  latestRef.current = {
    title,
    message: buildNativeMessage(description, bullets),
    confirmLabel,
    cancelLabel: resolvedCancelLabel,
    destructive: variant === "destructive",
    onConfirm,
    onOpenChange,
  };

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!confirmDialog) {
      return;
    }
    if (!open) {
      presentedRef.current = false;
      setNativePhase((prev) => (prev === "idle" ? prev : "idle"));
      return;
    }
    if (presentedRef.current) {
      return;
    }

    presentedRef.current = true;
    setNativePhase("presenting");
    const snap = latestRef.current;

    void confirmDialog
      .show({
        title: snap.title,
        message: snap.message,
        confirmLabel: snap.confirmLabel,
        cancelLabel: snap.cancelLabel,
        destructive: snap.destructive,
      })
      .then((confirmed) => {
        if (!mountedRef.current) {
          return;
        }
        if (!confirmed) {
          presentedRef.current = false;
          setNativePhase("idle");
          latestRef.current.onOpenChange(false);
          return;
        }

        // System alerts dismiss immediately on tap, so track the caller's
        // async result afterwards: surface `error` via toast and close `open`
        // once settled so callers never stay stuck open after failure.
        const result = latestRef.current.onConfirm();
        if (result && typeof (result as PromiseLike<unknown>).then === "function") {
          setNativePhase("awaiting_promise");
          void Promise.resolve(result).finally(() => {
            if (mountedRef.current) {
              setNativePhase("settled");
            }
          });
        } else {
          setNativePhase("confirming");
        }
      })
      .catch(() => {
        presentedRef.current = false;
        if (mountedRef.current) {
          setNativePhase("idle");
          latestRef.current.onOpenChange(false);
        }
      });
  }, [confirmDialog, open]);

  useEffect(() => {
    if (!confirmDialog || !open) {
      return;
    }

    if (nativePhase === "confirming") {
      if (error) {
        toast.error(error);
        presentedRef.current = false;
        setNativePhase("idle");
        latestRef.current.onOpenChange(false);
      } else if (pending) {
        setNativePhase("pending");
      } else {
        presentedRef.current = false;
        setNativePhase("idle");
        latestRef.current.onOpenChange(false);
      }
      return;
    }

    if (nativePhase === "pending") {
      if (error) {
        toast.error(error);
        presentedRef.current = false;
        setNativePhase("idle");
        latestRef.current.onOpenChange(false);
      } else if (!pending) {
        presentedRef.current = false;
        setNativePhase("idle");
        latestRef.current.onOpenChange(false);
      }
      return;
    }

    if (nativePhase === "settled") {
      if (error) {
        toast.error(error);
      }
      presentedRef.current = false;
      setNativePhase("idle");
      latestRef.current.onOpenChange(false);
    }
  }, [confirmDialog, open, nativePhase, pending, error]);

  if (confirmDialog) {
    return null;
  }

  return (
    <Dialog open={open} onOpenChange={(next) => (pending ? undefined : onOpenChange(next))}>
      <DialogContent
        className="max-w-md"
        onCloseAutoFocus={
          returnFocusRef
            ? (e) => {
                const el = returnFocusRef.current;
                if (el) {
                  e.preventDefault();
                  el.focus({ preventScroll: true });
                }
              }
            : undefined
        }
      >
        <DialogHeader>
          <DialogTitle className={warningTitle ? "flex items-center gap-2 text-error" : undefined}>
            {warningTitle ? <WarningIcon className="size-4" /> : null}
            {title}
          </DialogTitle>
          {description ? (
            <DialogDescription className="text-sm leading-relaxed text-text-muted">
              {description}
            </DialogDescription>
          ) : null}
          {bullets && bullets.length > 0 && bulletsTone === "default" ? (
            <DialogDescription asChild>
              <ul className="mt-1 flex list-disc flex-col gap-1 pl-4">
                {bullets.map((fact) => (
                  <li key={fact}>{fact}</li>
                ))}
              </ul>
            </DialogDescription>
          ) : null}
        </DialogHeader>

        {bullets && bullets.length > 0 && bulletsTone === "warning" ? (
          <div className="rounded-(--control-radius) bg-(--warning-surface) px-3 py-2.5">
            <DialogDescription asChild className="text-sm leading-relaxed text-text-primary">
              <ul className="list-disc list-inside space-y-1">
                {bullets.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            </DialogDescription>
          </div>
        ) : null}

        {error ? (
          <p className="text-xs text-error" role="alert">
            {error}
          </p>
        ) : null}

        <DialogFooter>
          <Button
            type="button"
            variant="cancel"
            onClick={() => onOpenChange(false)}
            disabled={pending}
          >
            {resolvedCancelLabel}
          </Button>
          <Button
            type="button"
            variant={variant}
            className={confirmIcon ? "gap-2" : undefined}
            onClick={() => void onConfirm()}
            disabled={pending || confirmDisabled}
            aria-label={confirmAriaLabel}
          >
            {confirmIcon ? (
              pending ? (
                <SpinnerIcon className="size-3.5 animate-spin" />
              ) : (
                confirmIcon
              )
            ) : null}
            {pending && pendingLabel ? pendingLabel : confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
