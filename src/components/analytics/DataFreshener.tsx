"use client";

import { useEffect } from "react";

/**
 * Silent component that checks if demo data is stale on first page load.
 * If stale (>8 days since last service summary), triggers an auto-refresh.
 * Runs once per session via sessionStorage flag.
 */
export function DataFreshener() {
  useEffect(() => {
    const key = "mc-data-checked";
    if (sessionStorage.getItem(key)) return;
    sessionStorage.setItem(key, "1");

    fetch("/api/refresh")
      .then((r) => r.json())
      .then((data) => {
        if (data.refreshed) {
          console.log("[Modern.Church] Demo data auto-refreshed:", data.result);
        }
      })
      .catch(() => {
        // Silent fail — demo data just stays as-is
      });
  }, []);

  return null;
}
