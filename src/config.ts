export interface Config {
  clientId: string;
  clientSecret: string;
  guildId: string;
  memberRoleId: string;
  adminRoleId: string;
  publicUrl: string;
  port: number;
  databasePath: string;
  mediaPath: string;
}

function required(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name]?.trim();
  if (!value) throw new Error(`${name} fehlt in .env.production.`);
  return value;
}

function snowflake(env: NodeJS.ProcessEnv, name: string): string {
  const value = required(env, name);
  if (!/^\d{15,25}$/.test(value)) throw new Error(`${name} ist keine Discord-ID.`);
  return value;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const publicUrl = required(env, "PUBLIC_URL").replace(/\/+$/, "");
  if (!/^https?:\/\/[^/\s]+$/.test(publicUrl)) throw new Error("PUBLIC_URL muss eine Adresse wie https://beispiel.de sein.");
  return {
    clientId: snowflake(env, "DISCORD_CLIENT_ID"),
    clientSecret: required(env, "DISCORD_CLIENT_SECRET"),
    guildId: snowflake(env, "DISCORD_GUILD_ID"),
    memberRoleId: snowflake(env, "MEMBER_ROLE_ID"),
    adminRoleId: snowflake(env, "ADMIN_ROLE_ID"),
    publicUrl,
    port: Number(env.PORT ?? 4000),
    databasePath: env.DATABASE_PATH ?? "data/kanban.db",
    mediaPath: env.MEDIA_PATH ?? "data/media"
  };
}
