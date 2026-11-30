type Status = "BACKLOG" | "PLANNED" | "IN_PROGRESS" | "REVIEW" | "DONE";
type Priority = "LOW" | "NORMAL" | "HIGH" | "URGENT";

interface Attachment { id: number; cardId: number; storageName: string; originalName: string }
interface Card {
  id: number; title: string; description: string; status: Status; priority: Priority;
  assigneeId: string | null; assignee: string | null; dueDate: string | null; position: number;
  createdAt: string; updatedAt: string; attachments: Attachment[];
  deadline: { state: string; label: string };
}
interface User { id: string; name: string }
interface Me { id: string; name: string; isAdmin: boolean }
interface Board { me: Me; users: User[]; cards: Card[] }
interface HistoryEntry {
  id: number; action: string; actorName: string; createdAt: string;
  changes: Record<string, { before?: unknown; after?: unknown }>;
}

const COLUMNS: Array<{ status: Status; label: string }> = [
  { status: "BACKLOG", label: "Backlog" },
  { status: "PLANNED", label: "Geplant" },
  { status: "IN_PROGRESS", label: "In Arbeit" },
  { status: "REVIEW", label: "Review" },
  { status: "DONE", label: "Erledigt" }
];
const PRIORITIES: Record<Priority, string> = { LOW: "Niedrig", NORMAL: "Normal", HIGH: "Hoch", URGENT: "Dringend" };
const STATUS_LABELS = Object.fromEntries(COLUMNS.map((column) => [column.status, column.label])) as Record<string, string>;
const HISTORY_LABELS: Record<string, string> = {
  CREATED: "Aufgabe erstellt", UPDATED: "Aufgabe bearbeitet", MOVED: "Status geändert",
  IMAGES_ADDED: "Bilder hinzugefügt", IMAGE_REMOVED: "Bild entfernt"
};
const FIELD_LABELS: Record<string, string> = {
  title: "Titel", description: "Beschreibung", status: "Status", priority: "Priorität",
  assignee: "Zuweisung", dueDate: "Fälligkeit", count: "Anzahl", image: "Bild"
};

let board: Board = { me: { id: "", name: "", isAdmin: false }, users: [], cards: [] };
let dragging: { id: number } | null = null;
let reloadAfterDrag = false;
let refreshDialog: (() => void) | null = null;

type Child = Node | string | null | false;

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Record<string, string | boolean | number> = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key === "class") node.className = String(value);
    else if (typeof value === "boolean") node.toggleAttribute(key, value);
    else node.setAttribute(key, String(value));
  }
  for (const child of children) if (child) node.append(child);
  return node;
}

async function api<T = unknown>(method: string, url: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = { "X-Requested-With": "kanban" };
  let payload: BodyInit | undefined;
  if (body instanceof FormData) payload = body;
  else if (body !== undefined) { headers["Content-Type"] = "application/json"; payload = JSON.stringify(body); }
  const init: RequestInit = { method, headers };
  if (payload !== undefined) init.body = payload;
  const response = await fetch(url, init);
  if (response.status === 401) { location.reload(); throw new Error("Bitte melde dich an."); }
  const data = await response.json().catch(() => ({})) as T & { error?: string };
  if (!response.ok) throw new Error(data.error ?? "Es ist ein Fehler aufgetreten.");
  return data;
}

let toastTimer: number | undefined;
function toast(message: string, isError = true): void {
  document.querySelector(".toast")?.remove();
  const node = el("div", { class: `toast${isError ? " is-error" : ""}`, role: "status" }, message);
  document.body.append(node);
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => node.remove(), 5000);
}

function formatDate(value: string): string {
  return new Intl.DateTimeFormat("de-DE", { dateStyle: "medium", timeStyle: "short", timeZone: "Europe/Berlin" }).format(new Date(value));
}

function mediaUrl(image: Attachment): string {
  return `/media/${encodeURIComponent(image.storageName)}`;
}

