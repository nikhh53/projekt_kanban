import assert from "node:assert/strict";
import { test } from "node:test";
import { openDatabase } from "../dist/server/db.js";
import { deadline, InputError, KanbanRepository, parseCardInput } from "../dist/server/kanban.js";

function setup() {
  const repo = new KanbanRepository(openDatabase(":memory:"));
  repo.rememberUser("111111111111111111", "Alex");
  return repo;
}

const input = (title, extra = {}) => parseCardInput({ title, status: "BACKLOG", ...extra });

test("Eingaben werden geprüft", () => {
  assert.throws(() => parseCardInput({ title: "x" }), InputError);
  assert.throws(() => parseCardInput({ title: "Gut", status: "ERLEDIGT" }), InputError);
  assert.throws(() => parseCardInput({ title: "Gut", dueDate: "2026-02-30" }), InputError);
  assert.throws(() => parseCardInput({ title: "Gut", description: "a".repeat(2001) }), InputError);
  const ok = parseCardInput({ title: "  Login bauen ", dueDate: "2026-12-01" });
  assert.equal(ok.title, "Login bauen");
  assert.equal(ok.status, "BACKLOG");
  assert.equal(ok.priority, "NORMAL");
});

test("Terminampel nach Berliner Datum", () => {
  const now = new Date("2026-12-10T10:00:00Z");
  const state = (dueDate, status = "BACKLOG") => deadline({ dueDate, status }, now).state;
  assert.equal(state(null), "none");
  assert.equal(state("2026-12-09"), "critical");
  assert.equal(state("2026-12-10"), "critical");
  assert.equal(state("2026-12-13"), "soon");
  assert.equal(state("2026-12-14"), "safe");
  assert.equal(state("2026-12-01", "DONE"), "done");
  assert.equal(deadline({ dueDate: "2026-12-11", status: "BACKLOG" }, now).label, "Morgen fällig");
});

test("Karten anlegen, verschieben und löschen halten die Reihenfolge lückenlos", () => {
  const repo = setup();
  const a = repo.create(input("Aufgabe A"), "Alex");
  const b = repo.create(input("Aufgabe B"), "Alex");
  const c = repo.create(input("Aufgabe C"), "Alex");
  const order = (status) => repo.list().filter((card) => card.status === status).sort((x, y) => x.position - y.position).map((card) => card.id);
  assert.deepEqual(order("BACKLOG"), [a, b, c]);

  repo.move(c, "BACKLOG", 0, "Alex");
  assert.deepEqual(order("BACKLOG"), [c, a, b]);

  repo.move(a, "REVIEW", 0, "Alex");
  assert.deepEqual(order("BACKLOG"), [c, b]);
  assert.deepEqual(order("REVIEW"), [a]);
  assert.deepEqual(repo.list().filter((card) => card.status === "BACKLOG").map((card) => card.position).sort(), [0, 1]);

  assert.deepEqual(repo.delete(c), []);
  assert.deepEqual(order("BACKLOG"), [b]);
  assert.equal(repo.find(b).position, 0);
  assert.equal(repo.delete(9999), null);
});

test("Bearbeiten schreibt nur echte Änderungen in den Verlauf", () => {
  const repo = setup();
  const id = repo.create(input("Aufgabe"), "Alex");
  assert.ok(repo.update(id, input("Aufgabe"), "Alex"));
  assert.equal(repo.history(id).length, 1);

  assert.ok(repo.update(id, input("Neu", { status: "DONE", assigneeId: "111111111111111111" }), "Sam"));
  const [latest] = repo.history(id);
  assert.equal(latest.action, "UPDATED");
  assert.equal(latest.actorName, "Sam");
  assert.deepEqual(latest.changes.title, { before: "Aufgabe", after: "Neu" });
  assert.deepEqual(latest.changes.assignee, { before: null, after: "Alex" });
  assert.equal(repo.find(id).status, "DONE");
  assert.equal(repo.update(9999, input("Nichts"), "Alex"), false);
});

test("Unbekannte Zuständige werden abgelehnt", () => {
  const repo = setup();
  assert.throws(() => repo.create(input("Aufgabe", { assigneeId: "999999999999999999" }), "Alex"), InputError);
});

test("Bilder: Obergrenze pro Aufgabe und Verlauf", () => {
  const repo = setup();
  const id = repo.create(input("Aufgabe"), "Alex");
  const image = (n) => ({ storageName: `${n}.png`, originalName: `${n}.png`, contentType: "image/png", size: 10 });
  repo.addImages(id, Array.from({ length: 6 }, (_, n) => image(n)), "Alex");
  repo.addImages(id, Array.from({ length: 6 }, (_, n) => image(n + 6)), "Alex");
  assert.throws(() => repo.addImages(id, [image(99)], "Alex"), InputError);
  assert.equal(repo.find(id).attachments.length, 12);
  const first = repo.find(id).attachments[0];
  assert.equal(repo.removeImage(id, first.id, "Alex").storageName, "0.png");
  assert.equal(repo.removeImage(id, first.id, "Alex"), null);
  assert.equal(repo.imageByStorageName("1.png").cardId, id);
});

test("Inaktive Nutzer werden vergessen, Karten bleiben ohne Zuständigen", () => {
  const repo = setup();
  const id = repo.create(input("Aufgabe", { assigneeId: "111111111111111111" }), "Alex");
  repo.forgetInactiveUsers(-1);
  assert.deepEqual(repo.users(), []);
  assert.equal(repo.find(id).assigneeId, null);
});
