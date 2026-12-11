import { useEffect, useMemo } from "react";
import { useAppState } from "../state/AppStateContext.tsx";
import { App as ArenaLabApp } from "./modellab/arena-lab/App.tsx";

export interface ModelLabViewProps {
  isActive?: boolean;
  pendingRun?: { runId: string | null; nonce: number } | null;
  onConsumePendingRun?: () => void;
}

export function ModelLabView({ isActive = true, pendingRun, onConsumePendingRun }: ModelLabViewProps = {}) {
  const { snapshot } = useAppState();

  const initialSnapshot = useMemo(
    () => ({
      bots: snapshot.bots,
      models: snapshot.models,
      skills: snapshot.skills,
      modelDomainPrefs: snapshot.modelDomainPrefs,
    }),
    [snapshot.bots, snapshot.models, snapshot.skills, snapshot.modelDomainPrefs],
  );

  useEffect(() => {
    if (pendingRun && onConsumePendingRun) {
      onConsumePendingRun();
    }
  }, [pendingRun, onConsumePendingRun]);

  return (
    <div className="relative h-full w-full overflow-hidden" style={{ background: "var(--bg-canvas, #ffffff)" }}>
      <ArenaLabApp initialSnapshot={initialSnapshot} isActive={isActive} />
    </div>
  );
}
