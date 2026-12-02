import { SearchIcon } from "@/icons";
import { PaneHeader, PaneShell } from "@/components/layout/pane-shell";
import {
  UnifiedSearchPageContent,
  type TitlebarSearchNav,
} from "@/features/search/titlebar-search";
import type { SearchScope } from "@/features/search/search-scope";
import { t, useLocale } from "@/lib/i18n";

/**
 * Compact mobile Search page pushed onto the native PageStack. Renders the
 * exact isomorphic content of the desktop floating search modal.
 */
export function MobileSearchPage({
  nav,
  initialScope,
  initialQuery,
}: {
  nav: TitlebarSearchNav;
  initialScope: SearchScope | null;
  initialQuery?: string;
}): JSX.Element {
  useLocale();

  return (
    <PaneShell>
      <PaneHeader icon={<SearchIcon className="size-3.5" />} title={t("common.search")} />
      <UnifiedSearchPageContent nav={nav} initialScope={initialScope} initialQuery={initialQuery} />
    </PaneShell>
  );
}
