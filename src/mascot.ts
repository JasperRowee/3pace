// Live bot mascots, drawn by the same self-hosted avatar engine the app uses.
// @ts-expect-error — plain ESM without bundled types at this path
import { createAvatar, colorValue } from "../vendor/grok-avatar-engine/src/index.mjs";

export interface Mascot {
  setState(state: string): void;
  gaze(point: { x: number; y: number } | null): void;
  destroy(): void;
}

const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
let seq = 0;

/** Mount a mascot into `host` (sized by CSS). Shape/colour are engine names; returns a safe controller. */
export function mountMascot(host: HTMLElement, opts: { seed: string; shape: string; color: string; state?: string; size: number }): Mascot {
  host.replaceChildren();
  let ctrl: { setState(s: string): void; gaze(p: { x: number; y: number } | null): void; destroy(): void } | null = null;
  try {
    ctrl = createAvatar(host, {
      id: `m${seq++}`,
      agentId: opts.seed,
      seed: opts.seed,
      shape: opts.shape,
      color: colorValue(opts.color) ?? opts.color,
      state: opts.state ?? "idle",
      size: opts.size,
      isStatic: reduce,
      isFollowingPointer: false,
    });
  } catch {
    ctrl = null;
  }
  return {
    setState: (s) => {
      try {
        ctrl?.setState(s);
      } catch {
        /* renderer not ready */
      }
    },
    gaze: (p) => {
      try {
        ctrl?.gaze(p);
      } catch {
        /* older engine builds lack gaze */
      }
    },
    destroy: () => {
      try {
        ctrl?.destroy();
      } catch {
        /* already gone */
      }
    },
  };
}

/** Every element with data-mascot="seed,shape,color[,state]" becomes a live mascot. */
export function mountAll(root: ParentNode = document): Map<HTMLElement, Mascot> {
  const out = new Map<HTMLElement, Mascot>();
  root.querySelectorAll<HTMLElement>("[data-mascot]").forEach((el) => {
    const [seed = "bot", shape = "blob", color = "gray", state = "idle"] = el.dataset.mascot!.split(",");
    // The engine draws the body on ~60% of its box; draw past the slot so the body fills it, as the app does.
    const slot = Math.round(el.offsetWidth || Number(el.dataset.size) || 32);
    const size = Math.round(slot * 1.45);
    const inner = document.createElement("span");
    inner.className = "mascot-draw";
    inner.style.cssText = `position:absolute;left:50%;top:50%;width:${size}px;height:${size}px;margin:${-size / 2}px 0 0 ${-size / 2}px;display:block;pointer-events:none`;
    el.replaceChildren(inner);
    out.set(el, mountMascot(inner, { seed, shape, color, state, size }));
  });
  return out;
}
