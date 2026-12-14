import "../../../shared/i18n/legacy-control.js";
import { apiRequest } from "../../../shared/api/client.js";
import { getSession } from "../../../shared/data/storage.js";
import { escapeHtml } from "../../../shared/utils/utils.js";
import { translate } from "../../../shared/i18n/i18n.js";
import { initAppShell } from "../../../shared/ui/ui.js";

const businessId = getSession()?.businessId;
const documentList = document.getElementById("fiscalList");
const loadingIndicator = document.getElementById("fiscalLoading");
const errorModal = document.getElementById("fiscalErrorModal");
const loadErrorMessage = document.getElementById("fiscalLoadError");
const retryButton = document.getElementById("fiscalRetry");
const errorClose = document.getElementById("fiscalErrorClose");
const fiscalMessage = document.getElementById("fiscalMessage");
const createForm = document.getElementById("fiscalForm");
const createButton = createForm.querySelector("button[type='submit']");
const searchInput = document.getElementById("fiscalSearch");
let documents = [];
let appShellReady = false;

const setLoading = (isLoading) => {
  loadingIndicator.hidden = !isLoading;
  if (isLoading) loadingIndicator.querySelector("[data-fiscal-loading-label]").textContent = translate("Loading");
};

const hideLoadError = () => {
  errorModal.hidden = true;
  document.body.classList.remove("modal-open");
};

const showLoadError = (error) => {
  setLoading(false);
  documentList.setAttribute("aria-busy", "false");
  documentList.replaceChildren();
  loadErrorMessage.textContent = translate(userFacingError(error));
  retryButton.disabled = false;
  errorModal.hidden = false;
  document.body.classList.add("modal-open");
  errorClose.focus();
};

errorModal.addEventListener("click", (event) => {
  if (event.target.closest("[data-close-fiscal-error]")) hideLoadError();
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !errorModal.hidden) hideLoadError();
});

const statusLabels = {
  draft: "fiscalDraft",
  authorized: "fiscalAuthorized",
  rejected: "fiscalRejected",
  pending: "fiscalPending",
  legacy: "fiscalLegacyStatus",
};
let issuanceAvailable = false;
const documentTypeLabels = {
  nfce: "NFC-e",
  nfe: "NF-e",
  receipt: "Recibo",
};

const userFacingError = (error) => {
  const raw = error?.apiMessage || error?.message || "fiscalOperationError";
  if (raw.includes("Fiscal issuance is disabled")) return "fiscalIssuanceDisabledError";
  if (raw.includes("Missing legally required fiscal data")) return raw;
  return "loadRetryError";
};

const setMessage = (element, text = "", type = "success") => {
  element.textContent = text ? translate(text) : "";
  element.hidden = !text;
  element.classList.toggle("is-error", type === "error" && Boolean(text));
  element.classList.toggle("is-success", type === "success" && Boolean(text));
};

const renderDocuments = (visibleDocuments) => {
  documentList.setAttribute("aria-busy", "false");
  if (!visibleDocuments.length) {
    const emptyKey = documents.length && searchInput.value.trim() ? "fiscalNoSearchResults" : "fiscalNoDocuments";
    documentList.innerHTML = `<p class="operation-empty">${translate(emptyKey)}</p>`;
    return;
  }

  documentList.innerHTML = visibleDocuments.map((document) => {
    const statusKey = Object.hasOwn(statusLabels, document.status) ? document.status : "legacy";
    const status = translate(statusLabels[statusKey]);
    const documentType = translate(documentTypeLabels[document.document_type] || "fiscalUnknownDocument");
    const identifier = document.number || String(document.id || "").slice(0, 8).toUpperCase();
    const errorMessage = document.error_message
      ? `<p class="fiscal-document__error">${escapeHtml(document.error_message)}</p>`
      : "";
    const issueState = document.status === "draft"
      ? `<small>${translate(issuanceAvailable ? "fiscalDraftSavedNotice" : "fiscalIssuanceDisabled")}</small>`
      : `<small>${escapeHtml(document.access_key || translate("fiscalLegacyNotice"))}</small>`;
    const issueButton = document.status === "draft" && issuanceAvailable
      ? `<button class="btn btn--secondary" type="button" data-fiscal-issue="${escapeHtml(document.id)}">${translate("fiscalIssue")}</button>`
      : "";

    return `
      <article class="operation-card fiscal-item">
        <div class="fiscal-document__main">
          <strong>${escapeHtml(documentType)}</strong>
          <span>${escapeHtml(identifier || translate("fiscalNoNumber"))}</span>
          ${document.order_id ? `<small>${translate("fiscalOrderLabel")}${escapeHtml(document.order_id)}</small>` : ""}
        </div>
        <span class="operation-card__status fiscal-document__status fiscal-document__status--${statusKey}">${status}</span>
        ${errorMessage}
        ${issueState}
        ${issueButton}
      </article>
    `;
  }).join("");
};

const applyFilter = () => {
  const query = searchInput.value.trim().toLocaleLowerCase("pt-BR");
  const visible = query
    ? documents.filter((document) => [document.number, document.order_id, documentTypeLabels[document.document_type], translate(documentTypeLabels[document.document_type] || "fiscalUnknownDocument")]
      .some((value) => String(value || "").toLocaleLowerCase("pt-BR").includes(query)))
    : documents;
  renderDocuments(visible);
};

searchInput.addEventListener("input", applyFilter);

const load = async () => {
  setLoading(true);
  documentList.setAttribute("aria-busy", "true");
  documentList.replaceChildren();
  try {
    const data = await apiRequest(`/businesses/${businessId}/fiscal/documents`);
    documents = Array.isArray(data.documents) ? data.documents : [];
    issuanceAvailable = Boolean(data.configuration?.issuanceAvailable);
    applyFilter();
    setLoading(false);
    return true;
  } catch (error) {
    showLoadError(error);
    return false;
  }
};

retryButton.addEventListener("click", () => void start());

const start = async () => {
  hideLoadError();
  setLoading(true);
  retryButton.disabled = true;
  try {
    if (!appShellReady) {
      await initAppShell({ activeNav: "fiscal" });
      appShellReady = true;
    }
    searchInput.placeholder = translate("fiscalSearchPlaceholder");
    await load();
  } catch (error) {
    showLoadError(error);
  } finally {
    retryButton.disabled = false;
  }
};

createForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const data = new FormData(createForm);
  const orderId = String(data.get("order_id") || "").trim();
  createButton.disabled = true;
  setMessage(fiscalMessage);

  try {
    await apiRequest(`/businesses/${businessId}/fiscal/documents`, {
      method: "POST",
      body: {
        document_type: data.get("document_type"),
        order_id: orderId || undefined,
        payload: {},
      },
    });
    createForm.reset();
    setMessage(fiscalMessage, "fiscalDraftCreated");
    await load();
  } catch (error) {
    setMessage(fiscalMessage, userFacingError(error), "error");
  } finally {
    createButton.disabled = false;
  }
});

documentList.addEventListener("click", async (event) => {
  const button = event.target instanceof Element ? event.target.closest("[data-fiscal-issue]") : null;
  if (!button || button.disabled) return;
  button.disabled = true;
  setMessage(fiscalMessage, "fiscalIssuing");
  try {
    await apiRequest(`/businesses/${businessId}/fiscal/documents/${button.dataset.fiscalIssue}/issue`, { method: "POST" });
    setMessage(fiscalMessage, "fiscalIssued");
    await load();
  } catch (error) {
    setMessage(fiscalMessage, userFacingError(error), "error");
  } finally {
    button.disabled = false;
  }
});

void start();
