# Deployment

Läuft als eigener Docker-Compose-Stack auf Niks NQ-Server unter `projekt-fahrschulsim.nq-development.de`, Port `127.0.0.1:4000`
(3300 bis 3900 sind schon vergeben). Nik deployt von Hand, Befehle einzeln eingeben.
Jeder `docker compose`-Befehl braucht `--env-file .env.production`, sonst bricht Compose mit „required variable … is missing“ ab.

## 1. Discord-Anwendung

Im Developer Portal die Anwendung des Klassenbots öffnen, dann **OAuth2**:

1. Unter **Redirects** hinzufügen: `https://projekt-fahrschulsim.nq-development.de/auth/callback`
2. **Client Secret** zeigen (bei Bedarf neu erzeugen) und für Schritt 3 bereithalten. Der Bot-Token wird nicht gebraucht.

Die Server-ID ist die des Umschulungs-Servers. `MEMBER_ROLE_ID` ist die Rolle, die das Board öffnen darf (`1576924975359594567`), die Admin-Rolle (`ADMIN_ROLE_ID`) die Rolle, die Aufgaben löschen darf
(beim Klassenbot ist das `1483005007765831781`).

## 2. DNS

Bei Cloudflare: Type `A`, Name `projekt-fahrschulsim`, IPv4 wie bei den anderen NQ-Subdomains, **Proxied**.

## 3. Erstes Mal

```bash
cd ~
git clone https://github.com/nikhh53/projekt_kanban.git
cd projekt_kanban
cp .env.production.example .env.production
nano .env.production
docker compose -f docker-compose.prod.yml --env-file .env.production up -d --build
docker compose -f docker-compose.prod.yml --env-file .env.production logs -f app
```

Im Log muss `Kanban läuft auf Port 4000.` stehen. Prüfen:

```bash
curl -s http://127.0.0.1:4000/healthz
```

Erwartet: `ok`.

## 4. Apache

```bash
sudo nano /etc/apache2/sites-available/projekt-kanban.conf
```

Nach dem Muster der anderen NQ-Subdomains (`RemoteIPHeader` wie dort), mit Live-Verbindung ohne Puffern:

```apache
<VirtualHost *:80>
    ServerName projekt-fahrschulsim.nq-development.de
    ProxyPreserveHost On
    RequestHeader set X-Forwarded-Proto "https"
    SetEnvIf Request_URI "^/api/events$" no-gzip
    ProxyPass /api/events http://127.0.0.1:4000/api/events flushpackets=on timeout=3600
    ProxyPass / http://127.0.0.1:4000/
    ProxyPassReverse / http://127.0.0.1:4000/
</VirtualHost>
```

```bash
sudo a2ensite projekt-kanban
sudo apache2ctl configtest
sudo systemctl reload apache2
sudo certbot --apache -d projekt-fahrschulsim.nq-development.de
```

Ohne die Zeilen für `/api/events` läuft alles, nur kommen Änderungen anderer erst nach einem Neuladen an.
Dann `https://projekt-fahrschulsim.nq-development.de` öffnen und mit Discord anmelden.

## Update

```bash
cd ~/projekt_kanban
git pull
docker compose -f docker-compose.prod.yml --env-file .env.production up -d --build
```

## Daten

Datenbank und Bilder liegen im Volume `projekt-kanban-prod_kanban_data`. Sicherung der Datenbank:

```bash
docker compose -f docker-compose.prod.yml --env-file .env.production exec app node -e "new (require('node:sqlite').DatabaseSync)('/data/kanban.db').exec(\"VACUUM INTO '/tmp/kanban-backup.db'\")"
docker compose -f docker-compose.prod.yml --env-file .env.production exec -T app cat /tmp/kanban-backup.db > ~/backups/projekt-kanban-$(date +%F).db
```

Eine automatische Sicherung ist für dieses Projekt noch nicht eingerichtet. Die Bilder (`/data/media`) bei Bedarf so kopieren:

```bash
docker run --rm -v projekt-kanban-prod_kanban_data:/data -v ~/backups:/backup alpine tar -czf /backup/projekt-kanban-media-$(date +%F).tgz -C /data media
```
