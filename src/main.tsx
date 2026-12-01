import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "./i18n";
import "./index.css";
import { initTheme } from "./app/theme";
import { prefetchFinder, prefetchScreens } from "./app/router";

// The cached theme is applied before the first render; the saved one loads in the background.
initTheme();
ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);

// Warm the Finder once the first frame is on screen: its screen chunk plus the globe's three.js
// chunk are the largest thing the app ever loads, and fetching them while the student reads the
// screen in front of them is what makes the globe appear on the first click. It runs here, not in
// a component, on purpose: StrictMode's development double-mount cannot repeat it, and the wait
// for the first frame keeps it off the startup critical path. In production StrictMode is inert.
requestAnimationFrame(() => {
  setTimeout(prefetchFinder, 0);
  // The two small destinations follow once that work has settled.
  setTimeout(prefetchScreens, 1200);
});
