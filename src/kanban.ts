import type { DatabaseSync } from "node:sqlite";

export const STATUSES = ["BACKLOG", "PLANNED", "IN_PROGRESS", "REVIEW", "DONE"] as const;
export const PRIORITIES = ["LOW", "NORMAL", "HIGH", "URGENT"] as const;
export type Status = (typeof STATUSES)[number];
export type Priority = (typeof PRIORITIES)[number];

export const MAX_IMAGES_PER_CARD = 12;

export interface Attachment {
  id: number;
  cardId: number;
  storageName: string;
  originalName: string;
  contentType: string;
  size: number;
}

export interface Card {
  id: number;
  title: string;
  description: string;
  status: Status;
  priority: Priority;
  assigneeId: string | null;
  assignee: string | null;
  dueDate: string | null;
  position: number;
  createdAt: string;
  updatedAt: string;
  attachments: Attachment[];
}

export interface CardInput {
  title: string;
  description: string;
  status: Status;
  priority: Priority;
  assigneeId: string | null;
  dueDate: string | null;
}

export interface HistoryEntry {
  id: number;
  action: "CREATED" | "UPDATED" | "MOVED" | "IMAGES_ADDED" | "IMAGE_REMOVED";
  actorName: string;
  changes: Record<string, { before?: unknown; after?: unknown }>;
  createdAt: string;
}

export interface User {
  id: string;
  name: string;
}

export interface NewImage {
  storageName: string;
  originalName: string;
  contentType: string;
  size: number;
}

export class InputError extends Error {}

function isDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(value);
}

export function parseCardInput(raw: unknown): CardInput {
  if (!raw || typeof raw !== "object") throw new InputError("Ungültige Eingabe.");
  const body = raw as Record<string, unknown>;
  const text = (key: string): string => (typeof body[key] === "string" ? (body[key] as string).trim() : "");
  const title = text("title");
  if (title.length < 2 || title.length > 140) throw new InputError("Der Titel braucht 2 bis 140 Zeichen.");
  const description = text("description");
  if (description.length > 2000) throw new InputError("Die Beschreibung darf höchstens 2000 Zeichen haben.");
  const status = text("status") || "BACKLOG";
  if (!(STATUSES as readonly string[]).includes(status)) throw new InputError("Unbekannter Status.");
  const priority = text("priority") || "NORMAL";
  if (!(PRIORITIES as readonly string[]).includes(priority)) throw new InputError("Unbekannte Priorität.");
  const dueDate = text("dueDate");
  if (dueDate && !isDate(dueDate)) throw new InputError("Das Datum ist ungültig.");
  return {
    title, description,
    status: status as Status,
    priority: priority as Priority,
    assigneeId: text("assigneeId") || null,
    dueDate: dueDate || null
  };
}

export type DeadlineState = "none" | "safe" | "soon" | "critical" | "done";

/** Terminampel nach Berliner Datum: überfällig oder heute = kritisch, bis 3 Tage = bald. */
export function deadline(card: Pick<Card, "dueDate" | "status">, now = new Date()): { state: DeadlineState; label: string } {
  if (card.status === "DONE") return { state: "done", label: "Erledigt" };
  if (!card.dueDate) return { state: "none", label: "Ohne Termin" };
  const parts = Object.fromEntries(new Intl.DateTimeFormat("de-DE", {
    timeZone: "Europe/Berlin", year: "numeric", month: "2-digit", day: "2-digit"
  }).formatToParts(now).filter((part) => part.type !== "literal").map((part) => [part.type, part.value]));
  const today = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day));
  const days = Math.round((Date.parse(`${card.dueDate}T00:00:00Z`) - today) / 86_400_000);
  if (days < 0) return { state: "critical", label: `${-days} T. überfällig` };
  if (days === 0) return { state: "critical", label: "Heute fällig" };
  if (days <= 3) return { state: "soon", label: days === 1 ? "Morgen fällig" : `Noch ${days} Tage` };
  return { state: "safe", label: `Noch ${days} Tage` };
}

interface CardRow {
  id: number; title: string; description: string; status: Status; priority: Priority;
  assignee_id: string | null; assignee: string | null; due_date: string | null;
  position: number; created_at: string; updated_at: string;
}

interface AttachmentRow {
  id: number; card_id: number; storage_name: string; original_name: string; content_type: string; size: number;
}

function mapAttachment(row: AttachmentRow): Attachment {
  return {
    id: row.id, cardId: row.card_id, storageName: row.storage_name,
    originalName: row.original_name, contentType: row.content_type, size: row.size
  };
}

export class KanbanRepository {
  constructor(private readonly db: DatabaseSync) {}

