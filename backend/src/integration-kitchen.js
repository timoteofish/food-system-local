// Food-app integrations (iFood, 99Food, Keeta) send orders that should land
// directly in the kitchen queue instead of waiting for manual acceptance.
// Cancellations reported by the provider remove the linked kitchen order.

import { randomUUID } from "node:crypto";
import { canTransitionOrderStatus } from "./order-status.js";

export const FOOD_APP_PROVIDERS = new Set(["ifood", "99food", "keeta"]);

const PROVIDER_LABELS = { ifood: "iFood", "99food": "99Food", keeta: "Keeta" };

export const isFoodAppProvider = (provider) => FOOD_APP_PROVIDERS.has(provider);

const round2 = (value) => Math.round((Number(value) + Number.EPSILON) * 100) / 100;

const toAmount = (value) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? round2(parsed) : 0;
};

const toQuantity = (value) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed * 1000) / 1000 : 1;
};

const clip = (value, max) => String(value ?? "").trim().slice(0, max);

// Match an external item to a local product: first by local id, then by name.
const findLocalProduct = async (connection, businessId, item) => {
  const externalId = typeof item?.id === "string" ? item.id.trim() : "";
  const name = typeof item?.name === "string" ? item.name.trim() : "";
  if (externalId) {
    const [byId] = await connection.query(
      "SELECT id, name FROM products WHERE business_id = ? AND id = ? AND active = TRUE LIMIT 1",
      [businessId, externalId],
    );
    if (byId.length) return { id: byId[0].id, name: byId[0].name };
  }
  if (name) {
    const [byName] = await connection.query(
      "SELECT id, name FROM products WHERE business_id = ? AND active = TRUE AND LOWER(TRIM(name)) = LOWER(?) LIMIT 1",
      [businessId, name],
    );
    if (byName.length) return { id: byName[0].id, name: byName[0].name };
  }
  return null;
};

/**
 * Creates a kitchen-visible local order for a food-app integration order.
 * Returns the new order id, or null when the provider is not a food app.
 */
export const createKitchenOrderForExternal = async (connection, { businessId, provider, externalOrderId, order }) => {
  if (!isFoodAppProvider(provider)) return null;

  const items = Array.isArray(order?.items) ? order.items : [];
  const total = toAmount(order?.total);
  const orderId = randomUUID();
  const customerName = clip(order?.customer?.name, 160) || null;
  const providerLabel = PROVIDER_LABELS[provider] || provider;

  const noteLines = [`Pedido ${providerLabel}`];
  const address = [order?.delivery?.address, order?.delivery?.number]
    .filter((part) => typeof part === "string" && part.trim())
    .join(", ");
  if (address) noteLines.push(address);
  if (typeof order?.delivery?.notes === "string" && order.delivery.notes.trim()) noteLines.push(order.delivery.notes.trim());
  const notes = noteLines.join(" — ").slice(0, 2000);

  await connection.query(
    "INSERT INTO orders (id, business_id, idempotency_key, status, customer_name, subtotal, total, notes) VALUES (?, ?, ?, 'pending', ?, ?, ?, ?)",
    [orderId, businessId, randomUUID(), customerName, total, total, notes],
  );

  for (const item of items) {
    const product = await findLocalProduct(connection, businessId, item);
    if (!product) continue; // order_items require a local product; keep order even when unmatched
    const quantity = toQuantity(item?.quantity);
    const unitPrice = toAmount(item?.unitPrice ?? item?.unit_price ?? item?.price);
    const itemTotal = round2(unitPrice * quantity);
    const itemName = clip(item?.name, 160) || product.name;
    await connection.query(
      "INSERT INTO order_items (id, order_id, product_id, name, unit_price, quantity, total) VALUES (?, ?, ?, ?, ?, ?, ?)",
      [randomUUID(), orderId, product.id, itemName, unitPrice, quantity, itemTotal],
    );
  }

  return orderId;
};

/**
 * Cancels the local kitchen order linked to an external order, if the order
 * state machine allows it. Returns true when a kitchen order was removed.
 */
export const cancelKitchenOrderForExternal = async (connection, { businessId, orderId }) => {
  if (!orderId) return false;
  const [orders] = await connection.query(
    "SELECT id, status FROM orders WHERE id = ? AND business_id = ? LIMIT 1 FOR UPDATE",
    [orderId, businessId],
  );
  if (!orders.length) return false;
  if (orders[0].status === "cancelled") return false;
  if (!canTransitionOrderStatus(orders[0].status, "cancelled")) return false;
  await connection.query("UPDATE orders SET status = 'cancelled' WHERE id = ? AND business_id = ?", [orderId, businessId]);
  return true;
};
