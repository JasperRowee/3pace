import { useEffect, useRef, useState } from "react";

/**
 * Triggers once when an element enters the comfortable visual zone of the viewport,
 * so visitors unmistakably see every staggered entrance choreography unfold.
 */
export function useReveal(threshold = 0.16) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;

    if (typeof IntersectionObserver === "undefined") {
      setVisible(true);
      return;
    }

    const isNarrow = typeof window !== "undefined" && window.innerWidth <= 768;
    const effectiveThreshold = isNarrow ? Math.min(threshold, 0.04) : threshold;

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            setVisible(true);
            observer.disconnect();
            break;
          }
        }
      },
      {
        threshold: effectiveThreshold,
        rootMargin: isNarrow ? "0px 0px -4% 0px" : "0px 0px -10% 0px",
      },
    );

    observer.observe(el);
    return () => observer.disconnect();
  }, [threshold]);

  return { ref, visible };
}
