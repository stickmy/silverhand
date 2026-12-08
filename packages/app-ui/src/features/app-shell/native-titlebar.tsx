import { useEffect, useRef } from "react";
import type { TitlebarCapability } from "@silverhand/client";
import { NativeTitlebarSearch, type TitlebarSearchNav } from "@/features/search/titlebar-search";
import { runTitlebarAction, useTitlebarActions } from "@/components/layout/titlebar-actions";
import { t, useLocale } from "@/lib/i18n";

/**
 * The wide layout's titlebar when the platform draws it natively (iOS). The
 * page keeps the state and the search results; the system bar shows the
 * sidebar toggle, the archive status and the search field above the page's
 * top safe area, and this spacer clears it (`--native-bar-bottom`). On an
 * open iPhone Duo the vertical bar carries them instead and the spacer only
 * clears the display's rounded corner.
 */
export function NativeTitlebar({
  titlebar,
  sidebarShown,
  archived,
  onToggleSidebar,
  searchNav,
  darkFrame,
}: {
  titlebar: TitlebarCapability;
  /** Whether the browse sidebar shows; null hides its toggle. */
  sidebarShown: boolean | null;
  archived: boolean;
  onToggleSidebar: () => void;
  searchNav: TitlebarSearchNav;
  darkFrame: boolean;
}): JSX.Element {
  const locale = useLocale();
  const toggleRef = useRef(onToggleSidebar);
  toggleRef.current = onToggleSidebar;
  const actions = useTitlebarActions();

  useEffect(() => {
    void titlebar
      .sync({
        sidebar:
          sidebarShown === null
            ? null
            : {
                shown: sidebarShown,
                label: sidebarShown ? t("appShell.hideSidebar") : t("appShell.showSidebar"),
              },
        status: archived ? t("common.archived") : null,
        searchPlaceholder: t("common.search"),
        searchShortcut: t("common.search"),
        dark: darkFrame,
        actions,
      })
      .catch(() => {});
  }, [locale, titlebar, sidebarShown, archived, darkFrame, actions]);

  useEffect(() => {
    const listening = titlebar.subscribe((event) => {
      if (event.kind === "toggleSidebar") {
        toggleRef.current();
      } else if (event.kind === "action") {
        runTitlebarAction(event.id);
      }
    });

    return () => {
      void listening.then((remove) => remove());
      void titlebar.sync(null).catch(() => {});
    };
  }, [titlebar]);

  return (
    <div
      data-native-titlebar
      className="h-(--native-bar-bottom,env(safe-area-inset-top,0px)) shrink-0"
    >
      <NativeTitlebarSearch nav={searchNav} titlebar={titlebar} />
    </div>
  );
}
