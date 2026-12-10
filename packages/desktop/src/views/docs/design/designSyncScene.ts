/** Scene helpers for the sync controller (kept apart so the controller stays a thin, testable state machine). */
import { emptyScene, isDesignContent, mergeScenes3, parseScene, type DesignScene } from "@3pace/canvas-core";

export { isDesignContent, mergeScenes3 };

/** Parsed scene of a body; an empty / non-scene body is an empty scene (a base before the first save). */
export function openSceneOrEmpty(text: string): DesignScene {
  return isDesignContent(text) ? parseScene(text).scene : emptyScene();
}
