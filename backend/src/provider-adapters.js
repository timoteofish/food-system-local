// Outbound adapters for configured delivery/payment providers.
//
// These are generic Open Delivery (Abrasel)-compatible adapters: an
// installation supplies its own HTTPS endpoint and bearer token. They are not
// official iFood/99Food/Keeta connectors; no provider-specific protocol is
// impersonated. Configure one endpoint per integration connection in settings
// (`api_url`) and store the token in the encrypted credentials endpoint.

import { requestPublicHttpsBody } from "./outbound-request.js";

const MAX_PROVIDER_PAYLOAD_BYTES = 256 * 1024;
const MAX_PROVIDER_RESPONSE_BYTES = 256 * 1024;

export const PROVIDER_ADAPTERS = Object.freeze({
  ifood: { label: "iFood-compatible", events: ["order.received"], supportsStatusSync: true },
  "99food": { label: "99Food-compatible", events: ["order.received"], supportsStatusSync: true },
  keeta: { label: "Keeta-compatible", events: ["order.received"], supportsStatusSync: true },
  delivery_logistics: { label: "Delivery logistics", events: ["order.received"], supportsStatusSync: true },
  payment: { label: "Payment provider", events: ["order.received"], supportsStatusSync: true },
});

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

const parseEndpoint = (settings) => {
  if (!isObject(settings) || typeof settings.api_url !== "string" || !settings.api_url.trim()) {
    throw new Error("Provider api_url is not configured for this integration");
  }
  let url;
  try { url = new URL(settings.api_url.trim()); }
  catch { throw new Error("Provider api_url must be a valid HTTPS URL"); }
  if (url.protocol !== "https:" || url.username || url.password || url.hash) {
    throw new Error("Provider api_url must be an HTTPS URL without credentials or a fragment");
  }
  return url;
};

const callProvider = async ({ settings, token, path, method, payload }) => {
  const endpoint = parseEndpoint(settings);
  endpoint.pathname = `${endpoint.pathname.replace(/\/$/, "")}${path}`;
  const body = JSON.stringify({ event: payload.event, id: payload.id, timestamp: new Date().toISOString(), payload: payload.data });
  if (Buffer.byteLength(body, "utf8") > MAX_PROVIDER_PAYLOAD_BYTES) throw new Error("Provider request exceeds the 256 KB payload limit");
  const headers = { Accept: "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  const raw = await requestPublicHttpsBody(endpoint, { method, body, headers });
  if (Buffer.byteLength(raw, "utf8") > MAX_PROVIDER_RESPONSE_BYTES) throw new Error("Provider response exceeded 256 KB");
  let response;
  try { response = JSON.parse(raw || "{}"); }
  catch { throw new Error("Provider returned an invalid JSON response"); }
  return { status: response.status || response.state || "accepted", response };
};

/** Sends an order to the configured provider (inbound integration flow). */
export const sendOrderToProvider = async ({ settings, token, order }) => {
  if (!isObject(order) || !order.id) throw new Error("A valid order is required");
  return callProvider({ settings, token, path: "/orders", method: "POST", payload: { event: "order.received", id: order.id, data: order } });
};

/** Synchronizes the status of an external order with the provider. */
export const syncOrderStatusToProvider = async ({ settings, token, externalOrderId, status }) => {
  if (typeof externalOrderId !== "string" || !externalOrderId.trim() || externalOrderId.length > 190) throw new Error("A valid external_order_id is required");
  if (typeof status !== "string" || !status.trim()) throw new Error("A valid status is required");
  const id = encodeURIComponent(externalOrderId.trim());
  return callProvider({ settings, token, path: `/orders/${id}/status`, method: "PATCH", payload: { event: "order.status_changed", id: externalOrderId.trim(), data: { status } } });
};
