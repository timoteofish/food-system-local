import "../../../shared/i18n/legacy-control.js";
import { apiDownloadRequest, apiRequest } from "../../../shared/api/client.js";
import { getSession } from "../../../shared/data/storage.js";
import { getLocale, translate } from "../../../shared/i18n/i18n.js";
import { initAppShell } from "../../../shared/ui/ui.js";

const businessId = getSession()?.businessId;
const createButton = document.getElementById("createBackup");
const createModal = document.getElementById("backupCreateModal");
const confirmCreateButton = document.getElementById("confirmCreateBackup");
const deleteModal = document.getElementById("backupDeleteModal");
const deleteModalName = document.getElementById("backupDeleteName");
const confirmDeleteButton = document.getElementById("confirmDeleteBackup");
const restoreModal = document.getElementById("backupRestoreModal");
const restoreModalName = document.getElementById("backupRestoreName");
const restoreModalMeta = document.getElementById("backupRestoreMeta");
const confirmRestoreButton = document.getElementById("confirmRestoreBackup");
const resultModal = document.getElementById("backupResultModal");
const resultIcon = document.getElementById("backupResultIcon");
const resultTitle = document.getElementById("backupResultTitle");
const resultMessage = document.getElementById("backupResultMessage");
const backupStatus = document.getElementById("backupStatus");
const backupList = document.getElementById("backupList");
const backupSearch = document.getElementById("backupSearch");
const backupName = document.getElementById("backupName");
const backupUnits = ["B", "KB", "MB", "GB", "TB"];
let allBackups = [];
let backupOperationInProgress = false;
let backupListLoadSequence = 0;
let backupPageReady = false;
let pendingDeleteName = "";
let pendingRestoreName = "";
let restoreTriggerButton = null;

const escapeHtml = (value) => String(value ?? "").replace(/[&<>\'"]/g, (character) => ({
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  "'": "&#39;",
  '"': "&quot;",
}[character]));

const formatBytes = (value) => {
  const bytes = Number(value);
  if (!Number.isFinite(bytes) || bytes < 0) return "";

  let size = bytes;
  let unitIndex = 0;
  while (size >= 1024 && unitIndex < backupUnits.length - 1) {
    size /= 1024;
    unitIndex += 1;
  }

  const formattedSize = new Intl.NumberFormat(getLocale(), {
    maximumFractionDigits: unitIndex === 0 ? 0 : 1,
  }).format(size);
  return `${formattedSize} ${backupUnits[unitIndex]}`;
};

const setStatus = (message = "", type = "success") => {
  backupStatus.textContent = message ? translate(message) : "";
  backupStatus.hidden = !message;
  backupStatus.dataset.state = message ? type : "";
};

const setStatusText = (message = "", type = "success") => {
  backupStatus.textContent = message;
  backupStatus.hidden = !message;
  backupStatus.dataset.state = message ? type : "";
};

const setBackupActionsDisabled = (disabled) => {
  const locked = disabled || !backupPageReady;
  createButton.disabled = locked;
  confirmCreateButton.disabled = locked;
  confirmRestoreButton.disabled = locked;
  backupList.querySelectorAll("[data-restore], [data-download], [data-delete]").forEach((button) => { button.disabled = locked; });
};

setBackupActionsDisabled(true);

const getBackupLoadError = (error) => error?.apiMessage === "Backup encryption key is not configured"
  ? translate("backupEncryptionKeyRequired")
  : error?.message || translate("loadRetryError");

const getBackupRestoreError = (error) => {
  const messages = {
    "Restore failed; the original database was recovered from its safety backup": "backupRestoreRecovered",
    "Restore failed due to insufficient storage; the original database was recovered": "backupRestoreStorageRecovered",
    "Insufficient storage for restore": "backupRestoreStorageFull",
    "Current database failed integrity validation; a restorable safety backup could not be created": "backupRestoreCurrentInvalid",
    "Restore and automatic recovery failed. The API remains in maintenance; contact support before restarting.": "backupRestoreMaintenance",
    "The backup was restored, but its audit record could not be saved. Check the restore state before retrying.": "backupRestoreAuditUncertain",
    "Backup requires a different application version": "backupRestoreVersionMismatch",
    "Stop the print worker or review an existing restore lock before restoring": "backupRestoreWorkerConflict",
    "Stop the print or backup worker or review an existing restore lock before restoring": "backupRestoreWorkerConflict",
    "Stop print, backup or maintenance workers, or review an existing restore lock before restoring": "backupRestoreWorkerConflict",
    "Stop other API, print, backup or maintenance processes, or review an existing restore lock before restoring": "backupRestoreWorkerConflict",
  };
  const key = messages[error?.apiMessage];
  return key ? translate(key) : error?.message || translate("Could not restore the backup Try again");
};