function openDialog(className: string): HTMLDialogElement {
  const dialog = el("dialog", { class: className });
  dialog.addEventListener("close", () => { refreshDialog = null; dialog.remove(); });
  dialog.addEventListener("click", (event) => { if (event.target === dialog) dialog.close(); });
  document.body.append(dialog);
  dialog.showModal();
  return dialog;
}

function dialogHeader(label: string, title: string, dialog: HTMLDialogElement): HTMLElement {
  const close = el("button", { type: "button", class: "dialog-close", "aria-label": "Dialog schließen" }, "×");
  close.addEventListener("click", () => dialog.close());
  return el("header", { class: "dialog-header" }, el("div", {}, el("span", { class: "eyebrow" }, label), el("h2", {}, title)), close);
}

function sectionHeader(label: string, title: string, count?: string): HTMLElement {
  return el("header", { class: "section-header" }, el("div", {}, el("span", { class: "eyebrow" }, label), el("strong", {}, title)), count ? el("b", {}, count) : null);
}

function button(label: string, kind: "primary" | "secondary" | "danger", type: "button" | "submit" = "button"): HTMLButtonElement {
  return el("button", { type, class: `button ${kind}` }, label);
}

// ---------- Board ----------

function renderBoard(): void {
  const app = document.getElementById("app");
  if (!app) return;
  const open = board.cards.filter((card) => card.status !== "DONE").length;
  const critical = board.cards.filter((card) => card.deadline.state === "critical").length;
  const online = document.getElementById("live")?.classList.contains("is-offline") !== true;

  const add = button("＋ Task hinzufügen", "primary");
  add.addEventListener("click", () => openForm());
  const logout = el("button", { type: "button", class: "logout" }, "Abmelden");
  logout.addEventListener("click", async () => {
    await api("POST", "/logout").catch(() => undefined);
    location.reload();
  });
  const topbar = el("header", { class: "topbar" },
    el("strong", {}, "Projekt Fahrschulsim"),
    el("div", {}, el("span", {}, board.me.name), logout));
  const toolbar = el("header", { class: "toolbar" },
    el("div", {}, el("p", { class: "eyebrow" }, "PROJEKT FAHRSCHULSIM · LIVE"), el("h1", {}, "Aufgaben")),
    el("div", { class: "toolbar-summary" },
      el("span", {}, el("b", {}, String(open)), " offen"),
      el("span", { class: critical ? "has-critical" : "" }, el("b", {}, String(critical)), " kritisch"),
      el("span", { class: `live-indicator${online ? "" : " is-offline"}`, id: "live" }, el("i"), "Live"),
      add));
  const legend = el("div", { class: "legend", "aria-label": "Terminstatus" },
    el("span", { class: "safe" }, el("i"), "Mehr als 3 Tage"),
    el("span", { class: "soon" }, el("i"), "1–3 Tage"),
    el("span", { class: "critical" }, el("i"), "Heute / überfällig"),
    el("span", { class: "none" }, el("i"), "Ohne Termin"));
  const columns = el("main", { class: "board" }, ...COLUMNS.map((column, index) => renderColumn(column.status, column.label, index + 1)));
  app.replaceChildren(topbar, el("div", { class: "workspace" }, toolbar, legend, columns));
}

function renderColumn(status: Status, label: string, index: number): HTMLElement {
  const cards = board.cards.filter((card) => card.status === status).sort((a, b) => a.position - b.position);
  const zone = el("div", { class: "dropzone", "data-status": status },
    ...cards.map(renderCard),
    cards.length === 0 ? emptyColumn() : null);
  zone.addEventListener("dragover", (event) => {
    if (!dragging) return;
    event.preventDefault();
    zone.classList.add("is-drop-target");
    zone.querySelector(".column-empty")?.remove();
    const dragged = zone.ownerDocument.querySelector(".card.is-dragging");
    const after = cardAfter(zone, event.clientY);
    if (dragged) zone.insertBefore(dragged, after);
  });
  zone.addEventListener("dragleave", (event) => {
    if (!zone.contains(event.relatedTarget as Node | null)) zone.classList.remove("is-drop-target");
  });
  zone.addEventListener("drop", (event) => {
    event.preventDefault();
    zone.classList.remove("is-drop-target");
    if (!dragging) return;
    const id = dragging.id;
    const position = [...zone.querySelectorAll<HTMLElement>(".card")].findIndex((node) => Number(node.dataset.id) === id);
    void moveCard(id, status, Math.max(0, position));
  });
  return el("section", { class: "column" },
    el("header", {}, el("div", {}, el("span", {}, String(index).padStart(2, "0")), el("strong", {}, label)), el("b", {}, String(cards.length))), zone);
}

