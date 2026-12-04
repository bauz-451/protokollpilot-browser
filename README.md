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
- **Ordnersicherung:** Die automatische Sicherung der geöffneten Sitzung in
  einen Ordner (jede Minute) schreibt Dateien `*.ppsicherung.json`, die mit dem
  Tresorschlüssel verschlüsselt sind (Salz und Prüfwert in der Datei).
  „Sicherungsdatei öffnen“ entschlüsselt eine Datei wieder – mit dem geöffneten
  Tresor oder, bei einem anderen Tresor, mit dessen Passphrase.

## Vertraulichkeit nach § 79 BetrVG

Jeder TOP lässt sich als „Vertraulich nach § 79 BetrVG“ markieren, wenn der Arbeitgeber Angaben ausdrücklich als Betriebs- oder Geschäftsgeheimnis bezeichnet hat. Der TOP trägt dann in der Tagesordnung, im Protokoll, im Ausdruck und in der Word-Datei einen deutlichen Vermerk. Vor Druck/PDF, Word-Export und Auszug nach § 34 Abs. 2 nennt eine Rückfrage alle betroffenen TOPs. Die Markierung ist ein Hinweis; ob etwas geheimhaltungsbedürftig ist, entscheidet die Erklärung des Arbeitgebers.

## Prüfliste nach § 34 BetrVG

Der Sitzungsassistent zeigt unter „Nach der Sitzung“, was für eine wirksame Niederschrift noch fehlt: Unterschrift von Vorsitz und einem weiteren Mitglied, eigenhändige Anwesenheitsliste, Bestätigungen in Textform bei Video- oder Telefonteilnahme, Abschrift für Arbeitgeber oder Gewerkschaft und Einwendungen. Abgehakt wird unter „Sitzungsdaten“. Gespeichert werden nur Ja/Nein-Angaben, keine Namen.

## Namen pseudonymisieren

Im Sitzungsassistenten öffnet „Namen pseudonymisieren …“ eine Vorschau: bekannte Sprecher und Namen nach „Herr“, „Frau“, „Kollege/Kollegin“ werden vorgeschlagen, weitere lassen sich ergänzen. Ersetzt wird in Notizen, Dialogen, Beschlüssen, TOP-Titeln und Gästen (nicht Vorsitz und Protokollführung). Die Zuordnung wird nicht gespeichert; vorher wird eine wiederherstellbare Version angelegt.

## Beschlussregister

Der Reiter „Beschlüsse“ listet alle Beschlüsse (TOPs mit Beschlusswortlaut oder Abstimmung) aus allen gespeicherten Protokollen. Umsetzungsstand, Frist und Notiz werden je Beschluss in der verschlüsselten lokalen Datenbank gespeichert (Tabelle `decision_tracking`), getrennt vom Protokoll. Fristen trägt man selbst ein; überschrittene Fristen werden hervorgehoben. Beim endgültigen Löschen eines Protokolls werden seine Einträge mit gelöscht.

## Auszug nach § 34 Abs. 2 BetrVG

Unter „Protokoll“ erzeugt „Auszug (§ 34 Abs. 2)“ eine Druck-/PDF-Fassung nur mit den TOPs, an denen Arbeitgeber oder Gewerkschaftsbeauftragte teilgenommen haben. Anwesenheit, Gäste, Gespräche außerhalb der Tagesordnung und Anlagen sind nie enthalten; Diskussion und Wortbeiträge nur, wenn ausdrücklich angehakt.

## Beschlussfähigkeit nach § 33 Abs. 2 BetrVG

Unter „Sitzungsdaten“ und beim Erfassen einer Abstimmung zeigt die App sofort, ob mindestens die Hälfte der Betriebsratsmitglieder teilnimmt. Ersatzmitglieder zählen nur für fehlende Mitglieder; bei einer Abstimmung zählen Ja, Nein und Enthaltung als Teilnahme.

## Wissensbestand (Obsidian-Vault)

Im Reiter „Wissensbestand“ werden Unterlagen (PDF – eingescannte Seiten per lokaler Texterkennung –, Word .docx, Excel .xlsx, PowerPoint .pptx, Bilder per Texterkennung, Text, Markdown und Quelltext) ausschließlich im Browser in Markdown umgewandelt und verschlüsselt im Tresor gespeichert. PDF-Seiten werden zu Abschnitten („Seite N“), damit der KI-Agent Fundstellen zitieren kann. Unterlagen mit personenbezogenen Daten werden gekennzeichnet und sind erst nach ausdrücklicher Freigabe für den Agenten nutzbar.

