const assert = require("node:assert/strict");
const test = require("node:test");
const { Types } = require("mongoose");
const replicaSet = require("./helpers/labelReplicaSet");
const Order = require("../models/order.model");
const QC = require("../models/qc.model");
const Inspection = require("../models/inspection.model");
const Inspector = require("../models/inspector.model");
const Item = require("../models/item.model");
const User = require("../models/user.model");
const Vendor = require("../models/vendor.model");
const { getQCById, deleteInspectionRecord, markGoodsNotReady, updateQC } = require("../controllers/qc.controller");

const oid = () => new Types.ObjectId();
const admin = { _id: oid(), role: "admin", name: "Test admin" };
const previous = { _id: oid(), role: "QC", name: "Previous inspector" };
const assigned = { _id: oid(), role: "QC", name: "Assigned inspector" };
const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
const vendor = { vendor_id: oid(), name: "Test vendor" };
const response = () => ({ statusCode: 200, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } });

const seedQc = async ({ requests = 1, links = [0], shipped = 0, requestDate = today } = {}) => {
  const _id = oid();
  const orderId = oid();
  const orderMeta = { order_id: String(orderId), brand: "Giga", vendor };
  const item = { item_code: String(_id), description: "QC fixture" };
  const history = Array.from({ length: requests }, (_, index) => ({
    _id: oid(), request_date: requestDate, request_type: "FULL", quantity_requested: 10,
    inspector: index === requests - 1 ? assigned._id : previous._id,
    status: "open", createdBy: admin._id, createdAt: new Date(1000 + index * 2000),
  }));
  const inspections = links.map((index) => ({
    _id: oid(), qc: _id, request_history_id: history[index]._id, inspector: history[index].inspector,
    inspection_date: requestDate, requested_date: requestDate, status: "pending", vendor_requested: 10,
    checked: 0, passed: 0, rejected: 0, labels_added: [], createdBy: admin._id,
  }));
  await Order.collection.insertOne({
    _id: orderId, ...orderMeta, item, quantity: 10, qc_record: _id, total_po_cbm: 4,
    status: shipped === 10 ? "Shipped" : shipped > 0 ? "Partial Shipped" : "Under Inspection",
    shipment: shipped > 0 ? [{ container: "QC-SHIPMENT", quantity: shipped }] : [],
  });
  await QC.collection.insertOne({
    _id, order: orderId, order_meta: orderMeta, item, inspector: assigned._id, request_date: requestDate,
    createdBy: admin._id,
    request_type: "FULL", last_inspected_date: requestDate, inspection_dates: [],
    quantities: { client_demand: 10, quantity_requested: 10, pending: 10 },
    request_history: history, inspection_record: inspections.map((entry) => entry._id),
  });
  if (inspections.length) await Inspection.collection.insertMany(inspections);
  return { qcId: _id, orderId, history, inspections };
};

const read = async (qcId, user = admin) => {
  const res = response();
  await getQCById({ params: { id: String(qcId) }, user, get: () => "localhost", protocol: "http" }, res);
  return res;
};

const remove = async (record, user = admin) => {
  const res = response();
  await deleteInspectionRecord({ params: { id: String(record.qc), recordId: String(record._id) }, user }, res);
  return res;
};

