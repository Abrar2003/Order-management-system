const assert = require("node:assert/strict");
const test = require("node:test");
const Item = require("../models/item.model");
const Order = require("../models/order.model");
const QC = require("../models/qc.model");
const Test = require("../models/tests.model");
const { getItems, getItemDetails } = require("../controllers/item.controller");

const inspector = "507f1f77bcf86cd799439011";
const vendor = { vendor_id: "507f1f77bcf86cd799439021", name: "Vendor A" };
const qcUser = { role: "QC", _id: inspector, qc_vendor_scope: [vendor] };
const resolvedQc = {
  _id: "qc-closed",
  type: "qc",
  status: "resolved",
  comment: "Verify artwork",
  createdAt: "2026-11-28T08:00:00Z",
  resolvedAt: "2026-11-29T08:00:00Z",
  resolved_by: { name: "Inspector" },
};
const openAdmin = { _id: "admin-open", type: "admin", status: "pending", createdAt: "2026-11-29T08:00:00Z" };
const order = (code, reminders, extra = {}) => ({ item: { item_code: code }, reminders, ...extra });
const reply = () => ({
  status(statusCode) { this.statusCode = statusCode; return this; },
  json(body) { this.body = body; return this; },
});

test("only admins and managers can edit or delete reminders inside their data scope", async (t) => {
  const { changeOrderReminder } = require("../controllers/qc.controller");
  const reminderId = "507f1f77bcf86cd799439031";
  const updates = [];
  t.mock.method(Order, "updateOne", async (match, update) => {
    assert.match(JSON.stringify(match), /Vendor A/);
    assert.match(JSON.stringify(match), new RegExp(reminderId));
    updates.push(update);
    return { matchedCount: 1 };
  });
  for (const [role, method, comment, expected] of [
    ["QC", "DELETE", undefined, 403],
    ["manager", "PATCH", "   ", 400],
    ["manager", "PATCH", " Revised reminder ", 200],
    ["admin", "DELETE", undefined, 200],
  ]) {
    const res = reply();
    await changeOrderReminder({
      method, params: { reminderId }, body: { comment }, user: { role, allowed_vendors: [vendor] },
    }, res);
    assert.equal(res.statusCode ?? 200, expected);
  }
  assert.equal(updates.length, 2);
  assert.equal(updates[0].$set["reminders.$.comment"], "Revised reminder");
  assert.deepEqual(updates[1].$pull, { reminders: { _id: reminderId } });
});

test("item reminder filters count matches before pagination and retain both tags for mixed items", async (t) => {
  const items = ["NO-NOTES", "OPEN", "BOTH.1", "CLOSED"].map((code) => ({ code }));
  const orders = [
    order("OPEN", [{ comment: "Legacy note without type or status" }]),
    order(" both.1 ", [resolvedQc]),
    order("BOTH.1", [openAdmin]),
    order("CLOSED", [resolvedQc]),
  ];
  t.mock.method(Order, "find", ({ $and }) => {
    assert.notEqual($and[0].archived?.$ne, undefined);
    const matches = $and[0]["item.item_code"]?.$in;
    return { select() { return this; }, lean: async () => orders.filter(({ item }) => !matches || matches.some((code) => code.test(item.item_code))) };
  });
  const matchingItems = (match) => items.filter(({ code }) => !match.code || match.code.$in.some((pattern) => pattern.test(code)));
  t.mock.method(Item, "find", (match) => ({
    sort() { return this; }, skip(value) { this.start = value; return this; },
    limit(value) { this.end = this.start + value; return this; },
    async lean() { return matchingItems(match).slice(this.start, this.end); },
  }));
  t.mock.method(Item, "countDocuments", async (match) => matchingItems(match).length);
  t.mock.method(Item, "distinct", async () => []);
  t.mock.method(QC, "find", () => ({ select() { return this; }, lean: async () => [] }));

  for (const [status, total, page, expected] of [
    ["all", 4, 3, "BOTH.1"], ["any", 3, 2, "BOTH.1"],
    ["open", 2, 2, "BOTH.1"], ["closed", 2, 1, "BOTH.1"],
  ]) {
    const res = reply();
    await getItems({ query: { reminder_status: status, page, limit: 1 }, user: { role: "manager" } }, res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.pagination.totalRecords, total);
    assert.equal(res.body.data[0].code, expected);
    assert.deepEqual(res.body.data[0].reminder_counts, { open: 1, closed: 1 });
  }
});

