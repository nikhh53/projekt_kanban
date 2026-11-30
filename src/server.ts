import { randomBytes, timingSafeEqual } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { DatabaseSync } from "node:sqlite";
import { authorizeUrl, memberFromCode, SESSION_DAYS, SessionStore, type Fetcher, type Session } from "./auth.js";
import type { Config } from "./config.js";
import { cookie, HttpError, readBody, readCookies, readJson, redirect, sendJson, sendText, securityHeaders } from "./http.js";
import { deadline, InputError, KanbanRepository, parseCardInput, STATUSES, type Status } from "./kanban.js";
import { MAX_IMAGE_BYTES, MAX_IMAGES_PER_UPLOAD, parseMultipart, removeImages, storeImages } from "./uploads.js";
import { loginPage, shellPage } from "./pages.js";

const SESSION_COOKIE = "kanban_session";
const STATE_COOKIE = "kanban_oauth";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

const LOGIN_ERRORS: Record<string, string> = {
  "kein-mitglied": "Du hast keinen Zugang. Das Board ist nur für Mitglieder mit der passenden Rolle auf dem Klassen-Server.",
  fehler: "Die Anmeldung über Discord hat nicht geklappt. Bitte versuche es noch einmal."
};

export interface App {
  handle(request: IncomingMessage, response: ServerResponse): Promise<void>;
  close(): void;
}

