# ProtokollPilot Betriebsrat (Browser-Version)

Sitzungsprotokolle für den Betriebsrat als reine Browser-App. Es wird nichts
installiert und es gibt keinen Server, der Protokollinhalte empfängt.

## So funktioniert die App

- **Speicherung:** Protokolle, frühere Versionen, Papierkorb, Profil und Anlagen
  liegen in IndexedDB dieses Browsers, AES-256-GCM-verschlüsselt.
- **Schlüssel:** wird beim Entsperren aus der Passphrase abgeleitet
  (PBKDF2-SHA-256, 600 000 Runden), ist nicht exportierbar und lebt nur im
  Arbeitsspeicher des Tabs. Nach 15 Minuten ohne Eingabe sperrt die App.
- **Datenbank:** SQLite im Browser (sql.js). Schema und Migrationen unter
  `db/` und `drizzle/` sind unverändert aus dem Quellstand übernommen.
- **API:** Der frühere Cloudflare-Worker-Code (`worker/`) läuft im Browser.
  `src/local/api.ts` fängt alle Anfragen an `/api/*` ab. Der Service Worker
  (`public/sw.js`) beantwortet nur Anfragen, die der Browser selbst stellt
  (z. B. Bilder von Anlagen), indem er den entsperrten Tab fragt.
- **Abschottung:** Eine Content-Security-Policy in `index.html` verbietet
  Verbindungen zu fremden Servern (`connect-src 'self'`).
- **Ein Tab:** Über die Web-Locks-API läuft die App nur in einem Tab, damit
  sich Speicherstände nicht überschreiben.
- **Sicherung:** Im Reiter „Datenschutz“ lässt sich eine verschlüsselte
  Gesamtsicherung (`.ppsicherung`) herunterladen und beim Einrichten wieder
  einspielen. Ohne Sicherung sind die Daten beim Löschen der Browserdaten weg.

## Wissensbestand (Obsidian-Vault)

Im Reiter „Wissensbestand“ werden Unterlagen (PDF – eingescannte Seiten per lokaler Texterkennung –, Word .docx, Excel .xlsx, PowerPoint .pptx, Bilder per Texterkennung, Text, Markdown und Quelltext) ausschließlich im Browser in Markdown umgewandelt und verschlüsselt im Tresor gespeichert. PDF-Seiten werden zu Abschnitten („Seite N“), damit der KI-Agent Fundstellen zitieren kann. Unterlagen mit personenbezogenen Daten werden gekennzeichnet und sind erst nach ausdrücklicher Freigabe für den Agenten nutzbar.

Die Regeldatei „00 Regeln für den KI-Agenten.md“ ist in der App bearbeitbar. Der Export erzeugt ein Zip mit der Ordnerstruktur eines Obsidian-Vaults (Regeldatei, Index, Ordner „Unterlagen“). Das Zip ist unverschlüsselt und gehört nur auf ein verschlüsseltes Laufwerk.

## Entwicklung

```bash
npm install
npm run dev            # http://127.0.0.1:5173
npm test               # Speicher-, Revisions- und Sicherungstests (Node)
npm run build          # Typprüfung und statischer Build nach dist/
npm run preview        # Build lokal ausliefern (http://127.0.0.1:4173)
npm run test:e2e       # Ende-zu-Ende-Test gegen preview (Playwright)
```

Für den Betrieb in einem Unterordner (z. B. GitHub Pages):
`BASE_PATH=/protokollpilot-browser/ npm run build`.

Tests verwenden ausschließlich erfundene Daten.
