const assert = require("node:assert/strict");
const { once } = require("node:events");
const { setTimeout: delay } = require("node:timers/promises");
const test = require("node:test");
const express = require("express");
const mongoose = require("mongoose");
const XLSX = require("xlsx");
const { PDFParse } = require("pdf-parse");
const replicaSet = require("./helpers/labelReplicaSet");
const { closePdfRenderer } = require("../services/pdfRenderer");
const { signAccessToken } = require("../services/authToken.service");
const { userHasPermission } = require("../services/permission.service");
const RolePermission = require("../models/rolePermission.model");
const ordersRouter = require("../routers/orders.routes");

test("Goods Ready to Ship saves shared PO-line confirmations and requires fresh QC and HSN data", { timeout: 45000 }, async (t) => {
  const replica = await replicaSet();
  t.after(replica.close);
  t.after(closePdfRenderer);
  process.env.JWT_SECRET = "goods-ready-to-ship-isolated-test";
  process.env.WASABI_ACCESS_KEY_ID = "goods-ready-test-access-key";
  process.env.WASABI_SECRET_ACCESS_KEY = "goods-ready-test-secret-key";
  process.env.WASABI_BUCKET = "goods-ready-test-bucket";
  process.env.WASABI_ENDPOINT = "https://storage.example.test";
  process.env.WASABI_SIGNED_URL_EXPIRES_IN = "86400";
  const db = mongoose.connection.db;
  const id = () => new mongoose.Types.ObjectId();
  const brand = { _id: id(), name: "Giga" };
  const vendor = { vendor_id: id(), name: "Vendor A" };
  const staff = { _id: id(), role: "admin", name: "Shipping Staff", allowed_vendors: ["all"] };
  const viewer = { _id: id(), role: "viewer", name: "Viewer", allowed_brands: [brand._id], allowed_vendors: [vendor.name] };
  const manager = { ...viewer, _id: id(), role: "manager", name: "Manager" };
  const qcUser = { ...viewer, _id: id(), role: "QC", name: "QC Inspector" };
  const order = (po, item, shipment = [], overrides = {}) => ({
    _id: id(), order_id: po, item: { item_code: item }, brand: brand.name, vendor,
    quantity: 100, shipment, qc_record: id(), ...overrides,
  });
  const first = order("PO-1", "CHAIR", [{ quantity: 30 }]);
  const second = order("PO-2", "CHAIR");
  const missing = order("PO-3", "DESK");
  const exempt = order("PO-4", "VASE");
  const hidden = order("PO-5", "CHAIR", [], { brand: "Other Brand" });
  const shipped = order("PO-6", "CHAIR", [{ quantity: 100 }]);
  const archived = order("PO-7", "CHAIR", [], { archived: true });
  const partialPass = order("PO-8", "VASE");
  const packedLine = order("10009", "CHAIR");
  const uninspectedLine = order("10009.0", "PENDING", [], { qc_record: null });
  const cancelledLine = order("PO-1", "PENDING", [], { status: "Cancelled", qc_record: null });
  const orders = [first, second, missing, exempt, hidden, shipped, archived,
    partialPass, packedLine, uninspectedLine, cancelledLine];

  await db.collection("brands").insertOne(brand);
  await db.collection("users").insertMany([staff, viewer, manager, qcUser]);
  await RolePermission.collection.insertOne({ role: "qc", permissions: { shipments: { edit: true }, orders: { export: false } } });
  await db.collection("orders").insertMany(orders);
  await db.collection("qcs").insertMany(orders.filter((row) => row.qc_record).map((row) => ({
    _id: row.qc_record, quantities: { qc_passed: row === partialPass ? 80 : 100 },
  })));
  const chairImage = { link: "https://photos.example.test/chair.jpg", originalName: "chair.jpg" };
  await db.collection("items").insertMany([
    { code: "CHAIR", hs_code: "940161", brand: brand.name, vendors: [vendor], image: chairImage },
    { code: "DESK", brand: brand.name, vendors: [vendor] },
    { code: "VASE", hs_code: "691390", brand: brand.name, vendors: [vendor],
      image: { key: "item-image/vase.jpg", originalName: "vase.jpg" } },
  ]);

  const app = express();
  app.use(express.json());
  app.use("/orders", ordersRouter);
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}/orders/goods-ready-to-ship`;

  async function call(user, row, ready, expectedStatus = 200) {
    const response = await fetch(row ? `${url}/${row.id}` : url, {
      method: row ? "PATCH" : "GET",
      headers: { Authorization: `Bearer ${signAccessToken(user)}`, "Content-Type": "application/json" },
      body: row ? JSON.stringify({ ...row, ready_to_ship: ready }) : undefined,
    });
    const body = await response.json();
    assert.equal(response.status, expectedStatus, JSON.stringify(body));
    return body.data;
  }

  const rows = await call(viewer);
  assert.deepEqual(rows.map((row) => row.order_id).sort(), ["PO-1", "PO-2", "PO-3", "PO-4"]);
  const [before, otherPo, missingHsn, notRequired] = [first, second, missing, exempt]
    .map((entry) => rows.find((row) => row.id === String(entry._id)));
  assert.equal(before.qc_passed_quantity, 100);
  assert.equal(before.available_quantity, 70);
  assert.equal(before.eudr_status, "required");
  assert.equal(missingHsn.eudr_status, "needs_hsn_review");
  assert.equal(notRequired.eudr_status, "not_required");
  assert.equal(before.product_image_url, chairImage.link);
  assert.equal(otherPo.product_image_url, chairImage.link);
  assert.equal(before.product_image_name, chairImage.originalName);
  assert.equal(missingHsn.product_image_url, undefined);
  const vaseImage = new URL(notRequired.product_image_url);
  assert.equal(vaseImage.pathname, "/goods-ready-test-bucket/item-image/vase.jpg");
  assert.ok(vaseImage.searchParams.get("X-Amz-Signature"));
  for (const user of [staff, manager, qcUser]) {
    const listed = (await call(user)).map((row) => row.order_id).sort();
    assert.deepEqual(listed, user === staff ? ["PO-1", "PO-2", "PO-3", "PO-4", "PO-5"] : ["PO-1", "PO-2", "PO-3", "PO-4"]);
  }
  assert.equal(await userHasPermission(qcUser, "shipments", "edit"), true);
  await call(qcUser, before, true, 403);
  await call(viewer, before, true, 403);
  await call(staff, missingHsn, true, 409);
  await call(staff, { ...before, id: String(packedLine._id), available_quantity: 100 }, true, 409);
  await call(staff, {
    ...notRequired, id: String(partialPass._id), qc_passed_quantity: 80, available_quantity: 80,
  }, true, 409);

  await db.collection("qcs").insertOne({ _id: uninspectedLine._id, quantities: { qc_passed: 100 } });
  await db.collection("orders").updateOne({ _id: uninspectedLine._id }, { $set: { qc_record: uninspectedLine._id } });
  const fullyPackedIds = (await call(manager)).map(({ id: rowId }) => rowId);
  assert.ok(fullyPackedIds.includes(String(packedLine._id)));
  assert.ok(fullyPackedIds.includes(String(uninspectedLine._id)));

  const confirmed = await call(staff, before, true);
  assert.equal(confirmed.ready_to_ship, true);
  assert.equal(confirmed.product_image_url, chairImage.link);
  assert.equal(confirmed.confirmed_by, staff.name);
  assert.ok(confirmed.confirmed_at);
  assert.equal((await call(qcUser)).find((row) => row.id === before.id).ready_to_ship, true);
  await call(qcUser, confirmed, false, 403);
  await call(staff, before, false, 409);
  const shared = await call(viewer);
  assert.equal(shared.find((row) => row.id === before.id).ready_to_ship, true);
  assert.equal(shared.find((row) => row.id === otherPo.id).ready_to_ship, false);

  await db.collection("orders").updateOne({ _id: first._id }, { $push: { shipment: { quantity: 10 } } });
  const partial = (await call(viewer)).find((row) => row.id === before.id);
  assert.equal(partial.available_quantity, 60);
  assert.equal(partial.ready_to_ship, true);

  await db.collection("orders").updateOne({ _id: first._id }, { $set: { quantity: 120 } });
  assert.ok(!(await call(qcUser)).some((row) => row.id === before.id));
  await db.collection("qcs").updateOne({ _id: first.qc_record }, { $set: { "quantities.qc_passed": 120 } });
  await call(staff, partial, true, 409);
  const updated = (await call(viewer)).find((row) => row.id === before.id);
  assert.equal(updated.available_quantity, 80);
  assert.equal(updated.ready_to_ship, false);
  assert.equal(updated.needs_reconfirmation, true);
  const reconfirmed = await call(staff, updated, true);
  assert.equal(reconfirmed.ready_to_ship, true);

  await db.collection("items").updateOne({ code: "CHAIR" }, { $unset: { hs_code: "" } });
  const removedHsn = (await call(viewer)).find((row) => row.id === before.id);
  assert.equal(removedHsn.ready_to_ship, false);
  assert.equal(removedHsn.eudr_status, "needs_hsn_review");
  await call(staff, reconfirmed, true, 409);
  assert.equal((await call(staff, removedHsn, false)).needs_reconfirmation, false);

  await t.test("both grouped order lists require every outstanding line to be ready", async () => {
    await db.collection("items").updateOne({ code: "CHAIR" }, { $set: { hs_code: "940161" } });
    const secondLine = order("PO-1", "VASE");
    const shippedLine = order("PO-1", "DESK", [{ quantity: 100 }]);
    await db.collection("orders").insertMany([secondLine, shippedLine]);
    await db.collection("qcs").insertMany([secondLine, shippedLine].map((line) => ({
      _id: line.qc_record, quantities: { qc_passed: 100 },
    })));

    const root = new URL("/orders/", url);
    const ordersByBrand = `brand/${encodeURIComponent(brand.name)}/vendor/${encodeURIComponent(vendor.name)}/status/all`;
    const assertReadiness = async (expected) => {
      for (const path of ["filters?po_bucket=all", "filters?po_bucket=all&item_code=CHAIR", ordersByBrand]) {
        const response = await fetch(new URL(path, root), {
          headers: { Authorization: `Bearer ${signAccessToken(viewer)}` },
        });
        const body = await response.json();
        assert.equal(response.status, 200, JSON.stringify(body));
        assert.equal(body.data.find(({ order_id }) => order_id === "PO-1")?.ready_to_ship, expected, path);
        assert.equal(body.data.find(({ order_id }) => order_id === "PO-2")?.ready_to_ship, false, path);
      }
    };

    const current = await call(viewer);
    const chair = current.find(({ id: rowId }) => rowId === String(first._id));
    const vase = current.find(({ id: rowId }) => rowId === String(secondLine._id));
    await call(staff, chair, true);
    await assertReadiness(false);
    const readyVase = await call(staff, vase, true);
    await assertReadiness(true);
    await db.collection("qcs").updateOne({ _id: shippedLine.qc_record }, { $set: { "quantities.qc_passed": 80 } });
    assert.ok(!(await call(viewer)).some(({ order_id }) => order_id === "PO-1"));
    await assertReadiness(false);
    await db.collection("qcs").updateOne({ _id: shippedLine.qc_record }, { $set: { "quantities.qc_passed": 100 } });
    await call(staff, readyVase, false);
    await assertReadiness(false);
  });

  await t.test("QC exports every filtered PO line in Excel and PDF", async () => {
    const alternateBrand = { _id: id(), name: "Second Brand" };
    const alternateVendor = { vendor_id: id(), name: "Second Vendor" };
    await db.collection("brands").insertOne(alternateBrand);
    await db.collection("users").updateOne({ _id: qcUser._id }, {
      $push: { allowed_brands: alternateBrand._id, allowed_vendors: alternateVendor.name },
    });
    await db.collection("items").updateOne({ code: "CHAIR" }, { $set: { hs_code: "940161" } });

    const description = "Export batch & chairs";
    const matching = Array.from({ length: 36 }, (_, index) => order(
      `EXPORT-${String(index + 1).padStart(3, "0")}`, "CHAIR", [{ quantity: 30 }],
      { item: { item_code: "CHAIR", description } },
    ));
    const otherRows = [
      order("EXPORT-BRAND", "CHAIR", [], { brand: alternateBrand.name }),
      order("EXPORT-VENDOR", "CHAIR", [], { vendor: alternateVendor }),
      order("EXPORT-EUDR", "VASE"),
      order("EXPORT-READY", "CHAIR", [], { shipping_readiness: {
        confirmed: true, revision: 1, item_code: "CHAIR", hs_code: "940161", passed_quantity: 100,
        available_quantity: 100, updated_at: new Date(), updated_by: { user: staff._id, name: staff.name },
      } }),
      order("EXPORT-HIDDEN", "CHAIR", [], { brand: "Other Brand" }),
      order("EXPORT-PARTIAL", "CHAIR"),
    ];
    for (const row of otherRows) row.item.description = description;
    const exportOrders = [...matching, ...otherRows, order("EXPORT-SEARCH", "CHAIR")];
    await db.collection("orders").insertMany(exportOrders);
    await db.collection("qcs").insertMany(exportOrders.map(({ qc_record, order_id }) => ({
      _id: qc_record, quantities: { qc_passed: order_id === "EXPORT-PARTIAL" ? 80 : 100 },
    })));

    const query = new URLSearchParams({ search: "  export batch & CHAIR  ", brand: brand.name,
      vendor: vendor.name, eudr_status: "required", readiness: "not_ready" });
    const headers = { Authorization: `Bearer ${signAccessToken(qcUser)}` };
    const unauthenticated = await fetch(`${url}/export/xlsx?${query}`);
    assert.equal(unauthenticated.status, 401);

    const excel = await fetch(`${url}/export/xlsx?${query}`, { headers });
    assert.equal(excel.status, 200);
    assert.match(excel.headers.get("content-disposition"), /goods-ready-to-ship-.*\.xlsx/);
    const workbook = XLSX.read(Buffer.from(await excel.arrayBuffer()));
    const cells = XLSX.utils.sheet_to_json(workbook.Sheets[workbook.SheetNames[0]], { header: 1 });
    assert.deepEqual(cells.slice(1).map(([po]) => po), matching.map(({ order_id }) => order_id));
    assert.deepEqual(cells[1].slice(5), [100, 70, "940161", "EUDR required", "Not Ready"]);

    const pdf = await fetch(`${url}/export/pdf?${query}`, { headers });
    assert.equal(pdf.status, 200);
    assert.match(pdf.headers.get("content-type"), /^application\/pdf/);
    const parser = new PDFParse({ data: Buffer.from(await pdf.arrayBuffer()) });
    try {
      const { text } = await parser.getText();
      assert.match(text, /Goods Ready to Ship/);
      assert.match(text, /36 PO lines/);
      assert.deepEqual(text.match(/\bEXPORT-\d{3}\b/g), matching.map(({ order_id }) => order_id));
      assert.doesNotMatch(text, /EXPORT-(BRAND|VENDOR|EUDR|READY|HIDDEN|PARTIAL|SEARCH)/);
    } finally {
      await parser.destroy();
    }

    const logs = db.collection("security_activity_logs");
    const match = { user: qcUser._id, resource_type: "goods_ready_to_ship", "metadata.rows": matching.length };
    for (let attempt = 0; attempt < 20 && await logs.countDocuments(match) < 2; attempt++) await delay(50);
    const actions = (await logs.find(match).toArray()).map(({ action }) => action).sort();
    assert.deepEqual(actions, ["export_excel", "export_pdf"]);
  });
});
