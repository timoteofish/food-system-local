import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { pool } from "../db.js";
import { requireBusinessAccess, requireRole } from "./auth.js";
import { audit } from "../audit.js";
import { decryptSecret, encryptSecret, hasSecretKey } from "../security.js";
import { requestPublicHttps } from "../outbound-request.js";
import { canTransitionOrderStatus } from "../order-status.js";
import { normalizeOpenDeliveryOrder, normalizeOpenDeliveryStatus, OPEN_DELIVERY_STATUS } from "../integration-adapters.js";
import { isFoodAppProvider, createKitchenOrderForExternal, cancelKitchenOrderForExternal } from "../integration-kitchen.js";
import { sendOrderToProvider, syncOrderStatusToProvider, PROVIDER_ADAPTERS } from "../provider-adapters.js";

const providers = new Set(["ifood", "99food", "keeta", "delivery_logistics", "payment", "ai_model"]);
const connectionStatuses = new Set(["disconnected", "pending", "error", "disabled"]);
const externalStatuses = new Set(["received", "accepted", "preparing", "ready", "out_for_delivery", "completed", "cancelled", "failed"]);
const MAX_INTEGRATION_SETTINGS_BYTES = 32 * 1024;
const MAX_INTEGRATION_EVENT_BYTES = 256 * 1024;
const MAX_INTEGRATION_EVENT_BODY_BYTES = MAX_INTEGRATION_EVENT_BYTES + 4 * 1024;
const localOrderStatus = { received: "pending", accepted: "confirmed", preparing: "preparing", ready: "ready", out_for_delivery: "out_for_delivery", completed: "completed", cancelled: "cancelled", failed: "cancelled" };

const isJsonObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

const validWebhookSignature = async (request, businessId, integrationId) => {
  const signature = String(request.headers["x-integration-signature"] || "");
  if (!/^sha256=[a-f0-9]{64}$/i.test(signature)) return false;
  const [secrets] = await pool.query("SELECT encrypted_value FROM secure_secrets WHERE business_id = ? AND secret_name = ? LIMIT 1", [businessId, `integration:${integrationId}`]);
  if (!secrets.length) return false;
  let credentials;
  try { credentials = JSON.parse(decryptSecret(secrets[0].encrypted_value)); } catch { return false; }
  const secret = String(credentials.webhook_secret || "");
  if (!secret) return false;
  const payload = JSON.stringify(request.body || {});
  const expected = Buffer.from(`sha256=${createHmac("sha256", secret).update(payload).digest("hex")}`);
  const received = Buffer.from(signature);
  return expected.length === received.length && timingSafeEqual(expected, received);
};

