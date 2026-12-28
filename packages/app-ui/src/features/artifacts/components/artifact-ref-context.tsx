import type { ReactNode } from "react";
import {
  ArtifactRefContext,
  useArtifactRefContext,
  type ArtifactRefContextValue,
} from "../model/artifact-ref-context";

export { useArtifactRefContext, type ArtifactRefContextValue };

export function ArtifactRefContextProvider({
  value,
  children,
}: {
  value: ArtifactRefContextValue | null;
  children: ReactNode;
}): JSX.Element {
  return <ArtifactRefContext.Provider value={value}>{children}</ArtifactRefContext.Provider>;
}
