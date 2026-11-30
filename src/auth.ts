import { createHash, randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { Config } from "./config.js";

export interface Session {
  discordId: string;
  displayName: string;
  isAdmin: boolean;
}

export const SESSION_DAYS = 7;
const DISCORD_API = "https://discord.com/api/v10";

function hash(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export class SessionStore {
  constructor(private readonly db: DatabaseSync) {}

  create(session: Session): string {
    const token = randomBytes(32).toString("base64url");
    const expires = new Date(Date.now() + SESSION_DAYS * 86_400_000).toISOString();
    this.db.prepare("INSERT INTO sessions (token_hash, discord_id, display_name, is_admin, expires_at) VALUES (?,?,?,?,?)")
      .run(hash(token), session.discordId, session.displayName, session.isAdmin ? 1 : 0, expires);
    return token;
  }

  find(token: string | undefined): Session | null {
    if (!token) return null;
    const row = this.db.prepare("SELECT discord_id, display_name, is_admin, expires_at FROM sessions WHERE token_hash=?")
      .get(hash(token)) as { discord_id: string; display_name: string; is_admin: number; expires_at: string } | undefined;
    if (!row || row.expires_at < new Date().toISOString()) return null;
    return { discordId: row.discord_id, displayName: row.display_name, isAdmin: row.is_admin === 1 };
  }

  destroy(token: string | undefined): void {
    if (token) this.db.prepare("DELETE FROM sessions WHERE token_hash=?").run(hash(token));
  }

  deleteExpired(): void {
    this.db.prepare("DELETE FROM sessions WHERE expires_at < ?").run(new Date().toISOString());
  }
}

export function authorizeUrl(config: Config, state: string): string {
  const query = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: `${config.publicUrl}/auth/callback`,
    response_type: "code",
    scope: "identify guilds.members.read",
    state,
    prompt: "none"
  });
  return `https://discord.com/oauth2/authorize?${query}`;
}

interface DiscordMember {
  nick?: string | null;
  roles: string[];
  user: { id: string; username: string; global_name?: string | null };
}

export type Fetcher = typeof fetch;

/**
 * Tauscht den Code gegen ein Token, prüft Mitgliedschaft und Zugangsrolle auf dem Server und gibt die Sitzungsdaten zurück.
 * Das Zugriffstoken wird nur dafür benutzt und nie gespeichert. Ohne Mitgliedschaft oder Rolle: null.
 */
export async function memberFromCode(config: Config, code: string, fetcher: Fetcher = fetch): Promise<Session | null> {
  const tokenResponse = await fetcher(`${DISCORD_API}/oauth2/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: config.clientId,
      client_secret: config.clientSecret,
      grant_type: "authorization_code",
      code,
      redirect_uri: `${config.publicUrl}/auth/callback`
    })
  });
  if (!tokenResponse.ok) throw new Error(`Discord-Token abgelehnt (${tokenResponse.status}).`);
  const { access_token: accessToken } = await tokenResponse.json() as { access_token?: string };
  if (!accessToken) throw new Error("Discord hat kein Token geliefert.");
  const memberResponse = await fetcher(`${DISCORD_API}/users/@me/guilds/${config.guildId}/member`, {
    headers: { Authorization: `Bearer ${accessToken}` }
  });
  if (memberResponse.status === 404 || memberResponse.status === 403) return null;
  if (!memberResponse.ok) throw new Error(`Mitgliedschaft nicht lesbar (${memberResponse.status}).`);
  const member = await memberResponse.json() as DiscordMember;
  if (!member.roles.includes(config.memberRoleId)) return null;
  return {
    discordId: member.user.id,
    displayName: (member.nick ?? member.user.global_name ?? member.user.username).slice(0, 100),
    isAdmin: member.roles.includes(config.adminRoleId)
  };
}
