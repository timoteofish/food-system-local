import { randomUUID } from "node:crypto";
import { pool } from "../db.js";
import { requireRole } from "./auth.js";
import { audit } from "../audit.js";
import { config } from "../config.js";
import { issueFiscalDocument } from "../fiscal-provider.js";

const MAX_FISCAL_PAYLOAD_BYTES = 256 * 1024;
const fiscalView = (row) => ({ ...row, payload: typeof row.payload === "string" ? JSON.parse(row.payload) : row.payload, response_payload: typeof row.response_payload === "string" && row.response_payload ? JSON.parse(row.response_payload) : row.response_payload });
const isJsonObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

export default async function fiscalRoutes(app) {
  app.get("/api/v1/businesses/:businessId/fiscal/documents", async (request, reply) => {
    if (!(await requireRole(request, reply))) return;
    const [rows] = await pool.query("SELECT * FROM fiscal_documents WHERE business_id = ? ORDER BY created_at DESC", [request.params.businessId]);
    return {
      documents: rows.map(fiscalView),
      configuration: { issuanceAvailable: Boolean(config.fiscalProviderUrl) },
    };
  });

  app.post("/api/v1/businesses/:businessId/fiscal/documents", async (request, reply) => {
    const user = await requireRole(request, reply);
    if (!user) return;
    if (!isJsonObject(request.body)) return reply.badRequest("Fiscal document data must be an object");
    const type = request.body.document_type === undefined ? "nfce" : typeof request.body.document_type === "string" ? request.body.document_type : "";
    if (!["nfce", "nfe", "receipt"].includes(type)) return reply.badRequest("Invalid fiscal document type");
    const orderId = request.body?.order_id || null;
    if (orderId !== null && (typeof orderId !== "string" || !orderId || orderId.length > 36)) return reply.badRequest("Invalid order id");
    const payload = request.body?.payload === undefined ? {} : request.body.payload;
    if (!isJsonObject(payload) || Buffer.byteLength(JSON.stringify(payload), "utf8") > MAX_FISCAL_PAYLOAD_BYTES) return reply.badRequest("Fiscal document payload must be an object no larger than 256 KB");
    if (orderId) {
      const [orders] = await pool.query("SELECT id FROM orders WHERE id = ? AND business_id = ? LIMIT 1", [orderId, request.params.businessId]);
      if (!orders.length) return reply.badRequest("Order does not belong to this business");
    }
    const document = { id: randomUUID(), business_id: request.params.businessId, order_id: orderId, document_type: type, status: "draft", payload };
    await pool.query("INSERT INTO fiscal_documents (id, business_id, order_id, document_type, status, payload) VALUES (?, ?, ?, ?, 'draft', ?)", [document.id, document.business_id, document.order_id, document.document_type, JSON.stringify(document.payload)]);
    await audit(request, user, "fiscal.document_created", "fiscal_document", document.id, { document_type: type, order_id: orderId });
    return reply.code(201).send({ document });
  });

  app.post("/api/v1/businesses/:businessId/fiscal/documents/:id/issue", async (request, reply) => {
    const user = await requireRole(request, reply);
    if (!user) return;
    if (!config.fiscalProviderUrl) {
      return reply.code(503).send({ error: "Fiscal issuance is disabled until a certified provider integration and legally complete document payloads are implemented." });
    }
    const [rows] = await pool.query("SELECT * FROM fiscal_documents WHERE id = ? AND business_id = ? AND status = 'draft' LIMIT 1", [request.params.id, request.params.businessId]);
    if (!rows.length) return reply.notFound("Draft fiscal document not found");
    const [businessRows] = await pool.query("SELECT id, name, settings FROM businesses WHERE id = ? LIMIT 1", [request.params.businessId]);
    if (!businessRows.length) return reply.notFound("Business not found");
    let business;
    try { business = { ...businessRows[0], ...(typeof businessRows[0].settings === "string" ? JSON.parse(businessRows[0].settings || "{}") : businessRows[0].settings) }; }
    catch { return reply.badRequest("Business profile contains invalid settings"); }

    let result;
    try {
      result = await issueFiscalDocument({
        url: config.fiscalProviderUrl,
        token: config.fiscalProviderToken,
        document: fiscalView(rows[0]),
        business,
      });
    } catch (error) {
      await pool.query("UPDATE fiscal_documents SET status = 'rejected', error_message = ? WHERE id = ? AND business_id = ?", [error.message.slice(0, 1000), request.params.id, request.params.businessId]);
      await audit(request, user, "fiscal.document_rejected", "fiscal_document", request.params.id, { error: error.message.slice(0, 200) });
      return reply.code(502).send({ error: error.message });
    }

    await pool.query(
      "UPDATE fiscal_documents SET status = ?, number = ?, access_key = ?, provider = ?, response_payload = ?, error_message = ? WHERE id = ? AND business_id = ?",
      [result.status, result.number || null, result.access_key || null, "configured-provider", JSON.stringify(result.response_payload), result.error_message, request.params.id, request.params.businessId],
    );
    await audit(request, user, result.status === "authorized" ? "fiscal.document_authorized" : "fiscal.document_rejected", "fiscal_document", request.params.id, { status: result.status, number: result.number || null });
    return { document: fiscalView((await pool.query("SELECT * FROM fiscal_documents WHERE id = ? AND business_id = ?", [request.params.id, request.params.businessId]))[0][0]) };
  });
}
