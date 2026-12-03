import { createApp } from "./app.js";
import { config } from "./config.js";
import { sql } from "./db/client.js";
import { initCrypto } from "./lib/crypto.js";

await initCrypto(config.masterKey);

const server = createApp().listen(config.port, () => {
  console.log(`api-protocol listening on :${config.port}`);
});

const shutdown = () => server.close(() => sql.end().then(() => process.exit(0)));
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
