import test from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import sensible from "@fastify/sensible";
import { randomUUID } from "node:crypto";
import { pool } from "../src/db.js";
import catalogRoutes from "../src/routes/catalog.js";

// SQLite is single-writer. This test exercises representative concurrent
// traffic against the adapter's mutex so deployments can check serialized
// writes before rollout.

const CONCURRENT_WRITES = 24;
const BUSINESS = "00000000-0000-4000-8000-000000000001";

const setupCategory = async () => {
  await pool.query("INSERT OR IGNORE INTO businesses(id,name,settings) VALUES(?,?,?)", [BUSINESS, "Load test", "{}"]);
  const category = `load-${randomUUID()}`;
  await pool.query("INSERT INTO categories(id,business_id,name) VALUES(?,?,?)", [category, BUSINESS, category]);
  return category;
};

test("concurrent product writes are serialized without lost rows", { timeout: 30000 }, async () => {
  const category = await setupCategory();
  const app = Fastify();
  try {
    await app.register(sensible);
    await app.register(catalogRoutes);
    const headers = { "x-food-system-local": "true" };
    const writes = await Promise.all(Array.from({ length: CONCURRENT_WRITES }, (_, index) =>
      app.inject({
        method: "POST",
        url: `/api/v1/businesses/${BUSINESS}/products`,
        headers,
        payload: { name: `Product ${index}`, price: 10 + index, category_id: category },
      }),
    ));
    for (const response of writes) assert.equal(response.statusCode, 201, response.body);
    const [rows] = await pool.query("SELECT id FROM products WHERE business_id = ? AND category_id = ?", [BUSINESS, category]);
    assert.equal(rows.length, CONCURRENT_WRITES);
    assert.equal(new Set(rows.map((row) => row.id)).size, CONCURRENT_WRITES);
    const [integrity] = await pool.query("PRAGMA integrity_check");
    assert.equal(integrity[0].integrity_check, "ok");
    const [foreignKeys] = await pool.query("PRAGMA foreign_key_check");
    assert.equal(foreignKeys.length, 0);
  } finally {
    await app.close();
    await pool.query("DELETE FROM products WHERE business_id = ? AND category_id = ?", [BUSINESS, category]);
    await pool.query("DELETE FROM categories WHERE id = ?", [category]);
  }
});

test("concurrent reads and writes remain consistent", { timeout: 30000 }, async () => {
  const category = await setupCategory();
  const app = Fastify();
  try {
    await app.register(sensible);
    await app.register(catalogRoutes);
    const headers = { "x-food-system-local": "true" };
    const operations = [];
    for (let index = 0; index < CONCURRENT_WRITES; index += 1) {
      operations.push(app.inject({ method: "POST", url: `/api/v1/businesses/${BUSINESS}/products`, headers, payload: { name: `Item ${index}`, price: 5, category_id: category } }));
      operations.push(app.inject({ method: "GET", url: `/api/v1/businesses/${BUSINESS}/products`, headers }));
    }
    const responses = await Promise.all(operations);
    for (const response of responses) assert.ok([200, 201].includes(response.statusCode), response.body);
    const [rows] = await pool.query("SELECT id FROM products WHERE business_id = ? AND category_id = ?", [BUSINESS, category]);
    assert.equal(rows.length, CONCURRENT_WRITES);
  } finally {
    await app.close();
    await pool.query("DELETE FROM products WHERE business_id = ? AND category_id = ?", [BUSINESS, category]);
    await pool.query("DELETE FROM categories WHERE id = ?", [category]);
  }
});
