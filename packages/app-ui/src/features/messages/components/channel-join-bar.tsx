import { useRef } from "react";
import { JoinIcon } from "@/icons";
import {
  useNativeComposerPlatform,
  useNativeJoinBar,
} from "@/features/messages/hooks/use-native-composer";
import { t } from "@/lib/i18n";

export function ChannelJoinBar({
  onJoin,
  joining,
  channelTitle,
  draftKey,
  disabled = false,
  covered = false,
}: {
  onJoin: () => void;
  joining: boolean;
  channelTitle?: string | null;
  draftKey?: string;
  disabled?: boolean;
  covered?: boolean;
}): JSX.Element {
  const native = useNativeComposerPlatform();
  const nativeHostRef = useRef<HTMLDivElement>(null);
  const label = channelTitle
    ? t("messages.joinNamed", { channel: channelTitle })
    : t("messages.joinChannel");
  const displayLabel = joining ? t("messages.joining") : label;

  useNativeJoinBar({
    host: nativeHostRef,
    shown: native && !covered && Boolean(draftKey),
    draftKey: draftKey ?? "",
    label,
    joining,
    disabled,
    onJoin,
  });

  if (native && draftKey) {
    return <div ref={nativeHostRef} data-native-composer aria-hidden={covered || undefined} />;
  }

  return (
    <div
      data-channel-join-bar
      className="relative z-1 shrink-0 border-t border-border-subtle bg-(--pane-bg) px-3 py-3"
    >
      <button
        type="button"
        data-channel-join
        data-button-action="primary"
        onClick={onJoin}
        disabled={disabled || joining}
        aria-label={label}
        className="focus-outline flex w-full items-center justify-center gap-2 rounded-[var(--control-radius)] border-[length:var(--control-border-width)] border-transparent bg-(--bg-control-primary) px-3 py-2 text-sm font-medium text-(--text-on-control-primary) transition-[color,background-color,border-color,box-shadow,translate] duration-150 ease-[var(--ease)] hover:-translate-y-px hover:bg-[var(--bg-control-primary-hover)] disabled:pointer-events-none disabled:opacity-60"
      >
        <JoinIcon className="size-4 shrink-0" aria-hidden />
        <span className="min-w-0 truncate">{displayLabel}</span>
      </button>
    </div>
  );
}
