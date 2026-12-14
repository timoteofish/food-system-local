// Moves an in-place installation from backend/state/ to the consolidated
// backend/database/runtime/ layout. Must run with the API, workers and any
// other database clients stopped.

import { existsSync } from "node:fs";
import { mkdir, readdir, rename, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const backendRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const source = path.join(backendRoot, "state");
const destination = path.join(backendRoot, "database", "runtime");
const moveNames = ["food-system.sqlite", "food-system.sqlite-wal", "food-system.sqlite-shm", "secret.key"];

const exists = async (target) => {
  try { await stat(target); return true; }
  catch (error) { if (error.code === "ENOENT") return false; throw error; }
};

if (!existsSync(path.join(source, "food-system.sqlite"))) {
  console.log("No legacy database found in backend/state/; nothing to upgrade.");
  process.exit(0);
}
if (existsSync(path.join(destination, "food-system.sqlite"))) {
  throw new Error("The consolidated database already exists. Refusing to overwrite it.");
}
const activeLocks = (await readdir(source)).filter((name) => name.endsWith(".lock"));
if (activeLocks.length) throw new Error(`Stop every API and worker before upgrading; found locks: ${activeLocks.join(", ")}`);

await mkdir(destination, { recursive: true, mode: 0o700 });
for (const name of moveNames) {
  const from = path.join(source, name);
  if (!(await exists(from))) continue;
  await rename(from, path.join(destination, name));
  console.log(`Moved ${name} to database/runtime/`);
}
const backupSource = path.join(source, "backups");
if (existsSync(backupSource)) {
  const backupDestination = path.join(destination, "backups");
  await mkdir(backupDestination, { recursive: true, mode: 0o700 });
  for (const name of await readdir(backupSource)) {
    await rename(path.join(backupSource, name), path.join(backupDestination, name));
  }
  console.log("Moved encrypted backups to database/runtime/backups/");
}
console.log("Layout upgrade complete. Start the application normally.");
