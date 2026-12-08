const assert = require("node:assert/strict");
const test = require("node:test");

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

test("orders export writes the vendor name from a vendor snapshot", async (t) => {
  t.mock.method(Order, "find", () => asQuery([{
    order_id: "PO-1",
    brand: "Giga",
    vendor: { name: "Vendor A", country: "India" },
    quantity: 10,
    status: "Pending",
    item: { item_code: "ITEM-1", description: "Item" },
    shipment: [],
  }]));

  const res = response();
  await exportOrdersDb({
    query: { format: "csv" },
    user: { role: "admin", allowed_brands: [], allowed_vendors: ["all"] },
  }, res);

  assert.equal(res.statusCode, 200);
  assert.match(res.body, /Vendor A/);
  assert.doesNotMatch(res.body, /\[object Object\]/);
});

test("all-orders export applies its country filter", async (t) => {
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
  t.mock.method(Item, "find", () => asQuery([]));
  t.mock.method(QC, "find", () => asQuery([]));

  const res = response();
  await exportOrdersDb({
    query: { format: "csv", po_bucket: "all", country: "China" },
    user: { role: "admin", allowed_brands: [], allowed_vendors: ["all"] },
  }, res);

  assert.equal(res.statusCode, 200);
  assert.equal(vendorMatch.country.source, "^\\s*China\\s*$");
  assert.match(res.body, /Vendor A/);
});