function emptyColumn(): HTMLElement {
  return el("div", { class: "column-empty" }, el("span", {}, "＋"), "Task hier ablegen");
}

function cardAfter(zone: HTMLElement, y: number): Element | null {
  const others = [...zone.querySelectorAll<HTMLElement>(".card:not(.is-dragging)")];
  return others.find((node) => {
    const box = node.getBoundingClientRect();
    return y < box.top + box.height / 2;
  }) ?? null;
}

async function moveCard(id: number, status: Status, position: number): Promise<void> {
  try {
    await api("POST", `/api/cards/${id}/move`, { status, position });
  } catch (error) {
    toast((error as Error).message);
  }
  await load();
}

function renderCard(card: Card): HTMLElement {
  const preview = card.attachments[0];
  const more = el("button", { type: "button", "aria-label": "Aufgabe öffnen" }, "•••");
  more.addEventListener("click", (event) => { event.stopPropagation(); openDetail(card.id); });
  const node = el("article", {
    class: "card", draggable: "true", tabindex: 0, role: "button", "data-id": card.id,
    "data-priority": card.priority, "data-deadline": card.deadline.state,
    "aria-label": `Aufgabe ${card.title} öffnen`
  },
    el("div", { class: "card-top" }, el("span", { class: "priority" }, PRIORITIES[card.priority]), el("span", { class: "card-id" }, `#${card.id}`), more),
    el("h3", {}, card.title),
    card.description ? el("p", {}, card.description) : null,
    preview ? el("div", { class: "card-image" },
      el("img", { src: mediaUrl(preview), alt: "", loading: "lazy" }),
      el("span", {}, card.attachments.length === 1 ? "1 Bild" : `${card.attachments.length} Bilder`)) : null,
    el("div", { class: "card-meta" },
      el("span", { class: "assignee" }, el("b", {}, (card.assignee ?? "?").slice(0, 1).toUpperCase()), card.assignee ?? "Nicht zugewiesen"),
      el("span", { class: "deadline" }, el("i"), card.deadline.label)));
  node.addEventListener("click", () => openDetail(card.id));
  node.addEventListener("keydown", (event) => { if (event.key === "Enter") openDetail(card.id); });
  node.addEventListener("dragstart", (event) => {
    dragging = { id: card.id };
    event.dataTransfer?.setData("text/plain", String(card.id));
    if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
    window.setTimeout(() => node.classList.add("is-dragging"), 0);
  });
  node.addEventListener("dragend", () => {
    dragging = null;
    node.classList.remove("is-dragging");
    if (reloadAfterDrag) { reloadAfterDrag = false; void load(); } else renderBoard();
  });
  return node;
}

// ---------- Dialoge ----------

function field(label: string, input: HTMLElement, full = false): HTMLElement {
  return el("div", { class: `field${full ? " full" : ""}` }, el("label", {}, label, input));
}

function select(name: string, options: Array<[string, string]>, current: string): HTMLSelectElement {
  const node = el("select", { name });
  for (const [value, label] of options) node.append(el("option", { value, selected: value === current }, label));
  return node;
}

