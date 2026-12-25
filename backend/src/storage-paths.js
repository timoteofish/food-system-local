// Single source of truth for local runtime paths. Keeping the database,
// encryption key, encrypted backups, and recovery marker under the same
// data directory prevents backups from drifting away from the active SQLite file.

import path from "node:path";
import { fileURLToPath } from "node:url";

export const backendRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const configuredDataDir = path.resolve(process.env.FOOD_SYSTEM_DATA_DIR || path.join(backendRoot, "state"));
export const databasePath = path.resolve(process.env.FOOD_SYSTEM_DB_PATH || path.join(configuredDataDir, "food-system.sqlite"));
export const dataDir = path.dirname(databasePath);
export const backupDir = path.resolve(process.env.FOOD_SYSTEM_BACKUP_DIR || path.join(dataDir, "backups"));
export const recoveryMarkerPath = path.join(dataDir, "restore-recovery-required");