test("QC request identity and deletion on a disposable MongoDB replica set", async (t) => {
  const db = await replicaSet();
  t.after(db.close);
  await User.collection.insertMany([admin, previous, assigned]);
  await Vendor.collection.insertOne({ _id: vendor.vendor_id, name: vendor.name, country: "India", is_active: true });

  await t.test("same-day reassignment uses the saved current request even when the earlier inspection is missing", async () => {
    const { qcId, history } = await seedQc({ requests: 2, links: [1] });
    const detail = await read(qcId, assigned);
    assert.equal(detail.statusCode, 200, detail.body?.message);
    assert.equal(String(detail.body.data.latest_request_history_id), String(history[1]._id));
    assert.equal(detail.body.data.current_request_actions.can_update, true);
    assert.equal(detail.body.data.current_request_actions.can_run_tests, true);
    assert.equal(detail.body.data.inspection_record.length, 1);

    const stale = response();
    await updateQC({ params: { id: String(qcId) }, body: { request_history_id: String(history[0]._id) },
      user: assigned, get: () => undefined }, stale);
    assert.equal(stale.statusCode, 409, stale.body?.message);
    assert.equal(stale.body.code, "QC_REQUEST_CHANGED");
  });

  await t.test("older Goods Not Ready forms work for the assigned inspector and explicit stale IDs still fail", async () => {
    const { qcId, history, inspections } = await seedQc({ requests: 2, links: [1] });
    const submit = async (user, body = {}) => {
      const res = response();
      await markGoodsNotReady({ params: { id: String(qcId) }, body: { reason: "Materials unavailable", ...body }, user }, res);
      return res;
    };

    for (const request_history_id of [null, String(history[0]._id)]) {
      const stale = await submit(assigned, { request_history_id });
      assert.equal(stale.statusCode, 409);
      assert.equal(stale.body.code, "QC_REQUEST_CHANGED");
    }
    assert.equal((await submit(previous)).statusCode, 403);
    assert.equal((await Inspection.findById(inspections[0]._id).lean()).status, "pending");

    const legacy = await submit(assigned);
    assert.equal(legacy.statusCode, 200, legacy.body?.message);
    const inspection = await Inspection.findById(inspections[0]._id).lean();
    assert.equal(inspection.status, "goods not ready");
    assert.equal(String(inspection.request_history_id), String(history[1]._id));
    assert.equal(inspection.goods_not_ready.reason, "Materials unavailable");
  });

  await t.test("QC can open and save yesterday's request, including forms without a request ID", async () => {
    const requestDay = new Date(`${today}T00:00:00Z`);
    requestDay.setUTCDate(requestDay.getUTCDate() - 1);
    const requestDate = requestDay.toISOString().slice(0, 10);
    const { qcId } = await seedQc({ requestDate });
    const detail = await read(qcId, assigned);
    assert.equal(detail.statusCode, 200, detail.body?.message);
    assert.equal(detail.body.data.current_request_actions.can_update, true);
    await Item.collection.insertOne({ code: String(qcId), barcode_exempted: true, brand: "Giga", vendors: [vendor] });
    const res = response();
    await updateQC({ params: { id: String(qcId) }, body: {
      remarks: "Saved from an older tab",
      last_inspected_date: requestDate,
      qc_checked: 1,
      qc_passed: 0,
      qc_rejected: 0,
      vendor_provision: 1,
      inspected_item_sizes: [{ L: 10, B: 10, H: 10, net_weight: 1 }],
      inspected_box_sizes: [{ L: 12, B: 12, H: 12, gross_weight: 2 }],
    },
      user: assigned, get: () => undefined }, res);
    assert.equal(res.statusCode, 200, res.body?.message);
    assert.equal((await QC.findById(qcId).lean()).remarks, "Saved from an older tab");
  });

  await t.test("deleting one inspection preserves a request still linked to another inspection", async () => {
    const { qcId, inspections, history } = await seedQc({ links: [0, 0] });
    const result = await remove(inspections[0]);
    assert.equal(result.statusCode, 200, result.body?.message);
    assert.equal(result.body.deleted_request_history_id, null);
    assert.equal(await Inspection.exists({ _id: inspections[0]._id }), null);
    for (const user of [admin, assigned]) {
      const detail = await read(qcId, user);
      assert.equal(detail.statusCode, 200, detail.body?.message);
      assert.deepEqual(detail.body.data.inspection_record.map(({ _id }) => String(_id)), [String(inspections[1]._id)]);
      assert.equal(String(detail.body.data.latest_request_history_id), String(history[0]._id));
    }
  });

  await t.test("deleting a pending inspection with no labels skips the inspector label history rebuild", async (subtest) => {
    const { qcId, inspections, history } = await seedQc({ requests: 2, links: [0, 1] });
    await Inspection.collection.updateOne({ _id: inspections[0]._id }, {
      $set: { status: "Inspection Done", checked: 6, passed: 5, rejected: 1, vendor_offered: 6, labels_added: [101] },
    });
    await Inspector.collection.insertOne({ user: assigned._id });
    const saveInspector = subtest.mock.method(Inspector.prototype, "save", async () => {
      throw new Error("Unexpected label history rebuild");
    });
    subtest.mock.method(console, "error", () => {});

    const result = await remove(inspections[1]);
    assert.equal(result.statusCode, 200, result.body?.message);
    assert.equal(saveInspector.mock.callCount(), 0);
    assert.equal(result.body.deleted_request_history_id, String(history[1]._id));

    const detail = await read(qcId);
    assert.equal(detail.statusCode, 200, detail.body?.message);
    assert.deepEqual(detail.body.data.inspection_record.map(({ _id }) => String(_id)), [String(inspections[0]._id)]);
    assert.equal(String(detail.body.data.latest_request_history_id), String(history[0]._id));
    assert.equal(detail.body.data.quantities.qc_passed, 5);
    assert.deepEqual(detail.body.data.labels, [101]);
  });

  await t.test("deleting an inspection removes its entry from the inspector label history", async () => {
    for (const labelsAdded of [[102], []]) {
      const { inspections: [inspection] } = await seedQc();
      await Inspection.collection.updateOne({ _id: inspection._id }, { $set: { labels_added: labelsAdded } });
      await Inspector.collection.updateOne({ user: assigned._id }, {
        $set: {
          used_labels: [102],
          label_used_history: [{ _id: oid(), inspection_record: inspection._id, qc: inspection.qc, labels: [102] }],
        },
      });

      const result = await remove(inspection);
      assert.equal(result.statusCode, 200, result.body?.message);
      const inspector = await Inspector.findOne({ user: assigned._id }).lean();
      assert.deepEqual(inspector.used_labels, []);
      assert.deepEqual(inspector.label_used_history, []);
    }
  });

  await t.test("deleting an unlinked inspection removes its uniquely matched legacy request", async () => {
    const { qcId, inspections, history } = await seedQc({ requests: 2, links: [0, 1] });
    await Inspection.collection.updateOne({ _id: inspections[1]._id }, { $unset: { request_history_id: "" } });

    const result = await remove(inspections[1]);
    assert.equal(result.statusCode, 200, result.body?.message);
    assert.equal(result.body.deleted_request_history_id, String(history[1]._id));

    const detail = await read(qcId);
    assert.equal(detail.statusCode, 200, detail.body?.message);
    assert.deepEqual(detail.body.data.request_history.map(({ _id }) => String(_id)), [String(history[0]._id)]);
  });

  await t.test("deleting an unlinked inspection preserves requests when the legacy match is ambiguous", async () => {
    const { qcId, inspections } = await seedQc({ requests: 2, links: [1] });
    await Inspection.collection.updateOne({ _id: inspections[0]._id }, { $unset: { request_history_id: "" } });
    await QC.collection.updateOne({ _id: qcId }, { $set: { "request_history.0.inspector": assigned._id } });

    const result = await remove(inspections[0]);
    assert.equal(result.statusCode, 200, result.body?.message);
    assert.equal(result.body.deleted_request_history_id, null);
    assert.equal((await read(qcId)).body.data.request_history.length, 2);
  });

  await t.test("deleting the last inspection preserves existing shipment status and CBM", async () => {
    for (const [quantity, expected] of [[3, "Partial Shipped"], [10, "Shipped"]]) {
      const { qcId, orderId, inspections } = await seedQc({ shipped: quantity });
      const result = await remove(inspections[0]);
      assert.equal(result.statusCode, 200, result.body?.message);
      assert.equal(result.body.qc_deleted, true);
      assert.equal((await read(qcId)).statusCode, 404);
      const order = await Order.findById(orderId).lean();
      assert.equal(order.qc_record, null);
      assert.equal(order.status, expected);
      assert.equal(order.total_po_cbm, 4);
      assert.equal(order.shipment[0].quantity, quantity);
    }
  });

  await t.test("deleting the only inspection preserves a separate open request", async () => {
    const { qcId, history, inspections } = await seedQc({ requests: 2, links: [0] });
    const result = await remove(inspections[0]);
    assert.equal(result.statusCode, 200, result.body?.message);
    assert.equal(result.body.deleted_request_history_id, String(history[0]._id));
    const detail = await read(qcId);
    assert.equal(detail.statusCode, 200, detail.body?.message);
    assert.equal(String(detail.body.data.latest_request_history_id), String(history[1]._id));
    assert.equal(detail.body.data.inspection_record.length, 0);
  });

  await t.test("a failure updating the linked order rolls back the inspection deletion", async (subtest) => {
    const { qcId, orderId, inspections } = await seedQc();
    subtest.mock.method(Order.prototype, "save", async () => { throw new Error("Simulated write failure"); });
    subtest.mock.method(console, "error", () => {});
    const result = await remove(inspections[0]);
    assert.equal(result.statusCode, 500);
    assert.ok(await Inspection.exists({ _id: inspections[0]._id }));
    assert.ok(await QC.exists({ _id: qcId }));
    assert.ok(await Order.exists({ _id: orderId, qc_record: qcId }));
  });
});
