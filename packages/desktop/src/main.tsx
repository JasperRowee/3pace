import { Component, StrictMode, type ErrorInfo, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";
import { App } from "./App.tsx";
import { AppStateProvider } from "./state/AppStateContext.tsx";

interface ErrorBoundaryState {
  error: Error | null;
}

class RootErrorBoundary extends Component<{ children: ReactNode }, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("[3pace] Uncaught UI error:", error, info.componentStack);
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
            height: "100vh",
            padding: 32,
            background: "#ffffff",
            color: "#111315",
            fontFamily: "-apple-system, BlinkMacSystemFont, sans-serif",
          }}
        >
          <div style={{ maxWidth: 520, width: "100%" }}>
            <h2 style={{ fontSize: 18, fontWeight: 600, marginBottom: 8 }}>页面遇到了一点小问题</h2>
            <p style={{ fontSize: 13, color: "#666", marginBottom: 14, lineHeight: 1.5 }}>
              已拦截异常避免白屏，你可以直接点击下方按钮恢复。
            </p>
            <pre
              style={{
                fontSize: 11.5,
                padding: 12,
                borderRadius: 10,
                background: "#f5f5f5",
                overflowX: "auto",
                marginBottom: 16,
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
                height: 36,
                padding: "0 16px",
                borderRadius: 999,
                border: "none",
                background: "#111315",
                color: "#ffffff",
                fontSize: 13,
                fontWeight: 500,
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

const rootEl = document.getElementById("root");
if (!rootEl) throw new Error("Missing #root element");

createRoot(rootEl).render(
  <StrictMode>
    <RootErrorBoundary>
      <AppStateProvider>
        <App />
      </AppStateProvider>
    </RootErrorBoundary>
  </StrictMode>,
);
