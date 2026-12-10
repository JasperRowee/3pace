/**
 * Real-browser fixture for the Track 9 file center: the real DocsCardWall (default list view, toolbar, batch bar,
 * AI actions) over a mocked app state. Driven by ./file-center-viewport.mjs in headless Chrome.
 */
import { createRoot } from "react-dom/client";
import "../../../../styles.css";
import { DocsCardWall } from "../../DocsCardWall";

const theme = new URLSearchParams(window.location.search).get("theme") === "dark" ? "dark" : "light";
document.documentElement.dataset.theme = theme;
document.documentElement.classList.toggle("dark", theme === "dark");
document.body.style.margin = "0";
localStorage.removeItem("3pace.files.viewMode");

function App() {
  return (
    <div data-fixture-root style={{ height: "100vh", display: "flex", flexDirection: "column", background: "var(--bg-canvas)" }}>
      <DocsCardWall onOpenDoc={() => {}} onOpenFolder={() => {}} />
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
(window as unknown as { __fixtureReady: boolean }).__fixtureReady = true;
