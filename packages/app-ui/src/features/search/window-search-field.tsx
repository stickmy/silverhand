import { requestOpenSearch } from "./search-scope";
import { SearchIcon } from "@/icons";
import { t, useLocale } from "@/lib/i18n";

/** Opens the global search modal; ⌘K does the same from anywhere. */
export function WindowSearchField(): JSX.Element {
  useLocale();
  return (
    <button
      type="button"
      data-window-search
      onClick={() => requestOpenSearch()}
      className="no-drag flex h-7 w-[clamp(240px,36vw,440px)] shrink-0 items-center gap-2 rounded-(--control-radius) bg-text-primary/[0.06] px-2.5 text-left text-xs text-text-muted transition-colors outline-none hover:bg-text-primary/10 focus-outline"
    >
      <SearchIcon className="size-3.5 shrink-0" />
      <span className="min-w-0 flex-1 truncate">{t("common.search")}</span>
      <kbd className="shrink-0 font-mono text-(length:--text-badge) leading-none text-text-muted">
        ⌘K
      </kbd>
    </button>
  );
}
