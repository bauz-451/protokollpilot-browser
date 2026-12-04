import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "../app/globals.css";
import "../app/account.css";
import "../app/ocr.css";
import "./vault.css";
import "../app/theme.css";
import Home from "../app/page";
import { VaultGate } from "./VaultGate";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <VaultGate>
      <Home />
    </VaultGate>
  </StrictMode>,
);