  private transaction<T>(work: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = work();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  private now(): string {
    return new Date().toISOString();
  }

  rememberUser(id: string, name: string): void {
    this.db.prepare(`
      INSERT INTO users (discord_id, display_name, last_seen_at) VALUES (?,?,?)
      ON CONFLICT(discord_id) DO UPDATE SET display_name=excluded.display_name, last_seen_at=excluded.last_seen_at
    `).run(id, name.slice(0, 100), this.now());
  }

  users(): User[] {
    const rows = this.db.prepare("SELECT discord_id, display_name FROM users ORDER BY lower(display_name), discord_id")
      .all() as Array<{ discord_id: string; display_name: string }>;
    return rows.map((row) => ({ id: row.discord_id, name: row.display_name }));
  }

  /** Discord-IDs nur mit Löschfrist: wer ein halbes Jahr nicht da war, wird vergessen. */
  forgetInactiveUsers(days = 180): void {
    const cutoff = new Date(Date.now() - days * 86_400_000).toISOString();
    this.db.prepare("DELETE FROM users WHERE last_seen_at < ?").run(cutoff);
  }

  list(): Card[] {
    const rows = this.db.prepare(`
      SELECT card.id, card.title, card.description, card.status, card.priority, card.assignee_id,
        user.display_name AS assignee, card.due_date, card.position, card.created_at, card.updated_at
      FROM cards AS card LEFT JOIN users AS user ON user.discord_id = card.assignee_id
      ORDER BY card.position, card.id
    `).all() as unknown as CardRow[];
    const images = this.db.prepare(`
      SELECT id, card_id, storage_name, original_name, content_type, size
      FROM attachments ORDER BY card_id, position, id
    `).all() as unknown as AttachmentRow[];
    const byCard = new Map<number, Attachment[]>();
    for (const row of images) byCard.set(row.card_id, [...(byCard.get(row.card_id) ?? []), mapAttachment(row)]);
    return rows.map((row) => ({
      id: row.id, title: row.title, description: row.description, status: row.status, priority: row.priority,
      assigneeId: row.assignee_id, assignee: row.assignee, dueDate: row.due_date, position: row.position,
      createdAt: row.created_at, updatedAt: row.updated_at, attachments: byCard.get(row.id) ?? []
    }));
  }

  find(id: number): Card | null {
    return this.list().find((card) => card.id === id) ?? null;
  }

  private checkAssignee(id: string | null): void {
    if (id && !this.db.prepare("SELECT 1 FROM users WHERE discord_id=?").get(id)) {
      throw new InputError("Diese Person ist nicht bekannt.");
    }
  }

  private nameOf(id: string | null): string | null {
    if (!id) return null;
    const row = this.db.prepare("SELECT display_name FROM users WHERE discord_id=?").get(id) as { display_name: string } | undefined;
    return row?.display_name ?? null;
  }

  private record(cardId: number, action: HistoryEntry["action"], actorName: string, changes: HistoryEntry["changes"]): void {
    this.db.prepare("INSERT INTO history (card_id, action, actor_name, changes, created_at) VALUES (?,?,?,?,?)")
      .run(cardId, action, actorName.slice(0, 100), JSON.stringify(changes), this.now());
  }

  history(cardId: number): HistoryEntry[] {
    const rows = this.db.prepare(
      "SELECT id, action, actor_name, changes, created_at FROM history WHERE card_id=? ORDER BY id DESC LIMIT 200"
    ).all(cardId) as Array<{ id: number; action: HistoryEntry["action"]; actor_name: string; changes: string; created_at: string }>;
    return rows.map((row) => ({
      id: row.id, action: row.action, actorName: row.actor_name,
      changes: JSON.parse(row.changes) as HistoryEntry["changes"], createdAt: row.created_at
    }));
  }

  create(input: CardInput, actorName: string): number {
    return this.transaction(() => {
      this.checkAssignee(input.assigneeId);
      const now = this.now();
      const position = this.nextPosition(input.status);
      const result = this.db.prepare(`
        INSERT INTO cards (title, description, status, priority, assignee_id, due_date, position, created_at, updated_at)
        VALUES (?,?,?,?,?,?,?,?,?)
      `).run(input.title, input.description, input.status, input.priority, input.assigneeId, input.dueDate, position, now, now);
      const id = Number(result.lastInsertRowid);
      this.record(id, "CREATED", actorName, this.changes(null, input));
      return id;
    });
  }

  private nextPosition(status: Status): number {
    const row = this.db.prepare("SELECT COUNT(*) AS count FROM cards WHERE status=?").get(status) as { count: number };
    return row.count;
  }

  private changes(before: Card | null, after: CardInput): HistoryEntry["changes"] {
    const result: HistoryEntry["changes"] = {};
    const fields: Array<[string, unknown, unknown]> = [
      ["title", before?.title, after.title],
      ["description", before?.description, after.description],
      ["status", before?.status, after.status],
      ["priority", before?.priority, after.priority],
      ["assignee", before?.assignee ?? null, this.nameOf(after.assigneeId)],
      ["dueDate", before?.dueDate ?? null, after.dueDate]
    ];
    for (const [field, previous, current] of fields) {
      if (!before) result[field] = { after: current };
      else if (previous !== current) result[field] = { before: previous, after: current };
    }
    return result;
  }

  update(id: number, input: CardInput, actorName: string): boolean {
    return this.transaction(() => {
      const before = this.find(id);
      if (!before) return false;
      this.checkAssignee(input.assigneeId);
      const changes = this.changes(before, input);
      if (Object.keys(changes).length === 0) return true;
      if (input.status !== before.status) {
        this.moveInside(before, input.status, this.nextPosition(input.status));
      }
      this.db.prepare(`
        UPDATE cards SET title=?, description=?, status=?, priority=?, assignee_id=?, due_date=?, updated_at=? WHERE id=?
      `).run(input.title, input.description, input.status, input.priority, input.assigneeId, input.dueDate, this.now(), id);
      this.record(id, "UPDATED", actorName, changes);
      return true;
    });
  }

  move(id: number, status: Status, requestedPosition: number, actorName: string): boolean {
    return this.transaction(() => {
      const before = this.find(id);
      if (!before) return false;
      if (before.status === status && before.position === requestedPosition) return true;
      this.moveInside(before, status, requestedPosition);
      this.db.prepare("UPDATE cards SET updated_at=? WHERE id=?").run(this.now(), id);
      this.record(id, "MOVED", actorName, { status: { before: before.status, after: status } });
      return true;
    });
  }

  private moveInside(card: Card, status: Status, requestedPosition: number): void {
    this.db.prepare("UPDATE cards SET position=position-1 WHERE status=? AND position>? AND id<>?")
      .run(card.status, card.position, card.id);
    const others = this.db.prepare("SELECT COUNT(*) AS count FROM cards WHERE status=? AND id<>?")
      .get(status, card.id) as { count: number };
    const position = Math.max(0, Math.min(requestedPosition, others.count));
    this.db.prepare("UPDATE cards SET position=position+1 WHERE status=? AND position>=? AND id<>?")
      .run(status, position, card.id);
    this.db.prepare("UPDATE cards SET status=?, position=? WHERE id=?").run(status, position, card.id);
  }

  /** Gibt die Bilder der gelöschten Karte zurück, damit die Dateien entfernt werden können. */
  delete(id: number): Attachment[] | null {
    return this.transaction(() => {
      const card = this.find(id);
      if (!card) return null;
      this.db.prepare("DELETE FROM cards WHERE id=?").run(id);
      this.db.prepare("UPDATE cards SET position=position-1 WHERE status=? AND position>?").run(card.status, card.position);
      return card.attachments;
    });
  }

  addImages(id: number, images: NewImage[], actorName: string): Attachment[] {
    return this.transaction(() => {
      if (!this.db.prepare("SELECT 1 FROM cards WHERE id=?").get(id)) throw new InputError("Die Aufgabe wurde nicht gefunden.");
      const existing = this.db.prepare("SELECT COUNT(*) AS count FROM attachments WHERE card_id=?").get(id) as { count: number };
      if (existing.count + images.length > MAX_IMAGES_PER_CARD) {
        throw new InputError(`Pro Aufgabe sind höchstens ${MAX_IMAGES_PER_CARD} Bilder erlaubt.`);
      }
      const insert = this.db.prepare(`
        INSERT INTO attachments (card_id, storage_name, original_name, content_type, size, position, created_at)
        VALUES (?,?,?,?,?,?,?)
      `);
      const added = images.map((image, offset) => {
        const result = insert.run(id, image.storageName, image.originalName, image.contentType, image.size, existing.count + offset, this.now());
        return { id: Number(result.lastInsertRowid), cardId: id, ...image };
      });
      this.db.prepare("UPDATE cards SET updated_at=? WHERE id=?").run(this.now(), id);
      this.record(id, "IMAGES_ADDED", actorName, { count: { after: images.length } });
      return added;
    });
  }

  removeImage(cardId: number, imageId: number, actorName: string): Attachment | null {
    return this.transaction(() => {
      const row = this.db.prepare(
        "SELECT id, card_id, storage_name, original_name, content_type, size FROM attachments WHERE id=? AND card_id=?"
      ).get(imageId, cardId) as unknown as AttachmentRow | undefined;
      if (!row) return null;
      this.db.prepare("DELETE FROM attachments WHERE id=?").run(imageId);
      this.db.prepare("UPDATE cards SET updated_at=? WHERE id=?").run(this.now(), cardId);
      this.record(cardId, "IMAGE_REMOVED", actorName, { image: { before: row.original_name, after: null } });
      return mapAttachment(row);
    });
  }

  imageByStorageName(storageName: string): Attachment | null {
    const row = this.db.prepare(
      "SELECT id, card_id, storage_name, original_name, content_type, size FROM attachments WHERE storage_name=?"
    ).get(storageName) as unknown as AttachmentRow | undefined;
    return row ? mapAttachment(row) : null;
  }
}