function cardForm(card: Card | null): HTMLFormElement {
  const assignees: Array<[string, string]> = [["", "Nicht zugewiesen"], ...board.users.map((user): [string, string] => [user.id, user.name])];
  return el("form", { class: "dialog-grid" },
    field("Titel", el("input", { name: "title", maxlength: 140, required: true, value: card?.title ?? "", placeholder: "Was muss erledigt werden?" }), true),
    field("Beschreibung", Object.assign(el("textarea", { name: "description", maxlength: 2000, placeholder: "Ziel, Kontext und Akzeptanzkriterien" }), { value: card?.description ?? "" }), true),
    field("Status", select("status", COLUMNS.map((column): [string, string] => [column.status, column.label]), card?.status ?? "BACKLOG")),
    field("Priorität", select("priority", Object.entries(PRIORITIES), card?.priority ?? "NORMAL")),
    field("Zugewiesen an", select("assigneeId", assignees, card?.assigneeId ?? "")),
    field("Fällig am", el("input", { name: "dueDate", type: "date", value: card?.dueDate ?? "" })));
}

function formData(form: HTMLFormElement): Record<string, string> {
  return Object.fromEntries([...new FormData(form).entries()].map(([key, value]) => [key, String(value)]));
}

function openForm(): void {
  const dialog = openDialog("modal");
  const form = cardForm(null);
  const cancel = button("Abbrechen", "secondary");
  cancel.addEventListener("click", () => dialog.close());
  const save = button("Task erstellen", "primary", "submit");
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    save.disabled = true;
    try {
      await api("POST", "/api/cards", formData(form));
      dialog.close();
      await load();
    } catch (error) {
      toast((error as Error).message);
      save.disabled = false;
    }
  });
  form.append(el("footer", { class: "dialog-footer" }, cancel, save));
  dialog.append(dialogHeader("NEUE AUFGABE", "Task hinzufügen", dialog), form);
}

function historyValue(field: string, value: unknown): string {
  if (value === null || value === undefined || value === "") return "–";
  if (field === "status" && typeof value === "string") return STATUS_LABELS[value] ?? value;
  if (field === "priority" && typeof value === "string") return PRIORITIES[value as Priority] ?? value;
  return String(value);
}

function historyList(entries: HistoryEntry[]): HTMLElement {
  if (entries.length === 0) return el("div", { class: "history-empty" }, "Für diese Aufgabe besteht noch keine Änderungshistorie.");
  return el("ol", { class: "history" }, ...entries.map((entry) => {
    const rows = Object.entries(entry.changes).map(([name, change]) => el("li", {},
      el("strong", {}, FIELD_LABELS[name] ?? name),
      el("div", {},
        Object.hasOwn(change, "before") ? el("span", {}, historyValue(name, change.before)) : null,
        Object.hasOwn(change, "before") ? el("b", {}, "→") : null,
        el("span", {}, historyValue(name, change.after)))));
    return el("li", {}, el("i"), el("article", {},
      el("header", {},
        el("div", {}, el("strong", {}, HISTORY_LABELS[entry.action] ?? entry.action), el("span", {}, `von ${entry.actorName}`)),
        el("time", { datetime: entry.createdAt }, formatDate(entry.createdAt))),
      rows.length ? el("ul", {}, ...rows) : el("p", {}, "Keine zusätzlichen Felddaten.")));
  }));
}

function imageGrid(card: Card, removable: boolean, onRemoved?: () => void): HTMLElement {
  if (card.attachments.length === 0) return el("div", { class: "image-grid" }, el("div", { class: "image-empty" }, "Noch keine Bilder hinterlegt."));
  return el("div", { class: "image-grid" }, ...card.attachments.map((image) => {
    const preview = el("button", { type: "button", class: "image-preview", "aria-label": `${image.originalName} vergrößern` },
      el("img", { src: mediaUrl(image), alt: image.originalName, loading: "lazy" }));
    preview.addEventListener("click", () => openLightbox(mediaUrl(image), image.originalName));
    const caption = el("figcaption", {}, el("span", { title: image.originalName }, image.originalName));
    if (removable) {
      const remove = el("button", { type: "button", "aria-label": "Bild entfernen" }, "×");
      remove.addEventListener("click", async () => {
        try {
          await api("DELETE", `/api/cards/${card.id}/images/${image.id}`);
          await load();
          onRemoved?.();
        } catch (error) { toast((error as Error).message); }
      });
      caption.append(remove);
    }
    return el("figure", {}, preview, caption);
  }));
}

