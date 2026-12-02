import test from "node:test";
import assert from "node:assert/strict";

// Point at an isolated database before importing the pool.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

process.env.FOOD_SYSTEM_DATA_DIR ||= mkdtempSync(path.join(tmpdir(), "food-system-kitchen-"));

const { pool } = await import("../src/db.js");
const { createKitchenOrderForExternal, cancelKitchenOrderForExternal, isFoodAppProvider, FOOD_APP_PROVIDERS } = await import("../src/integration-kitchen.js");

const seed = async () => {
  await pool.query("INSERT OR IGNORE INTO businesses (id, name, settings) VALUES ('b','Test','{}')");
  await pool.query("INSERT OR IGNORE INTO categories (id, business_id, name) VALUES ('c','b','Marmitas')");
  await pool.query("INSERT OR IGNORE INTO products (id, business_id, category_id, name, price) VALUES ('p','b','c','Pizza',45)");
};

test("food app providers are iFood, 99Food and Keeta", () => {
  assert.deepEqual([...FOOD_APP_PROVIDERS].sort(), ["99food", "ifood", "keeta"]);
  assert.equal(isFoodAppProvider("ifood"), true);
  assert.equal(isFoodAppProvider("99food"), true);
  assert.equal(isFoodAppProvider("keeta"), true);
  assert.equal(isFoodAppProvider("payment"), false);
  assert.equal(isFoodAppProvider("ai_model"), false);
});

test("food app order lands straight in kitchen, matching local products", async () => {
  await seed();
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const orderId = await createKitchenOrderForExternal(connection, {
      businessId: "b",
      provider: "ifood",
      connectionId: "conn",
      externalOrderId: "ifood-1",
      order: {
        schema: "open-delivery",
        external_order_id: "ifood-1",
        status: "confirmed",
        customer: { name: "Maria", phone: "" },
        delivery: { address: "Rua A", number: "42", notes: "Portão azul" },
        items: [
          { id: "x", name: "Pizza", quantity: 2, unitPrice: 45, notes: "" },
          { id: "y", name: "Não existe", quantity: 1, unitPrice: 9, notes: "" },
        ],
        total: 99,
      },
    });
    await connection.commit();

    const [orders] = await pool.query("SELECT status, customer_name, total FROM orders WHERE id = ?", [orderId]);
    assert.equal(orders[0].status, "pending"); // visible in kitchen (Not picked up)
    assert.equal(orders[0].customer_name, "Maria");
    assert.equal(Number(orders[0].total), 99);

    const [items] = await pool.query("SELECT product_id, quantity, total FROM order_items WHERE order_id = ?", [orderId]);
    assert.equal(items.length, 1); // only the item matching a local product
    assert.equal(items[0].product_id, "p");
    assert.equal(Number(items[0].quantity), 2);

    const [kitchen] = await pool.query("SELECT id FROM orders WHERE business_id = 'b' AND status IN ('pending','confirmed','preparing','ready')");
    assert.ok(kitchen.some((row) => row.id === orderId));

    // cancellation removes it from kitchen
    const connection2 = await pool.getConnection();
    await connection2.beginTransaction();
    const removed = await cancelKitchenOrderForExternal(connection2, { businessId: "b", orderId });
    await connection2.commit();
    connection2.release();
    assert.equal(removed, true);

    const [after] = await pool.query("SELECT status FROM orders WHERE id = ?", [orderId]);
    assert.equal(after[0].status, "cancelled");
    const [kitchenAfter] = await pool.query("SELECT id FROM orders WHERE business_id = 'b' AND status IN ('pending','confirmed','preparing','ready') AND id = ?", [orderId]);
    assert.equal(kitchenAfter.length, 0);
  } finally {
    connection.release();
  }
});

test("non food-app providers do not create kitchen orders", async () => {
  await seed();
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const orderId = await createKitchenOrderForExternal(connection, { businessId: "b", provider: "payment", connectionId: "c", externalOrderId: "x", order: { items: [] } });
    await connection.commit();
    assert.equal(orderId, null);
  } finally {
    connection.release();
  }
});

test.after(async () => { await pool.end(); });
