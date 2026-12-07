/**
 * Typed registration helpers for the synchronous `WKWebView.evaluateJavaScript`
 * callbacks invoked by iOS `SilverhandSplitDividerCoordinator` during 60fps
 * native split-divider drags (where async Capacitor bridge events would lag a
 * frame behind the native drag thumb).
 */

interface NativeSplitWindow extends Window {
  __silverhandSetNativePaneWidth?: (key: string, widthPx: number, done: boolean) => void;
  __silverhandSetNativeSidebarReserved?: (reservedPx: number, widthPx: number) => void;
  __silverhandSetNativeSidebarDragging?: (dragging: boolean) => void;
}

type PaneWidthPin = (width: number, done?: boolean) => void;

const nativePaneWidthPins = new Map<string, PaneWidthPin>();

function ensurePaneWidthDispatcher(): void {
  if (typeof window === "undefined") {
    return;
  }
  const win = window as NativeSplitWindow;
  if (!win.__silverhandSetNativePaneWidth) {
    win.__silverhandSetNativePaneWidth = (key, widthPx, done) => {
      nativePaneWidthPins.get(key)?.(widthPx, done);
    };
  }
}

export function registerNativePaneWidthPin(key: string, pin: PaneWidthPin): () => void {
  ensurePaneWidthDispatcher();
  nativePaneWidthPins.set(key, pin);
  return () => {
    if (nativePaneWidthPins.get(key) === pin) {
      nativePaneWidthPins.delete(key);
    }
  };
}

export function registerNativeSidebarSplitCallbacks(callbacks: {
  onReserved: (reservedPx: number, widthPx: number) => void;
  onDragging: (dragging: boolean) => void;
}): () => void {
  if (typeof window === "undefined") {
    return () => {};
  }
  const win = window as NativeSplitWindow;
  win.__silverhandSetNativeSidebarReserved = callbacks.onReserved;
  win.__silverhandSetNativeSidebarDragging = callbacks.onDragging;
  return () => {
    if (win.__silverhandSetNativeSidebarReserved === callbacks.onReserved) {
      delete win.__silverhandSetNativeSidebarReserved;
    }
    if (win.__silverhandSetNativeSidebarDragging === callbacks.onDragging) {
      delete win.__silverhandSetNativeSidebarDragging;
    }
  };
}