const suggestedBackupName = () => {
  const stamp = new Intl.DateTimeFormat(getLocale(), {
    dateStyle: "short",
    timeStyle: "short",
  }).format(new Date());
  return `Backup ${stamp}`;
};

const displayNameOf = (backup) => backup.kind === "safety" ? translate("backupSafetyLabel") : backup.display_name || backup.name || "";

const formatCreatedAt = (value) => {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat(getLocale(), { dateStyle: "short", timeStyle: "short" }).format(date);
};

const renderBackups = (backups) => {
  allBackups = Array.isArray(backups) ? backups : [];
  const term = backupSearch.value.trim().toLocaleLowerCase("pt-BR");
  const visible = allBackups.filter((backup) =>
    displayNameOf(backup).toLocaleLowerCase("pt-BR").includes(term)
  );

  if (!visible.length) {
    const emptyMessage = term ? "Nenhum backup encontrado" : translate("No backups available");
    backupList.innerHTML = `<p class="operation-empty">${escapeHtml(emptyMessage)}</p>`;
    return;
  }

  backupList.innerHTML = visible.map((backup) => {
    const name = String(backup.name ?? "");
    const displayName = displayNameOf(backup);
    const size = formatBytes(backup.size);

    const createdAt = formatCreatedAt(backup.created_at);
    const meta = [size, createdAt].filter(Boolean).map((entry) => `<span>${escapeHtml(entry)}</span>`).join("");
    return `
      <article class="backup-entry">
        <div class="backup-entry__details">
          <strong>${escapeHtml(displayName)}</strong>
          ${backup.kind === "safety" ? `<span class="backup-entry__badge">${escapeHtml(translate("backupSafetyLabel"))}</span>` : ""}
          ${displayName !== name ? `<span class="backup-entry__filename">${escapeHtml(name)}</span>` : ""}
          ${meta ? `<span class="backup-entry__meta">${meta}</span>` : ""}
        </div>
        <div class="backup-entry__actions">
          <button class="btn btn--secondary" data-download="${escapeHtml(name)}" type="button" ${backupOperationInProgress ? "disabled" : ""}>
            ${translate("backupDownload")}
          </button>
          <button class="btn btn--secondary" data-restore="${escapeHtml(name)}" type="button" ${backupOperationInProgress ? "disabled" : ""}>
            ${translate("Restore")}
          </button>
          <button class="btn btn--primary btn--icon backup-entry__delete" data-delete="${escapeHtml(name)}" type="button" aria-label="${escapeHtml(translate("backupDelete"))}" title="${escapeHtml(translate("backupDelete"))}" ${backupOperationInProgress ? "disabled" : ""}>
            <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5m4-5v5" /></svg>
          </button>
        </div>
      </article>
    `;
  }).join("");
};

backupSearch.addEventListener("input", () => renderBackups(allBackups));

const loadBackups = async ({ preserveStatus = false } = {}) => {
  const requestSequence = ++backupListLoadSequence;
  backupList.innerHTML = `<p class="operation-empty">${translate("Loading backups")}</p>`;
  if (!preserveStatus) setStatus();
  try {
    const data = await apiRequest(`/businesses/${businessId}/backups`);
    if (requestSequence !== backupListLoadSequence) return;
    renderBackups(Array.isArray(data.backups) ? data.backups : []);
    setBackupActionsDisabled(backupOperationInProgress);
  } catch (error) {
    if (requestSequence !== backupListLoadSequence) return;
    backupList.innerHTML = `<div class="operation-empty" role="alert"><p>${escapeHtml(getBackupLoadError(error))}</p><button class="btn btn--secondary" type="button" data-backup-retry>${translate("Try again")}</button></div>`;
    setBackupActionsDisabled(backupOperationInProgress);
  }
};

backupList.addEventListener("click", (event) => {
  if (event.target.closest("[data-backup-retry]")) void loadBackups();
});

const closeCreateModal = () => {
  createModal.hidden = true;
  document.body.classList.remove("modal-open");
  createButton.focus();
};

