import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// Reine Browser-App: statische Dateien, kein Server-Code.
// BASE_PATH erlaubt den Betrieb in einem Unterordner (z. B. GitHub Pages).
export default defineConfig({
  base: process.env.BASE_PATH || "./",
  plugins: [react()],
  build: { sourcemap: false, target: "es2022", chunkSizeWarningLimit: 4000 },
  worker: { format: "es" },
});
