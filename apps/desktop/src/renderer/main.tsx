import { configurePlatform, mountApp } from "@silverhand/app-ui";
import { DESKTOP_REMOTE_ONLY } from "../build-flags";
import { createDesktopPlatform } from "./platform";

const root = document.getElementById("root");
if (!root) throw new Error("root element missing");
// macOS draws the traffic lights inside the window except in full screen.
const insetControls = navigator.userAgent.includes("Mac");
if (insetControls) document.documentElement.dataset["windowControls"] = "inset";
window.silverhand.onFullScreenChange((fullScreen) => {
  if (fullScreen || !insetControls) delete document.documentElement.dataset["windowControls"];
  else document.documentElement.dataset["windowControls"] = "inset";
});
configurePlatform(createDesktopPlatform(window.silverhand, () => window.location.reload()));
mountApp(root, { showServerAddress: DESKTOP_REMOTE_ONLY });