createButton.addEventListener("click", () => {
  if (backupOperationInProgress) return;
  backupName.value = suggestedBackupName();
  createModal.hidden = false;
  document.body.classList.add("modal-open");
  backupName.focus();
  backupName.select();
});

createModal.addEventListener("click", (event) => {
  if (event.target.closest("[data-close-backup-modal]")) closeCreateModal();
});

let deleteTriggerButton = null;

const openDeleteModal = (name, button) => {
  pendingDeleteName = name;
  deleteTriggerButton = button;
  deleteModalName.textContent = name;
  deleteModal.hidden = false;
  document.body.classList.add("modal-open");
  confirmDeleteButton.focus();
};

const closeDeleteModal = () => {
  deleteModal.hidden = true;
  pendingDeleteName = "";
  document.body.classList.remove("modal-open");
  deleteTriggerButton?.focus();
  deleteTriggerButton = null;
};

deleteModal.addEventListener("click", (event) => {
  if (event.target.closest("[data-close-delete-modal]")) closeDeleteModal();
});

const openRestoreModal = (name, button) => {
  const backup = allBackups.find((entry) => entry.name === name);
  pendingRestoreName = name;
  restoreTriggerButton = button;
  restoreModalName.textContent = displayNameOf(backup || { name });
  const meta = [formatBytes(backup?.size), formatCreatedAt(backup?.created_at)].filter(Boolean).join(" · ");
  restoreModalMeta.textContent = meta || name;
  restoreModal.hidden = false;
  document.body.classList.add("modal-open");
  confirmRestoreButton.focus();
};

const closeRestoreModal = () => {
  restoreModal.hidden = true;
  pendingRestoreName = "";
  document.body.classList.remove("modal-open");
  restoreTriggerButton?.focus();
  restoreTriggerButton = null;
};

restoreModal.addEventListener("click", (event) => {
  if (event.target.closest("[data-close-restore-modal]")) closeRestoreModal();
});

const openResultModal = (isSuccess, message, titleKey) => {
  resultIcon.classList.toggle("is-complete", isSuccess);
  resultIcon.classList.toggle("is-pending", !isSuccess);
  resultIcon.setAttribute("aria-label", isSuccess ? translate("backupResultSuccess") : translate("backupResultError"));
  resultIcon.querySelector("path").setAttribute("d", isSuccess ? "m5 13 4 4L19 7" : "m7 7 10 10M17 7 7 17");
  resultTitle.textContent = translate(titleKey || (isSuccess ? "backupResultSuccessTitle" : "backupResultErrorTitle"));
  resultMessage.textContent = message;
  resultModal.hidden = false;
  document.body.classList.add("modal-open");
  resultModal.querySelector("[data-close-result-modal]").focus();
};

const closeResultModal = () => {
  resultModal.hidden = true;
  document.body.classList.remove("modal-open");
};

resultModal.addEventListener("click", (event) => {
  if (event.target.closest("[data-close-result-modal]")) closeResultModal();
});

document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  if (!createModal.hidden) closeCreateModal();
  else if (!deleteModal.hidden) closeDeleteModal();
  else if (!restoreModal.hidden) closeRestoreModal();
  else if (!resultModal.hidden) closeResultModal();
});

confirmCreateButton.addEventListener("click", async () => {
  if (backupOperationInProgress || confirmCreateButton.disabled) return;
  backupOperationInProgress = true;
  closeCreateModal();
  setBackupActionsDisabled(true);
  setStatus("Creating backup");

  try {
    const result = await apiRequest(`/businesses/${businessId}/backups`, {
      method: "POST",
      body: { display_name: backupName.value.trim() },
    });
    const warning = result.cleanup_warning && result.audit_recorded === false ? "backupCreatedBothWarnings" : result.cleanup_warning ? "backupCreatedCleanupWarning" : result.audit_recorded === false ? "backupCreatedAuditWarning" : "backupCreatedLocalNotice";
    setStatus(warning, result.cleanup_warning || result.audit_recorded === false ? "error" : "success");
    await loadBackups({ preserveStatus: true });
  } catch (error) {
    setStatus(error?.apiMessage === "Backup encryption key is not configured" ? "backupEncryptionKeyRequired" : error?.apiMessage === "Insufficient storage for backup" ? "backupCreateStorageFull" : error?.apiMessage === "Backup failed integrity validation" ? "backupCreateInvalid" : "Could not create the backup Try again", "error");
  } finally {
    backupOperationInProgress = false;
    setBackupActionsDisabled(false);
  }
});

