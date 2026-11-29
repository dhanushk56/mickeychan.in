"use client";

import { useEffect } from "react";

// Ctrl/Cmd+U opens the page source in the browser. The site cancels that
// shortcut everywhere, and the text editor still handles it for underline.
export default function NoViewSource() {
  useEffect(() => {
    const onKeyDown = (event) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
      if (event.key.toLowerCase() !== "u") return;
      event.preventDefault();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
  return null;
}
