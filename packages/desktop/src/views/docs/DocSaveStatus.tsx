import { useSyncExternalStore } from "react";
import { useAppState } from "../../state/AppStateContext";
import { docSaves } from "../../state/docSaves";

export function useDocDraft(id: string) {
  return useSyncExternalStore(docSaves.subscribe, () => docSaves.get(id));
}

export function DocSaveStatus({ id, pending = false, readOnly = false }: { id: string; pending?: boolean; readOnly?: boolean }) {
  const draft = useDocDraft(id);
  const { updateDocOptimistic } = useAppState();
  if (pending || draft?.status === "saving") return <span role="status">保存中…</span>;
  if (draft) return <span role="alert">保存失败 {!readOnly && <button type="button" onClick={() => void updateDocOptimistic(id, draft.patch)}>重试</button>}</span>;
  return <span>已保存</span>;
}
