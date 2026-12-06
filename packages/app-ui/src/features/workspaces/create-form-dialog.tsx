import { useEffect, useMemo, useRef, type FormEvent, type JSX } from "react";
import type { CreateSheetEvent, CreateSheetMember, CreateSheetState } from "@silverhand/client";
import type { ConversationVisibility } from "@silverhand/shared";
import { CloseIcon, type LockIcon } from "@/icons";
import { iconMarkup } from "@/components/layout/native-page-bar";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input, Label } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { t, useLocale } from "@/lib/i18n";
import { getOptionalPlatform } from "@/platform";
import {
  NameAvailabilityHint,
  NameCheckingIcon,
  type useNameAvailability,
} from "@/features/identity/use-name-availability";
import { MemberPicker, type MemberPickerCandidate } from "./agent-picker";

type NameAvailabilityState = ReturnType<typeof useNameAvailability>;

export interface CreateFormDialogProps {
  kind: "new-project" | "new-channel";
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDismiss?: () => void;
  title: string;
  subtitle?: string;
  nameField: {
    id: string;
    label: string;
    required?: boolean;
    placeholder: string;
    value: string;
    onChange: (value: string) => void;
    availability?: NameAvailabilityState;
  };
  visibility?: {
    label: string;
    ariaLabel: string;
    value: ConversationVisibility;
    onChange: (value: ConversationVisibility) => void;
    options: ReadonlyArray<{
      value: ConversationVisibility;
      label: string;
      icon: typeof LockIcon;
    }>;
  };
  members?: {
    id: string;
    label: string;
    emptyLabel: string;
    selectPlaceholder: string;
    addMorePlaceholder: string;
    allSelectedText?: string;
    clearAriaLabel?: string;
    candidates: MemberPickerCandidate[];
    selected: string[];
    onChange: (ids: string[]) => void;
  };
  error: string | null;
  submitting: boolean;
  submitDisabled?: boolean;
  submitLabel: string;
  submittingLabel: string;
  onSubmit: (rawName: string) => void | Promise<void>;
}

/**
 * Unified create-resource form surface: presents a native SwiftUI `Form` sheet
 * when the host provides `createSheet` (iOS), and renders the web `<Dialog>`
 * form on desktop/browser. Business dialogs own only domain state, validation,
 * and mutation submission.
 */