Die Regeldatei „00 Regeln für den KI-Agenten.md“ ist in der App bearbeitbar. Der Export erzeugt ein Zip mit der Ordnerstruktur eines Obsidian-Vaults (Regeldatei, Index, Ordner „Unterlagen“). Das Zip ist unverschlüsselt und gehört nur auf ein verschlüsseltes Laufwerk.

## KI-Agent

- Reiter „KI-Agent“: beantwortet Fragen nur aus Unterlagen, die im Wissensbestand für den Agenten freigegeben sind. Gesucht wird lokal (BM25 über Abschnitte); das Sprachmodell bekommt nur die gefundenen Abschnitte als nummerierte Quellen.
- Jede Aussage wird als `[Quelle: Dokument, Abschnitt]` ausgegeben; Absätze ohne Beleg werden markiert. Findet sich nichts oder belegt das Modell nichts, meldet der Agent die Wissenslücke und fragt, ob recherchiert werden darf. Eine Internetsuche öffnet erst nach Freigabe und mit einem selbst bestätigten Suchbegriff einen neuen Tab (DuckDuckGo); die App selbst ruft nichts ab.
- Sprachmodell: WebLLM (WebGPU) mit Qwen 3.5 (0.8B/2B/4B/9B). Die App erkennt die Grafikkarte und schlägt ein Modell vor.
- Download nur über `modell.html`: Diese Seite darf als einzige Verbindungen zu Hugging Face und raw.githubusercontent.com aufbauen und legt das Modell im Browser-Cache ab. Die App lädt das Modell ausschließlich aus dem Cache und behält `connect-src 'self'`.
- Ohne gestartetes Modell zeigt der Agent die passenden Fundstellen mit Quellenangabe. Verlauf verschlüsselt im Tresor (`agent:chat:<id>`), auch in der Sicherung enthalten.

Fristen berechnet der Agent nie; er zitiert sie nur mit Quelle. Bei Fristfragen erscheint ein Hinweis, und Daten in einer Antwort, die in keiner Quelle stehen, werden markiert. Jede Modellantwort ist als Entwurf gekennzeichnet.

## Erscheinungsbild

Designrichtung „Amtlich ruhig“: Weiß, Dunkelblau (`#13294b`, `#1f4e8c`), schmale Linien und fast eckige Formen. Grün kennzeichnet nur noch Erledigtes, Angenommenes und die gegebene Beschlussfähigkeit. Die App nutzt ausschließlich Schriften, die Windows mitbringt (Segoe UI); es werden keine Schriften aus dem Internet geladen. Die Farben stehen gesammelt in `app/theme.css`.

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

## Keine vorbelegten Rechtsfakten

Eine neue Sitzung startet ohne vorausgefüllte Angaben, die im Protokoll als Tatsache erscheinen würden: „Einladung rechtzeitig zugesandt“ ist nicht angehakt, der Beginn ist die Uhrzeit beim Anlegen der Sitzung (Europe/Berlin), und der Satz zur Belehrung von Ersatzmitgliedern nach § 79 BetrVG erscheint nur, wenn Ersatzmitglieder eingetragen sind. Sonst steht dort „An der Sitzung haben keine Ersatzmitglieder teilgenommen.“ Gespeicherte Sitzungen behalten ihre Werte; fehlt die Angabe zur Einladung, gilt sie als nicht bestätigt.

## Abschluss mit Prüfung

„Sitzung abschließen“ öffnet zuerst ein Fenster mit den noch offenen Punkten der ganzen Sitzung (Beschlussfähigkeit, Einladung, Vorsitz, Protokollführung, TOPs ohne Notizen, Beschluss ohne Abstimmung und umgekehrt) und fragt die Endzeit ab. Abschließen ist trotzdem möglich; Esc oder „Zurück zur Sitzung“ bricht ab. Die Prüfung steht in `app/closing-check.ts`.

## TOP entfernen mit Rückfrage

„TOP entfernen“ fragt vorher nach und nennt, was mit entfernt wird (Notizen, Beschluss, Abstimmung, Anlagen). Danach lässt sich das Entfernen 10 Sekunden lang über „Rückgängig“ zurücknehmen. Anlagen des TOPs werden erst nach Ablauf dieser Frist aus dem verschlüsselten Speicher gelöscht. Text der Rückfrage: `app/top-removal.ts`.

## Dialogfenster

Alle Fenster (Abstimmung, Abschluss, Auszug, Pseudonymisieren, Papiernotizen) nutzen `app/dialog-frame.tsx`: Dialogrolle für Vorlesesoftware, Fokus springt beim Öffnen ins erste Eingabefeld, Tab bleibt im Fenster, Esc schließt, danach kehrt der Fokus zum auslösenden Knopf zurück.
