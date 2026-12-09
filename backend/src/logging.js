import { appendFileSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const moduleRoot = dirname(fileURLToPath(import.meta.url));
const projectRoot = resolve(moduleRoot, "../..");
const ensuredDirectories = new Set();

const LEVEL_NAMES = { 10: "trace", 20: "debug", 30: "info", 40: "warn", 50: "error", 60: "fatal" };
const LEVEL_ALIASES = { warning: "warn", err: "error", critical: "fatal" };

const ensureDirectory = (directory) => {
  if (!ensuredDirectories.has(directory)) {
    mkdirSync(directory, { recursive: true });
    ensuredDirectories.add(directory);
  }
  return directory;
};

export function resolveLogDirectory() {
  const explicit = String(process.env.FOOD_SYSTEM_LOG_DIR || "").trim();
  if (explicit) return ensureDirectory(resolve(explicit));
  const dataDirectory = String(process.env.FOOD_SYSTEM_DATA_DIR || "").trim();
  if (dataDirectory) return ensureDirectory(resolve(dataDirectory, "logs"));
  return ensureDirectory(resolve(projectRoot, "logs"));
}

export function normalizeSource(source) {
  const candidate = String(source ?? "").trim().toLowerCase();
  const safe = candidate.replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 64);
  return safe || "app";
}

export function normalizeLevel(level) {
  if (typeof level === "number") return LEVEL_NAMES[level] || "info";
  const candidate = String(level ?? "").trim().toLowerCase();
  if (!candidate) return "info";
  return LEVEL_ALIASES[candidate] || candidate;
}

const twoDigits = (value) => String(value).padStart(2, "0");

export function formatLocalDate(date = new Date()) {
  if (typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(date)) return date;
  const parsed = date instanceof Date ? date : new Date(date);
  const value = Number.isNaN(parsed.getTime()) ? new Date() : parsed;
  return `${value.getFullYear()}-${twoDigits(value.getMonth() + 1)}-${twoDigits(value.getDate())}`;
}

export function logFilePath(source, date = new Date()) {
  const directory = resolveLogDirectory();
  const safeSource = normalizeSource(source);
  const day = formatLocalDate(date);
  return join(directory, `${safeSource}-${day}.log`);
}

const errorToObject = (error, seen) => {
  const result = { name: error.name, message: error.message, stack: error.stack };
  for (const [key, value] of Object.entries(error)) result[key] = normalizeValue(value, seen);
  if (error.cause !== undefined) result.cause = normalizeValue(error.cause, seen);
  return result;
};

const normalizeValue = (value, seen = new WeakSet()) => {
  if (value === null || typeof value !== "object") {
    if (typeof value === "bigint") return value.toString();
    if (typeof value === "function" || typeof value === "symbol") return String(value);
    return value;
  }
  if (value instanceof Error) return errorToObject(value, seen);
  if (seen.has(value)) return "[Circular]";
  seen.add(value);
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map((item) => normalizeValue(item, seen));
  if (value instanceof Map) return Object.fromEntries([...value].map(([key, item]) => [String(key), normalizeValue(item, seen)]));
  if (value instanceof Set) return [...value].map((item) => normalizeValue(item, seen));
  if (value instanceof Uint8Array) return { type: value.constructor.name, length: value.length };
  const result = {};
  for (const [key, item] of Object.entries(value)) result[key] = normalizeValue(item, seen);
  return result;
};

export const serializeData = (value) => {
  if (value === undefined) return undefined;
  try {
    return normalizeValue(value);
  } catch {
    return { unserializable: String(value) };
  }
};

const appendEntry = (entry) => {
  try {
    appendFileSync(logFilePath(entry.source), `${JSON.stringify(entry)}\n`);
  } catch {
    // Logging must never break the application.
  }
};

export function writeLog(source, level, message, data, timestamp) {
  try {
    const normalizedSource = normalizeSource(source);
    const messageText = message instanceof Error
      ? message.message
      : typeof message === "string"
        ? message
        : message === undefined || message === null
          ? ""
          : String(message);
    const entry = {
      timestamp: typeof timestamp === "string" && !Number.isNaN(Date.parse(timestamp))
        ? new Date(timestamp).toISOString()
        : new Date().toISOString(),
      source: normalizedSource,
      level: normalizeLevel(level),
      message: messageText,
    };
    const normalizedData = serializeData(data);
    if (normalizedData !== undefined) entry.data = normalizedData;
    appendEntry(entry);
  } catch {
    // Logging must never break the application.
  }
}

export function createLogStream(source) {
  const fallbackSource = normalizeSource(source);
  return {
    write(line) {
      try {
        let entry;
        try {
          entry = typeof line === "string" ? JSON.parse(line) : line;
          if (!entry || typeof entry !== "object" || Array.isArray(entry)) throw new Error("Not a log object");
        } catch {
          entry = { message: typeof line === "string" ? line.trim() : String(line) };
        }
        if (!entry.source) entry.source = fallbackSource;
        entry.source = normalizeSource(entry.source);
        if (!entry.timestamp && entry.time) entry.timestamp = new Date(entry.time).toISOString();
        if (!entry.timestamp) entry.timestamp = new Date().toISOString();
        if (typeof entry.level === "number") {
          entry.levelNumber = entry.level;
          entry.level = normalizeLevel(entry.level);
        } else {
          entry.level = normalizeLevel(entry.level);
        }
        if (entry.message === undefined && typeof entry.msg === "string") entry.message = entry.msg;
        appendEntry(entry);
      } catch {
        // Logging must never break the application.
      }
    },
  };
}

const firstArgumentMessage = (args) => {
  if (!args.length) return "";
  const [first] = args;
  if (typeof first === "string") return first;
  if (first instanceof Error) return first.message;
  try {
    return JSON.stringify(first);
  } catch {
    return String(first);
  }
};

const remainingArgumentsData = (args) => {
  const rest = typeof args[0] === "string" ? args.slice(1) : args;
  if (!rest.length) return undefined;
  return rest.length === 1 ? rest[0] : rest;
};

// Mirrors console output into the central file without removing the original stdout/stderr output.
export function makeSafeConsole(source = "app") {
  let installed = false;
  return function installConsoleLogging() {
    if (installed) return;
    installed = true;
    const originals = {
      log: console.log.bind(console),
      info: console.info.bind(console),
      warn: console.warn.bind(console),
      error: console.error.bind(console),
      debug: console.debug.bind(console),
    };
    const mirror = (level, original) => (...args) => {
      writeLog(source, level, firstArgumentMessage(args), remainingArgumentsData(args));
      return original(...args);
    };
    console.log = mirror("info", originals.log);
    console.info = mirror("info", originals.info);
    console.warn = mirror("warn", originals.warn);
    console.error = mirror("error", originals.error);
    console.debug = mirror("debug", originals.debug);
  };
}
