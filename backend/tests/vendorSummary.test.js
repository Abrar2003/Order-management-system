const assert = require("node:assert/strict");
const test = require("node:test");
const { PDFParse } = require("pdf-parse");

const Item = require("../models/item.model");
const Order = require("../models/order.model");
const QC = require("../models/qc.model");
const Vendor = require("../models/vendor.model");
const { closePdfRenderer } = require("../services/pdfRenderer");
const {
  exportOrdersByBrandAndStatus,
  getEtdCalendarOrders,
  getOrdersByBrandAndStatus,
  getTodayEtdOrdersByBrand,
  getVendorSummaryByBrand,
} = require("../controllers/order.controller");

const asQuery = (value) => ({
  select() { return this; },
  populate() { return this; },
  sort() { return this; },
  lean: async () => value,
});

const response = () => ({
  statusCode: 200,
  body: null,
  headers: {},
  status(statusCode) {
    this.statusCode = statusCode;
    return this;
  },
  json(body) {
    this.body = body;
    return this;
  },
  send(body) {
    this.body = body;
    return this;
  },
  attachment(filename) {
    this.headers["Content-Disposition"] = `attachment; filename="${filename}"`;
    return this;
  },
});

test("vendor summary packed count includes only fully inspected POs with no shipments", async (t) => {
  const poOneItem = {
    order_id: "PO-1",
    brand: "Brand",
    vendor: "Vendor",
    quantity: 10,
    item: { item_code: "ITEM-1" },
    shipment: [],
    qc_record: { quantities: { qc_passed: 10 } },
  };
  const orders = [
    poOneItem,
    {
      ...poOneItem,
      item: { item_code: "ITEM-2" },
      quantity: 5,
      qc_record: { quantities: { qc_passed: 5 } },
    },
    {
      ...poOneItem,
      order_id: "PO-2",
      item: { item_code: "ITEM-3" },
      qc_record: { quantities: { qc_passed: 9 } },
    },
    {
      ...poOneItem,
      order_id: "PO-3",
      item: { item_code: "ITEM-4" },
      shipment: [{ quantity: 1 }],
    },
    {
      ...poOneItem,
      order_id: "PO-4",
      item: { item_code: "ITEM-5" },
      shipment: [{ quantity: 10 }],
    },
  ];

  t.mock.method(Order, "find", () => asQuery(orders));
  t.mock.method(Item, "find", () => asQuery([]));
  t.mock.method(QC, "find", () => asQuery([]));

  const res = response();
  await getVendorSummaryByBrand({
    params: { brand: "Brand" },
    user: { role: "admin", allowed_brands: [], allowed_vendors: ["all"] },
  }, res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.data[0].totalPacked, 1);
});

test("all home order queries match the selected country, including legacy vendor records", async (t) => {
  const vendor = { _id: "vendor-1", name: "Vendor (India)" };
  const countryPattern = /^\s*India\s*$/i;
  t.mock.method(Vendor, "find", (match) => {
    assert.deepEqual(match, { country: countryPattern, deleted_at: null });
    return asQuery([vendor]);
  });

  const matches = [];
  t.mock.method(Order, "find", (match) => {
    matches.push(match);
    return asQuery(matches.length === 3 ? [{ order_id: "PO-1" }] : []);
  });
  const req = {
    params: { brand: "Brand" },
    query: { country: " India ", brand: "Brand", start: "2026-11-01", end: "2026-12-01" },
    user: { role: "admin", allowed_brands: [], allowed_vendors: ["all"] },
  };

  for (const handler of [getVendorSummaryByBrand, getTodayEtdOrdersByBrand, getEtdCalendarOrders]) {
    const res = response();
    await handler(req, res);
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body.data, []);
  }

  assert.equal(matches.length, 4);
  const [brandMatch, countryMatch] = matches[0].$and;
  assert.equal(brandMatch.brand, "Brand");
  assert.deepEqual(countryMatch.$or[0], { "vendor.country": countryPattern });
  assert.deepEqual(countryMatch.$or[1]["vendor.country"], { $in: [null, /^\s*$/] });
  assert.deepEqual(countryMatch.$or[1].$or, [
    { "vendor.vendor_id": { $in: [vendor._id] } },
    { "vendor.vendor_id": null, "vendor.name": { $in: [/^\s*Vendor \(India\)\s*$/i] } },
    { vendor: { $in: [/^\s*Vendor \(India\)\s*$/i] } },
  ]);
  assert.deepEqual(matches[1], matches[0]);
  assert.deepEqual(matches[2].$and[0], matches[0]);
  assert.deepEqual(matches[3].$and[0], matches[0]);
});