test("item details show the latest Drop Test, archived PO status, and scoped reminders", async (t) => {
  const failedTest = { request_key: "history:active", test: "drop-test", test_version: "1", result: "fail" };
  const orders = [
    order("ITEM.1", [], {
      order_id: "PO-3",
      qc_record: { request_date: "2026-11-27" },
    }),
    order("ITEM.1", [resolvedQc, openAdmin], {
      order_id: "PO-1",
      qc_record: {
        inspector,
        request_history: [{ _id: "active", request_date: "2026-11-28" }],
        test_runs: [failedTest],
      },
    }),
    order("ITEM.1", [{ ...openAdmin, _id: "archived" }], {
      order_id: "PO-2", quantity: 40, archived: true, status: "Cancelled",
      qc_record: { request_date: "2026-11-29" },
    }),
  ];
  t.mock.method(Item, "findOne", () => ({ select() { return this; }, lean: async () => ({ code: "ITEM.1", claim_percentage: 6 }) }));
  t.mock.method(Order, "find", (match) => ({
    select() { return this; }, populate() { return this; }, sort() { return this; },
    lean: async () => JSON.stringify(match).includes("reminders.0")
      ? orders.filter((entry) => !entry.archived && entry.reminders.length)
      : orders,
  }));
  t.mock.method(QC, "distinct", async () => ["507f1f77bcf86cd799439031"]);
  t.mock.method(QC, "aggregate", async () => []);
  t.mock.method(Test, "find", () => ({ select() { return this; }, lean: async () => [{ _id: "drop-test", version: "1" }] }));
  let assigned = true;
  t.mock.method(Order, "distinct", async (field, match) => {
    assert.equal(field, "item.item_code");
    assert.match(JSON.stringify(match), new RegExp(vendor.vendor_id));
    return assigned ? ["ITEM.1"] : [];
  });

  for (const [user, expected] of [
    [{ role: "admin" }, ["admin-open", "qc-closed"]],
    [qcUser, ["qc-closed"]],
    [{ ...qcUser, _id: "507f1f77bcf86cd799439012" }, []],
    [{ role: "viewer" }, []],
  ]) {
    const res = reply();
    await getItemDetails({ params: { itemCode: "ITEM.1" }, user }, res);
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body.data.orders.map(({ po, current_status }) => [po, current_status]), [
      ["PO-3", "Pending"],
      ["PO-1", "Pending"],
      ["PO-2", "Archived"],
    ]);
    assert.deepEqual(res.body.data.drop_test, { result: "fail", missing_test_ids: [], waiver: null });
    assert.deepEqual(res.body.data.reminders.map(({ _id }) => _id), expected);
    if (expected.includes(resolvedQc._id)) {
      const closed = res.body.data.reminders.at(-1);
      assert.equal(closed.order_id, "PO-1");
      assert.equal(closed.resolvedAt, resolvedQc.resolvedAt);
      assert.deepEqual(closed.resolved_by, resolvedQc.resolved_by);
    }
  }

  const { findItemReminderCounts } = require("../services/orderReminder.service");
  assert.deepEqual((await findItemReminderCounts({ user: qcUser })).get("item.1"), { open: 0, closed: 1 });
  assigned = false;
  assert.equal((await findItemReminderCounts({ user: qcUser })).size, 0);
});
