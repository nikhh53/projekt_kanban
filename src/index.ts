import { createServer } from "node:http";
import { loadConfig } from "./config.js";
import { openDatabase } from "./db.js";
import { createApp } from "./server.js";

const config = loadConfig();
const app = createApp(openDatabase(config.databasePath), config);
const server = createServer((request, response) => void app.handle(request, response));
server.listen(config.port, "0.0.0.0", () => console.log(`Kanban läuft auf Port ${config.port}.`));

for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.on(signal, () => {
    app.close();
    server.close(() => process.exit(0));
  });
}
