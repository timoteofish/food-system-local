import { API_BASE_URL } from "../api/config.js";

let installed = false;

const serialize = (value) => {
  if (value === undefined) return undefined;
  if (value instanceof Error) {
    return { name: value.name, message: value.message, stack: value.stack };
  }
  try {
    return JSON.parse(JSON.stringify(value));
  } catch {
    return String(value);
  }
};

const messageFromArguments = (args) => {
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

const dataFromArguments = (args) => {
  const rest = typeof args[0] === "string" ? args.slice(1) : args;
  if (!rest.length) return undefined;
  return rest.length === 1 ? rest[0] : rest;
};

export const logFrontend = (level, message, data) => {
  if (!API_BASE_URL) return;
  try {
    const payload = {
      source: "frontend",
      level: level || "info",
      message: String(message ?? ""),
      data: serialize(data),
      timestamp: new Date().toISOString(),
      url: typeof location === "undefined" ? "" : location.href,
      userAgent: typeof navigator === "undefined" ? "" : navigator.userAgent,
    };
    // Fire-and-forget: logging must never delay or block the UI.
    fetch(`${API_BASE_URL}/logs/ingest`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Food-System-Client": "web" },
      body: JSON.stringify(payload),
      keepalive: true,
    }).catch(() => {});
  } catch {
    // Logging must never break the page.
  }
};

export const installFrontendLogging = () => {
  if (installed || typeof window === "undefined") return;
  installed = true;

  window.addEventListener("error", (event) => {
    logFrontend("error", event.message || "Uncaught frontend error", {
      filename: event.filename,
      lineno: event.lineno,
      colno: event.colno,
      stack: event.error instanceof Error ? event.error.stack : undefined,
    });
  });

  window.addEventListener("unhandledrejection", (event) => {
    logFrontend("error", "Unhandled promise rejection", {
      reason: serialize(event.reason),
      stack: event.reason instanceof Error ? event.reason.stack : undefined,
    });
  });

  const originalWarn = console.warn.bind(console);
  const originalError = console.error.bind(console);
  console.warn = (...args) => {
    logFrontend("warn", messageFromArguments(args), dataFromArguments(args));
    return originalWarn(...args);
  };
  console.error = (...args) => {
    logFrontend("error", messageFromArguments(args), dataFromArguments(args));
    return originalError(...args);
  };
};
