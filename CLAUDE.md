# Regeln für KI-Unterstützung in Projekt Kanban

Privates Projekt von Nik für seine Umschulungsklasse (Projekt Fahrschulsim), nicht Teil von NQ Development. Es läuft aber auf
Niks NQ-Server (projekt-fahrschulsim.nq-development.de), deshalb gelten dieselben Arbeitsregeln wie in `NQDevelopment/nq_bot`:

- Entwicklung nur im Repository, Änderungen per Pull Request gegen `main`.
- Auf dem Server wird nichts direkt bearbeitet. Deployment macht Nik von Hand nach `docs/DEPLOY.md`, nie Claude.
- `.env.production` enthält das Discord-Client-Secret: niemals lesen, ausgeben oder committen.
- Nach Änderungen mindestens `npm run check` und `npm test` ausführen.
- Keine neuen Abhängigkeiten und keine laufenden Kosten ohne Absprache. Die Datenbank ist das eingebaute `node:sqlite`.

Eigene Regeln:

- Eigenständig und ohne NQ: kein NQ-Login, keine NQ-Datenbank, kein NQ-Branding, kein Code aus NQ-Repositories. Ausschließlich Kanban.
- Anmeldung nur über Discord-OAuth. Zugang hat nur, wer Mitglied des Klassen-Servers ist (`DISCORD_GUILD_ID`) und die Rolle `MEMBER_ROLE_ID` hat, das prüft der Server
  beim Login (Rollenänderungen gelten ab der nächsten Anmeldung, Sitzungen laufen 7 Tage). Das Zugriffstoken wird nie gespeichert. Sitzungen sind Zufalls-Tokens, in der Datenbank nur als Hash.
- Rechte prüft immer der Server (`src/server.ts`), die Oberfläche blendet nur aus. Löschen darf nur die Admin-Rolle (`ADMIN_ROLE_ID`).
- Schreibende Anfragen brauchen den Header `X-Requested-With: kanban` und eine passende Herkunft. Strenge CSP: kein Inline-Skript,
  kein Inline-Style. Texte aus Eingaben nie als HTML einfügen (im Browser nur `textContent`, nie `innerHTML`).
- Bilder nur PNG, JPG, WebP, GIF bis 8 MiB, erkannt an den ersten Bytes, höchstens 12 pro Aufgabe. Kein SVG.
- Discord-IDs nur mit Löschfrist: Wer 180 Tage nicht angemeldet war, wird vergessen. Der Verlauf speichert nur Namen.
- Änderungen an der Datenbank nur als neuer Eintrag am Ende von `MIGRATIONS` in `src/db.ts`.
- Aufbau und Aussehen wie das Kanban im NQ-Staff-Panel (dunkel, Cyan-Akzent), aber ohne NQ-Logo und -Navigation. Texte auf Deutsch.
