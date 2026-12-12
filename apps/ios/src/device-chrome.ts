import type { NativeBridge } from "./bridge";

/** Mirrors native chrome (the page bar's extent, and on iPhone Duo the fold)
 * onto the document root, where the shared styles read it. */
export async function installDeviceChrome(bridge: NativeBridge): Promise<void> {
  const root = document.documentElement;

  await Promise.all([
    // Where the native page bar ends, and the height of the view tabs under it.
    // A page drawing its header there clears them (`[data-native-bar-clearance]`).
    // On iPhone Duo the bars stand on a side edge, in place of the wide layout's rail.
    bridge.addListener("barMetrics", ({ bottom, tabs, vertical }) => {
      root.style.setProperty("--native-bar-bottom", `${bottom}px`);
      root.style.setProperty("--native-bar-tabs", `${tabs}px`);
      if (vertical) root.dataset["verticalBar"] = "";
      else delete root.dataset["verticalBar"];
    }),
    // A half-open iPhone Duo divides the display at the fold; `start`/`end` are
    // the band's edges along the dividing axis.
    bridge.addListener("fold", (fold) => {
      if (!fold.axis) {
        delete root.dataset["fold"];
        root.style.removeProperty("--fold-start");
        root.style.removeProperty("--fold-end");
        return;
      }
      root.dataset["fold"] = fold.axis;
      root.style.setProperty("--fold-start", `${fold.start}px`);
      root.style.setProperty("--fold-end", `${fold.end}px`);
    }),
  ]);
}
