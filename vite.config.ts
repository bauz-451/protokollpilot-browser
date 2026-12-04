import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// Reine Browser-App: statische Dateien, kein Server-Code.
// BASE_PATH erlaubt den Betrieb in einem Unterordner (z. B. GitHub Pages).
export default defineConfig({
  base: process.env.BASE_PATH || "./",
  plugins: [react()],
  build: {
    sourcemap: false,
    target: "es2022",
    chunkSizeWarningLimit: 8000,
    // modell.html: eigene Download-Seite für das Sprachmodell (siehe dort).
    rollupOptions: {
      input: { main: "index.html", modell: "modell.html" },
      // Gemeinsame Hilfsfunktionen in eigene Dateien, damit die Download-Seite nicht den App-Code lädt.
      output: { manualChunks: (id: string) => (id.includes("@mlc-ai/web-llm") ? "webllm" : id.startsWith("\0") || id.includes("vite/preload-helper") ? "helpers" : undefined) },
    },
  },
  worker: { format: "es" },
});
