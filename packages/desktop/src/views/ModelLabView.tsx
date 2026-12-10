import { useEffect } from "react";
import { App as ArenaLabApp } from "./modellab/arena-lab/App.tsx";

export interface ModelLabViewProps {
  pendingRun?: { runId: string | null; nonce: number } | null;
  onConsumePendingRun?: () => void;
}

export function ModelLabView({ pendingRun, onConsumePendingRun }: ModelLabViewProps = {}) {
  useEffect(() => {
    if (pendingRun && onConsumePendingRun) {
      onConsumePendingRun();
    }
  }, [pendingRun, onConsumePendingRun]);

  return (
    <div className="relative h-full w-full overflow-hidden" style={{ background: "var(--bg-canvas, #ffffff)" }}>
      <ArenaLabApp />
    </div>
  );
}