test("packed order filter excludes partially shipped POs", async (t) => {
  const order = {
    brand: "Brand",
    vendor: "Vendor",
    quantity: 10,
    shipment: [],
    qc_record: { quantities: { qc_passed: 10 } },
  };
  const orders = [
    {
      ...order,
      order_id: "PO-INSPECTED",
      item: { item_code: "ITEM-1", description: "Dining chair" },
    },
    {
      ...order,
      order_id: "PO-PARTIAL-SHIPPED",
      item: { item_code: "ITEM-2" },
      shipment: [{ quantity: 1 }],
    },
    {
      ...order,
      order_id: "PO-SHIPPED",
      item: { item_code: "ITEM-3" },
      shipment: [{ quantity: 10 }],
    },
  ];

  t.mock.method(Order, "find", () => asQuery(orders));
  t.mock.method(Item, "find", () => asQuery([]));
  t.mock.method(QC, "find", () => asQuery([]));

  const res = response();
  await getOrdersByBrandAndStatus({
    params: { brand: "Brand", vendor: "Vendor", status: "Packed" },
    query: {},
    user: { role: "admin", allowed_brands: [], allowed_vendors: ["all"] },
  }, res);

  assert.equal(res.statusCode, 200);
  assert.deepEqual(
    res.body.data.map((row) => row.order_id),
    ["PO-INSPECTED"],
  );
  assert.deepEqual(res.body.data[0].item_details, [
    { item_code: "ITEM-1", description: "Dining chair", quantity: 10, status: "Inspection Done", item_cbm: 0, cbm: 0 },
  ]);
});

test("brand order details and PDF share item and total CBM with inspected priority", async (t) => {
  t.after(closePdfRenderer);
  const line = (order_id, code, fields = {}) => ({
    order_id,
    brand: "Brand",
    vendor: "Vendor",
    quantity: 10,
    order_date: "2026-12-04",
    ETD: "2027-02-03",
    item: { item_code: code, description: `Description for ${code}` },
    ...fields,
  });
  t.mock.method(Order, "find", () => asQuery([
    line("0001", "INSPECTED", { shipment: [{ quantity: 2 }] }),
    line("0001", "PIS"),
    line("0001", "LEGACY"),
    line("0002", "UNKNOWN"),
    line("0003", "UNSELECTED"),
    line("0004", "SHIPPED", { shipment: [{ quantity: 10 }] }),
  ]));
  const box = (H) => [{ remark: "box", L: 100, B: 100, H }];
  t.mock.method(Item, "find", () => asQuery([
    { code: "INSPECTED", inspected_box_sizes: box(50), pis_box_sizes: box(25) },
    { code: "PIS", cbm: { calculated_inspected_total: "0" }, pis_box_sizes: box(25.6789) },
    { code: "LEGACY", cbm: { inspected_total: "0.2" }, pis_box_sizes: box(10) },
  ]));

  const req = {
    params: { brand: "Brand", vendor: "Vendor", status: "all" },
    query: {},
    body: { order_ids: ["0002", "0001"] },
    user: { role: "admin", allowed_brands: [], allowed_vendors: ["all"] },
  };

  const list = response();
  await getOrdersByBrandAndStatus(req, list);
  assert.equal(list.statusCode, 200);
  const po = list.body.data.find((row) => row.order_id === "0001");
  assert.equal(po.total_cbm, 9.56789);
  assert.deepEqual(po.item_details.map(({ item_code, item_cbm, cbm }) => [item_code, item_cbm, cbm]), [
    ["INSPECTED", 0.5, 5],
    ["PIS", 0.256789, 2.56789],
    ["LEGACY", 0.2, 2],
  ]);
  assert.equal(list.body.data.find((row) => row.order_id === "0002").item_details[0].item_cbm, 0);

  const res = response();
  await exportOrdersByBrandAndStatus(req, res);
  assert.equal(res.statusCode, 200);
  assert.match(res.headers["Content-Disposition"], /orders-by-brand\.pdf/);
  assert.equal(res.body.subarray(0, 4).toString(), "%PDF");

  const parser = new PDFParse({ data: res.body });
  t.after(() => parser.destroy());
  const { text } = await parser.getText();
  assert.match(text, /0002[\s\S]*UNKNOWN[\s\S]*0001[\s\S]*INSPECTED[\s\S]*PIS[\s\S]*LEGACY/);
  assert.doesNotMatch(text, /UNSELECTED|SHIPPED|Current Status/);
  assert.match(text, /0001\s+3\s+9\.57\s+8\.57\s+04\/12\/2026\s+03\/02\/2027/);
  assert.match(text, /Item Code\s+Description\s+Quantity\s+Item CBM\s+Total CBM/);
  assert.match(text, /Description for UNKNOWN\s+10\s+N\/A\s+N\/A/);
  assert.match(text, /Description for INSPECTED\s+10\s+0\.50\s+5\.00/);
  assert.match(text, /Description for PIS\s+10\s+0\.26\s+2\.57(?:\s|$)/);
  assert.match(text, /Description for LEGACY\s+10\s+0\.20\s+2\.00/);

  const empty = response();
  await exportOrdersByBrandAndStatus({ ...req, body: { order_ids: [] } }, empty);
  assert.equal(empty.statusCode, 400);

  const outsideFilter = response();
  await exportOrdersByBrandAndStatus({
    ...req,
    params: { ...req.params, status: "pending" },
    body: { order_ids: ["0002", "0004"] },
  }, outsideFilter);
  assert.equal(outsideFilter.statusCode, 409);
});
