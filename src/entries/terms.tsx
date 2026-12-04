import React from "react";
import { createRoot } from "react-dom/client";
import "../styles/global.css";
import { TermsPage } from "../pages/TermsPage.tsx";

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <TermsPage />
  </React.StrictMode>,
);
