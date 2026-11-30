# Projekt Kanban

Kanban-Board für das Projekt Fahrschulsim (projekt-fahrschulsim.nq-development.de). Eigenständig und ohne NQ-Anbindung, im Aussehen wie das NQ-Kanban.
Angemeldet wird per Discord, hinein kommt nur, wer auf dem Klassen-Server die Zugangsrolle hat.

- Fünf Spalten: Backlog, Geplant, In Arbeit, Review, Erledigt. Karten per Drag & Drop verschieben.
- Aufgaben mit Titel, Beschreibung, Priorität, Zuständigem, Fälligkeit (Ampel nach Berliner Datum) und bis zu 12 Bildern.
- Änderungsverlauf pro Aufgabe, Live-Aktualisierung bei Änderungen anderer.
- Alle Mitglieder dürfen anlegen, bearbeiten und verschieben. Löschen darf nur die Admin-Rolle.
- Zuständig sein kann, wer sich mindestens einmal angemeldet hat.

## Entwicklung

```bash
npm install
npm run check
npm test
```

Starten braucht die Werte aus `.env.production.example` als Umgebungsvariablen, dazu in der Discord-Anwendung die Redirect-URL
`<PUBLIC_URL>/auth/callback`. Deployment: `docs/DEPLOY.md`.

## Aufbau

- `src/` Server (Node, `node:sqlite`, keine Laufzeit-Abhängigkeiten): Login (`auth.ts`), Routen (`server.ts`), Karten (`kanban.ts`), Uploads (`uploads.ts`)
- `client/app.ts` Oberfläche im Browser, `public/style.css` Design
- `tests/` Tests für Karten-Logik und für den Server mit gefälschtem Discord
