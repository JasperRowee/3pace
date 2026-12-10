/**
 * Presenter mode logic (pure): keyboard → navigation, "type a number + Enter" jump, and a pausable timer.
 *   next: → ↓ Space PageDown N · prev: ← ↑ PageUp P Backspace · Home / End · digits + Enter · Esc exits
 */
export interface PresenterState {
  index: number;
  count: number;
  /** digits typed for a jump */
  typed: string;
  exited: boolean;
}

export type PresenterKey = { key: string; metaKey?: boolean; ctrlKey?: boolean; altKey?: boolean };

export function initialPresenter(count: number, index = 0): PresenterState {
  return { index: clamp(index, count), count, typed: "", exited: false };
}

const clamp = (i: number, count: number) => Math.max(0, Math.min(Math.max(0, count - 1), i));

/** Next state for a key; `handled` = the key belongs to the presenter (caller prevents the default). */
export function presenterKey(s: PresenterState, e: PresenterKey): { state: PresenterState; handled: boolean } {
  if (e.metaKey || e.ctrlKey || e.altKey) return { state: s, handled: false };
  const go = (i: number) => ({ state: { ...s, index: clamp(i, s.count), typed: "" }, handled: true });
  switch (e.key) {
    case "ArrowRight":
    case "ArrowDown":
    case " ":
    case "Spacebar":
    case "PageDown":
    case "n":
    case "N":
      return go(s.index + 1);
    case "ArrowLeft":
    case "ArrowUp":
    case "PageUp":
    case "p":
    case "P":
    case "Backspace":
      return s.typed ? { state: { ...s, typed: s.typed.slice(0, -1) }, handled: true } : go(s.index - 1);
    case "Home":
      return go(0);
    case "End":
      return go(s.count - 1);
    case "Enter": {
      if (!s.typed) return go(s.index + 1);
      const n = Number(s.typed);
      return go(Number.isFinite(n) && n >= 1 ? n - 1 : s.index);
    }
    case "Escape":
      return { state: { ...s, exited: true, typed: "" }, handled: true };
    default:
      if (/^[0-9]$/.test(e.key)) return { state: { ...s, typed: (s.typed + e.key).slice(-4) }, handled: true };
      return { state: s, handled: false };
  }
}

export interface PresenterTimer {
  /** accumulated ms while paused / before the current run */
  acc: number;
  /** wall clock when the current run started; null = paused */
  since: number | null;
}

export const timerReset = (): PresenterTimer => ({ acc: 0, since: null });
export const timerStart = (t: PresenterTimer, now: number): PresenterTimer => (t.since === null ? { acc: t.acc, since: now } : t);
export const timerPause = (t: PresenterTimer, now: number): PresenterTimer => (t.since === null ? t : { acc: t.acc + Math.max(0, now - t.since), since: null });
export const timerElapsed = (t: PresenterTimer, now: number): number => t.acc + (t.since === null ? 0 : Math.max(0, now - t.since));

/** mm:ss (h:mm:ss past an hour), tabular. */
export function formatElapsed(ms: number): string {
  const total = Math.floor(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return h ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

/** CSS animation for a slide transition; none when the user prefers reduced motion. */
export function transitionStyle(kind: string, ms: number, reducedMotion: boolean): { animation?: string } {
  if (reducedMotion || kind === "none" || ms <= 0) return {};
  const name = kind === "push" ? "tp-slide-push" : "tp-slide-fade";
  return { animation: `${name} ${ms}ms cubic-bezier(0.22, 1, 0.36, 1)` };
}
