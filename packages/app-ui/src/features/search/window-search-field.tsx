import { requestOpenSearch } from "./search-scope";
import { SearchIcon } from "@/icons";
import { t, useLocale } from "@/lib/i18n";

const KEYCAP_CLASS =
  "kbd-key inline-flex h-4.5 min-w-4.5 items-center justify-center rounded-(--chip-radius) bg-text-primary/10 px-1 text-(length:--text-meta) font-medium leading-none text-text-muted";

/** Opens the global search modal; ⌘K does the same from anywhere. */
export function WindowSearchField(): JSX.Element {
  useLocale();
  return (
    <button
      type="button"
      data-window-search
      onClick={() => requestOpenSearch()}
      className="no-drag flex h-7 w-[clamp(240px,36vw,440px)] shrink-0 items-center gap-2 rounded-(--control-radius) bg-text-primary/[0.06] pr-1.5 pl-2.5 text-left text-xs text-text-muted transition-colors outline-none hover:bg-text-primary/10 focus-outline"
    >
      <SearchIcon className="size-3.5 shrink-0" />
      <span className="min-w-0 flex-1 truncate">{t("common.search")}</span>
      <span aria-hidden="true" className="flex shrink-0 items-center gap-[3px]">
        <kbd className={KEYCAP_CLASS}>⌘</kbd>
        <kbd className={KEYCAP_CLASS}>K</kbd>
      </span>
    </button>
  );
}
