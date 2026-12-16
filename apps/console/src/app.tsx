import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { QueryClient, QueryClientProvider, useIsFetching } from '@tanstack/react-query';
import { ConsoleApiClient } from '@/lib/api-client';
import { ConsoleShell, type ConsoleSectionId } from '@/components/shell';
import { UnlockScreen } from '@/components/unlock-screen';
import { OverviewPage } from '@/modules/overview/overview-page';
import { UsersPage } from '@/modules/users/users-page';
import { WorkspacesPage } from '@/modules/workspaces/workspaces-page';
import { FleetPage } from '@/modules/fleet/fleet-page';
import { SystemPage } from '@/modules/system/system-page';

const VALID_SECTIONS = new Set<ConsoleSectionId>([
  'overview',
  'users',
  'workspaces',
  'fleet',
  'system',
]);

function readInitialSection(): ConsoleSectionId {
  if (typeof window === 'undefined') return 'overview';
  const cleaned = window.location.pathname
    .replace(/^\/console\/?/, '')
    .replace(/\/+$/, '') as ConsoleSectionId;
  return VALID_SECTIONS.has(cleaned) ? cleaned : 'overview';
}

function readInitialTheme(): 'light' | 'dark' {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return 'light';
  }
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function ConsoleAppInner({ queryClient }: { queryClient: QueryClient }): JSX.Element {
  // Token lives strictly in browser memory — never written to Web Storage or cookies.
  const tokenRef = useRef<string | null>(null);
  const [unlocked, setUnlocked] = useState(false);
  const [lockNotice, setLockNotice] = useState<string | null>(null);
  const [section, setSection] = useState<ConsoleSectionId>(readInitialSection);
  const [theme, setTheme] = useState<'light' | 'dark'>(readInitialTheme);
  const isFetching = useIsFetching() > 0;

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  useEffect(() => {
    function onPopState(): void {
      setSection(readInitialSection());
    }
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const lockConsole = useCallback(
    (notice: string | null = null) => {
      tokenRef.current = null;
      setUnlocked(false);
      setLockNotice(notice);
      queryClient.clear();
    },
    [queryClient],
  );

  const api = useMemo(
    () =>
      new ConsoleApiClient({
        getToken: () => tokenRef.current,
        onUnauthorized: () => lockConsole('Console token was rejected. Please sign in again.'),
      }),
    [lockConsole],
  );

  const handleUnlock = useCallback(
    async (candidate: string) => {
      const overview = await api.getOverview({ tokenOverride: candidate });
      tokenRef.current = candidate;
      queryClient.setQueryData(['console', 'overview'], overview);
      setLockNotice(null);
      setUnlocked(true);
    },
    [api, queryClient],
  );

  const handleSelectSection = useCallback((next: ConsoleSectionId) => {
    setSection(next);
    const targetPath = next === 'overview' ? '/console/' : `/console/${next}`;
    if (window.location.pathname !== targetPath) {
      window.history.pushState(null, '', targetPath);
    }
  }, []);

  const handleRefresh = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: ['console'] });
  }, [queryClient]);

  if (!unlocked) {
    return <UnlockScreen onUnlock={handleUnlock} notice={lockNotice} />;
  }

  return (
    <ConsoleShell
      section={section}
      onSelectSection={handleSelectSection}
      theme={theme}
      onToggleTheme={() => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))}
      onRefresh={handleRefresh}
      isRefreshing={isFetching}
      onLock={() => lockConsole(null)}
    >
      {section === 'overview' ? <OverviewPage api={api} /> : null}
      {section === 'users' ? <UsersPage api={api} /> : null}
      {section === 'workspaces' ? <WorkspacesPage api={api} /> : null}
      {section === 'fleet' ? <FleetPage api={api} /> : null}
      {section === 'system' ? <SystemPage api={api} /> : null}
    </ConsoleShell>
  );
}

export function App(): JSX.Element {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            retry: false,
            refetchOnWindowFocus: false,
          },
        },
      }),
  );

  return (
    <QueryClientProvider client={queryClient}>
      <ConsoleAppInner queryClient={queryClient} />
    </QueryClientProvider>
  );
}
