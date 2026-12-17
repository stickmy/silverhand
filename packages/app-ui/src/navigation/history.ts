import { peelPaneParam } from "./panes";

export type MainTab = "chat" | "activity" | "tasks" | "me";
export const MAIN_TABS: readonly MainTab[] = ["chat", "activity", "tasks", "me"];
export type RouteSection =
  | "chat"
  | "activity"
  | "tasks"
  | "members"
  | "computers"
  | "settings"
  | "me";

/** Resolve the top-level app section from a route pathname. */
export function sectionForPathname(pathname: string): RouteSection {
  if (pathname.startsWith("/members")) return "members";
  if (pathname.startsWith("/computers")) return "computers";
  if (pathname.startsWith("/tasks")) return "tasks";
  if (pathname.startsWith("/settings")) return "settings";
  if (pathname.startsWith("/activity")) return "activity";
  if (pathname === "/me") return "me";
  return "chat";
}

/** Members, Computers and Settings are entered from Me, so a deep link to one of
 * them lands in the Me history. */
export function mainTab(url: string): MainTab | null {
  const section = url.split(/[/?]/)[1];
  if (section === "members" || section === "computers" || section === "settings") {
    return "me";
  }
  return MAIN_TABS.find((tab) => tab === section) ?? null;
}
/** Deep links have no known caller. Peel the semantic URL, never leave the app. */
export function parentUrl(url: string): string | null {
  const [path = "/chat", search = ""] = url.split("?");
  const query = new URLSearchParams(search);
  const rest = () => {
    const value = query.toString();
    return path + (value ? `?${value}` : "");
  };
  if (peelPaneParam(query)) return rest();
  for (const key of ["computer", "settingsSection"]) {
    if (!query.has(key)) continue;
    query.delete(key);
    return rest();
  }
  if (path !== "/chat" && !/^\/chat\/w\/[^/]+$/.test(path) && path.startsWith("/chat/"))
    return "/chat";
  if (path !== "/activity" && path.startsWith("/activity/")) return "/activity";
  if (path !== "/members" && path.startsWith("/members/")) return "/members";
  if (["/members", "/computers", "/settings"].includes(path)) return "/me";
  return null;
}
