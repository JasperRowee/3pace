import React, { useState } from "react";
import { Check, ChevronDown } from "lucide-react";
import type { ConnectionState } from "./useStandaloneBridge.ts";

export type { ConnectionState };

export function ConnectionStatusDot({ state }: { state: ConnectionState }) {
  const title =
    state === "connected"
      ? "已连接到电脑"
      : state === "reconnecting"
        ? "重连中…"
        : "未连接（离线）";
  const background =
    state === "connected"
      ? "#16A34A"
      : state === "reconnecting"
        ? "#D97706"
        : "var(--m-ink-3)";
  const boxShadow =
    state === "connected"
      ? "0 0 0 2px rgba(22, 163, 74, 0.16)"
      : state === "reconnecting"
        ? "0 0 0 2px rgba(217, 119, 6, 0.18)"
        : "none";

  return (
    <span
      title={title}
      style={{
        width: 6,
        height: 6,
        borderRadius: 999,
        background,
        boxShadow,
        opacity: state === "offline" ? 0.45 : 1,
        flexShrink: 0,
        transition: "background-color 220ms ease, box-shadow 220ms ease, opacity 220ms ease",
      }}
    />
  );
}

export interface CapsuleOption {
  value: string;
  label: string;
  sublabel?: string;
}

export interface MobileRootHeaderProps {
  title: string;
  userName: string;
  p2pOnline?: boolean;
  connectionState?: ConnectionState;
  capsuleLabel?: string;
  capsuleOptions?: CapsuleOption[];
  capsuleValue?: string;
  onSelectCapsule?: (value: string) => void;
  rightAction?: React.ReactNode;
  onPressAvatar?: () => void;
}

