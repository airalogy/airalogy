// Run locally on the server. Deliver the printed link privately after verifying the account owner.
import { AuthService, createConfig, Database } from "../apps/server/src/index.js";

const [, , email, origin = "http://127.0.0.1:5173"] = process.argv;
if (!email || !process.stdout.isTTY) throw new Error("Run bun scripts/account-recovery.ts <email> [web origin] in a private terminal.");
const url = new URL(origin);
if (url.protocol !== "https:" && !(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))) {
  throw new Error("Use HTTPS or a local development origin.");
}
const config = createConfig();
const db = new Database(config.databaseUrl);
try {
  const auth = new AuthService(db, config);
  const link = await auth.issueLink({ purpose: "reset", email });
  console.log("Single-use password reset link, expires in 15 minutes");
  console.log(url.origin + "/#reset?code=" + link.code);
} finally {
  await db.close();
}
