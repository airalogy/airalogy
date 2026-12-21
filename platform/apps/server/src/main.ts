/**
 * Direct CLI entrypoint for starting the Airalogy 2.1 TS-native server (`bun apps/server/dist/main.js`).
 */

import { startServer } from "./serve.js";

startServer().catch((err) => {
  console.error("[airalogy] Fatal startup error:", err);
  process.exit(1);
});
