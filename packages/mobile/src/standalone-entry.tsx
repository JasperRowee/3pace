import React, { Component, StrictMode, type ErrorInfo, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import "./mobile.css";
import { getNativeConfig } from "./api.ts";
import { MobileApp } from "./MobileApp.tsx";

interface ErrorBoundaryState {
  error: Error | null;
}

class MobileErrorBoundary extends Component<{ children: ReactNode }, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("[3pace-mobile] Uncaught UI error:", error, info.componentStack);
  }

  render() {
    if (this.state.error) {
      return (
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            height: "100dvh",
            padding: 24,
            background: "#ffffff",
            color: "#111315",
            fontFamily: "-apple-system, BlinkMacSystemFont, 'SF Pro Text', sans-serif",
          }}
        >
          <div style={{ maxWidth: 360, width: "100%" }}>
            <h2 style={{ fontSize: 17, fontWeight: 600, marginBottom: 8 }}>页面遇到了一点小问题</h2>
            <p style={{ fontSize: 13, color: "#666", marginBottom: 14, lineHeight: 1.5 }}>
              已拦截异常避免白屏，点击下方按钮可立即恢复。
            </p>
            <pre
              style={{
                fontSize: 11,
                padding: 10,
                borderRadius: 10,
                background: "#f3f4f6",
                overflowX: "auto",
                marginBottom: 14,
                whiteSpace: "pre-wrap",
                wordBreak: "break-word",
              }}
            >
              {this.state.error.message}
            </pre>
            <button
              type="button"
              onClick={() => window.location.reload()}
              style={{
                height: 38,
                padding: "0 18px",
                borderRadius: 999,
                border: "none",
                background: "#111315",
                color: "#ffffff",
                fontSize: 13,
                fontWeight: 600,
                cursor: "pointer",
              }}
            >
              重新加载
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

function resolveInitialApiBase(): string {
  if (typeof window === "undefined") return "";
  const nativeBase = getNativeConfig()?.apiBase?.trim();
  if (nativeBase) return nativeBase;
  try {
    const fromQuery = new URLSearchParams(window.location.search).get("apiBase")?.trim();
    if (fromQuery) return fromQuery;
  } catch {
    // ignore malformed query string
  }
  if (window.location.protocol === "http:" || window.location.protocol === "https:") {
    return window.location.origin;
  }
  return "";
}

const rootEl = document.getElementById("root");
if (!rootEl) throw new Error("Missing #root element");

createRoot(rootEl).render(
  <StrictMode>
    <MobileErrorBoundary>
      <MobileApp apiBase={resolveInitialApiBase()} />
    </MobileErrorBoundary>
  </StrictMode>,
);
