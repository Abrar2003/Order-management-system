const test = require("node:test");
const assert = require("node:assert/strict");
const Item = require("../models/item.model");
const Order = require("../models/order.model");
const QC = require("../models/qc.model");
const OrderEditLog = require("../models/orderEditLog.model");
const { getOrderItemHistory } = require("../services/orderItemHistory.service");
const { __test__: { applyOrderSnapshot } } = require("../services/itemSync");
const orderController = require("../controllers/order.controller");
const orderRouter = require("../routers/orders.routes");

const ROW_ID = "64e000000000000000000001";
const OTHER_ID = "64e000000000000000000002";
const admin = { role: "admin", brand_scope: "all" };
const at = (day) => new Date(Date.UTC(2026, 10, day));
const asQuery = (value) => ({ populate() { return this; }, select() { return this; }, sort() { return this; }, lean: async () => value });
const change = (field, before, after) => ({ field, before, after });
const log = (day, item_code, changes, overrides = {}) => ({
  _id: String(day), createdAt: at(day), order_id: "PO-1", item_code, brand: "Giga", vendor: "Jodhana",
  edited_by_name: "Nikita", remarks: ["Edited fields: Description.", "Updated for buyer."], changes, ...overrides,
});
const order = (item_code, description, fields = {}) => ({
  _id: ROW_ID, createdAt: at(5), order_id: "PO-1", brand: "Giga", vendor: "Jodhana",
  item: { item_code, description }, ...fields,
});
const itemCorrection = (day, before, after) => ({
  source: "item_update", timestamp: at(day), actor: { name: "Catalog editor" },
  before: { description: before }, after: { description: after },
});
const correctedItem = {
  code: "A", name: "Oatmeal cabinet", description: "Oatmeal cabinet",
  update_history: [
    itemCorrection(10, "Beige cabinet", "Pantone cabinet"),
    { source: "item_file_upload", after: { name: "Unrelated file" } },
    itemCorrection(12, "Pantone cabinet", "Oatmeal cabinet"),
  ],
};
const response = () => ({ status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } });

const mockLogs = (t, logs, otherOrders = [], item = null) => {
  t.mock.method(Item, "findOne", () => asQuery(item));
  t.mock.method(OrderEditLog, "find", (match) => asQuery(logs.filter((entry) => {
    if (match.order_row) return entry.order_row === match.order_row;
    return entry.createdAt >= match.createdAt.$gte && (
      match.$or[0].order_id.test(entry.order_id) || entry.changes.some(
        ({ field, before }) => field === "Order ID" && match.$or[1].changes.$elemMatch.before.test(before),
      )
    );
  })));
  t.mock.method(Order, "find", (match) => asQuery(otherOrders.filter((row) => match.order_id.test(row.order_id))));
};

test("the Orders response displays recorded item corrections and keeps the saved PO descriptions", async (t) => {
  const rows = [order("A", "Beige cabinet"), order("A", "PO-specific text"), order("B", "Unmatched item")];
  t.mock.method(Order, "find", () => asQuery(rows));
  t.mock.method(Item, "find", () => asQuery([correctedItem]));
  const res = response();

  await orderController.getOrderById({ params: { id: "PO-1" }, user: admin }, res);

  assert.equal(res.code, 200);
  assert.deepEqual(res.body.map((row) => row.item_display_description), ["Oatmeal cabinet", "PO-specific text", "Unmatched item"]);
  assert.equal(res.body[0].item.description, "Beige cabinet");
});

test("Orders CBM prefers Item inspected packing by availability and deducts shipments at the same rate", async (t) => {
  const pisBoxes = [{ remark: "box", L: 100, B: 100, H: 25 }];
  const measuredBoxes = [{ remark: "box", L: 100, B: 100, H: 40 }];
  const recordedBoxes = [{ remark: "box", L: 100, B: 40, H: 100 }];
  const sizeAudit = (before, after, qcId) => ({
    changed_fields: ["inspected_box_sizes"],
    before: { inspected_box_sizes: before },
    after: { inspected_box_sizes: after },
    metadata: { qc_id: qcId },
  });
  const sourceAudit = sizeAudit([], recordedBoxes, ROW_ID);
  const rows = [
    order("A", "Cabinet", { status: "Pending", quantity: 10 }),
    order("A", "Cabinet", { status: "Partial Shipped", quantity: 10, shipment: [{ quantity: 4 }] }),
    order("B", "Chair", { status: "Inspection Done", quantity: 10, qc_record: { inspection_record: ["visit-1"] } }),
    order("C", "Table", { status: "Pending", quantity: 10 }),
    order("D", "Desk", { status: "Pending", quantity: 10 }),
  ];
  t.mock.method(Order, "find", () => asQuery(rows));
  t.mock.method(Item, "find", () => asQuery([
    { code: "A", pis_box_sizes: pisBoxes, inspected_box_sizes: measuredBoxes, update_history: [
      sourceAudit,
      sizeAudit(recordedBoxes, [{ ...recordedBoxes[0], gross_weight: 3 }], OTHER_ID),
    ] },
    { code: "B", pis_box_sizes: pisBoxes, inspected_box_sizes: [{ remark: "box", L: 100, B: 100, H: 0 }] },
    { code: "C", inspected_box_sizes: pisBoxes, update_history: [sourceAudit, sizeAudit(measuredBoxes, pisBoxes)] },
    { code: "D", inspected_box_sizes: pisBoxes, update_history: [sourceAudit] },
  ]));
  t.mock.method(QC, "find", ({ $and: [query, scope] }) => {
    assert.deepEqual(query._id.$in, [ROW_ID]);
    assert.equal(scope["order_meta.brand"].test("Giga"), true);
    assert.equal(scope["order_meta.brand"].test("By Boo"), false);
    return asQuery([{ _id: ROW_ID, order_meta: { order_id: "SOURCE-PO" } }]);
  });
  const res = response();

  await orderController.getOrderById({ params: { id: "PO-1" }, user: { role: "user", brand_scope: "giga" } }, res);

  assert.equal(res.code, 200);
  assert.deepEqual(res.body.map(({ cbm_summary: { source, per_item, total, packing }, pending_cbm }) => (
    { source, per_item, total, pending_cbm, sourcePo: packing?.source_po }
  )), [
    { source: "inspected_box", per_item: 0.4, total: 4, pending_cbm: 4, sourcePo: "SOURCE-PO" },
    { source: "inspected_box", per_item: 0.4, total: 4, pending_cbm: 2.4, sourcePo: "SOURCE-PO" },
    { source: "pis_box", per_item: 0.25, total: 2.5, pending_cbm: 2.5, sourcePo: undefined },
    { source: "inspected_box", per_item: 0.25, total: 2.5, pending_cbm: 2.5, sourcePo: null },
    { source: "inspected_box", per_item: 0.25, total: 2.5, pending_cbm: 2.5, sourcePo: null },
  ]);
});