export function MobileRootHeader({
  title,
  p2pOnline = true,
  connectionState,
  capsuleLabel,
  capsuleOptions,
  capsuleValue,
  onSelectCapsule,
  rightAction,
  onPressAvatar,
}: MobileRootHeaderProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const resolvedState: ConnectionState = connectionState ?? (p2pOnline ? "connected" : "offline");
  const statusAria =
    resolvedState === "connected"
      ? "（已连接）"
      : resolvedState === "reconnecting"
        ? "（重连中）"
        : "（离线）";

  return (
    <div className="tp-safe-top" style={{ background: "var(--m-canvas)", position: "relative", zIndex: 20 }}>
      <div className="tp-mobile-topbar">
        <button
          type="button"
          onClick={onPressAvatar}
          aria-label={`3pace · ${title}${statusAria}`}
          style={{
            border: "none",
            background: "transparent",
            padding: 0,
            margin: 0,
            display: "inline-flex",
            alignItems: "center",
            gap: 7,
            color: "var(--m-ink)",
            cursor: onPressAvatar ? "pointer" : "default",
          }}
        >
          <svg
            xmlns="http://www.w3.org/2000/svg"
            viewBox="192.5 169 95 22"
            width={84}
            height={19.5}
            fill="currentColor"
            aria-hidden="true"
            style={{ display: "block" }}
          >
            <path d="M252.05937,180.11035c-0.05801,-4.13102 2.65199,-6.93422 6.18051,-6.93422c2.72017,0 6.48314,0 8.60318,0c0.97007,0 1.62171,0.21105 1.60382,1.62158c-0.0107,0.84439 -0.68019,1.4755 -1.6038,1.47635c-2.40809,0.00223 -6.82256,0.00651 -7.93873,0.00894c-2.13625,0.00466 -3.69045,1.35639 -3.66248,3.49246c0.02813,2.1479 1.47963,3.62114 3.62764,3.60348c2.06826,-0.01701 7.47609,-0.0364 8.32753,-0.04341c0.82493,-0.00678 1.37357,0.61901 1.35338,1.44372c-0.0371,1.51547 -0.66258,1.66236 -1.66142,1.66236c-1.7267,0 -7.3933,0 -8.87524,0c-2.54889,0 -5.89002,-1.74737 -5.95439,-6.33126z" />
            <path d="M224.94856,186.42909c-1.48193,0 -4.09725,0 -5.82396,0c-0.99884,0 -1.69254,-0.66399 -1.66142,-1.66236c0.02571,-1.32704 0.52844,-1.4505 1.35338,-1.44372c0.85144,0.007 3.20799,0.0264 5.27625,0.04341c2.14802,0.01767 3.5995,-1.45557 3.62763,-3.60348c0.02798,-2.13607 -1.52623,-3.4878 -3.66248,-3.49246c-1.55643,-0.00339 -3.33292,-0.00727 -4.76197,-0.01038c-1.83549,-0.004 -2.87459,1.35838 -2.88818,3.19383c-0.01303,1.76008 -0.02906,8.20631 -0.04162,9.90084c-0.0058,0.7828 -0.50145,1.35682 -1.28427,1.35682c-0.61669,0 -2.11752,0 -2.11752,0c0,0 0,-9.022 0,-11.2921c0,-3.64723 2.38254,-6.25588 6.02976,-6.25588c2.15241,0 4.37678,0 5.72828,0c3.52852,0 6.23852,2.80321 6.18051,6.93422c-0.06437,4.58389 -3.4055,6.33125 -5.95439,6.33125z" />
            <path d="M269.31593,179.98125c-0.05801,-4.13102 2.65199,-6.93422 6.18051,-6.93422c0.75654,0 4.33979,0 7.34801,0c2.56783,0 4.39406,1.66032 4.42235,4.228c0.02557,2.32135 -1.83342,3.75072 -4.15489,3.76291c-2.66419,0.01399 -10.23876,0.05376 -10.23876,0.05376c0,0 0.01784,2.24596 2.6366,2.33147c3.1555,0.10303 8.21102,-0.11802 9.8513,-0.11347c0.81309,0.00226 1.28974,0.53935 1.29307,1.35244c0.06678,1.59834 -0.4348,1.81096 -1.40505,1.81096c-2.80349,0 -8.89877,0 -10.03228,0c-2.54889,0 -5.83649,-1.90795 -5.90086,-6.49184zM283.21918,178.20351c0.67943,0 1.07805,-0.30493 1.03636,-1.03637c-0.04182,-0.73373 -0.464,-1.19696 -1.03636,-1.19696c-0.20663,0 -4.36438,0.01698 -7.43853,-0.01278c-2.81141,-0.02722 -3.07287,2.44096 -3.07287,2.44096c0,0 9.93903,-0.19485 10.5114,-0.19485z" />
            <path d="M231.94221,180.17415c-0.05767,-4.10572 2.63584,-6.89891 6.14288,-6.90808c1.34327,-0.00351 3.55409,-0.00929 5.6934,-0.01489c3.62503,-0.00948 5.69791,2.57661 6.34253,6.14387c0.40772,2.25627 1.80562,7.08341 1.80562,7.08341c0,0 -2.17643,-0.03332 -2.78424,-0.04262c-0.49143,-0.00753 -0.74032,-0.34118 -0.8542,-0.8193c-0.29001,-1.21767 -0.83884,-3.55815 -1.1819,-5.24638c-0.48142,-2.36907 -1.80347,-4.0493 -3.62779,-4.04055c-1.42035,0.00681 -3.18603,0.01528 -4.73298,0.0227c-2.12324,0.01018 -3.66798,1.35772 -3.64018,3.48072c0.02796,2.13475 1.47062,3.59526 3.60556,3.57211c2.05567,-0.02228 4.57261,-0.04768 5.41887,-0.05685c0.81991,-0.00888 1.72731,0.02947 1.63637,1.4314c0.03094,0.9922 -0.94978,1.65396 -1.94254,1.65656c-1.71619,0.00449 -4.49032,0.01129 -5.96323,0.01514c-2.53337,0.00663 -5.85416,-1.7214 -5.91814,-6.27723z" />
            <path d="M192.86019,184.99025c0.24604,-0.82552 0.53802,-1.64183 1.51439,-1.6559c1.55617,-0.02244 8.39001,-0.10252 11.51554,-0.14758c1.28877,-0.01858 2.1954,-0.80245 2.22794,-2.09094c0.0346,-1.37003 -1.10708,-2.17713 -2.47755,-2.17926c-1.43069,-0.00223 -6.3797,-0.00804 -8.44463,-0.01126c-1.65479,-0.00128 -1.56975,-0.51732 -1.4093,-1.32728c0.23821,-1.20248 0.66684,-1.88092 1.72385,-1.87749c1.14154,0.00369 5.62532,0.01426 7.8797,0.02156c1.2363,0.004 2.29009,-0.61193 2.28028,-1.84819c-0.00628,-0.79104 -0.42237,-1.44504 -1.21344,-1.44503c-1.49624,0.00001 -8.09216,0.00004 -10.98197,0.00005c-0.88854,0.00001 -1.05521,-0.2546 -1.50744,-1.44462c-0.40885,-1.07586 0.30626,-1.69587 1.45719,-1.69587c2.83467,0 8.83794,0 10.96941,0c2.48221,0 4.41836,1.91468 4.44727,4.21032c0.02555,2.02869 -1.43239,3.5153 -1.43239,3.5153c0,0 1.88429,1.15225 1.9471,3.89423c0.07247,3.16365 -1.92313,5.52728 -5.08761,5.52728c-2.37838,0 -9.19052,0 -11.95553,0c-1.67465,0 -1.73173,-0.50953 -1.45282,-1.44532z" />
          </svg>
          <ConnectionStatusDot state={resolvedState} />
        </button>

        <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
          {rightAction}

          {capsuleLabel && (
            <div style={{ position: "relative" }}>
              <button
                type="button"
                className="tp-filter-capsule"
                onClick={() => {
                  if (capsuleOptions && capsuleOptions.length > 0) {
                    setMenuOpen((v) => !v);
                  }
                }}
              >
                <span
                  style={{
                    width: 16,
                    height: 16,
                    borderRadius: 999,
                    background: "var(--m-capsule-bg)",
                    color: "var(--m-capsule-ink)",
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    flexShrink: 0,
                  }}
                >
                  <span
                    style={{
                      width: 5,
                      height: 5,
                      borderRadius: 999,
                      background: "var(--m-capsule-ink)",
                    }}
                  />
                </span>
                <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {capsuleLabel}
                </span>
                {capsuleOptions && capsuleOptions.length > 0 && (
                  <ChevronDown size={13} strokeWidth={2} style={{ color: "var(--m-ink-3)", flexShrink: 0 }} />
                )}
              </button>

              {menuOpen && capsuleOptions && (
                <>
                  <div
                    onClick={() => setMenuOpen(false)}
                    style={{ position: "fixed", inset: 0, zIndex: 35 }}
                  />
                  <div
                    style={{
                      position: "absolute",
                      right: 0,
                      top: "calc(100% + 6px)",
                      zIndex: 40,
                      minWidth: 184,
                      background: "var(--m-surface)",
                      border: "1px solid var(--m-border)",
                      borderRadius: 16,
                      boxShadow: "0 12px 32px rgba(0, 0, 0, 0.12)",
                      padding: 5,
                      display: "flex",
                      flexDirection: "column",
                      gap: 2,
                    }}
                  >
                    {capsuleOptions.map((opt) => {
                      const selected = opt.value === capsuleValue;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          onClick={() => {
                            onSelectCapsule?.(opt.value);
                            setMenuOpen(false);
                          }}
                          style={{
                            width: "100%",
                            padding: "8px 10px",
                            borderRadius: 11,
                            border: "none",
                            background: selected ? "var(--m-subtle)" : "transparent",
                            color: "var(--m-ink)",
                            fontSize: 13,
                            fontWeight: selected ? 600 : 450,
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: 10,
                            cursor: "pointer",
                            textAlign: "left",
                          }}
                        >
                          <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                            {opt.label}
                            {opt.sublabel ? (
                              <span style={{ color: "var(--m-ink-3)", fontSize: 11.5, marginLeft: 4 }}>
                                {opt.sublabel}
                              </span>
                            ) : null}
                          </span>
                          {selected && <Check size={13} strokeWidth={2.2} />}
                        </button>
                      );
                    })}
                  </div>
                </>
              )}
            </div>
          )}

        </div>
      </div>
    </div>
  );
}
