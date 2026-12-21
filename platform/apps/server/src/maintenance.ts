import { resolve } from "node:path";
import { createConfig } from "./config.js";
import { createLabBackup, restoreLabBackup, verifyLabBackup } from "./labBackup.js";

const [action, path, recovery] = process.argv.slice(2);
if (!path || !["backup", "verify", "restore"].includes(action ?? ""))
  throw Error("Usage: bun apps/server/dist/maintenance.js backup|verify|restore DIRECTORY [SEPARATE_KEY_FILE]");
const cfg = createConfig();
const options = { ...cfg, directory: resolve(path), keyFile: recovery ? resolve(recovery) : undefined };
if (action === "restore") console.log(await restoreLabBackup(options));
else {
  const { capturedAt, engine, counts, files, key } =
    action === "backup" ? await createLabBackup(options) : verifyLabBackup(options.directory);
  console.log({ capturedAt, engine, counts, files: files.length, keyMode: key.mode });
}
