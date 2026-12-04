import { type CSSProperties, type ReactNode, useState } from "react";
import { useReveal } from "../hooks/useReveal.ts";

export interface KineticCardProps {
  children: ReactNode;
  className?: string;
  style?: CSSProperties;
  delayMs?: number;
  maxTilt?: number;
}

/**
 * Tactile Apple/Linear-grade card with pointer-driven 3D micro-tilt,
 * subtle specular light sheen, and scroll-choreographed entrance.
 */
export function KineticCard({
  children,
  className = "",
  style,
  delayMs = 0,
  maxTilt = 4.5,
}: KineticCardProps) {
  const { ref, visible } = useReveal(0.1);
  const [tilt, setTilt] = useState({ rx: 0, ry: 0, gx: 50, gy: 50, hovering: false });

  return (
    <div
      ref={ref}
      className={`k-card-outer reveal-block ${visible ? "is-visible" : ""} ${className}`}
      style={{ transitionDelay: `${delayMs}ms`, ...style }}
      onPointerMove={(e) => {
        const rect = e.currentTarget.getBoundingClientRect();
        const px = (e.clientX - rect.left) / rect.width;
        const py = (e.clientY - rect.top) / rect.height;
        setTilt({
          rx: (0.5 - py) * maxTilt * 2,
          ry: (px - 0.5) * maxTilt * 2,
          gx: px * 100,
          gy: py * 100,
          hovering: true,
        });
      }}
      onPointerLeave={() => setTilt({ rx: 0, ry: 0, gx: 50, gy: 50, hovering: false })}
    >
      <div
        className="k-card-inner"
        style={{
          transform: tilt.hovering
            ? `perspective(1000px) rotateX(${tilt.rx.toFixed(2)}deg) rotateY(${tilt.ry.toFixed(2)}deg) translateY(-3px)`
            : "perspective(1000px) rotateX(0deg) rotateY(0deg) translateY(0px)",
          transition: tilt.hovering
            ? "transform 110ms ease-out, box-shadow 220ms ease"
            : "transform 460ms cubic-bezier(0.22, 1, 0.36, 1), box-shadow 320ms ease",
        }}
      >
        <div
          className="k-card-sheen"
          aria-hidden="true"
          style={{
            opacity: tilt.hovering ? 1 : 0,
            background: `radial-gradient(380px circle at ${tilt.gx}% ${tilt.gy}%, rgba(255,255,255,0.75), rgba(11,12,15,0.025) 45%, transparent 72%)`,
          }}
        />
        {children}
      </div>
    </div>
  );
}
