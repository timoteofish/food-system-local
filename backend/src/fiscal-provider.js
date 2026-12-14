// Fiscal issuance adapter. The provider is an HTTPS endpoint configured by the
// installation; this module builds a legally complete payload and sends it
// through the SSRF-safe outbound helper shared with integrations.

import { requestPublicHttpsBody } from "./outbound-request.js";

const MAX_FISCAL_RESPONSE_BYTES = 256 * 1024;
const REQUIRED_ISSUER_FIELDS = ["name", "tax_id"];
const REQUIRED_ADDRESS_FIELDS = ["street", "number", "city", "state", "zip_code"];
const REQUIRED_ITEM_FIELDS = ["name", "quantity", "unit_price"];

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const text = (value) => (typeof value === "string" ? value.trim() : "");

/**
 * Builds the payload sent to the fiscal provider from a stored draft plus the
 * business profile. Throws when legally required data is missing, so the API
 * can explain exactly what must be filled before issuance.
 */
export const buildFiscalIssuancePayload = ({ document, business }) => {
  if (!isObject(document) || !isObject(business)) throw new Error("Fiscal document and business are required");
  const issuer = isObject(business.issuer) ? business.issuer : {};
  const address = isObject(issuer.address) ? issuer.address : {};
  const items = Array.isArray(document.payload?.items) ? document.payload.items : [];
  const missing = [];
  for (const field of REQUIRED_ISSUER_FIELDS) if (!text(issuer[field])) missing.push(`issuer.${field}`);
  for (const field of REQUIRED_ADDRESS_FIELDS) if (!text(address[field])) missing.push(`issuer.address.${field}`);
  if (!items.length) missing.push("items");
  for (const [index, item] of items.entries()) {
    if (!isObject(item)) { missing.push(`items[${index}]`); continue; }
    for (const field of REQUIRED_ITEM_FIELDS) {
      const value = item[field];
      if (field === "quantity" || field === "unit_price") {
        if (!Number.isFinite(Number(value)) || Number(value) <= 0) missing.push(`items[${index}].${field}`);
      } else if (!text(value)) missing.push(`items[${index}].${field}`);
    }
  }
  if (missing.length) throw new Error(`Missing legally required fiscal data: ${missing.join(", ")}`);
  const total = items.reduce((sum, item) => sum + Number(item.quantity) * Number(item.unit_price), 0);
  if (!Number.isFinite(total) || total <= 0) throw new Error("Fiscal document total must be greater than zero");

  return {
    document_id: document.id,
    document_type: document.document_type,
    order_id: document.order_id || null,
    issued_at: new Date().toISOString(),
    issuer: {
      name: text(issuer.name),
      tax_id: text(issuer.tax_id),
      state_registration: text(issuer.state_registration),
      address: Object.fromEntries(REQUIRED_ADDRESS_FIELDS.map((field) => [field, text(address[field])])),
    },
    customer: isObject(document.payload.customer) ? document.payload.customer : {},
    items: items.map((item) => ({
      name: text(item.name),
      quantity: Number(item.quantity),
      unit_price: Number(item.unit_price),
      total: Number((Number(item.quantity) * Number(item.unit_price)).toFixed(2)),
    })),
    total: Number(total.toFixed(2)),
    notes: text(document.payload.notes),
  };
};

/** Sends the payload to the configured provider and parses its response. */
export const issueFiscalDocument = async ({ url, document, business, token = "" }) => {
  if (!url) throw new Error("FISCAL_PROVIDER_URL is not configured");
  const payload = buildFiscalIssuancePayload({ document, business });
  const headers = { Accept: "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  const raw = await requestPublicHttpsBody(url, { method: "POST", body: JSON.stringify(payload), headers });
  if (Buffer.byteLength(raw, "utf8") > MAX_FISCAL_RESPONSE_BYTES) throw new Error("Fiscal provider response exceeded 256 KB");
  let response;
  try { response = JSON.parse(raw || "{}"); }
  catch { throw new Error("Fiscal provider returned an invalid JSON response"); }
  if (!isObject(response)) throw new Error("Fiscal provider returned an invalid response");
  const status = text(response.status || response.authorization_status).toLowerCase() || "pending";
  if (!["authorized", "rejected", "pending"].includes(status)) throw new Error("Fiscal provider returned an unknown status");
  return {
    status,
    number: text(response.number || response.document_number),
    access_key: text(response.access_key || response.key),
    response_payload: response,
    error_message: status === "rejected" ? text(response.error || response.message) || "Fiscal provider rejected the document" : null,
  };
};
