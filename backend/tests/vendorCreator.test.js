const assert = require("node:assert/strict");
const { test } = require("node:test");
const { Types } = require("mongoose");
const Brand = require("../models/brand.model");
const Order = require("../models/order.model");
const Vendor = require("../models/vendor.model");
const { createVendor, getVendors, updateVendor } = require("../controllers/vendor.controller");

const query = (rows) => ({
  select() { return this; },
  sort() { return this; },
  lean: async () => rows,
});

const response = () => ({
  status(code) { this.code = code; return this; },
  json(body) { this.body = body; return this; },
});

test("vendor creation tracks the authenticated user and later edits preserve that creator", async (t) => {
  const creator = { _id: new Types.ObjectId(), name: "Creator", role: "admin" };
  const editor = { _id: new Types.ObjectId(), name: "Editor", role: "admin" };
  const forgedCreator = { user: editor._id, name: "Forged creator" };
  const body = { name: "New vendor", country: "India", vendor_code: [{ brand: "Giga", code: "123" }] };
  const legacy = { _id: new Types.ObjectId(), name: "Legacy vendor" };
  let stored;

  t.mock.method(Brand, "find", () => query([{ _id: new Types.ObjectId(), name: "Giga" }]));
  t.mock.method(Order, "aggregate", async () => []);
  t.mock.method(Vendor, "findOne", () => query(null));
  t.mock.method(Vendor, "find", () => query([stored, legacy]));
  t.mock.method(Vendor, "findById", async () => Vendor.hydrate(stored));
  t.mock.method(Vendor.collection, "insertOne", async (doc) => {
    stored = doc;
    return { acknowledged: true, insertedId: doc._id };
  });
  t.mock.method(Vendor.collection, "updateOne", async (_filter, update) => {
    Object.assign(stored, update.$set);
    return { acknowledged: true, matchedCount: 1 };
  });

  const created = response();
  await createVendor({ body: { ...body, created_by: forgedCreator }, user: creator }, created);
  assert.equal(created.code, 201);
  const expectedCreator = { user: creator._id, name: creator.name };
  assert.deepEqual(stored.created_by, expectedCreator);
  assert.deepEqual(created.body.data.created_by, expectedCreator);

  const persisted = Vendor.hydrate(stored);
  persisted.created_by = forgedCreator;
  persisted.set("created_by.user", forgedCreator.user);
  persisted.created_by.name = forgedCreator.name;
  assert.deepEqual(persisted.toObject().created_by, expectedCreator);

  const edited = response();
  await updateVendor({
    params: { id: String(stored._id) },
    body: { ...body, phone: "12345", created_by: forgedCreator },
    user: editor,
  }, edited);
  assert.equal(edited.code, 200);
  assert.equal(stored.phone, "12345");
  assert.deepEqual(stored.created_by, expectedCreator);
  assert.deepEqual(edited.body.data.created_by, expectedCreator);

  const listed = response();
  await getVendors({ user: editor }, listed);
  assert.equal(listed.code, 200);
  assert.deepEqual(listed.body.data.find((row) => row.name === body.name).created_by, expectedCreator);
  assert.equal(listed.body.data.find((row) => row.name === legacy.name).created_by, null);
});