export function CreateFormDialog({
  kind,
  open,
  onOpenChange,
  onDismiss,
  title,
  subtitle,
  nameField,
  visibility,
  members,
  error,
  submitting,
  submitDisabled = false,
  submitLabel,
  submittingLabel,
  onSubmit,
}: CreateFormDialogProps): JSX.Element | null {
  const createSheet = getOptionalPlatform()?.createSheet;
  const locale = useLocale();
  const ownsSheetRef = useRef(false);
  const lastSerializedRef = useRef<string | null>(null);

  const sheetMembers = useMemo(
    () => (createSheet && members ? memberCandidatesToSheetMembers(members.candidates) : []),
    [createSheet, members],
  );

  const serialized = useMemo(() => {
    void locale;
    if (!createSheet || !open) {
      return null;
    }

    const state: CreateSheetState = {
      kind,
      title,
      subtitle,
      cancelLabel: t("common.cancel"),
      submitLabel,
      submittingLabel,
      submitting,
      canSubmit: !submitDisabled,
      nameField: {
        label: nameField.label,
        placeholder: nameField.placeholder,
        value: nameField.value,
        checking: nameField.availability?.status === "checking",
        hint: nameField.availability?.message
          ? { text: nameField.availability.message, tone: "error" }
          : undefined,
      },
      ...(visibility
        ? {
            visibility: {
              label: visibility.label,
              selected: visibility.value,
              options: visibility.options.map((opt) => ({
                id: opt.value,
                label: opt.label,
                icon: iconMarkup(opt.icon),
              })),
            },
          }
        : {}),
      ...(members
        ? {
            members: {
              label: members.label,
              actionLabel:
                members.selected.length === 0
                  ? members.selectPlaceholder
                  : members.addMorePlaceholder,
              pickerTitle: members.label,
              searchPlaceholder: t("conversationShell.searchMembers"),
              emptyLabel: members.emptyLabel,
              clearLabel: t("computers.clearAll"),
              doneLabel: t("tasks.done"),
              candidates: sheetMembers,
              selectedIds: members.selected,
            },
          }
        : {}),
      error: error ?? undefined,
    };

    return JSON.stringify(state);
  }, [
    createSheet,
    open,
    locale,
    kind,
    title,
    subtitle,
    submitLabel,
    submittingLabel,
    submitting,
    submitDisabled,
    nameField.label,
    nameField.placeholder,
    nameField.value,
    nameField.availability?.status,
    nameField.availability?.message,
    visibility,
    members,
    sheetMembers,
    error,
  ]);

  const handlersRef = useRef({
    onNameChange: nameField.onChange,
    onNameBlur: nameField.availability?.markTouched,
    onVisibilityChange: visibility?.onChange,
    onMembersChange: members?.onChange,
    onSubmit,
    onDismiss: onDismiss ?? (() => onOpenChange(false)),
  });
  handlersRef.current = {
    onNameChange: nameField.onChange,
    onNameBlur: nameField.availability?.markTouched,
    onVisibilityChange: visibility?.onChange,
    onMembersChange: members?.onChange,
    onSubmit,
    onDismiss: onDismiss ?? (() => onOpenChange(false)),
  };

  useEffect(() => {
    if (!createSheet) {
      return;
    }
    if (!open || serialized === null) {
      // Only hide when THIS mounted instance opened the sheet, so sibling
      // create dialogs mounted together never close each other.
      if (ownsSheetRef.current) {
        ownsSheetRef.current = false;
        lastSerializedRef.current = null;
        void createSheet.hide();
      }
      return;
    }
    if (lastSerializedRef.current === serialized) {
      return;
    }

    ownsSheetRef.current = true;
    lastSerializedRef.current = serialized;
    void createSheet.show(JSON.parse(serialized) as CreateSheetState);
  }, [createSheet, open, serialized]);

  useEffect(() => {
    if (!createSheet || !open) {
      return;
    }

    let unsubscribe: (() => void) | null = null;
    let disposed = false;

    const handleEvent = (event: CreateSheetEvent): void => {
      if (disposed) {
        return;
      }
      const handlers = handlersRef.current;
      if (event.kind === "nameChange") {
        handlers.onNameChange(event.value);
      } else if (event.kind === "nameBlur") {
        handlers.onNameBlur?.();
      } else if (event.kind === "visibilityChange") {
        if (event.id === "private" || event.id === "public") {
          handlers.onVisibilityChange?.(event.id);
        }
      } else if (event.kind === "membersChange") {
        handlers.onMembersChange?.(event.ids);
      } else if (event.kind === "submit") {
        handlers.onNameChange(event.name);
        void handlers.onSubmit(event.name);
      } else if (event.kind === "dismiss") {
        handlers.onDismiss();
      }
    };

    void createSheet.subscribe(handleEvent).then((off) => {
      if (disposed) {
        off();
      } else {
        unsubscribe = off;
      }
    });

    return () => {
      disposed = true;
      unsubscribe?.();
    };
  }, [createSheet, open]);

  useEffect(() => {
    return () => {
      if (createSheet && ownsSheetRef.current) {
        ownsSheetRef.current = false;
        lastSerializedRef.current = null;
        void createSheet.hide();
      }
    };
  }, [createSheet]);

  if (createSheet) {
    return null;
  }

  const handleSubmit = (e: FormEvent): void => {
    e.preventDefault();
    void onSubmit(nameField.value);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent {...(subtitle ? {} : { "aria-describedby": undefined })}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {subtitle ? <DialogDescription>{subtitle}</DialogDescription> : null}
        </DialogHeader>

        <form onSubmit={handleSubmit} className="flex flex-col gap-3">
          <div className="flex flex-col gap-1.5">
            <Label
              htmlFor={nameField.id}
              required={nameField.required}
              className={nameField.required ? "font-semibold" : undefined}
            >
              {nameField.label}
            </Label>
            {nameField.availability ? (
              <>
                <div className="relative">
                  <Input
                    id={nameField.id}
                    value={nameField.value}
                    onChange={(e) => nameField.onChange(e.target.value)}
                    onBlur={nameField.availability.markTouched}
                    aria-invalid={nameField.availability.blocking || undefined}
                    placeholder={nameField.placeholder}
                    autoFocus
                    className="pr-8"
                  />
                  <NameCheckingIcon check={nameField.availability} />
                </div>
                <NameAvailabilityHint check={nameField.availability} />
              </>
            ) : (
              <Input
                id={nameField.id}
                value={nameField.value}
                onChange={(e) => nameField.onChange(e.target.value)}
                placeholder={nameField.placeholder}
                autoFocus
              />
            )}
          </div>

          {visibility ? <WebVisibilitySelect visibility={visibility} /> : null}

          {members ? (
            <WebMembersField members={members} boldLabel={Boolean(nameField.required)} />
          ) : null}

          {error ? <div className="text-xs text-error">{error}</div> : null}

          <DialogFooter className="mt-2">
            <Button type="button" variant="cancel" onClick={() => onOpenChange(false)}>
              {t("common.cancel")}
            </Button>
            <Button type="submit" variant="primary" disabled={submitDisabled}>
              {submitting ? submittingLabel : submitLabel}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function WebVisibilitySelect({
  visibility,
}: {
  visibility: NonNullable<CreateFormDialogProps["visibility"]>;
}): JSX.Element {
  return (
    <div className="flex flex-col gap-1.5">
      <Label>{visibility.label}</Label>
      <div role="radiogroup" aria-label={visibility.ariaLabel} className="flex gap-2 self-start">
        {visibility.options.map((opt) => {
          const selected = opt.value === visibility.value;
          const Icon = opt.icon;
          return (
            <button
              key={opt.value}
              type="button"
              role="radio"
              aria-checked={selected}
              onClick={() => visibility.onChange(opt.value)}
              className={cn(
                "flex items-center justify-center gap-1.5 rounded-(--control-radius) border-(length:--control-border-width) px-3 py-1.5 text-xs font-medium transition-colors",
                selected
                  ? "border-(--border-row-selected) bg-(--bg-row-selected) text-text-on-selected"
                  : "border-border-subtle bg-bg-base text-text-secondary hover:border-(--border-control-hover) hover:bg-(--bg-hover) hover:text-text-primary",
              )}
            >
              <Icon className="size-3.5" />
              {opt.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function WebMembersField({
  members,
  boldLabel,
}: {
  members: NonNullable<CreateFormDialogProps["members"]>;
  boldLabel: boolean;
}): JSX.Element {
  if (members.candidates.length === 0) {
    return (
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={members.id} className={boldLabel ? "font-semibold" : undefined}>
          {members.label}
          {boldLabel ? (
            <span className="ml-1 text-text-muted">
              ({members.selected.length} / {members.candidates.length})
            </span>
          ) : null}
        </Label>
        <span className="text-xs text-text-muted">{members.emptyLabel}</span>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center gap-1">
        <Label htmlFor={members.id} className={boldLabel ? "font-semibold" : undefined}>
          {members.label}
          <span className="ml-1 text-text-muted">
            ({members.selected.length} / {members.candidates.length})
          </span>
        </Label>
        {members.clearAriaLabel && members.selected.length > 0 ? (
          <button
            type="button"
            onClick={() => members.onChange([])}
            aria-label={members.clearAriaLabel}
            className="shrink-0 rounded-(--control-radius) text-text-muted transition-colors hover:text-text-primary focus-outline"
          >
            <CloseIcon className="size-3.5" aria-hidden />
          </button>
        ) : null}
      </div>

      <MemberPicker
        selectId={members.id}
        candidates={members.candidates}
        value={members.selected}
        onChange={members.onChange}
        placeholder={
          members.selected.length === 0 ? members.selectPlaceholder : members.addMorePlaceholder
        }
        allSelectedText={members.allSelectedText}
      />
    </div>
  );
}

function memberCandidatesToSheetMembers(
  candidates: readonly MemberPickerCandidate[],
): CreateSheetMember[] {
  const agentsGroup = t("workspaces.agents");
  const humansGroup = t("workspaces.humans");

  return candidates.map((candidate) => {
    if (candidate.kind === "agent") {
      const display = candidate.agent.display_name || candidate.agent.name;
      return {
        id: `agent:${candidate.agent.id}`,
        name: display,
        handle: candidate.agent.name,
        group: agentsGroup,
        avatar: {
          image: candidate.agent.avatar_url ?? undefined,
          initial: initialFor(display),
        },
      };
    }

    const display = candidate.user.display_name || candidate.user.name;
    return {
      id: `human:${candidate.user.id}`,
      name: display,
      handle: candidate.user.name,
      group: humansGroup,
      avatar: {
        image: candidate.user.avatar_url ?? undefined,
        initial: initialFor(display),
      },
    };
  });
}

function initialFor(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) {
    return "?";
  }
  return Array.from(trimmed)[0]!.toUpperCase();
}
