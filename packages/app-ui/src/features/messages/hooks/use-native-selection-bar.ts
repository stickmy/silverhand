import { useEffect, useRef, useState, type RefObject } from "react";
import type { SelectionBarState } from "@silverhand/client";
import { usePaneOverlayMode } from "@/components/layout/pane-overlay-state";
import { measurePaneRect, observePaneGeometry } from "@/hooks/observe-pane-geometry";
import { useCompactLayout } from "@/navigation/layout";
import { usePageLive, usePageOverlayKey } from "@/navigation/page-stack";
import { getOptionalPlatform } from "@/platform";
import { t, useLocale } from "@/lib/i18n";

type PaneFrame = { left: number; width: number; bottom: number };

interface NativeSelectionBarOptions {
  /** Names the pane; a channel and an open thread each select apart. */
  key: string;
  /** Element inside the pane whose `[data-panel]` bounds anchor the bar in wide layouts. */
  host?: RefObject<HTMLElement | null>;
  active: boolean;
  count: number;
  /** The image is rendering. */
  busy: boolean;
  onCancel: () => void;
  onCopy: () => void;
  onSave: () => void;
}

function useSelectionPaneFrame(
  host: RefObject<HTMLElement | null> | undefined,
  enabled: boolean,
): PaneFrame | null | undefined {
  const compact = useCompactLayout();
  const [frame, setFrame] = useState<PaneFrame | undefined>(undefined);

  useEffect(() => {
    const pane = host?.current?.closest<HTMLElement>("[data-panel]");
    if (!enabled || compact || !pane) {
      setFrame(undefined);
      return;
    }

    const measure = () => {
      const rect = measurePaneRect(pane);
      const left = Math.round(rect.left);
      const width = Math.round(rect.width);
      const bottom = Math.max(0, Math.round(window.innerHeight - rect.bottom));
      setFrame((previous) =>
        previous?.left === left && previous.width === width && previous.bottom === bottom
          ? previous
          : { left, width, bottom },
      );
    };

    return observePaneGeometry(pane, measure);
  }, [host, enabled, compact]);

  return compact ? null : frame;
}

/**
 * Hands the selection actions to native on iOS (both compact and wide layouts),
 * where native headers/streams cover the top of the pane and a web toolbar over
 * the list would sit underneath native chrome. Native draws them in the
 * composer's place. Returns whether it does, so the page leaves out its own
 * toolbar.
 */
export function useNativeSelectionBar(options: NativeSelectionBarOptions): boolean {
  useLocale();
  const capability = getOptionalPlatform()?.selectionBar;
  const live = usePageLive();
  const overlayMode = usePaneOverlayMode();
  const native = capability !== undefined;
  const wanted = native && live && overlayMode === "active" && options.active;
  const frame = useSelectionPaneFrame(options.host, wanted);
  const shown = wanted && frame !== undefined;
  const key = usePageOverlayKey(options.key);
  const { count } = options;
  const latest = useRef(options);
  latest.current = options;

  const state: SelectionBarState = {
    key,
    count: count === 0 ? t("messages.noneSelected") : t("messages.selectedCount", { count }),
    cancelLabel: t("common.cancel"),
    copyLabel: t("messages.copyMarkdown"),
    saveLabel: t("messages.saveImage"),
    enabled: count > 0,
    busy: options.busy,
    ...(frame ? { frame } : {}),
  };
  const serialized = JSON.stringify(state);

  useEffect(() => {
    if (!shown || !capability) {
      return;
    }
    void capability.sync(JSON.parse(serialized) as SelectionBarState).catch(() => {});
  }, [capability, shown, serialized]);

  useEffect(() => {
    if (!shown || !capability) {
      return;
    }
    const listening = capability.subscribe((event) => {
      if (event.key !== key) {
        return;
      }
      if (event.kind === "cancel") {
        latest.current.onCancel();
      } else if (event.kind === "copy") {
        latest.current.onCopy();
      } else {
        latest.current.onSave();
      }
    });
    return () => {
      void listening.then((remove) => remove());
      void capability.remove(key).catch(() => {});
    };
  }, [capability, shown, key]);

  return native;
}
