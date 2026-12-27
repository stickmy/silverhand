import { createContext, useContext, type ReactNode } from "react";

export interface ArtifactRefContextValue {
  conversationId: string;
  onOpenArtifact?: (artifact: { id: string; title: string }) => void;
}

const ArtifactRefContext = createContext<ArtifactRefContextValue | null>(null);

export function ArtifactRefContextProvider({
  value,
  children,
}: {
  value: ArtifactRefContextValue | null;
  children: ReactNode;
}): JSX.Element {
  return <ArtifactRefContext.Provider value={value}>{children}</ArtifactRefContext.Provider>;
}

export function useArtifactRefContext(): ArtifactRefContextValue | null {
  return useContext(ArtifactRefContext);
}
