import React, { useEffect, useRef, useState } from "react";
import { cn } from "@3pace/ui";

export interface SwipeBackScreenProps {
  onBack: () => void;
  disabled?: boolean;
  className?: string;
  style?: React.CSSProperties;
  children: React.ReactNode;
}

type SwipePhase = "idle" | "dragging" | "snapping" | "dismissing";

function triggerLightHaptic(): void {
  try {
    (
      window as unknown as {
        webkit?: {
          messageHandlers?: {
            threePace?: { postMessage?: (message: unknown) => void };
          };
        };
      }
    ).webkit?.messageHandlers?.threePace?.postMessage?.({
      action: "haptic",
      style: "light",
    });
  } catch {
    // Ignore outside iOS WKWebView
  }
}

export function SwipeBackScreen({
  onBack,
  disabled = false,
  className,
  style,
  children,
}: SwipeBackScreenProps) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [phase, setPhase] = useState<SwipePhase>("idle");
  const [dragX, setDragX] = useState(0);
  const [entered, setEntered] = useState(false);

  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;

  const onBackRef = useRef(onBack);
  onBackRef.current = onBack;

  const dismissedRef = useRef(false);
  const dismissTimerRef = useRef<number | null>(null);
  const snapTimerRef = useRef<number | null>(null);

  const trackingRef = useRef({
    active: false,
    locked: false,
    startX: 0,
    startY: 0,
    startTime: 0,
    lastDx: 0,
    vw: 390,
  });

  useEffect(() => {
    if (!disabled) return;
    trackingRef.current.active = false;
    trackingRef.current.locked = false;
    trackingRef.current.lastDx = 0;
    if (snapTimerRef.current !== null) {
      window.clearTimeout(snapTimerRef.current);
      snapTimerRef.current = null;
    }
    if (!dismissedRef.current) {
      setDragX(0);
      setPhase("idle");
    }
  }, [disabled]);

  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;

    const handleTouchStart = (e: TouchEvent) => {
      if (disabledRef.current || dismissedRef.current) return;
      if (e.touches.length !== 1) {
        trackingRef.current.active = false;
        trackingRef.current.locked = false;
        return;
      }
      const touch = e.touches[0];
      if (!touch) return;
      const rect = el.getBoundingClientRect();
      const edgeX = touch.clientX - rect.left;
      if (edgeX > 34) return;

      trackingRef.current = {
        active: true,
        locked: false,
        startX: touch.clientX,
        startY: touch.clientY,
        startTime: Date.now(),
        lastDx: 0,
        vw: rect.width || window.innerWidth || 390,
      };
    };

    const handleTouchMove = (e: TouchEvent) => {
      const t = trackingRef.current;
      if (!t.active || disabledRef.current || dismissedRef.current) return;
      if (e.touches.length !== 1) {
        t.active = false;
        if (t.locked) {
          t.locked = false;
          t.lastDx = 0;
          setPhase("snapping");
          setDragX(0);
          if (snapTimerRef.current !== null) window.clearTimeout(snapTimerRef.current);
          snapTimerRef.current = window.setTimeout(() => {
            setPhase("idle");
            snapTimerRef.current = null;
          }, 200);
        }
        return;
      }

      const touch = e.touches[0];
      if (!touch) return;
      const dx = touch.clientX - t.startX;
      const dy = touch.clientY - t.startY;

      if (!t.locked) {
        if (Math.abs(dy) > 12 && Math.abs(dy) > Math.abs(dx)) {
          t.active = false;
          return;
        }
        if (dx > 8 && dx > Math.abs(dy) * 1.2) {
          t.locked = true;
          setEntered(true);
          if (snapTimerRef.current !== null) {
            window.clearTimeout(snapTimerRef.current);
            snapTimerRef.current = null;
          }
        } else {
          return;
        }
      }

      if (e.cancelable) {
        e.preventDefault();
      }
      const clampedDx = Math.max(0, dx);
      t.lastDx = clampedDx;
      setPhase("dragging");
      setDragX(clampedDx);
    };

    const handleTouchEnd = () => {
      const t = trackingRef.current;
      if (!t.active) return;
      const wasLocked = t.locked;
      const finalDx = t.lastDx;
      const elapsed = Math.max(1, Date.now() - t.startTime);
      const vw = t.vw || window.innerWidth || 390;

      t.active = false;
      t.locked = false;
      t.lastDx = 0;

      if (!wasLocked) return;

      const velocity = finalDx / elapsed;
      if (finalDx > vw * 0.28 || (finalDx > 48 && velocity > 0.45)) {
        dismissedRef.current = true;
        triggerLightHaptic();
        setPhase("dismissing");
        setDragX(vw);
        if (dismissTimerRef.current !== null) window.clearTimeout(dismissTimerRef.current);
        dismissTimerRef.current = window.setTimeout(() => {
          dismissTimerRef.current = null;
          onBackRef.current();
        }, 180);
      } else {
        setPhase("snapping");
        setDragX(0);
        if (snapTimerRef.current !== null) window.clearTimeout(snapTimerRef.current);
        snapTimerRef.current = window.setTimeout(() => {
          setPhase("idle");
          snapTimerRef.current = null;
        }, 200);
      }
    };

    el.addEventListener("touchstart", handleTouchStart, { passive: true });
    el.addEventListener("touchmove", handleTouchMove, { passive: false });
    el.addEventListener("touchend", handleTouchEnd, { passive: true });
    el.addEventListener("touchcancel", handleTouchEnd, { passive: true });

    return () => {
      el.removeEventListener("touchstart", handleTouchStart);
      el.removeEventListener("touchmove", handleTouchMove);
      el.removeEventListener("touchend", handleTouchEnd);
      el.removeEventListener("touchcancel", handleTouchEnd);
    };
  }, []);

  useEffect(() => {
    return () => {
      if (dismissTimerRef.current !== null) window.clearTimeout(dismissTimerRef.current);
      if (snapTimerRef.current !== null) window.clearTimeout(snapTimerRef.current);
    };
  }, []);

  const vw = trackingRef.current.vw || (typeof window !== "undefined" ? window.innerWidth : 390) || 390;
  const isSliding = phase === "dragging" && dragX > 0;
  const showBackdrop = isSliding || phase === "snapping" || phase === "dismissing";
  const progress = Math.min(1, Math.max(0, dragX / Math.max(1, vw)));
  const backdropOpacity =
    phase === "dismissing" ? 0 : phase === "snapping" ? 0.24 : 0.24 * (1 - progress);
  const backdropTransition =
    phase === "dismissing"
      ? "opacity 180ms cubic-bezier(0.22, 1, 0.36, 1)"
      : phase === "snapping"
        ? "opacity 200ms cubic-bezier(0.22, 1, 0.36, 1)"
        : "none";

  let motionStyle: React.CSSProperties = {};
  if (phase === "dragging" && dragX > 0) {
    motionStyle = {
      animation: "none",
      transform: `translate3d(${dragX}px, 0, 0)`,
      transition: "none",
      boxShadow: "-12px 0 32px rgba(0, 0, 0, 0.12)",
      willChange: "transform",
    };
  } else if (phase === "dismissing") {
    motionStyle = {
      animation: "none",
      transform: "translate3d(100%, 0, 0)",
      transition: "transform 180ms cubic-bezier(0.22, 1, 0.36, 1)",
      boxShadow: "-12px 0 32px rgba(0, 0, 0, 0.12)",
      willChange: "transform",
    };
  } else if (phase === "snapping") {
    motionStyle = {
      animation: "none",
      transform: "translate3d(0, 0, 0)",
      transition: "transform 200ms cubic-bezier(0.22, 1, 0.36, 1)",
      boxShadow: "-12px 0 32px rgba(0, 0, 0, 0.12)",
      willChange: "transform",
    };
  } else if (entered) {
    motionStyle = {
      animation: "none",
    };
  }

  return (
    <>
      {showBackdrop && (
        <div
          aria-hidden="true"
          className="tp-swipe-backdrop"
          style={{
            opacity: backdropOpacity,
            transition: backdropTransition,
          }}
        />
      )}
      <div
        ref={rootRef}
        className={cn("tp-stack-screen", className)}
        onAnimationEnd={() => setEntered(true)}
        style={{
          ...style,
          ...motionStyle,
        }}
      >
        {children}
      </div>
    </>
  );
}