export function createApp(db: DatabaseSync, config: Config, fetcher: Fetcher = fetch): App {
  const repository = new KanbanRepository(db);
  const sessions = new SessionStore(db);
  const secure = config.publicUrl.startsWith("https://");
  const events = new Set<ServerResponse>();
  let revision = Date.now();

  repository.forgetInactiveUsers();
  sessions.deleteExpired();
  const cleanup = setInterval(() => {
    repository.forgetInactiveUsers();
    sessions.deleteExpired();
  }, 6 * 60 * 60 * 1000);
  const keepAlive = setInterval(() => {
    for (const client of events) client.write(": ping\n\n");
  }, 25_000);
  cleanup.unref();
  keepAlive.unref();

  function broadcast(): void {
    revision += 1;
    for (const client of events) {
      if (client.destroyed || client.writableEnded) events.delete(client);
      else client.write(`id: ${revision}\ndata: ${JSON.stringify({ revision })}\n\n`);
    }
  }

  function requireSession(request: IncomingMessage): { session: Session; token: string } {
    const token = readCookies(request)[SESSION_COOKIE];
    const session = sessions.find(token);
    if (!session || !token) throw new HttpError(401, "Bitte melde dich an.");
    return { session, token };
  }

  /** Schreibende Anfragen: nur von der eigenen Seite und mit eigenem Header, den fremde Formulare nicht setzen können. */
  function requireSameOrigin(request: IncomingMessage): void {
    const origin = request.headers.origin;
    if (request.headers["x-requested-with"] !== "kanban" || (origin !== undefined && origin !== config.publicUrl)) {
      throw new HttpError(403, "Anfrage abgelehnt.");
    }
  }

  function boardPayload(session: Session) {
    return {
      me: { id: session.discordId, name: session.displayName, isAdmin: session.isAdmin },
      users: repository.users(),
      cards: repository.list().map((card) => ({ ...card, deadline: deadline(card) })),
      revision
    };
  }

  async function staticFile(response: ServerResponse, file: string, type: string): Promise<void> {
    try {
      sendText(response, 200, type, await readFile(file), { "Cache-Control": "no-cache" });
    } catch {
      throw new HttpError(404, "Nicht gefunden.");
    }
  }

  async function route(request: IncomingMessage, response: ServerResponse, url: URL): Promise<void> {
    const method = request.method ?? "GET";
    const pathname = url.pathname;

    if (method === "GET" && pathname === "/healthz") return sendText(response, 200, "text/plain; charset=utf-8", "ok");
    if (method === "GET" && pathname === "/style.css") return staticFile(response, path.join(root, "public", "style.css"), "text/css; charset=utf-8");
    if (method === "GET" && pathname === "/app.js") return staticFile(response, path.join(root, "dist", "client", "app.js"), "text/javascript; charset=utf-8");

    if (method === "GET" && pathname === "/") {
      const session = sessions.find(readCookies(request)[SESSION_COOKIE]);
      if (session) return sendText(response, 200, "text/html; charset=utf-8", shellPage(), { "Cache-Control": "no-store" });
      const error = LOGIN_ERRORS[url.searchParams.get("fehler") ?? ""];
      return sendText(response, 200, "text/html; charset=utf-8", loginPage(error), { "Cache-Control": "no-store" });
    }

    if (method === "GET" && pathname === "/login") {
      const state = randomBytes(24).toString("base64url");
      return redirect(response, authorizeUrl(config, state), [cookie(STATE_COOKIE, state, { secure, maxAge: 600 })]);
    }

    if (method === "GET" && pathname === "/auth/callback") {
      const expected = readCookies(request)[STATE_COOKIE];
      const state = url.searchParams.get("state") ?? "";
      const code = url.searchParams.get("code");
      const clearState = cookie(STATE_COOKIE, "", { secure, maxAge: 0 });
      const valid = expected !== undefined && expected.length === state.length
        && timingSafeEqual(Buffer.from(expected), Buffer.from(state));
      if (!valid || !code) return redirect(response, "/?fehler=fehler", [clearState]);
      let member: Session | null;
      try {
        member = await memberFromCode(config, code, fetcher);
      } catch {
        return redirect(response, "/?fehler=fehler", [clearState]);
      }
      if (!member) return redirect(response, "/?fehler=kein-mitglied", [clearState]);
      repository.rememberUser(member.discordId, member.displayName);
      const token = sessions.create(member);
      return redirect(response, "/", [clearState, cookie(SESSION_COOKIE, token, { secure, maxAge: SESSION_DAYS * 86_400 })]);
    }

    if (method === "POST" && pathname === "/logout") {
      requireSameOrigin(request);
      sessions.destroy(readCookies(request)[SESSION_COOKIE]);
      response.setHeader("Set-Cookie", cookie(SESSION_COOKIE, "", { secure, maxAge: 0 }));
      return sendJson(response, 200, { ok: true });
    }

    if (method === "GET" && pathname === "/api/board") {
      return sendJson(response, 200, boardPayload(requireSession(request).session));
    }

    if (method === "GET" && pathname === "/api/events") {
      requireSession(request);
      response.writeHead(200, { ...securityHeaders(), "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no" });
      response.write(": verbunden\n\n");
      events.add(response);
      request.on("close", () => events.delete(response));
      return;
    }

    const media = /^\/media\/([\w-]+\.(?:png|jpg|webp|gif))$/.exec(pathname);
    if (method === "GET" && media) {
      requireSession(request);
      const image = repository.imageByStorageName(media[1] as string);
      if (!image) throw new HttpError(404, "Nicht gefunden.");
      response.writeHead(200, {
        ...securityHeaders(), "Content-Type": image.contentType, "Content-Length": String(image.size),
        "Cache-Control": "private, max-age=86400, immutable"
      });
      createReadStream(path.join(config.mediaPath, image.storageName)).on("error", () => response.destroy()).pipe(response);
      return;
    }

    if (!pathname.startsWith("/api/")) throw new HttpError(404, "Nicht gefunden.");
    if (method !== "GET") requireSameOrigin(request);
    const { session } = requireSession(request);

    if (method === "POST" && pathname === "/api/cards") {
      const id = repository.create(parseCardInput(await readJson(request)), session.displayName);
      broadcast();
      return sendJson(response, 201, { id });
    }

    const cardRoute = /^\/api\/cards\/(\d+)(?:\/(history|move|images)(?:\/(\d+))?)?$/.exec(pathname);
    if (!cardRoute) throw new HttpError(404, "Nicht gefunden.");
    const id = Number(cardRoute[1]);
    const part = cardRoute[2];
    const imageId = cardRoute[3] === undefined ? null : Number(cardRoute[3]);
    const missing = new HttpError(404, "Die Aufgabe wurde nicht gefunden.");

    if (method === "GET" && part === "history") {
      if (!repository.find(id)) throw missing;
      return sendJson(response, 200, { history: repository.history(id) });
    }

    if (method === "PUT" && part === undefined) {
      if (!repository.update(id, parseCardInput(await readJson(request)), session.displayName)) throw missing;
      broadcast();
      return sendJson(response, 200, { ok: true });
    }

    if (method === "POST" && part === "move") {
      const body = await readJson(request) as { status?: unknown; position?: unknown };
      if (typeof body.status !== "string" || !(STATUSES as readonly string[]).includes(body.status)
        || !Number.isInteger(body.position) || (body.position as number) < 0) throw new HttpError(400, "Ungültige Eingabe.");
      if (!repository.move(id, body.status as Status, body.position as number, session.displayName)) throw missing;
      broadcast();
      return sendJson(response, 200, { ok: true });
    }

    if (method === "DELETE" && part === undefined) {
      if (!session.isAdmin) throw new HttpError(403, "Nur die Admin-Rolle darf Aufgaben löschen.");
      const images = repository.delete(id);
      if (!images) throw missing;
      await removeImages(images.map((image) => image.storageName), config.mediaPath);
      broadcast();
      return sendJson(response, 200, { ok: true });
    }

    if (method === "POST" && part === "images" && imageId === null) {
      if (!repository.find(id)) throw missing;
      const contentType = request.headers["content-type"] ?? "";
      const body = await readBody(request, MAX_IMAGES_PER_UPLOAD * MAX_IMAGE_BYTES + 1024 * 1024);
      const stored = await storeImages(parseMultipart(body, contentType), config.mediaPath);
      try {
        const added = repository.addImages(id, stored, session.displayName);
        broadcast();
        return sendJson(response, 201, { attachments: added });
      } catch (error) {
        await removeImages(stored.map((image) => image.storageName), config.mediaPath);
        throw error;
      }
    }

    if (method === "DELETE" && part === "images" && imageId !== null) {
      const removed = repository.removeImage(id, imageId, session.displayName);
      if (!removed) throw new HttpError(404, "Das Bild wurde nicht gefunden.");
      await removeImages([removed.storageName], config.mediaPath);
      broadcast();
      return sendJson(response, 200, { ok: true });
    }

    throw new HttpError(404, "Nicht gefunden.");
  }

  return {
    async handle(request, response) {
      try {
        await route(request, response, new URL(request.url ?? "/", config.publicUrl));
      } catch (error) {
        const known = error instanceof HttpError || error instanceof InputError;
        if (!known) console.error("Unerwarteter Fehler:", error);
        if (response.headersSent) return void response.end();
        const status = error instanceof HttpError ? error.status : error instanceof InputError ? 400 : 500;
        sendJson(response, status, { error: known ? error.message : "Es ist ein Fehler aufgetreten." });
      }
    },
    close() {
      clearInterval(cleanup);
      clearInterval(keepAlive);
      for (const client of events) client.end();
      events.clear();
    }
  };
}
