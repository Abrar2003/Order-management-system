const assert = require("node:assert/strict");
const { once } = require("node:events");
const test = require("node:test");
const express = require("express");
const AdmZip = require("adm-zip");
const XLSX = require("xlsx");
const Order = require("../models/order.model");
const Sample = require("../models/sample.model");
const ShipmentDocuments = require("../models/shipmentDocuments.model");
const { create, download, readUpload, requireDocuments } = require("../controllers/shipmentDocuments.controller");
const { createSample } = require("../controllers/sample.controller");
const { preserveShipmentDocumentReferences } = require("../helpers/shipmentDocumentReferences");
const { getQCList } = require("../controllers/qc.controller");
const Item = require("../models/item.model");
const QC = require("../models/qc.model");
const storage = require("../services/wasabiStorage.service");

const id = "507f1f77bcf86cd799439011";
const user = { _id: "507f1f77bcf86cd799439012", role: "admin" };
const shipment = { container: "MSCU-123456-7", stuffing_date: "2026-12-14", invoice_number: "INV-14" };
const fakeQuery = (result) => ({ select() { return this; }, lean: async () => result });

const uploadForm = (invoice, packingList) => {
  const form = new FormData();
  for (const [key, value] of Object.entries(shipment)) form.set(key, value);
  if (invoice) form.set("invoice", new Blob([invoice.bytes]), invoice.name);
  if (packingList) form.set("packing_list", new Blob([packingList.bytes]), packingList.name);
  return form;
};

test("the bulk shipment upload requires two matching document formats before saving either", async (t) => {
  const app = express();
  app.post("/documents", (req, _res, next) => { req.user = user; next(); }, readUpload, create);
  const server = app.listen(0, "127.0.0.1");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  if (!server.listening) await once(server, "listening");
  const send = (body) => fetch(`http://127.0.0.1:${server.address().port}/documents`, { method: "POST", body });

  t.mock.method(storage, "isConfigured", () => true);
  const store = t.mock.method(storage, "uploadBuffer", async () => {});
  const save = t.mock.method(ShipmentDocuments, "create", async () => ({ _id: id }));
  const pdf = { name: "invoice.pdf", bytes: Buffer.from("%PDF-1.4\n") };
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([["Item", "Quantity"]]), "Packing");
  const spreadsheet = (bookType, name) => ({ name, bytes: XLSX.write(workbook, { bookType, type: "buffer" }) });
  const docxZip = new AdmZip();
  docxZip.addFile("[Content_Types].xml", Buffer.from("<Types/>"));
  docxZip.addFile("word/document.xml", Buffer.from("<document/>"));
  const docx = { name: "invoice.docx", bytes: docxZip.toBuffer() };

  let response = await send(uploadForm(pdf));
  assert.equal(response.status, 400);
  assert.match((await response.json()).message, /Packing list file is required/);
  response = await send(uploadForm(pdf, { ...docx, name: "packing.xlsx" }));
  assert.equal(response.status, 400);
  assert.equal(store.mock.calls.length, 0);

  response = await send(uploadForm(pdf, spreadsheet("xlsx", "packing.xlsx")));
  assert.equal(response.status, 201);
  assert.deepEqual(await response.json(), { id });
  response = await send(uploadForm(docx, spreadsheet("biff8", "packing.xls")));
  assert.equal(response.status, 201);
  await response.json();
  assert.equal(store.mock.calls.length, 4);
  const saved = save.mock.calls[0].arguments[0];
  assert.equal(saved.uploader, user._id);
  assert.equal(saved.invoice_number, shipment.invoice_number);
  assert.equal(saved.invoice.name, "invoice.pdf");
  assert.equal(saved.packing_list.name, "packing.xlsx");

  const remove = t.mock.method(storage, "deleteObject", async () => {});
  store.mock.mockImplementation(async ({ key }) => {
    if (key.endsWith(".xlsx")) throw new Error("Storage unavailable");
  });
  t.mock.method(console, "error", () => {});
  response = await send(uploadForm(pdf, spreadsheet("xlsx", "packing.xlsx")));
  assert.equal(response.status, 503);
  await response.json();
  assert.equal(save.mock.calls.length, 2);
  assert.equal(remove.mock.calls.length, 2);
});

