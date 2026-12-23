import { useState } from "react";
import { UndoIcon } from "@/icons";
import { RangeInput } from "@/components/ui/range-input";
import {
  ChatWallpaperSurface,
  isDarkAppearanceTheme,
} from "@/features/appearance/chat-wallpaper-layer";
import {
  CHAT_WALLPAPER_BACKDROPS,
  CHAT_WALLPAPER_INTENSITY_MAX,
  CHAT_WALLPAPER_INTENSITY_MIN,
  CHAT_WALLPAPER_PRESET_IDS,
  DEFAULT_CHAT_WALLPAPER_BACKDROP,
  DEFAULT_CHAT_WALLPAPER_INTENSITY,
  type ChatWallpaperBackdrop,
  type ChatWallpaperPresetId,
  type ChatWallpaperSettings,
  type ThemeId,
} from "@/features/appearance/types";
import {
  SettingsGroup,
  SettingsRow,
  SettingsSection,
} from "@/pages/settings/components/settings-section";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";

function presetLabel(id: ChatWallpaperPresetId): string {
  return t(`settings.appearance.wallpaper.presets.${id}`);
}

function backdropLabel(backdrop: ChatWallpaperBackdrop): string {
  return backdrop === "wash"
    ? t("settings.appearance.wallpaper.backdropWash")
    : t("settings.appearance.wallpaper.backdropTheme");
}

export function ChatWallpaperSection({
  theme,
  wallpaper,
  onChange,
}: {
  theme: ThemeId;
  wallpaper: ChatWallpaperSettings | undefined;
  onChange: (next: ChatWallpaperSettings | undefined) => void;
}): JSX.Element {
  const dark = isDarkAppearanceTheme(theme);
  const [lastBackdrop, setLastBackdrop] = useState<ChatWallpaperBackdrop>(
    wallpaper?.backdrop ?? DEFAULT_CHAT_WALLPAPER_BACKDROP,
  );
  const [lastIntensity, setLastIntensity] = useState<number>(
    wallpaper?.intensity ?? DEFAULT_CHAT_WALLPAPER_INTENSITY,
  );

  const effectiveBackdrop = wallpaper?.backdrop ?? lastBackdrop;
  const effectiveIntensity = wallpaper?.intensity ?? lastIntensity;
  const previewIntensity = Math.min(
    CHAT_WALLPAPER_INTENSITY_MAX,
    Math.max(effectiveIntensity + 4, 15),
  );

  const selectPreset = (preset: ChatWallpaperPresetId | null): void => {
    if (preset === null) {
      onChange(undefined);
      return;
    }
    onChange({
      preset,
      backdrop: effectiveBackdrop,
      intensity: effectiveIntensity,
    });
  };

  const selectBackdrop = (backdrop: ChatWallpaperBackdrop): void => {
    setLastBackdrop(backdrop);
    if (!wallpaper) return;
    onChange({ ...wallpaper, backdrop });
  };

  const updateIntensity = (intensity: number): void => {
    setLastIntensity(intensity);
    if (!wallpaper) return;
    onChange({ ...wallpaper, intensity });
  };

  return (
    <SettingsSection id="settings-chat-wallpaper" label={t("settings.appearance.wallpaper.title")}>
      <SettingsGroup>
        <div
          role="radiogroup"
          aria-label={t("settings.appearance.wallpaper.title")}
          className="grid grid-cols-3 gap-2.5 p-3.5 sm:grid-cols-4"
        >
          <WallpaperTile
            active={!wallpaper}
            label={t("settings.appearance.wallpaper.none")}
            dark={dark}
            onClick={() => selectPreset(null)}
          >
            <div className="absolute inset-0 bg-(--pane-bg)" />
          </WallpaperTile>

          {CHAT_WALLPAPER_PRESET_IDS.map((id) => (
            <WallpaperTile
              key={id}
              active={wallpaper?.preset === id}
              label={presetLabel(id)}
              dark={dark}
              onClick={() => selectPreset(id)}
            >
              <ChatWallpaperSurface
                wallpaper={{
                  preset: id,
                  backdrop: effectiveBackdrop,
                  intensity: previewIntensity,
                }}
                dark={dark}
                tileSizePx={160}
              />
            </WallpaperTile>
          ))}
        </div>

        {wallpaper ? (
          <>
            <SettingsRow
              label={t("settings.appearance.wallpaper.backdrop")}
              wrapMobile
              control={
                <div
                  role="radiogroup"
                  aria-label={t("settings.appearance.wallpaper.backdrop")}
                  className="inline-flex gap-1.5"
                >
                  {CHAT_WALLPAPER_BACKDROPS.map((backdrop) => {
                    const selected = wallpaper.backdrop === backdrop;
                    return (
                      <button
                        key={backdrop}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        data-settings-mini-choice
                        onClick={() => selectBackdrop(backdrop)}
                        className={cn(
                          "rounded-(--control-radius) border-(length:--control-border-width) px-2.5 py-1 text-xs font-medium transition-colors focus-outline",
                          selected
                            ? "border-accent bg-accent-soft text-accent"
                            : "border-border bg-bg-floating text-text-secondary hover:border-(--border-control-hover) hover:text-text-primary",
                        )}
                      >
                        {backdropLabel(backdrop)}
                      </button>
                    );
                  })}
                </div>
              }
            />

            <WallpaperIntensityRow
              value={wallpaper.intensity}
              onChange={updateIntensity}
              onReset={() => updateIntensity(DEFAULT_CHAT_WALLPAPER_INTENSITY)}
            />
          </>
        ) : null}
      </SettingsGroup>
    </SettingsSection>
  );
}

