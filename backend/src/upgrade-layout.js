// Moves an in-place installation from the legacy backend/database/runtime/
// layout back to the active runtime data directory used by restore-coordination.js.
// Must run with the API, workers and any other database clients stopped.

import { existsSync } from "node:fs";
import { copyFile, mkdir, readdir, rename, rm, stat, unlink } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { databasePath } from "./restore-coordination.js";

const backendRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const source = path.join(backendRoot, "database", "runtime");
const destination = path.dirname(databasePath);
const moveNames = ["food-system.sqlite", "food-system.sqlite-wal", "food-system.sqlite-shm", "secret.key"];

const exists = async (target) => {
  try { await stat(target); return true; }
  catch (error) { if (error.code === "ENOENT") return false; throw error; }
};

// rename() fails with EXDEV across filesystems; stage on the destination
// filesystem and publish atomically before removing the source file.
const moveFile = async (from, to) => {
  try {
    await rename(from, to);
    return;
  } catch (error) {
    if (error.code !== "EXDEV") throw error;
  }
  const staged = `${to}.layout-upgrade-${process.pid}-${randomUUID()}.tmp`;
  try {
    await copyFile(from, staged);
    await rename(staged, to);
    await unlink(from);
  } finally {
    await rm(staged, { force: true });
  }
};

if (!existsSync(path.join(source, "food-system.sqlite"))) {
  console.log("No legacy database found in backend/database/runtime/; nothing to upgrade.");
  process.exit(0);
}
if (existsSync(path.join(destination, "food-system.sqlite"))) {
  throw new Error("The active database already exists. Refusing to overwrite it.");
}
const activeLocks = (await readdir(source)).filter((name) => name.endsWith(".lock"));
if (activeLocks.length) throw new Error(`Stop every API and worker before upgrading; found locks: ${activeLocks.join(", ")}`);

await mkdir(destination, { recursive: true, mode: 0o700 });
for (const name of moveNames) {
  const from = path.join(source, name);
  if (!(await exists(from))) continue;
  await moveFile(from, path.join(destination, name));
  console.log(`Moved ${name} to ${path.relative(backendRoot, destination) || destination}`);
}
const backupSource = path.join(source, "backups");
if (existsSync(backupSource)) {
  const backupDestination = path.join(destination, "backups");
  await mkdir(backupDestination, { recursive: true, mode: 0o700 });
  for (const name of await readdir(backupSource)) {
    await moveFile(path.join(backupSource, name), path.join(backupDestination, name));
  }
  console.log("Moved encrypted backups to the active data directory");
}
console.log("Layout upgrade complete. Start the application normally.");
