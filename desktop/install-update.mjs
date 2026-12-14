// Downloads a verified update package and starts the platform installer.
// Invoked by the Tauri install_update command with metadata from the local API.

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const [rawUrl, rawSha256, rawSignature, rawPublicKey, rawVersion, rawDataDir] = process.argv.slice(2);
if (!rawUrl || !rawSha256 || !rawSignature || !rawPublicKey || !rawVersion) {
  throw new Error("Usage: node desktop/install-update.mjs url sha256 signature public-key version [data-dir]");
}
const desktopRoot = resolve(fileURLToPath(new URL(".", import.meta.url)));
const projectRoot = resolve(desktopRoot, "..");
const dataDir = rawDataDir || join(projectRoot, "state");
const safeVersion = String(rawVersion).replace(/[^0-9A-Za-z._-]/g, "_").slice(0, 80);
const extension = /\.msi(?:$|\?)/i.test(rawUrl) ? "msi" : /\.exe(?:$|\?)/i.test(rawUrl) ? "exe" : "bin";
const output = join(dataDir, `update-${safeVersion}.${extension}`);

const downloader = join(desktopRoot, "download-update.mjs");
const nodeRuntime = process.execPath;
const child = spawn(nodeRuntime, [downloader, rawUrl, rawSha256, rawSignature, rawPublicKey, output], {
  cwd: projectRoot,
  stdio: ["ignore", "inherit", "inherit"],
  windowsHide: true,
});
const exitCode = await new Promise((resolveExit, rejectExit) => {
  child.once("error", rejectExit);
  child.once("exit", (code) => resolveExit(code ?? 1));
});
if (exitCode !== 0 || !existsSync(output)) throw new Error("Update download or verification failed; the installer was not started");

if (process.platform === "win32" && extension === "msi") {
  const installer = spawn("msiexec", ["/i", output, "/qb", "/norestart"], { detached: true, stdio: "ignore", windowsHide: true });
  installer.unref();
} else {
  const installer = spawn(output, [], { detached: true, stdio: "ignore", windowsHide: true });
  installer.unref();
}
console.log(`FOOD_SYSTEM_UPDATE_INSTALLED:${output}`);
