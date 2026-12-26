const assert = require("node:assert/strict");
const test = require("node:test");
const Order = require("../models/order.model");
const QC = require("../models/qc.model");
const User = require("../models/user.model");
const Vendor = require("../models/vendor.model");
const { getQcAlignmentOrders } = require("../controllers/qc.controller");

const ALLOWED_QC_ID = "507f1f77bcf86cd799439011";
const OTHER_QC_ID = "507f1f77bcf86cd799439012";
const OLD_USER_ID = "507f1f77bcf86cd799439013";

const createResponse = () => ({
  statusCode: 200,
  headers: {},
  body: null,
  set(name, value) { this.headers[name] = value; },
  status(code) { this.statusCode = code; return this; },
  json(body) { this.body = body; return this; },
});

test("getQcAlignmentOrders returns open-only filter options, request status filtering, and QC metadata", async (t) => {
  const prevAllowed = process.env.first_inspection_allowed_users;
  process.env.first_inspection_allowed_users = ALLOWED_QC_ID;
  t.after(() => {
    if (prevAllowed === undefined) delete process.env.first_inspection_allowed_users;
    else process.env.first_inspection_allowed_users = prevAllowed;
  });

  const pipelines = [];
  const openLineUnaligned = {
    _id: "ord-1",
    order_id: "PO-101",
    order_date: new Date("2026-11-20T00:00:00Z"),
    item: { item_code: "ITEM-NEW", description: "New table" },
    vendor: { name: "Alpha Exports", country: "India" },
    brand: "By Boo",
    quantity: 20,
    ETD: new Date("2026-12-20T00:00:00Z"),
    revised_ETD: new Date("2026-12-28T00:00:00Z"),
    days_since_etd: -3,
    status: "Pending",
    qc: null,
  };
  const openLineRequested = {
    _id: "ord-2",
    order_id: "PO-102",
    order_date: new Date("2026-12-01T00:00:00Z"),
    item: { item_code: "ITEM-PASS", description: "Repeat chair" },
    vendor: { name: "Beta Woods", country: "India" },
    brand: "Eleonora",
    quantity: 10,
    ETD: new Date("2026-12-22T00:00:00Z"),
    revised_ETD: null,
    days_since_etd: 3,
    status: "Partial Shipped",
    qc: {
      _id: "qc-2",
      request_type: "AQL",
      request_date: "2026-12-24",
      inspector: OLD_USER_ID,
      quantities: { qc_passed: 4, quantity_requested: 6 },
      request_history: [
        {
          _id: "req-2",
          request_date: "2026-12-24",
          request_type: "AQL",
          quantity_requested: 6,
          inspector: OLD_USER_ID,
          status: "open",
        },
      ],
      inspection_record: [],
    },
  };

  t.mock.method(Vendor, "find", () => ({
    select() { return this; },
    lean: async () => [],
  }));
  t.mock.method(Order, "aggregate", async (pipeline) => {
    pipelines.push(pipeline);
    const hasFacet = pipeline.some((stage) => stage.$facet?.vendors);
    if (hasFacet) {
      return [{
        vendors: [{ _id: { name: "Alpha Exports" } }, { _id: { name: "Beta Woods" } }],
        brands: [{ _id: "By Boo" }, { _id: "Eleonora" }],
      }];
    }
    const usesDataFacet = pipeline.some((stage) => stage.$facet?.rows);
    if (usesDataFacet) {
      return [{
        rows: [openLineUnaligned, openLineRequested],
        total: [{ count: 2 }],
      }];
    }
    return [openLineUnaligned, openLineRequested];
  });
  t.mock.method(QC, "distinct", async () => ["ITEM-PASS"]);
  t.mock.method(User, "find", (filter) => ({
    select() { return this; },
    sort() { return this; },
    lean: async () => (
      filter?.role === "QC"
        ? [
            { _id: ALLOWED_QC_ID, name: "Allowed QC", role: "QC" },
            { _id: OTHER_QC_ID, name: "Other QC", role: "QC" },
          ]
        : [{ _id: OLD_USER_ID, name: "Former QC" }]
    ),
  }));

  const allRes = createResponse();
  await getQcAlignmentOrders({ query: { limit: "50" }, user: { role: "admin" } }, allRes);
  assert.equal(allRes.statusCode, 200);
  assert.equal(allRes.headers["Cache-Control"], "private, no-store");
  assert.deepEqual(allRes.body.vendors, ["Alpha Exports", "Beta Woods"]);
  assert.deepEqual(allRes.body.brands, ["By Boo", "Eleonora"]);
  assert.deepEqual(allRes.body.first_inspection_inspectors, [ALLOWED_QC_ID]);
  assert.equal(allRes.body.pagination.limit, 50);
  assert.equal(allRes.body.pagination.totalRecords, 2);

  // Verify the options aggregation filters out lines with open_quantity <= 0
  const optionsPipeline = pipelines.find((pipeline) => pipeline.some((stage) => stage.$facet?.vendors));
  assert.ok(optionsPipeline.some((stage) => stage.$match?.open_quantity?.$gt === 0));
  const dataPipeline = pipelines.find((pipeline) => pipeline.some((stage) => stage.$facet?.rows));
  const pageStages = dataPipeline.find((stage) => stage.$facet?.rows).$facet.rows;
  assert.equal(pageStages[0].$sort.days_since_etd, -1);
  assert.equal(pageStages[1].$skip, 0);

  const [newRow, repeatRow] = allRes.body.data;
  assert.equal(newRow.first_inspection, true);
  assert.equal(newRow.has_open_request, false);
  assert.equal(newRow.vendor_country, "India");
  assert.equal(newRow.order_date, "2026-11-20");
  assert.equal(newRow.revised_ETD, "2026-12-28");
  assert.equal(newRow.days_until_etd, 3);
  assert.equal(newRow.delay_days, 0);
  assert.equal(newRow.latest_request, null);

  assert.equal(repeatRow.first_inspection, false);
  assert.equal(repeatRow.has_open_request, true);
  assert.equal(repeatRow.passed_quantity, 4);
  assert.equal(repeatRow.open_quantity, 6);
  assert.equal(repeatRow.qc_id, "qc-2");
  assert.equal(repeatRow.request_type, "AQL");
  assert.equal(repeatRow.days_until_etd, 0);
  assert.equal(repeatRow.delay_days, 3);
  assert.equal(repeatRow.latest_request.inspector_name, "Former QC");

  const openOnlyRes = createResponse();
  await getQcAlignmentOrders({ query: { request_status: "open_request" }, user: { role: "admin" } }, openOnlyRes);
  assert.deepEqual(openOnlyRes.body.data.map((row) => row.order_id), ["PO-102"]);
  assert.equal(openOnlyRes.body.pagination.totalRecords, 1);

  const unalignedRes = createResponse();
  await getQcAlignmentOrders({ query: { request_status: "unaligned" }, user: { role: "admin" } }, unalignedRes);
  assert.deepEqual(unalignedRes.body.data.map((row) => row.order_id), ["PO-101"]);
  assert.equal(unalignedRes.body.pagination.totalRecords, 1);
});
