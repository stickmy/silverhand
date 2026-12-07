import { useEffect, useRef } from "react";
import { useLocale } from "@/lib/i18n";

export interface NativeSheetHandle<State, Event> {
  show(state: State): Promise<void>;
  hide(): Promise<void>;
  subscribe(handler: (event: Event) => void): Promise<() => void>;
}

/**
 * Syncs a declarative sheet state to a native iOS sheet presenter when present,
 * returning `true` so the caller skips rendering the web `<Dialog>`. Tracks
 * ownership per mounted instance so sibling dialogs mounted together never
 * close each other's active native sheet.
 */
export function useNativeSheetBridge<State, Event>(
  sheet: NativeSheetHandle<State, Event> | undefined,
  open: boolean,
  state: State | null,
  onEvent: (event: Event) => void,
): boolean {
  const locale = useLocale();
  const onEventRef = useRef(onEvent);
  onEventRef.current = onEvent;
  const ownsSheetRef = useRef(false);
  const lastSerializedRef = useRef<string | null>(null);

  const serialized = sheet && open && state !== null ? JSON.stringify(state) : null;

  useEffect(() => {
    void locale;
    if (!sheet) {
      return;
    }
    if (!open || serialized === null) {
      if (ownsSheetRef.current) {
        ownsSheetRef.current = false;
        lastSerializedRef.current = null;
        void sheet.hide();
      }
      return;
    }
    if (lastSerializedRef.current === serialized) {
      return;
    }

    ownsSheetRef.current = true;
    lastSerializedRef.current = serialized;
    void sheet.show(JSON.parse(serialized) as State);
  }, [sheet, open, serialized, locale]);

  useEffect(() => {
    if (!sheet || !open) {
      return;
    }

    let unsubscribe: (() => void) | null = null;
    let disposed = false;

    void sheet
      .subscribe((event) => {
        if (!disposed) {
          onEventRef.current(event);
        }
      })
      .then((off) => {
        if (disposed) {
          off();
        } else {
          unsubscribe = off;
        }
      });

    return () => {
      disposed = true;
      unsubscribe?.();
    };
  }, [sheet, open]);

  useEffect(() => {
    return () => {
      if (sheet && ownsSheetRef.current) {
        ownsSheetRef.current = false;
        lastSerializedRef.current = null;
        void sheet.hide();
      }
    };
  }, [sheet]);

  return sheet !== undefined;
}
