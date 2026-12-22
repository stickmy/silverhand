import { useCompactLayout } from "@/navigation/layout";
import type { ReactNode } from "react";
import { SectionLayer } from "./section-layer";
import { Sidebar } from "./sidebar";
import { SidebarSlot } from "./sidebar-slot";
import { EmptyState, type EmptyStateAction } from "@/components/ui/empty-state";
import { paneChrome } from "./pane-chrome";

export interface DirectoryLifecycle {
  mounted: boolean;
  visible: boolean;
}

/** Keep page controllers mounted; defer only their expensive presentation. */
export function DirectoryShell({
  mounted,
  visible,
  name,
  title,
  actions,
  sidebar,
  children,
  selected = false,
}: DirectoryLifecycle & {
  name: string;
  title?: string;
  actions?: ReactNode;
  selected?: boolean;
  sidebar: ReactNode;
  children: ReactNode;
}): JSX.Element | null {
  const compact = useCompactLayout();
  if (!mounted) {
    return null;
  }

  return (
    <SectionLayer visible={visible}>
      {compact ? (
        selected ? (
          children
        ) : (
          <Sidebar name={name} sidebar={sidebar} fill />
        )
      ) : (
        <>
          <SidebarSlot>
            <Sidebar
              name={name}
              title={title}
              actions={actions}
              width="var(--sidebar-width)"
              sidebar={sidebar}
            />
          </SidebarSlot>
          {children}
        </>
      )}
    </SectionLayer>
  );
}

export function DirectorySidebar({ children }: { children: ReactNode }): JSX.Element {
  return <nav className="scrollbar-hide flex-1 overflow-y-auto py-1.5">{children}</nav>;
}

export function DirectoryPlaceholder({
  title,
  action,
}: {
  title: ReactNode;
  action?: EmptyStateAction | ReactNode;
}): JSX.Element {
  return (
    <main
      data-panel="detail"
      className="flex h-full flex-1 flex-col"
      style={{ ...paneChrome, overflow: "hidden" }}
    >
      <EmptyState fill title={title} action={action} />
    </main>
  );
}
