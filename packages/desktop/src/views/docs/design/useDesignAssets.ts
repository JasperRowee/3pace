/**
 * Bitmap assets → same-origin `blob:` URLs. Bytes come from the local server's attachment route (ACL enforced
 * there); a blob URL keeps the canvas untainted so lossless export works in the packaged (file://) app too, and
 * no remote URL ever reaches the renderer.
 */
import { useEffect, useRef, useState } from "react";
import type { DesignScene } from "@3pace/canvas-core";
import { attachmentUrl } from "./designApi.ts";

export function useDesignAssets(scene: DesignScene | null): { urlFor: (attachmentId: string) => string | null; version: number } {
  const urls = useRef(new Map<string, string>());
  const pending = useRef(new Set<string>());
  const [version, setVersion] = useState(0);

  useEffect(() => {
    if (!scene) return;
    let alive = true;
    for (const a of scene.assets.values()) {
      if (urls.current.has(a.attachmentId) || pending.current.has(a.attachmentId)) continue;
      pending.current.add(a.attachmentId);
      void fetch(attachmentUrl(a.attachmentId, a.name))
        .then((r) => (r.ok ? r.blob() : null))
        .then((blob) => {
          pending.current.delete(a.attachmentId);
          if (!blob || !/^image\/(png|jpeg|webp|gif)$/.test(blob.type)) return;
          urls.current.set(a.attachmentId, URL.createObjectURL(blob));
          if (alive) setVersion((v) => v + 1);
        })
        .catch(() => pending.current.delete(a.attachmentId));
    }
    return () => {
      alive = false;
    };
  }, [scene]);

  useEffect(
    () => () => {
      for (const u of urls.current.values()) URL.revokeObjectURL(u);
      urls.current.clear();
    },
    [],
  );

  return { urlFor: (id) => urls.current.get(id) ?? null, version };
}
