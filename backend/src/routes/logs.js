import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { formatLocalDate, logFilePath, normalizeLevel, resolveLogDirectory, writeLog } from "../logging.js";

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const DEFAULT_LIMIT = 200;
const MAX_LIMIT = 2000;

const clampLimit = (value) => {
  const parsed = Number.parseInt(String(value ?? ""), 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_LIMIT;
  return Math.min(Math.max(parsed, 1), MAX_LIMIT);
};

const readEntriesFromFile = (file) => {
  let content;
  try {
    content = readFileSync(file, "utf8");
  } catch {
    return [];
  }
  const entries = [];
  for (const line of content.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const entry = JSON.parse(line);
      if (entry && typeof entry === "object" && !Array.isArray(entry)) entries.push(entry);
    } catch {
      // Skip lines that are not valid NDJSON.
    }
  }
  return entries;
};

export default async function logsRoutes(app) {
  app.post("/api/v1/logs/ingest", async (request) => {
    const body = request.body;
    const incoming = Array.isArray(body) ? body : body && typeof body === "object" ? [body] : [];
    let count = 0;
    for (const entry of incoming) {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
      if (typeof entry.message !== "string") continue;
      const source = typeof entry.source === "string" && entry.source.trim() ? entry.source : "frontend";
      const level = typeof entry.level === "string" && entry.level.trim() ? entry.level : "info";
      writeLog(source, level, entry.message, entry.data, entry.timestamp);
      count += 1;
    }
    return { ok: true, count };
  });

  app.get("/api/v1/logs", async (request) => {
    const query = request.query || {};
    const day = typeof query.date === "string" && DATE_PATTERN.test(query.date) ? query.date : formatLocalDate();
    const limit = clampLimit(query.limit);
    const level = typeof query.level === "string" && query.level.trim() ? normalizeLevel(query.level) : "";
    const search = typeof query.q === "string" ? query.q.trim().toLowerCase() : "";
    const directory = resolveLogDirectory();

    let files;
    if (typeof query.source === "string" && query.source.trim()) {
      files = [logFilePath(query.source, day)];
    } else {
      try {
        files = readdirSync(directory)
          .filter((name) => name.endsWith(`-${day}.log`))
          .sort()
          .map((name) => join(directory, name));
      } catch {
        files = [];
      }
    }

    const logs = [];
    for (const file of files) {
      for (const entry of readEntriesFromFile(file)) {
        if (level && normalizeLevel(entry.level) !== level) continue;
        if (search) {
          const text = `${entry.message ?? entry.msg ?? ""}`.toLowerCase();
          if (!text.includes(search)) continue;
        }
        logs.push(entry);
      }
    }
    logs.sort((left, right) => String(left.timestamp || "").localeCompare(String(right.timestamp || "")));
    return { logs: logs.slice(-limit), total: logs.length };
  });

  app.get("/api/v1/logs/files", async () => {
    const directory = resolveLogDirectory();
    let names = [];
    try {
      names = readdirSync(directory);
    } catch {
      names = [];
    }
    const files = [];
    for (const name of names) {
      if (!name.endsWith(".log")) continue;
      try {
        const info = statSync(join(directory, name));
        files.push({ name, size: info.size, modified: info.mtime.toISOString() });
      } catch {
        // Ignore files that disappear between listing and stat.
      }
    }
    files.sort((left, right) => left.name.localeCompare(right.name));
    return { files };
  });
}