function WallpaperTile({
  active,
  label,
  dark,
  onClick,
  children,
}: {
  active: boolean;
  label: string;
  dark: boolean;
  onClick: () => void;
  children: JSX.Element;
}): JSX.Element {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={active}
      data-settings-theme-tile
      data-settings-wallpaper-tile
      onClick={onClick}
      className="group flex min-w-0 flex-col items-center gap-1.5 rounded-(--control-radius) p-0.5 text-center focus-outline"
    >
      <span
        data-settings-theme-preview
        className={cn(
          "relative flex aspect-[16/11] w-full flex-col justify-end gap-1 overflow-hidden rounded-[calc(var(--control-radius)+1px)] border-[1.5px] p-1.5 transition-[translate,transform,border-color,box-shadow] duration-200 ease-out group-hover:-translate-y-0.5",
          active ? "border-accent ring-2 ring-(--accent-soft)" : "border-border",
        )}
      >
        {children}
        <span aria-hidden="true" className="relative z-1 flex flex-col gap-1">
          <span
            className={cn(
              "h-2 w-3/5 self-start rounded-[calc(var(--control-radius)/2)]",
              dark ? "bg-white/15" : "bg-white/85 ring-1 ring-black/6",
            )}
          />
          <span
            className={cn(
              "h-2 w-1/2 self-end rounded-[calc(var(--control-radius)/2)]",
              dark ? "bg-white/30" : "bg-(--bg-message-bubble)/80",
            )}
          />
        </span>
      </span>
      <span
        className={cn(
          "max-w-full truncate text-xs",
          active ? "font-semibold text-text-primary" : "font-medium text-text-secondary",
        )}
      >
        {label}
      </span>
    </button>
  );
}

function WallpaperIntensityRow({
  value,
  onChange,
  onReset,
}: {
  value: number;
  onChange: (value: number) => void;
  onReset: () => void;
}): JSX.Element {
  const isOverride = value !== DEFAULT_CHAT_WALLPAPER_INTENSITY;
  const [dragRaw, setDragRaw] = useState<number | null>(null);
  const thumbValue = dragRaw ?? value;
  const settleDrag = (): void => setDragRaw(null);

  const stepBy = (delta: number): void => {
    const next = Math.min(
      CHAT_WALLPAPER_INTENSITY_MAX,
      Math.max(CHAT_WALLPAPER_INTENSITY_MIN, value + delta),
    );
    if (next !== value) onChange(next);
    setDragRaw(null);
  };

  return (
    <SettingsRow
      label={t("settings.appearance.wallpaper.intensity")}
      htmlFor="chat-wallpaper-intensity"
      wrapMobile
      control={
        <div className="flex w-full items-center gap-2.5 sm:w-auto">
          <RangeInput
            id="chat-wallpaper-intensity"
            min={CHAT_WALLPAPER_INTENSITY_MIN}
            max={CHAT_WALLPAPER_INTENSITY_MAX}
            step="any"
            value={thumbValue}
            aria-label={t("settings.appearance.wallpaper.intensityLabel")}
            onChange={(e) => {
              const raw = Number(e.target.value);
              setDragRaw(raw);
              const rounded = Math.round(raw);
              if (rounded !== value) onChange(rounded);
            }}
            onPointerUp={settleDrag}
            onPointerCancel={settleDrag}
            onBlur={settleDrag}
            onKeyDown={(e) => {
              switch (e.key) {
                case "ArrowLeft":
                case "ArrowDown":
                  e.preventDefault();
                  stepBy(-1);
                  break;
                case "ArrowRight":
                case "ArrowUp":
                  e.preventDefault();
                  stepBy(1);
                  break;
                case "PageDown":
                  e.preventDefault();
                  stepBy(-3);
                  break;
                case "PageUp":
                  e.preventDefault();
                  stepBy(3);
                  break;
                case "Home":
                  e.preventDefault();
                  if (value !== CHAT_WALLPAPER_INTENSITY_MIN) {
                    onChange(CHAT_WALLPAPER_INTENSITY_MIN);
                  }
                  setDragRaw(null);
                  break;
                case "End":
                  e.preventDefault();
                  if (value !== CHAT_WALLPAPER_INTENSITY_MAX) {
                    onChange(CHAT_WALLPAPER_INTENSITY_MAX);
                  }
                  setDragRaw(null);
                  break;
                default:
                  break;
              }
            }}
            className="min-w-0 flex-1 sm:w-36 sm:flex-none"
          />
          <span
            aria-live="polite"
            className="min-w-9 text-right font-mono text-xs font-semibold tabular-nums text-text-primary"
          >
            {value}%
          </span>
          <button
            type="button"
            onClick={onReset}
            disabled={!isOverride}
            className="inline-flex shrink-0 items-center gap-1 rounded-(--control-radius) px-1.5 py-1 text-xs font-medium text-text-muted transition-colors hover:bg-bg-hover hover:text-text-primary focus-outline disabled:cursor-not-allowed disabled:opacity-35 disabled:hover:bg-transparent disabled:hover:text-text-muted"
          >
            <UndoIcon className="size-3" />
            {t("settings.appearance.reset")}
          </button>
        </div>
      }
    />
  );
}