function openDetail(id: number): void {
  const dialog = openDialog("modal detail");
  const body = el("div", { class: "dialog-shell" });
  dialog.append(body);
  let editing = false;

  const render = (): void => {
    const card = board.cards.find((item) => item.id === id);
    if (!card) { dialog.close(); return; }
    if (editing) renderEdit(card); else renderView(card);
  };

  const renderView = (card: Card): void => {
    const edit = button("Bearbeiten", "primary");
    edit.addEventListener("click", () => { editing = true; render(); });
    const close = button("Schließen", "secondary");
    close.addEventListener("click", () => dialog.close());
    const historyBox = el("div", {}, el("div", { class: "history-empty" }, "Lädt …"));
    void api<{ history: HistoryEntry[] }>("GET", `/api/cards/${id}/history`)
      .then((data) => historyBox.replaceChildren(historyList(data.history)))
      .catch(() => historyBox.replaceChildren(el("div", { class: "history-empty" }, "Der Verlauf konnte nicht geladen werden.")));
    const facts: Array<[string, string]> = [
      ["Status", STATUS_LABELS[card.status] ?? card.status], ["Priorität", PRIORITIES[card.priority]],
      ["Zuweisung", card.assignee ?? "Nicht zugewiesen"], ["Fälligkeit", card.dueDate ?? "Ohne Termin"],
      ["Erstellt", formatDate(card.createdAt)], ["Zuletzt geändert", formatDate(card.updatedAt)]
    ];
    body.replaceChildren(
      dialogHeader(`AUFGABE #${card.id}`, card.title, dialog),
      el("section", { class: "detail-view" },
        el("div", { class: "detail-summary" },
          el("p", {}, card.description || "Keine ausführliche Beschreibung hinterlegt."),
          el("dl", {}, ...facts.map(([name, value]) => el("div", {}, el("dt", {}, name), el("dd", {}, value))))),
        el("section", {}, sectionHeader("REFERENZEN", "Aufgabenbilder"), imageGrid(card, false)),
        el("section", {}, sectionHeader("AKTIVITÄT", "Änderungsverlauf"), historyBox),
        el("footer", { class: "dialog-footer" }, close, edit)));
  };

  const renderEdit = (card: Card): void => {
    const form = cardForm(card);
    form.id = `edit-form-${id}`;
    const back = button("Zurück", "secondary");
    back.addEventListener("click", () => { editing = false; render(); });
    const save = button("Änderungen speichern", "primary", "submit");
    save.setAttribute("form", form.id);
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      save.disabled = true;
      try {
        await api("PUT", `/api/cards/${id}`, formData(form));
        await load();
        editing = false;
        render();
      } catch (error) {
        toast((error as Error).message);
        save.disabled = false;
      }
    });
    const files = el("input", { type: "file", accept: "image/png,image/jpeg,image/webp,image/gif", multiple: true, required: true });
    const upload = el("form", { class: "upload" }, el("label", {}, el("span", {}, "Bilder auswählen"), files), button("Hochladen", "secondary", "submit"),
      el("small", {}, "PNG, JPG, WebP oder GIF · maximal 6 pro Upload · 8 MiB je Datei"));
    upload.addEventListener("submit", async (event) => {
      event.preventDefault();
      const data = new FormData();
      for (const file of files.files ?? []) data.append("images", file);
      try {
        await api("POST", `/api/cards/${id}/images`, data);
        await load();
        render();
      } catch (error) { toast((error as Error).message); }
    });
    const footer = el("footer", { class: "dialog-footer" });
    if (board.me.isAdmin) {
      const remove = button("Task löschen", "danger");
      remove.addEventListener("click", async () => {
        if (!confirm(`Aufgabe „${card.title}“ wirklich löschen?`)) return;
        try {
          await api("DELETE", `/api/cards/${id}`);
          dialog.close();
          await load();
        } catch (error) { toast((error as Error).message); }
      });
      footer.append(remove);
    }
    footer.append(back, save);
    body.replaceChildren(
      dialogHeader(`AUFGABE #${card.id}`, card.title, dialog),
      el("section", { class: "edit-view" }, form,
        el("section", {}, sectionHeader("REFERENZEN & SCREENSHOTS", "Aufgabenbilder", `${card.attachments.length}/12`), imageGrid(card, true, render), upload),
        footer));
  };

  refreshDialog = () => { if (!editing) render(); else toast("Diese Aufgabe wurde von jemand anderem geändert.", false); };
  render();
}

