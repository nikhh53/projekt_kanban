import assert from "node:assert/strict";
import { mkdtempSync, existsSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { openDatabase } from "../dist/server/db.js";
import { createApp } from "../dist/server/server.js";

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const mediaPath = mkdtempSync(path.join(tmpdir(), "kanban-media-"));
let nextMember = null;
let base;
let server;
let app;

const config = {
  clientId: "100000000000000001", clientSecret: "geheim", guildId: "100000000000000002",
  memberRoleId: "100000000000000004", adminRoleId: "100000000000000003", publicUrl: "https://board.test", port: 0,
  databasePath: ":memory:", mediaPath
};

// Gefälschtes Discord: Token-Austausch und Mitgliederabfrage.
async function fakeDiscord(url) {
  if (String(url).endsWith("/oauth2/token")) return Response.json({ access_token: "zugriff" });
  if (nextMember === "kein-mitglied") return new Response("{}", { status: 404 });
  return Response.json(nextMember);
}

before(async () => {
  app = createApp(openDatabase(":memory:"), config, fakeDiscord);
  server = createServer((request, response) => void app.handle(request, response));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => {
  app.close();
  server.close();
});

async function login(member) {
  nextMember = member;
  const start = await fetch(`${base}/login`, { redirect: "manual" });
  const state = new URL(start.headers.get("location")).searchParams.get("state");
  const stateCookie = start.headers.get("set-cookie").split(";")[0];
  const callback = await fetch(`${base}/auth/callback?code=abc&state=${state}`, { redirect: "manual", headers: { cookie: stateCookie } });
  const session = callback.headers.getSetCookie().map((value) => value.split(";")[0]).find((value) => value.startsWith("kanban_session=") && value !== "kanban_session=");
  return { callback, cookie: session };
}

const member = (id, roles = []) => ({ nick: null, roles: ["100000000000000004", ...roles], user: { id, username: `user${id}`, global_name: `Name ${id}` } });
const call = (cookie, method, url, body) => fetch(`${base}${url}`, {
  method,
  headers: { cookie, "X-Requested-With": "kanban", ...(body ? { "Content-Type": "application/json" } : {}) },
  ...(body ? { body: JSON.stringify(body) } : {})
});

test("Ohne Anmeldung ist nichts erreichbar", async () => {
  assert.equal((await fetch(`${base}/api/board`)).status, 401);
  assert.equal((await fetch(`${base}/media/x.png`)).status, 401);
  const page = await (await fetch(`${base}/`)).text();
  assert.match(page, /Mit Discord anmelden/);
});

test("Anmeldung: Mitglieder mit Rolle kommen herein, Fremde und Mitglieder ohne Rolle nicht, falscher State wird abgelehnt", async () => {
  const stranger = await login("kein-mitglied");
  assert.equal(stranger.callback.headers.get("location"), "/?fehler=kein-mitglied");
  assert.equal(stranger.cookie, undefined);

  const noRole = await login({ nick: null, roles: [], user: { id: "200000000000000009", username: "ohne", global_name: null } });
  assert.equal(noRole.callback.headers.get("location"), "/?fehler=kein-mitglied");
  assert.equal(noRole.cookie, undefined);

  nextMember = member("200000000000000001");
  const forged = await fetch(`${base}/auth/callback?code=abc&state=falsch`, { redirect: "manual", headers: { cookie: "kanban_oauth=anders" } });
  assert.equal(forged.headers.get("location"), "/?fehler=fehler");

  const ok = await login(member("200000000000000001"));
  assert.equal(ok.callback.headers.get("location"), "/");
  const boardResponse = await call(ok.cookie, "GET", "/api/board");
  const data = await boardResponse.json();
  assert.equal(data.me.isAdmin, false);
  assert.deepEqual(data.users.map((user) => user.id), ["200000000000000001"]);
});

test("Schreiben braucht den eigenen Header und die richtige Herkunft", async () => {
  const { cookie } = await login(member("200000000000000002"));
  const withoutHeader = await fetch(`${base}/api/cards`, { method: "POST", headers: { cookie, "Content-Type": "application/json" }, body: JSON.stringify({ title: "Test" }) });
  assert.equal(withoutHeader.status, 403);
  const foreign = await fetch(`${base}/api/cards`, { method: "POST", headers: { cookie, origin: "https://boese.test", "X-Requested-With": "kanban", "Content-Type": "application/json" }, body: JSON.stringify({ title: "Test" }) });
  assert.equal(foreign.status, 403);
});

test("Karte anlegen, verschieben, Bild anhängen, Verlauf; Löschen nur für Admins", async () => {
  const normal = await login(member("200000000000000003"));
  const admin = await login(member("200000000000000004", [config.adminRoleId]));

  const created = await call(normal.cookie, "POST", "/api/cards", { title: "Login bauen", assigneeId: "200000000000000003", dueDate: "2030-01-01" });
  assert.equal(created.status, 201);
  const { id } = await created.json();
  assert.equal((await call(normal.cookie, "POST", `/api/cards/${id}/move`, { status: "REVIEW", position: 0 })).status, 200);
  assert.equal((await call(normal.cookie, "POST", `/api/cards/${id}/move`, { status: "NEIN", position: 0 })).status, 400);

  const boundary = "----testgrenze";
  const part = (type, data) => Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="images"; filename="../../bild.png"\r\nContent-Type: ${type}\r\n\r\n`), data, Buffer.from("\r\n")
  ]);
  const upload = (data) => fetch(`${base}/api/cards/${id}/images`, {
    method: "POST",
    headers: { cookie: normal.cookie, "X-Requested-With": "kanban", "Content-Type": `multipart/form-data; boundary=${boundary}` },
    body: Buffer.concat([part("image/png", data), Buffer.from(`--${boundary}--\r\n`)])
  });
  assert.equal((await upload(Buffer.from("<svg onload=alert(1)>"))).status, 400);
  const good = await upload(PNG);
  assert.equal(good.status, 201);
  const [attachment] = (await good.json()).attachments;
  assert.equal(attachment.originalName, "bild.png");
  assert.ok(existsSync(path.join(mediaPath, attachment.storageName)));

  const media = await fetch(`${base}/media/${attachment.storageName}`, { headers: { cookie: normal.cookie } });
  assert.equal(media.status, 200);
  assert.equal(media.headers.get("content-type"), "image/png");

  const history = await (await call(normal.cookie, "GET", `/api/cards/${id}/history`)).json();
  assert.deepEqual(history.history.map((entry) => entry.action), ["IMAGES_ADDED", "MOVED", "CREATED"]);

  assert.equal((await call(normal.cookie, "DELETE", `/api/cards/${id}`)).status, 403);
  assert.equal((await call(admin.cookie, "DELETE", `/api/cards/${id}`)).status, 200);
  assert.equal(existsSync(path.join(mediaPath, attachment.storageName)), false);
  assert.equal((await call(admin.cookie, "DELETE", `/api/cards/${id}`)).status, 404);
});

test("Abmelden beendet die Sitzung", async () => {
  const { cookie } = await login(member("200000000000000005"));
  assert.equal((await call(cookie, "GET", "/api/board")).status, 200);
  assert.equal((await call(cookie, "POST", "/logout")).status, 200);
  assert.equal((await call(cookie, "GET", "/api/board")).status, 401);
});

test("Antworten tragen die Sicherheitsheader", async () => {
  const response = await fetch(`${base}/`);
  assert.match(response.headers.get("content-security-policy"), /default-src 'none'/);
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
});
