import { ChangelogListDtoSchema, changelogPaths, type ChangelogEntryDto } from "@silverhand/shared";
import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { api, ApiError } from "@/lib/api";
import { getPlatform } from "@/platform";

export function useAppVersion(): string | null {
  const [version, setVersion] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void getPlatform()
      .getAppVersion?.()
      .then((value) => {
        if (!cancelled && value?.trim()) {
          setVersion(value.trim());
        }
      })
      .catch(() => {
        // Ignore version lookup failures; changelog list remains readable.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return version;
}

export function useChangelogs(enabled = true): UseQueryResult<ChangelogEntryDto[]> {
  const platform = getPlatform().appPlatform;

  return useQuery({
    queryKey: ["changelogs", platform ?? "all"],
    enabled,
    staleTime: 5 * 60_000,
    retry: (failureCount, error) => {
      if (
        error instanceof ApiError &&
        error.kind === "http" &&
        error.status >= 400 &&
        error.status < 500
      ) {
        return false;
      }
      return failureCount < 1;
    },
    queryFn: async ({ signal }) => {
      const raw = await api<unknown>(changelogPaths.list({ platform }), { signal });
      const parsed = ChangelogListDtoSchema.parse(raw);
      return parsed.changelogs;
    },
  });
}
