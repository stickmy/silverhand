import { createContext, useContext } from "react";

export interface ArtifactRefContextValue {
  conversationId: string;
  onOpenArtifact?: (artifact: { id: string; title: string }) => void;
}

export const ArtifactRefContext = createContext<ArtifactRefContextValue | null>(null);

export function useArtifactRefContext(): ArtifactRefContextValue | null {
  return useContext(ArtifactRefContext);
}
