const assert = require("node:assert/strict");
const test = require("node:test");
const XLSX = require("xlsx");

const Order = require("../models/order.model");
const Item = require("../models/item.model");
const QC = require("../models/qc.model");
const Vendor = require("../models/vendor.model");
const {
  exportOrdersDb,
  getOrdersByFiltersDb,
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
  status(statusCode) {
    this.statusCode = statusCode;
    return this;
  },
  json(body) {
    this.body = body;
    return this;
  },
  setHeader() {},
  send(body) {
    this.body = body;
    return this;
  },
});

test("item-code filters retain the matched PO's combined status", async (t) => {
  const matchedLine = {
    order_id: "PO-1",
    brand: "Giga",
    vendor: "Vendor",
    quantity: 10,
    item: { item_code: "ITEM-1" },
    shipment: [],
    qc_record: { quantities: { qc_passed: 10 } },
  };
  const allPoLines = [
    matchedLine,
    {
      ...matchedLine,
      item: { item_code: "ITEM-2" },
      qc_record: { quantities: { qc_passed: 0 } },
    },
  ];
  const findResults = [[matchedLine], allPoLines];

  t.mock.method(Order, "find", () => asQuery(findResults.shift() || []));
  t.mock.method(Item, "find", () => asQuery([]));

  const res = response();
  await getOrdersByFiltersDb({
    query: { po_bucket: "all", item_code: "ITEM-1" },
    user: { role: "admin", allowed_brands: [], allowed_vendors: ["all"] },
  }, res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.data[0].items, 2);
  assert.equal(res.body.data[0].totalStatus, "Pending");
});

test("Open Orders totals use inspected item packing before PIS, even on pending lines", async (t) => {
  const orderLine = {
    order_id: "PO-1",
    brand: "Giga",
    vendor: "Vendor",
    quantity: 10,
    total_po_cbm: 99,
    qc_record: { quantities: { qc_passed: 0 } },
  };
  const items = [
    { code: "ITEM-1", inspectedHeight: 40, pisHeight: 25, shipment: [{ quantity: 2 }] },
    { code: "ITEM-2", inspectedHeight: 0, pisHeight: 20, shipment: [] },
    { code: "ITEM-3", inspectedHeight: 0, pisHeight: 0, shipment: [] },
  ];
  const box = (height) => ({ remark: "box", L: 100, B: 100, H: height });
  t.mock.method(Order, "find", () => asQuery(items.map(({ code, shipment }) => ({
    ...orderLine,
    item: { item_code: code },
    shipment,
  }))));
  t.mock.method(Item, "find", () => asQuery(items.map(({ code, inspectedHeight, pisHeight }) => ({
    code,
    inspected_box_sizes: [box(inspectedHeight)],
    pis_box_sizes: [box(pisHeight)],
  }))));

  const res = response();
  await getOrdersByFiltersDb({
    query: { po_bucket: "open" },
    user: { role: "admin", allowed_brands: [], allowed_vendors: ["all"] },
  }, res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.data[0].total_cbm, 6);
  assert.equal(res.body.data[0].total_pending_cbm, 5.2);
});

test("country filters limit the order list and vendor options", async (t) => {
  let match;
  let vendorMatch;
  t.mock.method(Vendor, "find", (query) => {
    vendorMatch = query;
    return {
      select() { return this; },
      lean: async () => [],
    };
  });
  t.mock.method(Order, "find", (query) => {
    match = query;
    return asQuery([]);
  });

  const res = response();
  await getOrdersByFiltersDb({
    query: { po_bucket: "all", country: "India" },
    user: { role: "admin", allowed_brands: [], allowed_vendors: ["all"] },
  }, res);

  assert.equal(res.statusCode, 200);
  assert.equal(vendorMatch.country.source, "^\\s*India\\s*$");
  const countryMatch = (match.$and || [match]).find(
    (entry) => entry["vendor.country"],
  );
  assert.equal(countryMatch["vendor.country"].source, "^\\s*India\\s*$");
  assert.deepEqual(res.body.filters.vendors, []);
});