// ---------- Bildansicht ----------

function openLightbox(src: string, name: string): void {
  const dialog = el("dialog", { class: "lightbox" });
  dialog.addEventListener("close", () => dialog.remove());
  const image = el("img", { src, alt: name, draggable: "false" });
  const stage = el("div", { class: "lightbox-stage" }, image);
  const output = el("output", {}, "100%");
  let scale = 1, x = 0, y = 0;
  const apply = (): void => {
    image.style.transform = `translate(${x}px, ${y}px) scale(${scale})`;
    output.textContent = `${Math.round(scale * 100)}%`;
  };
  const zoom = (factor: number): void => { scale = Math.min(8, Math.max(0.2, scale * factor)); apply(); };
  const reset = (): void => { scale = 1; x = 0; y = 0; apply(); };
  stage.addEventListener("wheel", (event) => { event.preventDefault(); zoom(event.deltaY < 0 ? 1.15 : 1 / 1.15); }, { passive: false });
  stage.addEventListener("dblclick", reset);
  stage.addEventListener("pointerdown", (event) => {
    stage.setPointerCapture(event.pointerId);
    stage.classList.add("is-panning");
    const startX = event.clientX - x, startY = event.clientY - y;
    const move = (next: PointerEvent): void => { x = next.clientX - startX; y = next.clientY - startY; apply(); };
    const stop = (): void => {
      stage.classList.remove("is-panning");
      stage.removeEventListener("pointermove", move);
      stage.removeEventListener("pointerup", stop);
    };
    stage.addEventListener("pointermove", move);
    stage.addEventListener("pointerup", stop);
  });
  const control = (label: string, action: () => void): HTMLButtonElement => {
    const node = el("button", { type: "button" }, label);
    node.addEventListener("click", action);
    return node;
  };
  const close = el("button", { type: "button", class: "lightbox-close", "aria-label": "Bildansicht schließen" }, "×");
  close.addEventListener("click", () => dialog.close());
  dialog.append(close, stage, el("div", { class: "lightbox-hud" },
    el("div", { class: "lightbox-meta" }, el("p", {}, name), el("small", {}, "Mausrad: zoomen · linke Maustaste: verschieben · Doppelklick: einpassen")),
    el("div", { class: "lightbox-controls" }, control("−", () => zoom(1 / 1.25)), output, control("+", () => zoom(1.25)), control("Einpassen", reset))));
  document.body.append(dialog);
  dialog.showModal();
}

// ---------- Laden und Live ----------

async function load(): Promise<void> {
  if (dragging) { reloadAfterDrag = true; return; }
  try {
    const data = await api<Board>("GET", "/api/board");
    const changed = JSON.stringify(data.cards.map((card) => [card.id, card.updatedAt])) !== JSON.stringify(board.cards.map((card) => [card.id, card.updatedAt]));
    board = data;
    renderBoard();
    if (changed) refreshDialog?.();
  } catch (error) {
    toast((error as Error).message);
  }
}

function connectLive(): void {
  const source = new EventSource("/api/events");
  const indicator = (online: boolean): void => { document.getElementById("live")?.classList.toggle("is-offline", !online); };
  source.addEventListener("open", () => { indicator(true); void load(); });
  source.addEventListener("message", () => void load());
  source.addEventListener("error", () => indicator(false));
}

void load().then(connectLive);
