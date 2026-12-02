import { useCallback, useEffect, useState } from "react";
import type { AppBootstrapSnapshot } from "@3pace/shared";

const EMPTY_SNAPSHOT: AppBootstrapSnapshot = {
  me: {
    id: "user_sen",
    name: "Sen",
    irohNodeId: "iroh-sen-node",
    deviceName: "Sen's iPhone",
    p2pOnline: true,
    pairedDevices: [
      { id: "dev_mac", name: "Sen's MacBook Pro", platform: "mac", online: true, lastSeenAt: Date.now() },
    ],
  },
  friends: [],
  projects: [],
  bots: [],
  groups: [],
  threads: [],
  messagesByThread: {},
  needsYou: [],
  taskLines: [],
  reviewDiffs: [],
  artifacts: [],
  processes: [],
  docs: [],
  mountedFolders: [],
  miniApps: [],
  routines: [],
  skills: [],
  mcpServers: [],
  models: [],
};

export interface StandaloneBridgeInput {
  snapshot?: AppBootstrapSnapshot;
  apiBase: string;
  onRefresh?: () => Promise<void>;
  theme?: "light" | "dark";
  onToggleTheme?: () => void;
}

export function useStandaloneBridge({
  snapshot: propSnapshot,
  apiBase,
  onRefresh: propOnRefresh,
  theme: propTheme,
  onToggleTheme: propOnToggleTheme,
}: StandaloneBridgeInput) {
  const [autoSnapshot, setAutoSnapshot] = useState<AppBootstrapSnapshot>(EMPTY_SNAPSHOT);
  const [autoTheme, setAutoTheme] = useState<"light" | "dark">(() => {
    if (typeof document !== "undefined" && document.documentElement.dataset.theme === "dark") {
      return "dark";
    }
    if (typeof window !== "undefined" && window.localStorage.getItem("3pace-theme") === "dark") {
      return "dark";
    }
    return "light";
  });

  const base = apiBase.replace(/\/+$/, "");

  const fetchAutoBootstrap = useCallback(async () => {
    try {
      let res = await fetch(`${base}/api/bootstrap`);
      if (!res.ok && typeof window !== "undefined") {
        res = await fetch("/api/bootstrap");
      }
      if (res.ok) {
        const data = (await res.json()) as AppBootstrapSnapshot;
        setAutoSnapshot(data);
      }
    } catch {
      try {
        const fallback = await fetch("/api/bootstrap");
        if (fallback.ok) {
          const data = (await fallback.json()) as AppBootstrapSnapshot;
          setAutoSnapshot(data);
        }
      } catch {
        // Keep last snapshot when offline
      }
    }
  }, [base]);

  useEffect(() => {
    if (propSnapshot) return;
    void fetchAutoBootstrap();
    if (typeof EventSource === "undefined") return;
    const es = new EventSource(`${base}/api/events`);
    es.onmessage = () => {
      void fetchAutoBootstrap();
    };
    return () => {
      es.close();
    };
  }, [propSnapshot, base, fetchAutoBootstrap]);

  useEffect(() => {
    if (propTheme || typeof document === "undefined") return;
    const sync = () => {
      const next = document.documentElement.dataset.theme === "dark" ? "dark" : "light";
      setAutoTheme(next);
    };
    const observer = new MutationObserver(sync);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "class"] });
    return () => observer.disconnect();
  }, [propTheme]);

  const effectiveToggleTheme = useCallback(() => {
    if (propOnToggleTheme) {
      propOnToggleTheme();
      return;
    }
    setAutoTheme((prev) => {
      const next = prev === "light" ? "dark" : "light";
      if (typeof window !== "undefined") window.localStorage.setItem("3pace-theme", next);
      if (typeof document !== "undefined") {
        document.documentElement.dataset.theme = next;
        document.documentElement.classList.toggle("dark", next === "dark");
      }
      return next;
    });
  }, [propOnToggleTheme]);

  const effectiveRefresh = useCallback(async () => {
    if (propOnRefresh) {
      await propOnRefresh();
    } else {
      await fetchAutoBootstrap();
    }
  }, [propOnRefresh, fetchAutoBootstrap]);

  return {
    snapshot: propSnapshot ?? autoSnapshot,
    theme: propTheme ?? autoTheme,
    onToggleTheme: effectiveToggleTheme,
    onRefresh: effectiveRefresh,
  };
}