test("description history includes catalog corrections ahead of the original order value", async (t) => {
  mockLogs(t, [log(6, "A", [change("Description", "Not Set", "Beige cabinet")], { order_row: ROW_ID })], [], correctedItem);

  const history = await getOrderItemHistory(order("A", "Beige cabinet"), admin);

  assert.deepEqual(history.description.map(({ before, after }) => [before, after]), [
    ["Pantone cabinet", "Oatmeal cabinet"], ["Beige cabinet", "Pantone cabinet"], ["Not Set", "Beige cabinet"],
  ]);
  assert.equal(history.description[0].updated_by_name, "Catalog editor");
  assert.deepEqual(history.description[0].remarks, ["Description updated in Items."]);
});

test("syncing an old order description preserves the catalog correction unless explicitly edited", () => {
  const item = { ...correctedItem, vendors: [], source: {} };
  const orderRow = order("A", "Beige cabinet");
  applyOrderSnapshot(item, orderRow);
  assert.equal(item.description, "Oatmeal cabinet");
  assert.equal(item.name, "Oatmeal cabinet");
  assert.equal(item.source.from_orders, true);

  applyOrderSnapshot(item, orderRow, true);
  assert.equal(item.description, "Beige cabinet");
});

test("follows legacy creation, repeated code changes and a PO rename, with separate field histories", async (t) => {
  mockLogs(t, [
    log(14, "C", [change("Description", "Dining chair", "Not Set")], { order_row: ROW_ID, order_id: "PO-2" }),
    log(13, "C", [change("Order ID", "PO-1", "PO-2")], { order_row: ROW_ID, order_id: "PO-2" }),
    log(12, "C", [change("Item Code", "B", "C")]),
    log(11, "Z", [change("Description", "Other item", "Other edit")]),
    log(10, "B", [change("Description", "Chair", "Dining chair")]),
    log(9, "B", [change("Item Code", "A", "B")]),
    log(6, "A", [change("Order ID", "Not Set", "PO-1"), change("Item Code", "Not Set", "A"), change("Description", "Not Set", "Chair")]),
    log(4, "A", [change("Description", "Unrelated", "Chair")]),
  ]);

  const history = await getOrderItemHistory(order("C", "", { order_id: "PO-2" }), admin);
  assert.deepEqual(history.item_code.map(({ before, after }) => [before, after]), [["B", "C"], ["A", "B"], ["Not Set", "A"]]);
  assert.deepEqual(history.description.map(({ before, after }) => [before, after]), [["Dining chair", "Not Set"], ["Chair", "Dining chair"], ["Not Set", "Chair"]]);
  assert.equal(history.description[0].updated_by_name, "Nikita");
  assert.deepEqual(history.description[0].updated_at, at(14));
  assert.deepEqual(history.description[0].remarks, ["Updated for buyer."]);
});

test("skips ambiguous legacy entries for a reused code and retains entries tied to the requested row", async (t) => {
  mockLogs(t, [
    log(12, "A", [change("Description", "Chair", "Dining chair")], { order_row: ROW_ID }),
    log(11, "A", [change("Description", "Other", "Chair")], { order_row: OTHER_ID }),
    log(9, "A", [change("Description", "Legacy", "Chair")]),
  ], [order("A", "Chair", { _id: OTHER_ID, createdAt: at(7), archived: true })]);

  const history = await getOrderItemHistory(order("A", "Dining chair"), admin);
  assert.deepEqual(history.item_code, []);
  assert.deepEqual(history.description.map(({ id }) => id), ["12"]);
});

test("blocks Viewer access and scopes the order row before querying history", async (t) => {
  const route = orderRouter.stack.find(({ route }) => route?.path === "/:id/item-history").route;
  const viewerRes = response();
  route.stack[1].handle({ user: { role: "viewer" } }, viewerRes, () => assert.fail("Viewer permitted"));
  assert.equal(viewerRes.code, 403);

  t.mock.method(Order, "findOne", (match) => {
    const [rowMatch, { brand }] = match.$and;
    assert.equal(rowMatch._id, ROW_ID);
    assert.equal(brand.test("Giga"), true);
    assert.equal(brand.test("By Boo"), false);
    return asQuery(null);
  });
  t.mock.method(OrderEditLog, "find", () => assert.fail("History queried for an inaccessible row"));
  const res = response();
  await orderController.getOrderItemHistory({ params: { id: ROW_ID }, user: { role: "user", brand_scope: "giga" } }, res);
  assert.equal(res.code, 404);
});
