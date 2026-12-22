const test = require("node:test");
const assert = require("node:assert/strict");
const { Types } = require("mongoose");
const replicaSet = require("./helpers/labelReplicaSet");
const Order = require("../models/order.model");
const OrderEditLog = require("../models/orderEditLog.model");
const QC = require("../models/qc.model");
const Vendor = require("../models/vendor.model");
const Brand = require("../models/brand.model");
const Upload = require("../models/orderReferenceUpload.model");
const wasabi = require("../services/wasabiStorage.service");
const documents = require("../services/orderReferenceDocuments.service");
const { createOrdersManually, editCompleteOrder, getManualOrderPo, getOrderById } = require("../controllers/order.controller");

const request = async (handler, user, body, id, query = {}) => {
  const res = {
    statusCode: 200,
    set() { return this; },
    status(code) { this.statusCode = code; return this; },
    json(data) { this.data = data; },
  };
  await handler({ user, body, params: { id }, query }, res);
  return res;
};

test("commits private reference batches to a PO and preserves history through order changes", { timeout: 90_000 }, async (t) => {
  const replica = await replicaSet();
  t.after(replica.close);

  const files = new Map();
  const copies = [];
  let failingSource;
  t.mock.method(wasabi, "isConfigured", () => true);
  t.mock.method(wasabi, "getPresignedUploadUrl", async (key) => key);
  t.mock.method(wasabi, "getObjectMetadata", async (key) => files.get(key) || { exists: false });
  t.mock.method(wasabi, "copyObject", async (source, target, etag) => {
    assert.equal(etag, files.get(source).etag);
    if (source === failingSource) throw new Error("test Wasabi copy failure");
    assert.match(target, /^order-reference-documents\/files\//);
    copies.push(target);
    files.set(target, files.get(source));
  });
  t.mock.method(wasabi, "getSignedObjectUrl", async (key, options) => ({ key, ...options }));
  t.mock.method(wasabi, "deleteObjectPrefix", async (prefix) => {
    for (const key of files.keys()) if (key.startsWith(prefix)) files.delete(key);
  });
  for (const name of ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "GOOGLE_REFRESH_TOKEN"]) {
    const before = process.env[name];
    delete process.env[name];
    t.after(() => { if (before !== undefined) process.env[name] = before; });
  }

  const owner = { _id: new Types.ObjectId(), name: "Uploader", role: "user", allowed_vendors: ["all"] };
  const manager = { ...owner, _id: new Types.ObjectId(), name: "Manager", role: "product manager" };
  const viewer = { ...owner, _id: new Types.ObjectId(), role: "viewer" };
  const giga = (await Brand.collection.insertOne({ name: "Giga" })).insertedId;
  const otherBrand = (await Brand.collection.insertOne({ name: "Other" })).insertedId;
  const vendor = await Vendor.create({ name: "Main vendor", brands: [{ brand_id: giga, brand_name: "Giga" }] });
  const otherVendor = await Vendor.create({
    name: "Other vendor",
    brands: [{ brand_id: otherBrand, brand_name: "Other" }, { brand_id: giga, brand_name: "Giga" }],
  });
  const po = { order_id: "PO-REFERENCE", brand: "Giga", vendor: vendor.name, order_date: "2026-10-01", ETD: "2026-11-01" };
  const items = [{ item_code: "REF-1", description: "Chair", quantity: 1 }, { item_code: "REF-2", description: "Table", quantity: 2 }];
  const save = (body) => request(createOrdersManually, owner, { po, items, ...body });
  const prepare = (names, orderRow, target = po) => documents.prepareUpload({
    user: owner, po: target, orderRow, files: names.map((name) => ({ name, size: 5 })),
  });
  const put = (upload, count = upload.files.length) => {
    for (const entry of upload.files.slice(0, count)) {
      files.set(entry.upload_url, { exists: true, contentType: entry.headers["Content-Type"], size: 5, etag: "etag" });
    }
  };

  assert.equal((await save()).statusCode, 400);
  assert.equal(await Order.countDocuments({ order_id: po.order_id }), 0);
  await assert.rejects(prepare(["bad.html"]), { statusCode: 400 });
  await assert.rejects(prepare(Array(11).fill("many.pdf")), { statusCode: 400 });
  await assert.rejects(documents.prepareUpload({
    user: owner, po, files: [{ name: "large.pdf", size: 50 * 1024 * 1024 + 1 }],
  }), { statusCode: 400 });

  const manual = await prepare(["one.pdf", "two.xlsx", "three.png"]);
  const uploadBody = { reference_document_upload_id: String(manual.upload_id) };
  put(manual, 2);
  assert.equal((await save(uploadBody)).data.code, "REFERENCE_UPLOAD_INCOMPLETE");
  assert.equal(copies.length, 0);
  assert.equal(await Order.countDocuments({ order_id: po.order_id }), 0);
  put(manual);
  const reminderId = new Types.ObjectId();
  await Order.create({
    ...po, order_id: "PREVIOUS-PO", item: { item_code: "REF-1" }, quantity: 1,
    reminders: [{ _id: reminderId, type: "admin", comment: "Check dimensions" }],
  });
  assert.equal((await save(uploadBody)).data.code, "PENDING_ADMIN_REMINDERS");
  assert.equal(copies.length, 0);
  const acknowledged = { ...uploadBody, acknowledged_admin_reminder_ids: [String(reminderId)] };

  const insertMany = Order.insertMany;
  const failInsert = t.mock.method(Order, "insertMany", async (...args) => {
    await insertMany.apply(Order, args);
    throw new Error("test failure after insertion");
  });
  assert.equal((await save(acknowledged)).statusCode, 500);
  failInsert.mock.restore();
  assert.equal(await Order.countDocuments({ order_id: po.order_id }), 0);
  assert.equal((await Upload.findById(manual.upload_id)).state, "ready");
  const created = await save(acknowledged);
  assert.equal(created.statusCode, 201, JSON.stringify(created.data));
  assert.equal(created.data.inserted_count, 2);
  assert.equal((await save(acknowledged)).statusCode, 200);
  assert.equal(copies.length, 3);

  const rows = await Order.find({ order_id: po.order_id }).sort({ "item.item_code": 1 }).lean();
  const [first, second] = rows;
  assert.equal(rows.length, 2);
  assert.ok(rows.every((row) => !("order_reference_documents" in row)));
  const response = await request(getOrderById, owner, null, po.order_id);
  assert.equal(response.statusCode, 200);
  assert.ok(response.data.every((row) => !("order_reference_documents" in row)));

  const group = await documents.groupKey(first);
  const later = await prepare(["later.docx"], second._id);
  put(later);
  await assert.rejects(documents.appendBatch(first._id, later.upload_id, owner), { statusCode: 409 });
  await documents.appendBatch(second._id, later.upload_id, owner);
  await documents.appendBatch(second._id, later.upload_id, owner);
  const batches = await documents.listBatches(group, owner);
  assert.deepEqual(batches.map((batch) => batch.files.length), [1, 3]);
  assert.deepEqual(batches.map((batch) => batch.uploader), ["Uploader", "Uploader"]);
  assert.ok(batches.every((batch) => batch.can_comment));
  assert.equal(copies.length, 4);

  const pdf = batches[1].files[0];
  const office = batches[0].files[0];
  assert.equal(pdf.can_preview, true);
  assert.equal(office.can_preview, false);
  assert.equal((await documents.fileLink(group, pdf._id, false)).download, false);
  assert.equal((await documents.fileLink(group, office._id, false)).download, true);
  assert.equal((await documents.addComment(group, pdf._id, " Looks good ", owner)).text, "Looks good");
  assert.equal((await documents.addComment(group, pdf._id, "Approved", manager)).author.name, "Manager");
  await assert.rejects(documents.addComment(group, pdf._id, "Cannot post", viewer), { statusCode: 403 });
  await assert.rejects(documents.addComment(group, pdf._id, " ", manager), { statusCode: 400 });

  const extra = await prepare(["manual-add.pdf"]);
  put(extra);
  const extended = await save({
    items: [{ item_code: "REF-3", description: "Desk", quantity: 1 }],
    reference_document_upload_id: String(extra.upload_id),
  });
  assert.equal(extended.statusCode, 201, JSON.stringify(extended.data));
  assert.equal((await documents.listBatches(group, manager)).length, 3);

  const duplicatePo = await Order.create({ ...po, vendor: otherVendor.name, item: { item_code: "REF-4" }, quantity: 1 });
  const duplicateGroup = await documents.groupKey(duplicatePo);
  assert.deepEqual(await documents.listBatches(duplicateGroup, manager), []);
  await assert.rejects(documents.fileLink(duplicateGroup, pdf._id, false), { statusCode: 404 });
  const scopedOwner = { ...owner, allowed_vendors: [vendor.name] };
  await assert.rejects(documents.activeOrder(duplicatePo._id, scopedOwner), { statusCode: 404 });

  const lookup = await request(getManualOrderPo, owner, null, null, { order_id: po.order_id.toLowerCase() });
  assert.equal(lookup.statusCode, 200, JSON.stringify(lookup.data));
  assert.equal(lookup.data.groups.length, 2);
  const scopedLookup = await request(getManualOrderPo, scopedOwner, null, null, { order_id: po.order_id });
  assert.equal(scopedLookup.data.groups.length, 1);
  const manualGroup = scopedLookup.data.groups[0];
  assert.equal(manualGroup.vendor, vendor.name);
  assert.equal(manualGroup.brand, po.brand);
  assert.equal(manualGroup.has_reference_documents, true);
  assert.equal(manualGroup.items.length, 3);
  const noReferenceGroup = lookup.data.groups.find((entry) => entry.vendor === otherVendor.name);
  assert.equal(noReferenceGroup.has_reference_documents, false);
  const missingReference = await save({
    po: { ...po, vendor: otherVendor.name }, items: [], existing_group_id: noReferenceGroup.id,
    request_id: String(new Types.ObjectId()),
    quantity_additions: [{ id: String(duplicatePo._id), expected_quantity: 1, quantity: 1 }],
  });
  assert.equal(missingReference.statusCode, 400);
  assert.equal((await Order.findById(duplicatePo._id)).quantity, 1);
  const newReference = await prepare(["legacy-addition.pdf"], null, { ...po, vendor: otherVendor.name });
  put(newReference);
  const legacyAddition = await save({
    po: { ...po, vendor: otherVendor.name }, items: [], existing_group_id: noReferenceGroup.id,
    request_id: String(new Types.ObjectId()), reference_document_upload_id: String(newReference.upload_id),
    quantity_additions: [{ id: String(duplicatePo._id), expected_quantity: 1, quantity: 1 }],
  });
  assert.equal(legacyAddition.statusCode, 200, JSON.stringify(legacyAddition.data));
  assert.equal(legacyAddition.data.updated_count, 1);
  assert.equal((await documents.listBatches(duplicateGroup, manager)).length, 1);

  const qc = await QC.create({
    order: first._id, order_meta: { order_id: po.order_id, brand: po.brand, vendor: vendor.name },
    item: { item_code: first.item.item_code, description: first.item.description },
    request_date: "2026-10-02", last_inspected_date: "2026-10-02", createdBy: owner._id,
    quantities: { client_demand: 1, quantity_requested: 1, qc_checked: 1, qc_passed: 1 },
  });
  const shipmentId = new Types.ObjectId();
  await Order.updateOne({ _id: first._id }, { $set: {
    status: "Shipped", qc_record: qc._id,
    shipment: [{ _id: shipmentId, container: "SHIP-1", quantity: 1, pending: 0 }],
  } });
  const addition = {
    existing_group_id: manualGroup.id,
    request_id: String(new Types.ObjectId()),
    quantity_additions: [{ id: String(first._id), expected_quantity: 1, quantity: 2 }],
    items: [{ item_code: "REF-6", description: "Lamp", quantity: 4 }],
  };
  const result = await save(addition);
  assert.equal(result.statusCode, 201, JSON.stringify(result.data));
  assert.equal(result.data.updated_count, 1);
  assert.equal(result.data.inserted_count, 1);
  const repeated = await save(addition);
  assert.equal(repeated.statusCode, 200, JSON.stringify(repeated.data));
  assert.equal(repeated.data.updated_count, 1);
  assert.equal(await Order.countDocuments({ order_id: po.order_id, "item.item_code": "REF-6" }), 1);
  const reopened = await Order.findById(first._id).lean();
  assert.equal(reopened.quantity, 3);
  assert.notEqual(reopened.status, "Shipped");
  assert.equal(String(reopened.shipment[0]._id), String(shipmentId));
  assert.equal(reopened.shipment[0].quantity, 1);
  assert.equal(reopened.shipment[0].pending, 2);
  const nextQc = await QC.findById(qc._id).lean();
  assert.equal(nextQc.quantities.client_demand, 3);
  assert.equal(nextQc.quantities.pending, 2);
  assert.equal(nextQc.quantities.qc_passed, 1);
  assert.equal(await OrderEditLog.countDocuments({ order_row: first._id, "changes.field": "Quantity" }), 1);
  assert.equal((await documents.listBatches(group, manager)).length, 3);
  const stale = await save({ ...addition, request_id: String(new Types.ObjectId()), items: [] });
  assert.equal(stale.statusCode, 409);
  assert.equal(stale.data.code, "MANUAL_PO_CHANGED");
  assert.equal((await Order.findById(first._id)).quantity, 3);

  const concurrent = { ...addition, items: [{ item_code: "REF-7", description: "Stool", quantity: 1 }], quantity_additions: [] };
  const competing = await Promise.all([1, 2].map(() => save({
    ...concurrent, request_id: String(new Types.ObjectId()),
  })));
  assert.deepEqual(competing.map((response) => response.statusCode).sort(), [201, 409]);
  assert.equal(await Order.countDocuments({ order_id: po.order_id, "item.item_code": "REF-7" }), 1);

  const failedAddition = { ...addition, request_id: String(new Types.ObjectId()),
    items: [{ item_code: "REF-8", description: "Sofa", quantity: 1 }],
    quantity_additions: [{ id: String(first._id), expected_quantity: 3, quantity: 2 }],
  };
  const failAddedRows = t.mock.method(Order, "insertMany", async () => { throw new Error("test addition rollback"); });
  assert.equal((await save(failedAddition)).statusCode, 500);
  failAddedRows.mock.restore();
  assert.equal((await Order.findById(first._id)).quantity, 3);
  assert.equal((await QC.findById(qc._id)).quantities.client_demand, 3);
  assert.equal(await OrderEditLog.countDocuments({ order_row: first._id, "changes.field": "Quantity" }), 1);

  await Order.updateOne({ _id: first._id }, { $set: { archived: true } });
  await assert.rejects(documents.activeOrder(first._id, owner), { statusCode: 404 });
  assert.equal((await documents.listBatches(group, manager))[2].files[0].comments.length, 2);

  const edited = await request(editCompleteOrder, scopedOwner, { order_id: "RENAMED-PO" }, String(second._id));
  assert.equal(edited.statusCode, 200, JSON.stringify(edited.data));
  const moved = await documents.activeOrder(second._id, owner);
  const movedGroup = await documents.groupKey(moved);
  assert.deepEqual(await documents.listBatches(group, owner), []);
  assert.equal((await documents.listBatches(movedGroup, owner)).length, 3);
  assert.equal((await documents.activeOrder(duplicatePo._id, owner)).order_id, po.order_id);

  const reassigned = await request(editCompleteOrder, manager, {
    brand: "Other", vendor: otherVendor.name,
  }, String(second._id));
  assert.equal(reassigned.statusCode, 200, JSON.stringify(reassigned.data));
  await assert.rejects(documents.activeOrder(second._id, { ...owner, allowed_brands: [{ name: "Giga" }] }), { statusCode: 404 });
  const reassignedGroup = await documents.groupKey(await documents.activeOrder(second._id, manager));
  assert.equal((await documents.listBatches(reassignedGroup, manager)).length, 3);

  const abandoned = await prepare(["abandoned.pdf", "partly-finalized.pdf"]);
  put(abandoned);
  failingSource = abandoned.files[0].upload_url;
  await assert.rejects(documents.insertManualOrders([
    { ...po, item: { item_code: "REF-5" }, quantity: 1 },
  ], [abandoned.upload_id], owner), /test Wasabi copy failure/);
  assert.equal((await Upload.findById(abandoned.upload_id)).state, "open");
  assert.equal(await Order.countDocuments({ "item.item_code": "REF-5" }), 0);
  await Upload.updateMany({}, { $set: { expires_at: new Date(0) } });
  await documents.cleanupExpiredUploads();
  assert.equal(await Upload.countDocuments(), 0);
  assert.ok([...files.keys()].every((key) => key.includes("/files/")));
  assert.equal(files.size, 6);
});
