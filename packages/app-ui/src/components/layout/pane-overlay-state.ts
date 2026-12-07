import { createContext, useContext } from "react";

export type PaneOverlayMode = "active" | "covered" | "exiting";

const PaneOverlayModeContext = createContext<PaneOverlayMode>("active");

/**
 * Controls how native UIKit overlays inside an attached wide side panel behave
 * across drill-in and close transitions:
 * - `active`: normal live overlays.
 * - `covered`: panel is kept mounted beneath a `DrillInPane` detail view —
 *   hide native overlays in place without removing or animating them away so
 *   both list and detail headers never stack on top of each other.
 * - `exiting`: panel is sliding out after closing — immediately remove native
 *   overlays so UIKit runs their native slide-out transition in lockstep with
 *   the exiting WebView body.
 */
export const PaneOverlayModeProvider = PaneOverlayModeContext.Provider;

export function usePaneOverlayMode(): PaneOverlayMode {
  return useContext(PaneOverlayModeContext);
}