backupList.addEventListener("click", async (event) => {
  const button = event.target.closest("[data-download]");
  if (!button || button.disabled || backupOperationInProgress) return;

  const backupName = button.dataset.download;
  backupOperationInProgress = true;
  const originalText = button.textContent;
  button.disabled = true;
  button.textContent = translate("backupDownloading");
  createButton.disabled = true;
  setStatus("backupDownloading");

  try {
    const blob = await apiDownloadRequest(`/businesses/${businessId}/backups/${encodeURIComponent(backupName)}/download`);
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = backupName;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setStatus();
  } catch (error) {
    const message = error?.apiMessage === "Backup encryption key is not configured"
      ? translate("backupEncryptionKeyRequired")
      : error?.apiMessage || translate("backupDownloadError");
    setStatusText(message, "error");
  } finally {
    backupOperationInProgress = false;
    button.disabled = false;
    button.textContent = originalText;
    setBackupActionsDisabled(false);
  }
});

backupList.addEventListener("click", (event) => {
  const button = event.target.closest("[data-delete]");
  if (!button || button.disabled || backupOperationInProgress) return;
  openDeleteModal(button.dataset.delete, button);
});

confirmDeleteButton.addEventListener("click", async () => {
  if (backupOperationInProgress || !pendingDeleteName) return;

  const backupName = pendingDeleteName;
  const button = deleteTriggerButton;
  backupOperationInProgress = true;
  const originalLabel = button?.getAttribute("aria-label");
  closeDeleteModal();
  if (button) {
    button.disabled = true;
    button.setAttribute("aria-label", translate("backupDeleting"));
  }
  createButton.disabled = true;
  setStatus("backupDeleting");

  try {
    await apiRequest(`/businesses/${businessId}/backups/${encodeURIComponent(backupName)}`, { method: "DELETE" });
    await loadBackups({ preserveStatus: true });
    setStatus("backupDeleteSuccess");
    openResultModal(true, translate("backupResultSuccessMessage"));
  } catch (error) {
    const message = error?.apiMessage === "This backup is required to recover the database; contact support before deleting it"
      ? translate("backupDeleteRecoveryConflict")
      : error?.apiMessage || translate("backupDeleteError");
    setStatusText(message, "error");
    openResultModal(false, message);
  } finally {
    backupOperationInProgress = false;
    if (button) {
      button.disabled = false;
      button.setAttribute("aria-label", originalLabel);
    }
    setBackupActionsDisabled(false);
  }
});

backupList.addEventListener("click", (event) => {
  const button = event.target.closest("[data-restore]");
  if (!button || button.disabled || backupOperationInProgress) return;
  openRestoreModal(button.dataset.restore, button);
});

confirmRestoreButton.addEventListener("click", async () => {
  if (backupOperationInProgress || !pendingRestoreName) return;
  const backupName = pendingRestoreName;
  backupOperationInProgress = true;
  closeRestoreModal();
  setBackupActionsDisabled(true);
  setStatus("backupRestoring");
  try {
    const result = await apiRequest(`/businesses/${businessId}/backups/restore`, {
      method: "POST",
      body: { name: backupName },
    });
    const hasWarnings = Boolean(result.cleanup_warning || result.audit_recorded === false);
    const messageKey = result.cleanup_warning && result.audit_recorded === false ? "backupRestoreBothWarnings"
      : result.cleanup_warning ? "backupRestoreCleanupWarning"
      : result.audit_recorded === false ? "backupRestoreAuditUncertain"
      : "backupRestoreSuccessWithSafety";
    setStatus(messageKey, hasWarnings ? "error" : "success");
    await loadBackups({ preserveStatus: true });
    openResultModal(!hasWarnings, translate(messageKey), !hasWarnings ? "backupRestoreSuccessTitle" : "backupRestoreErrorTitle");
  } catch (error) {
    const message = getBackupRestoreError(error);
    setStatusText(message, "error");
    openResultModal(false, message, "backupRestoreErrorTitle");
  } finally {
    backupOperationInProgress = false;
    setBackupActionsDisabled(false);
  }
});

const start = async () => {
  try {
    await initAppShell({ activeNav: "backups" });
    backupPageReady = true;
    await loadBackups();
  } catch (error) {
    setStatus("Could not open backups", "error");
  }
};

void start();
