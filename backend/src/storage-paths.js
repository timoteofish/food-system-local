// Single source of truth for local storage paths. Every step is kept separate:
// static schema, incremental migrations, legacy MariaDB history, active SQLite
// database, encryption key, encrypted backups, temporary plaintext work files,
// and temporary logs.

import path from "node:path";
import { fileURLToPath } from "node:url";

export const backendRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const projectRoot = path.resolve(backendRoot, "..");

// Versioned database assets (tracked with the application source)
export const databaseRoot = path.join(backendRoot, "database");
export const schemaPath = path.join(databaseRoot, "schema.sql");
export const migrationsPath = path.join(databaseRoot, "migrations");
export const legacyMigrationsPath = path.join(databaseRoot, "legacy-migrations");

// Local runtime data (excluded from version control)
export const configuredDataDir = path.resolve(process.env.FOOD_SYSTEM_DATA_DIR || path.join(backendRoot, "state"));
export const databasePath = path.resolve(process.env.FOOD_SYSTEM_DB_PATH || path.join(configuredDataDir, "food-system.sqlite"));
export const dataDir = path.dirname(databasePath);
export const secretKeyPath = path.join(dataDir, "secret.key");
export const backupDir = path.resolve(process.env.FOOD_SYSTEM_BACKUP_DIR || path.join(dataDir, "backups"));
export const tempDir = path.join(dataDir, "tmp");
export const logDir = path.resolve(process.env.FOOD_SYSTEM_LOG_DIR || path.join(dataDir, "logs"));
export const recoveryMarkerPath = path.join(dataDir, "restore-recovery-required");
