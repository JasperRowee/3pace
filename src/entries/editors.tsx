import React from "react";
import { createRoot } from "react-dom/client";
import "../styles/global.css";
import { EditorsPage } from "../pages/EditorsPage.tsx";

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <EditorsPage />
  </React.StrictMode>,
);