test("a bulk shipment must use the uploader's document pair for its shipment details", async (t) => {
  t.mock.method(ShipmentDocuments, "findOne", (match) => fakeQuery(
    match._id === id && match.uploader === user._id &&
    Object.entries(shipment).every(([key, value]) => match[key] === value) ? { _id: id } : null,
  ));
  const res = { status(code) { this.code = code; return this; }, json() {} };
  const check = requireDocuments();
  const next = t.mock.fn();
  const body = { ...shipment, shipment_documents_id: id };
  await check({ user, body: shipment }, res, next);
  assert.equal(res.code, 400);
  await check({ user, body: { ...body, invoice_number: "INV-15" } }, res, next);
  assert.equal(next.mock.calls.length, 0);
  const request = { user, body };
  await check(request, res, next);
  assert.equal(request.shipmentDocumentsId, id);
  const newSample = { user, body: { shipment_documents_id: id, shipment: [shipment] } };
  await requireDocuments({ newSample: true })(newSample, res, next);
  assert.equal(newSample.shipmentDocumentsId, id);
  assert.equal(next.mock.calls.length, 2);

  t.mock.method(Sample, "findOne", () => ({ select: async () => null }));
  t.mock.method(Sample.prototype, "save", async function () { return this; });
  const sampleResponse = {
    status(code) { this.code = code; return this; },
    json(body) { this.body = body; },
  };
  Object.assign(newSample.body, {
    brand: "Sample Brand",
    code: "NEW-SAMPLE",
    name: "New Sample",
    shipment: [{
      ...shipment,
      quantity: 1,
      stuffed_by: { id: "shipped_by_vendor", name: "Shipped By Vendor" },
    }],
  });
  await createSample(newSample, sampleResponse);
  assert.equal(sampleResponse.code, 201, JSON.stringify(sampleResponse.body));
  assert.equal(String(sampleResponse.body.data.shipment[0].documents_id), id);

  const edited = preserveShipmentDocumentReferences(
    [{ _id: id, documents_id: user._id }],
    [{ _id: id }, { _id: "new" }],
  );
  assert.equal(edited[0].documents_id, user._id);
  assert.equal(edited[1].documents_id, undefined);
});

test("downloads require access to the shipments sharing the documents", async (t) => {
  const file = { key: "packing-key", content_type: "application/pdf", name: "packing.pdf" };
  t.mock.method(ShipmentDocuments, "findById", () => fakeQuery({ packing_list: file }));
  const sign = t.mock.method(storage, "getSignedObjectUrl", async () => "https://files.example/packing");
  const orders = t.mock.method(Order, "exists", async (query) => query.$nor ? null : { _id: id });
  const samples = t.mock.method(Sample, "exists", async () => null);
  const res = {
    status(code) { this.code = code; return this; },
    json() {},
    set() { return this; },
    redirect(url) { this.url = url; },
  };
  const req = { params: { id, type: "packing_list" }, user };
  await download(req, res);
  assert.equal(res.url, "https://files.example/packing");
  assert.equal(sign.mock.calls[0].arguments[1].download, true);

  req.user = { ...user, allowed_vendors: ["Visible Vendor"] };
  samples.mock.mockImplementation(async (query) => query.$nor ? { _id: id } : null);
  await download(req, res);
  assert.equal(res.code, 404);
  assert.equal(sign.mock.calls.length, 1);
  assert.ok(orders.mock.calls.some(({ arguments: [query] }) => query.$nor));
});

test("bulk shipping item weights prefer inspected values and fall back to saved item measurements", async (t) => {
  const entry = (item_code) => ({ item: { item_code }, order: null });
  const rows = ["INSPECTED", "PIS", "MASTER", "MISSING"].map(entry);
  t.mock.method(QC, "aggregate", (pipeline) => ({
    allowDiskUse: async () => pipeline.some((stage) => stage.$facet) ? [{ data: rows }] : [],
  }));
  const size = (net_weight) => ({ L: 20, B: 20, H: 20, net_weight });
  t.mock.method(Item, "find", () => fakeQuery([
    { code: "INSPECTED", inspected_item_sizes: [size(2.25), size(1.5)], pis_item_sizes: [size(10)] },
    { code: "PIS", inspected_item_sizes: [size(0)], pis_item_sizes: [size(2.5)], timber_cft: 0.5 },
    { code: "MASTER", master_item_sizes: [size(4)] },
  ]));
  const res = { status(code) { this.code = code; return this; }, json(body) { this.body = body; } };
  await getQCList({ user, query: { include_net_weight: "1", include_timber_cft: "1" } }, res);
  assert.deepEqual(res.body.data.map(({ item }) => item.net_weight), [3.75, 2.5, 4, null]);
  assert.equal(res.body.data[1].item.timber_cft, 0.5);
});