test("Orders CSV exports vendor names, part sizes, weights, and per-item CBM", async (t) => {
  t.mock.method(Order, "find", () => asQuery([{
    order_id: "PO-1",
    brand: "Giga",
    vendor: { name: "Vendor A", country: "India" },
    quantity: 10,
    status: "Pending",
    item: { item_code: "ITEM-1", description: "Item" },
    shipment: [],
  }]));
  t.mock.method(Item, "find", () => asQuery([{
    code: "ITEM-1",
    pis_item_sizes: [
      { remark: "Base", L: 25, B: 10, H: 55, net_weight: 4 },
      { remark: "Top", L: 60, B: 50, H: 3, net_weight: 8 },
    ],
    cbm: { calculated_pis_total: "0.15", calculated_inspected_total: "0.18" },
  }]));

  const res = response();
  await exportOrdersDb({
    query: { format: "csv" },
    user: { role: "admin", allowed_brands: [], allowed_vendors: ["all"] },
  }, res);

  assert.equal(res.statusCode, 200);
  const workbook = XLSX.read(res.body, { type: "string" });
  const [row] = XLSX.utils.sheet_to_json(workbook.Sheets[workbook.SheetNames[0]]);
  assert.equal(row.Vendor, "Vendor A");
  assert.equal(row["PIS Item Top Size (cm)"], "60 x 50 x 3");
  assert.equal(row["PIS Item Base Size (cm)"], "25 x 10 x 55");
  assert.equal(row["PIS Item Top Net Weight (kg)"], 8);
  assert.equal(row["Inspected CBM"], 0.18);
  assert.equal(row["PIS CBM"], 0.15);
});

test("All Orders XLSX applies its country filter and exports item measurements", async (t) => {
  const sourceOrder = {
    _id: "507f1f77bcf86cd799439011",
    order_id: "PO-1",
    brand: "Giga",
    vendor: { name: "Vendor A", country: "China" },
    quantity: 10,
    status: "Pending",
    item: { item_code: "ITEM-1", description: "Item" },
    shipment: [],
  };
  const findResults = [[sourceOrder], [sourceOrder]];
  let vendorMatch;

  t.mock.method(Vendor, "find", (query) => {
    vendorMatch = query;
    return { select() { return this; }, lean: async () => [] };
  });
  t.mock.method(Order, "find", () => asQuery(findResults.shift() || []));
  t.mock.method(Item, "find", () => asQuery([{
    code: "ITEM-1",
    inspected_box_sizes: [{ remark: "Top", L: 70, B: 60, H: 10, gross_weight: 4 }],
    pis_box_sizes: [
      { box_type: "inner", L: 10, B: 10, H: 10, item_count_in_inner: 2 },
      { box_type: "master", L: 40, B: 30, H: 20, box_count_in_master: 4 },
    ],
  }]));
  t.mock.method(QC, "find", () => asQuery([]));

  const res = response();
  await exportOrdersDb({
    query: { format: "xlsx", po_bucket: "all", country: "China" },
    user: { role: "admin", allowed_brands: [], allowed_vendors: ["all"] },
  }, res);

  assert.equal(res.statusCode, 200);
  assert.equal(vendorMatch.country.source, "^\\s*China\\s*$");
  const workbook = XLSX.read(res.body, { type: "buffer" });
  const [row] = XLSX.utils.sheet_to_json(workbook.Sheets.Sheet1);
  assert.equal(row.Vendor, "Vendor A");
  assert.equal(row["Inspected Box Top Size (cm)"], "70 x 60 x 10");
  assert.equal(row["Inspected Box Top Gross Weight (kg)"], 4);
  assert.equal(row["PIS Box Master Size (cm)"], "40 x 30 x 20");
  assert.equal(row["Inspected CBM"], 0.042);
  assert.equal(row["PIS CBM"], 0.003);
});
