import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "@/lib/toast";
import "./avatar-maker.css";
import { CancelledIcon, CheckIcon, RandomizeIcon, ReloadIcon, UndoIcon } from "@/icons";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { getPlatform } from "@/platform";
import { AVATAR_LIBRARY } from "../model/avatar-library";
import {
  avatarCategoryRows,
  avatarConfigEquals,
  composePartThumbnailSvg,
  defaultAvatarConfig,
  isOptionalCategoryEquipped,
  randomAvatarConfig,
  type AvatarConfig,
} from "../model/avatar-config";
import { renderAvatarPng } from "../model/render-avatar-png";
import { AvatarConfigPreview } from "./avatar-config-preview";
import { t } from "@/lib/i18n";

const MAX_UNDO_HISTORY = 30;

const categoryLabels = (): Record<string, string> => ({
  eyebrows: t("avatarMaker.brows"),
  eyes: t("avatarMaker.eyes"),
  nose: t("avatarMaker.nose"),
  mouth: t("avatarMaker.mouth"),
  hair: t("avatarMaker.hair"),
  glasses: t("avatarMaker.glasses"),
  headwear: t("avatarMaker.headwear"),
  status: t("avatarMaker.mood"),
  gesture: t("avatarMaker.gesture"),
  buddy: t("avatarMaker.buddy"),
  background: t("avatarMaker.color"),
});

export interface AvatarMakerResult {
  config: AvatarConfig;
  png: File;
}

export interface AvatarMakerDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Starting point: the saved design when there is one, otherwise a random face. */
  initialConfig: AvatarConfig;
  onSave: (result: AvatarMakerResult) => Promise<void>;
}