export default async function integrationRoutes(app) {
  app.get("/api/v1/businesses/:businessId/integrations", async (request, reply) => {
    const user = await requireRole(request, reply);
    if (!user) return;
    const [connections] = await pool.query(
      "SELECT id, business_id, provider, display_name, status, settings, last_error, last_checked_at, created_at, updated_at FROM integration_connections WHERE business_id = ? ORDER BY display_name",
      [request.params.businessId],
    );
    return { connections };
  });

  app.post("/api/v1/businesses/:businessId/integrations", async (request, reply) => {
    const user = await requireRole(request, reply);
    if (!user) return;
    const body = request.body;
    if (!isJsonObject(body)) return reply.badRequest("Integration data must be an object");
    const provider = typeof body.provider === "string" ? body.provider : "";
    if (!providers.has(provider)) return reply.badRequest("Invalid integration provider");
    if (body.credentials !== undefined) return reply.badRequest("Credentials must be submitted through the encrypted credentials endpoint");
    if (body.display_name !== undefined && (typeof body.display_name !== "string" || !body.display_name.trim() || body.display_name.trim().length > 120)) return reply.badRequest("Integration name must contain 1 to 120 characters");
    const settings = body.settings === undefined ? {} : body.settings;
    if (!isJsonObject(settings) || Buffer.byteLength(JSON.stringify(settings), "utf8") > MAX_INTEGRATION_SETTINGS_BYTES) return reply.badRequest("Integration settings must be an object no larger than 32 KB");
    const id = randomUUID();
    await pool.query(
      "INSERT INTO integration_connections (id, business_id, provider, display_name, status, settings) VALUES (?, ?, ?, ?, 'disconnected', ?)",
      [id, request.params.businessId, provider, body.display_name === undefined ? provider : body.display_name.trim(), JSON.stringify(settings)],
    );
    await audit(request, user, "integration.created", "integration", id, { provider });
    return reply.code(201).send({ connection: { id, business_id: request.params.businessId, provider, status: "disconnected" } });
  });

  app.patch("/api/v1/businesses/:businessId/integrations/:id", async (request, reply) => {
    const user = await requireRole(request, reply);
    if (!user) return;
    const body = request.body;
    if (!isJsonObject(body)) return reply.badRequest("Integration update must be an object");
    const status = body.status === undefined ? "" : typeof body.status === "string" ? body.status : null;
    if (status === null || (body.status !== undefined && !connectionStatuses.has(status))) return reply.badRequest("Invalid integration status; reachability can only be set by the URL test");
    if (body.display_name !== undefined && (typeof body.display_name !== "string" || !body.display_name.trim() || body.display_name.trim().length > 120)) return reply.badRequest("Integration name must contain 1 to 120 characters");
    if (body.settings !== undefined && (!isJsonObject(body.settings) || Buffer.byteLength(JSON.stringify(body.settings), "utf8") > MAX_INTEGRATION_SETTINGS_BYTES)) return reply.badRequest("Integration settings must be an object no larger than 32 KB");
    const [result] = await pool.query(
      "UPDATE integration_connections SET display_name = COALESCE(?, display_name), status = COALESCE(?, status), settings = COALESCE(?, settings), last_error = CASE WHEN ? IN ('disconnected','disabled') THEN NULL ELSE last_error END WHERE id = ? AND business_id = ?",
      [body.display_name === undefined ? null : body.display_name.trim(), status || null, body.settings === undefined ? null : JSON.stringify(body.settings), status || null, request.params.id, request.params.businessId],
    );
    if (!result.affectedRows) return reply.notFound("Integration not found");
    await audit(request, user, "integration.updated", "integration", request.params.id, { status });
    return { updated: true };
  });

  app.post("/api/v1/businesses/:businessId/integrations/:id/credentials", async (request, reply) => {
    const user = await requireRole(request, reply);
    if (!user) return;
    if (!hasSecretKey()) return reply.code(503).send({ error: "FOOD_SYSTEM_SECRET_KEY is not configured" });
    const credentials = request.body?.credentials;
    if (!credentials || typeof credentials !== "object" || Array.isArray(credentials)) return reply.badRequest("Credentials are required");
    const allowedCredentialKeys = ["webhook_secret", "access_token"];
    if (Object.keys(credentials).some((key) => !allowedCredentialKeys.includes(key))) {
      return reply.badRequest("Only the webhook signing secret and a provider access token can be stored");
    }
    const serializedCredentials = JSON.stringify(credentials);
    if (Buffer.byteLength(serializedCredentials, "utf8") > 32 * 1024) return reply.badRequest("Credentials exceed the 32 KB storage limit");
    if (credentials.webhook_secret !== undefined && (typeof credentials.webhook_secret !== "string" || credentials.webhook_secret.length < 16 || credentials.webhook_secret.length > 512)) {
      return reply.badRequest("Webhook secrets must contain 16 to 512 characters");
    }
    if (credentials.access_token !== undefined && (typeof credentials.access_token !== "string" || !credentials.access_token.trim() || credentials.access_token.length > 2048)) {
      return reply.badRequest("Provider access tokens must contain 1 to 2048 characters");
    }
    const [connections] = await pool.query("SELECT id FROM integration_connections WHERE id = ? AND business_id = ? LIMIT 1", [request.params.id, request.params.businessId]);
    if (!connections.length) return reply.notFound("Integration not found");
    if (credentials.webhook_secret !== undefined) {
      await pool.query(
        "INSERT INTO secure_secrets (id, business_id, secret_name, encrypted_value) VALUES (?, ?, ?, ?) ON CONFLICT(business_id, secret_name) DO UPDATE SET encrypted_value = excluded.encrypted_value, updated_at = CURRENT_TIMESTAMP",
        [randomUUID(), request.params.businessId, `integration:${request.params.id}`, encryptSecret(JSON.stringify({ webhook_secret: credentials.webhook_secret }))],
      );
    }
    if (credentials.access_token !== undefined) {
      await pool.query(
        "INSERT INTO secure_secrets (id, business_id, secret_name, encrypted_value) VALUES (?, ?, ?, ?) ON CONFLICT(business_id, secret_name) DO UPDATE SET encrypted_value = excluded.encrypted_value, updated_at = CURRENT_TIMESTAMP",
        [randomUUID(), request.params.businessId, `integration:${request.params.id}:api`, encryptSecret(JSON.stringify({ access_token: credentials.access_token }))],
      );
    }
    await pool.query("UPDATE integration_connections SET status = 'pending', last_error = NULL WHERE id = ? AND business_id = ?", [request.params.id, request.params.businessId]);
    await audit(request, user, "integration.credentials_updated", "integration", request.params.id, { fields: Object.keys(credentials) });
    return { stored: true };
  });

  app.post("/api/v1/businesses/:businessId/integrations/:id/test", async (request, reply) => {
    const user = await requireRole(request, reply);
    if (!user) return;
    const [connections] = await pool.query("SELECT id, provider, settings FROM integration_connections WHERE id = ? AND business_id = ? LIMIT 1", [request.params.id, request.params.businessId]);
    if (!connections.length) return reply.notFound("Integration not found");
    let settings;
    try { settings = typeof connections[0].settings === "string" ? JSON.parse(connections[0].settings) : connections[0].settings || {}; } catch { return reply.code(500).send({ error: "Integration settings are invalid" }); }
    let testUrl;
    try {
      if (typeof settings.test_url !== "string" || !settings.test_url.trim()) throw new Error("Invalid test URL");
      testUrl = new URL(settings.test_url);
    } catch { return reply.badRequest("Integration test_url must be a valid public HTTPS URL"); }
    if (testUrl.protocol !== "https:" || testUrl.username || testUrl.password || (testUrl.port && testUrl.port !== "443")) {
      return reply.badRequest("Integration test_url must be a public HTTPS URL on port 443");
    }
    try {
      const status = await requestPublicHttps(testUrl);
      const reachable = status >= 200 && status < 300;
      await pool.query("UPDATE integration_connections SET status = ?, last_error = ?, last_checked_at = CURRENT_TIMESTAMP WHERE id = ? AND business_id = ?", [reachable ? "reachable" : "error", reachable ? null : `HTTP ${status}`, request.params.id, request.params.businessId]);
      await audit(request, user, "integration.tested", "integration", request.params.id, { provider: connections[0].provider, http_status: status, url_reachable: reachable });
      return { reachable, status, provider: connections[0].provider };
    } catch {
      await pool.query("UPDATE integration_connections SET status = 'error', last_error = 'Connection failed' WHERE id = ? AND business_id = ?", [request.params.id, request.params.businessId]);
      await audit(request, user, "integration.test_failed", "integration", request.params.id, { provider: connections[0].provider });
      return reply.code(502).send({ error: "Integration connection failed" });
    }
  });

  app.post("/api/v1/businesses/:businessId/integrations/:id/events", { bodyLimit: MAX_INTEGRATION_EVENT_BODY_BYTES }, async (request, reply) => {
    const body = request.body;
    if (!isJsonObject(body)) return reply.badRequest("Integration event must be an object");
    if (body.event_type !== "order.received") return reply.badRequest("Unsupported integration event type");
    if (typeof body.external_order_id !== "string" || !body.external_order_id.trim() || body.external_order_id.length > 190) return reply.badRequest("external_order_id must contain 1 to 190 characters");
    const payload = body.payload === undefined ? {} : body.payload;
    if (!isJsonObject(payload) || Buffer.byteLength(JSON.stringify(payload), "utf8") > MAX_INTEGRATION_EVENT_BYTES) return reply.badRequest("Integration event payload must be an object no larger than 256 KB");
    if (request.headers.authorization) {
      if (!(await requireRole(request, reply))) return;
    } else if (!(await validWebhookSignature(request, request.params.businessId, request.params.id))) {
      return reply.unauthorized("Invalid integration signature");
    }
    const eventId = randomUUID();
    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();
      const [connections] = await connection.query("SELECT id, provider FROM integration_connections WHERE id = ? AND business_id = ? FOR UPDATE", [request.params.id, request.params.businessId]);
      if (!connections.length) { await connection.rollback(); return reply.notFound("Integration not found"); }
      const provider = connections[0].provider;
      const [existing] = await connection.query("SELECT id, status, order_id FROM external_orders WHERE integration_connection_id = ? AND external_order_id = ? LIMIT 1", [request.params.id, body.external_order_id]);
      const cancelledByCustomer = isFoodAppProvider(provider) && normalizeOpenDeliveryStatus(payload.status ?? payload.state) === OPEN_DELIVERY_STATUS.CANCELLED;
      if (existing.length) {
        if (cancelledByCustomer) {
          // Customer cancelled in the app: remove the order from the kitchen queue.
          await connection.query(
            "INSERT INTO integration_events (id, business_id, integration_connection_id, external_order_id, direction, event_type, status, payload, processed_at) VALUES (?, ?, ?, ?, 'inbound', 'order.cancelled', 'processed', ?, CURRENT_TIMESTAMP)",
            [randomUUID(), request.params.businessId, request.params.id, body.external_order_id, JSON.stringify(payload)],
          );
          await connection.query("UPDATE external_orders SET status = 'cancelled', last_error = NULL WHERE id = ? AND business_id = ?", [existing[0].id, request.params.businessId]);
          if (existing[0].order_id) {
            await cancelKitchenOrderForExternal(connection, { businessId: request.params.businessId, orderId: existing[0].order_id });
          }
          await connection.commit();
          return reply.code(202).send({ event: { id: eventId, status: "processed" }, external_order: { id: existing[0].id, status: "cancelled", order_id: existing[0].order_id } });
        }
        const [events] = await connection.query("SELECT id FROM integration_events WHERE integration_connection_id = ? AND external_order_id = ? AND event_type = 'order.received' ORDER BY created_at LIMIT 1", [request.params.id, body.external_order_id]);
        await connection.commit();
        return reply.code(202).send({ event: { id: events[0]?.id || null, status: "processed", duplicate: true }, external_order: existing[0] });
      }
      await connection.query(
        "INSERT INTO integration_events (id, business_id, integration_connection_id, external_order_id, direction, event_type, payload) VALUES (?, ?, ?, ?, 'inbound', ?, ?)",
        [eventId, request.params.businessId, request.params.id, body.external_order_id, body.event_type, JSON.stringify(payload)],
      );
      const externalOrderId = randomUUID();
      await connection.query(
        "INSERT INTO external_orders (id, business_id, integration_connection_id, external_order_id, status, payload) VALUES (?, ?, ?, ?, ?, ?)",
        [externalOrderId, request.params.businessId, request.params.id, body.external_order_id, cancelledByCustomer ? "cancelled" : "received", JSON.stringify(payload)],
      );

      let kitchenOrderId = null;
      // Food apps land straight in the kitchen queue.
      if (!cancelledByCustomer && isFoodAppProvider(provider)) {
        let normalized = null;
        try { normalized = normalizeOpenDeliveryOrder({ ...payload, id: body.external_order_id }); } catch { normalized = null; }
        if (normalized) {
          kitchenOrderId = await createKitchenOrderForExternal(connection, {
            businessId: request.params.businessId,
            provider,
            connectionId: request.params.id,
            externalOrderId: body.external_order_id,
            order: normalized,
          });
          if (kitchenOrderId) await connection.query("UPDATE external_orders SET order_id = ? WHERE id = ?", [kitchenOrderId, externalOrderId]);
        }
      }

      await connection.query("UPDATE integration_events SET status = 'processed', processed_at = CURRENT_TIMESTAMP WHERE id = ?", [eventId]);
      await connection.commit();
      return reply.code(202).send({ event: { id: eventId, status: "processed" }, external_order: { id: externalOrderId, status: cancelledByCustomer ? "cancelled" : "received", order_id: kitchenOrderId } });
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  });

  app.get("/api/v1/businesses/:businessId/external-orders", async (request, reply) => {
    if (!(await requireBusinessAccess(request, reply))) return;
    const [orders] = await pool.query(
      "SELECT eo.*, ic.provider, ic.display_name FROM external_orders eo JOIN integration_connections ic ON ic.id = eo.integration_connection_id WHERE eo.business_id = ? ORDER BY eo.received_at DESC",
      [request.params.businessId],
    );
    return { orders };
  });

  app.patch("/api/v1/businesses/:businessId/external-orders/:id", async (request, reply) => {
    const user = await requireRole(request, reply);
    if (!user) return;
    if (!isJsonObject(request.body)) return reply.badRequest("External order update must be an object");
    const status = request.body.status === undefined ? "" : typeof request.body.status === "string" ? request.body.status : null;
    if (status === null || (request.body.status !== undefined && !externalStatuses.has(status))) return reply.badRequest("Invalid external order status");
    const requestedOrderId = request.body.order_id;
    const orderId = requestedOrderId === undefined || requestedOrderId === null || requestedOrderId === "" ? null : requestedOrderId;
    if (orderId !== null && (typeof orderId !== "string" || orderId.length === 0 || orderId.length > 36)) return reply.badRequest("Invalid local order id");
    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();
      const [externalOrders] = await connection.query("SELECT id, order_id, status FROM external_orders WHERE id = ? AND business_id = ? FOR UPDATE", [request.params.id, request.params.businessId]);
      if (!externalOrders.length) { await connection.rollback(); return reply.notFound("External order not found"); }
      const linkedOrderId = orderId || externalOrders[0].order_id || null;
      if (linkedOrderId) {
        const [orders] = await connection.query("SELECT id, status FROM orders WHERE id = ? AND business_id = ? LIMIT 1 FOR UPDATE", [linkedOrderId, request.params.businessId]);
        if (!orders.length) { await connection.rollback(); return reply.badRequest("Order does not belong to this business"); }
        if (status && localOrderStatus[status] === "completed") {
          await connection.rollback();
          return reply.conflict("Complete linked orders through the local order workflow so inventory and cash movements are recorded");
        }
        if (status && !canTransitionOrderStatus(orders[0].status, localOrderStatus[status])) {
          await connection.rollback();
          return reply.conflict(`Order cannot transition from ${orders[0].status} to ${localOrderStatus[status]}`);
        }
      }
      await connection.query("UPDATE external_orders SET status = COALESCE(?, status), order_id = COALESCE(?, order_id), last_error = NULL WHERE id = ? AND business_id = ?", [status || null, orderId, request.params.id, request.params.businessId]);
      if (linkedOrderId && status) {
        await connection.query("UPDATE orders SET status = ? WHERE id = ? AND business_id = ?", [localOrderStatus[status], linkedOrderId, request.params.businessId]);
      }
      await connection.commit();
      await audit(request, user, "external_order.updated", "external_order", request.params.id, { status: status || null, order_id: linkedOrderId });
      return { updated: true, external_order: { id: request.params.id, status: status || externalOrders[0].status, order_id: linkedOrderId } };
    } catch (error) { await connection.rollback(); throw error; } finally { connection.release(); }
  });

  const loadProviderConnection = async (request, reply) => {
    const user = await requireRole(request, reply, ["owner", "manager"]);
    if (!user) return null;
    const [rows] = await pool.query("SELECT id, provider, settings FROM integration_connections WHERE id = ? AND business_id = ? LIMIT 1", [request.params.id, request.params.businessId]);
    if (!rows.length) { reply.notFound("Integration not found"); return null; }
    let settings;
    try { settings = typeof rows[0].settings === "string" ? JSON.parse(rows[0].settings) : rows[0].settings || {}; }
    catch { reply.code(500).send({ error: "Integration settings are invalid" }); return null; }
    let token = "";
    const [secrets] = await pool.query("SELECT encrypted_value FROM secure_secrets WHERE business_id = ? AND secret_name = ? LIMIT 1", [request.params.businessId, `integration:${request.params.id}:api`]);
    if (secrets.length) {
      try { token = String(JSON.parse(decryptSecret(secrets[0].encrypted_value)).access_token || ""); } catch {}
    }
    return { user, provider: rows[0].provider, settings, token };
  };

  app.post("/api/v1/businesses/:businessId/integrations/:id/send-order", async (request, reply) => {
    if (!(await requireRole(request, reply, ["owner", "manager"]))) return;
    const context = await loadProviderConnection(request, reply);
    if (!context) return;
    if (!PROVIDER_ADAPTERS[context.provider]) return reply.badRequest("This provider does not support outbound orders");
    const order = request.body?.order;
    if (!isJsonObject(order) || !order.id) return reply.badRequest("A valid order is required");
    try {
      const result = await sendOrderToProvider({ settings: context.settings, token: context.token, order });
      await audit(request, context.user, "integration.order_sent", "integration", request.params.id, { provider: context.provider, order_id: order.id, status: result.status });
      return { sent: true, provider: PROVIDER_ADAPTERS[context.provider].label, status: result.status, response: result.response };
    } catch (error) {
      await audit(request, context.user, "integration.order_send_failed", "integration", request.params.id, { provider: context.provider, error: error.message.slice(0, 200) });
      return reply.code(502).send({ error: error.message });
    }
  });

  app.patch("/api/v1/businesses/:businessId/integrations/:id/sync-status", async (request, reply) => {
    if (!(await requireRole(request, reply, ["owner", "manager"]))) return;
    const context = await loadProviderConnection(request, reply);
    if (!context) return;
    if (!PROVIDER_ADAPTERS[context.provider]?.supportsStatusSync) return reply.badRequest("This provider does not support status synchronization");
    const { external_order_id: externalOrderId, status } = request.body || {};
    if (typeof externalOrderId !== "string" || !externalOrderId.trim() || externalOrderId.length > 190) return reply.badRequest("external_order_id must contain 1 to 190 characters");
    if (typeof status !== "string" || !externalStatuses.has(status)) return reply.badRequest("Invalid external order status");
    try {
      const result = await syncOrderStatusToProvider({ settings: context.settings, token: context.token, externalOrderId, status });
      await audit(request, context.user, "integration.status_synced", "integration", request.params.id, { provider: context.provider, external_order_id: externalOrderId, status });
      return { synced: true, provider: PROVIDER_ADAPTERS[context.provider].label, status: result.status };
    } catch (error) {
      await audit(request, context.user, "integration.status_sync_failed", "integration", request.params.id, { provider: context.provider, error: error.message.slice(0, 200) });
      return reply.code(502).send({ error: error.message });
    }
  });
}