export function AvatarMakerDialog({
  open,
  onOpenChange,
  initialConfig,
  onSave,
}: AvatarMakerDialogProps) {
  // Read only while open: closed editors render on every avatar surface, including tests
  // and previews that configure no platform.
  if (open && getPlatform().avatarMaker) {
    return (
      <NativeAvatarMaker
        onOpenChange={onOpenChange}
        initialConfig={initialConfig}
        onSave={onSave}
      />
    );
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-avatar-maker
        className="max-w-[740px] gap-0 p-0"
        cornerBand="top"
        onOpenAutoFocus={(event) => {
          // Focus the sheet itself: the first tabbable control is a color swatch,
          // and a focus ring on it at open reads as a pending action.
          event.preventDefault();
          (event.currentTarget as HTMLElement).focus({ preventScroll: true });
        }}
        aria-describedby={undefined}
      >
        {open ? (
          <AvatarMakerBody
            initialConfig={initialConfig}
            onCancel={() => onOpenChange(false)}
            onSave={async (result) => {
              await onSave(result);
              onOpenChange(false);
            }}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

/** Hands the edit to the platform's native editor; storage stays with the caller.
 *  Mounted only while open, so one mount is one presentation. */
function NativeAvatarMaker({
  onOpenChange,
  initialConfig,
  onSave,
}: Omit<AvatarMakerDialogProps, "open">) {
  const presented = useRef(false);

  useEffect(() => {
    const maker = getPlatform().avatarMaker;

    // StrictMode re-runs effects on the same mount; the ref keeps it to one sheet.
    if (!maker || presented.current) {
      return;
    }

    presented.current = true;

    void (async () => {
      try {
        const result = await maker.edit({ config: initialConfig });

        if (result) {
          const png = new File([result.pngBytes], "avatar.png", { type: "image/png" });
          await onSave({ config: result.config, png });
        }
      } catch {
        toast.error(t("avatarMaker.couldntSaveTheAvatar"));
      } finally {
        onOpenChange(false);
      }
    })();
  }, [initialConfig, onSave, onOpenChange]);

  return null;
}

function AvatarMakerBody({
  initialConfig,
  onCancel,
  onSave,
}: {
  initialConfig: AvatarConfig;
  onCancel: () => void;
  onSave: (result: AvatarMakerResult) => Promise<void>;
}) {
  const [row1, row2] = useMemo(() => avatarCategoryRows(AVATAR_LIBRARY), []);
  const [config, setConfig] = useState(initialConfig);
  const [history, setHistory] = useState<AvatarConfig[]>([]);
  const [tab, setTab] = useState(row1[0] ?? AVATAR_LIBRARY.categories[0]?.id ?? "hair");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [popping, setPopping] = useState(false);
  const [spinning, setSpinning] = useState(false);

  const gridWrapRef = useRef<HTMLDivElement>(null);
  const popTimerRef = useRef<number | null>(null);
  const spinTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (popTimerRef.current !== null) window.clearTimeout(popTimerRef.current);
      if (spinTimerRef.current !== null) window.clearTimeout(spinTimerRef.current);
    };
  }, []);

  const triggerPop = useCallback(() => {
    setPopping(true);
    if (popTimerRef.current !== null) window.clearTimeout(popTimerRef.current);
    popTimerRef.current = window.setTimeout(() => {
      setPopping(false);
      popTimerRef.current = null;
    }, 90);
  }, []);

  const applyConfig = useCallback(
    (next: AvatarConfig) => {
      setConfig((current) => {
        if (avatarConfigEquals(current, next)) return current;
        setHistory((prev) => [...prev.slice(-(MAX_UNDO_HISTORY - 1)), current]);
        return next;
      });
      triggerPop();
    },
    [triggerPop],
  );

  const undo = useCallback(() => {
    setHistory((prev) => {
      if (prev.length === 0) return prev;
      const previous = prev[prev.length - 1]!;
      setConfig(previous);
      triggerPop();
      return prev.slice(0, -1);
    });
  }, [triggerPop]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && !event.shiftKey && event.key.toLowerCase() === "z") {
        if (history.length === 0) return;
        event.preventDefault();
        undo();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [history.length, undo]);

  const labels = categoryLabels();
  const categoryById = useMemo(
    () => new Map(AVATAR_LIBRARY.categories.map((candidate) => [candidate.id, candidate])),
    [],
  );
  const category = categoryById.get(tab);
  const bgColor = AVATAR_LIBRARY.backgrounds[config.bg] ?? AVATAR_LIBRARY.backgrounds[0];

  const selectPart = (index: number) => {
    if (config.parts[tab] === index) return;
    applyConfig({ ...config, parts: { ...config.parts, [tab]: index } });
  };

  const selectBackground = (index: number) => {
    if (config.bg === index) return;
    applyConfig({ ...config, bg: index });
  };

  const randomize = () => {
    applyConfig(randomAvatarConfig());
    setSpinning(true);
    if (spinTimerRef.current !== null) window.clearTimeout(spinTimerRef.current);
    spinTimerRef.current = window.setTimeout(() => {
      setSpinning(false);
      spinTimerRef.current = null;
    }, 320);
  };

  const reset = () => {
    applyConfig(defaultAvatarConfig());
  };

  const selectTab = (nextTab: string) => {
    setTab(nextTab);
    if (gridWrapRef.current) {
      gridWrapRef.current.scrollTop = 0;
    }
  };

  const save = async () => {
    setSaving(true);
    setError(null);

    try {
      const png = await renderAvatarPng(config);
      await onSave({ config, png });
    } catch {
      setError(t("avatarMaker.couldntSaveTheAvatar"));
      setSaving(false);
    }
  };

  const renderCategoryRow = (ids: readonly string[]) =>
    ids.map((id) => {
      const candidate = categoryById.get(id);
      const equipped = candidate ? isOptionalCategoryEquipped(config, candidate) : false;
      return (
        <button
          key={id}
          type="button"
          role="tab"
          aria-selected={tab === id}
          onClick={() => selectTab(id)}
          className="avatar-maker-cat focus-outline"
        >
          <span className="truncate">{labels[id] ?? id}</span>
          {equipped ? <span aria-hidden className="avatar-maker-cat-dot" /> : null}
        </button>
      );
    });

  return (
    <div className="avatar-maker-shell min-w-0">
      <aside className="avatar-maker-stage">
        <div aria-hidden className="avatar-maker-stage-wash" style={{ backgroundColor: bgColor }} />

        <div className="avatar-maker-stage-main">
          <div
            className="avatar-maker-preview"
            data-pop={popping ? "" : undefined}
            aria-label={t("avatarMaker.avatarPreview")}
          >
            <AvatarConfigPreview config={config} />
          </div>

          <div
            role="radiogroup"
            aria-label={t("avatarMaker.color")}
            className="avatar-maker-swatches"
          >
            {AVATAR_LIBRARY.backgrounds.map((color, index) => (
              <button
                key={color}
                type="button"
                role="radio"
                aria-checked={config.bg === index}
                aria-label={t("avatarMaker.colorN", { n: index + 1 })}
                onClick={() => selectBackground(index)}
                className="avatar-maker-swatch focus-outline"
                style={{ backgroundColor: color }}
              />
            ))}
          </div>

          <div className="avatar-maker-tools">
            <button
              type="button"
              onClick={randomize}
              data-spin={spinning ? "" : undefined}
              className="avatar-maker-random-btn focus-outline"
            >
              <RandomizeIcon className="size-3.5" />
              <span>{t("avatarMaker.random")}</span>
            </button>
            <button
              type="button"
              onClick={undo}
              disabled={history.length === 0}
              aria-label={t("avatarMaker.undo")}
              title={t("avatarMaker.undo")}
              className="avatar-maker-icon-btn focus-outline"
            >
              <UndoIcon className="size-3.5" />
            </button>
            <button
              type="button"
              onClick={reset}
              aria-label={t("avatarMaker.reset")}
              title={t("avatarMaker.reset")}
              className="avatar-maker-icon-btn focus-outline"
            >
              <ReloadIcon className="size-3.5" />
            </button>
          </div>
        </div>

        <div aria-hidden className="avatar-maker-scale-strip">
          <div className="avatar-maker-mini-bubble">
            <span className="avatar-maker-mini-avatar">
              <AvatarConfigPreview config={config} size={32} />
            </span>
            <span className="avatar-maker-mini-lines">
              <span className="avatar-maker-mini-line w-[52px]" />
              <span className="avatar-maker-mini-line w-[80px] opacity-55" />
            </span>
          </div>
          <span className="avatar-maker-mini-avatar">
            <AvatarConfigPreview config={config} size={20} />
          </span>
        </div>
      </aside>

      <section className="avatar-maker-workshop">
        <DialogHeader className="px-5 pt-4 pb-2.5 pr-12">
          <DialogTitle className="text-[15px] tracking-[-0.01em]">
            {t("avatarMaker.makeAnAvatar")}
          </DialogTitle>
        </DialogHeader>

        <div
          role="tablist"
          aria-orientation="horizontal"
          aria-label={t("avatarMaker.avatarParts")}
          className="avatar-maker-cats"
        >
          <div className="avatar-maker-cat-row">{renderCategoryRow(row1)}</div>
          <div className="avatar-maker-cat-row">{renderCategoryRow(row2)}</div>
        </div>

        <div ref={gridWrapRef} className="avatar-maker-grid-wrap">
          <div role="radiogroup" aria-label={labels[tab] ?? tab} className="avatar-maker-grid">
            {category
              ? [
                  ...(category.optional
                    ? [
                        <PartTile
                          key="none"
                          label={t("avatarMaker.none")}
                          selected={config.parts[tab] === -1}
                          onSelect={() => selectPart(-1)}
                        >
                          <CancelledIcon className="avatar-maker-tile-none size-5" />
                        </PartTile>,
                      ]
                    : []),
                  ...category.parts.map((_, index) => (
                    <PartTile
                      key={index}
                      label={`${labels[tab] ?? tab} ${index + 1}`}
                      selected={config.parts[tab] === index}
                      onSelect={() => selectPart(index)}
                    >
                      <PartThumbnail svg={composePartThumbnailSvg(tab, index)} />
                    </PartTile>
                  )),
                ]
              : null}
          </div>
        </div>

        <div className="avatar-maker-footer">
          {error ? (
            <p role="alert" className="mr-auto text-xs text-error">
              {error}
            </p>
          ) : null}
          <Button variant="cancel" onClick={onCancel} disabled={saving}>
            {t("common.cancel")}
          </Button>
          <Button variant="primary" onClick={() => void save()} disabled={saving}>
            {saving ? t("avatarMaker.saving") : t("avatarMaker.useAvatar")}
          </Button>
        </div>
      </section>
    </div>
  );
}

function PartTile({
  label,
  selected,
  onSelect,
  children,
}: {
  label: string;
  selected: boolean;
  onSelect: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      aria-label={label}
      onClick={onSelect}
      className="avatar-maker-tile focus-outline"
    >
      {children}
      <span aria-hidden className="avatar-maker-tile-check">
        <CheckIcon className="size-2.5 stroke-[3]" />
      </span>
    </button>
  );
}

// Parts range from a pair of brow strokes to a full hood, so a fixed category crop
// leaves small parts as specks. Each tile crops to its own drawing instead.
const THUMBNAIL_PADDING = 0.14;
const THUMBNAIL_MIN_SIDE = 28;

function PartThumbnail({ svg }: { svg: string }) {
  const fit = (host: HTMLSpanElement | null) => {
    const element = host?.querySelector("svg");

    if (!element) {
      return;
    }

    const box = element.getBBox();
    const side = Math.max(box.width, box.height, THUMBNAIL_MIN_SIDE) * (1 + THUMBNAIL_PADDING * 2);
    const x = box.x + box.width / 2 - side / 2;
    const y = box.y + box.height / 2 - side / 2;
    element.setAttribute("viewBox", `${x} ${y} ${side} ${side}`);
  };

  return (
    <span
      ref={fit}
      className="size-full [&>svg]:size-full"
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  );
}
