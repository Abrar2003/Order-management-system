const assert = require("node:assert/strict");
const { test } = require("node:test");
const { Types } = require("mongoose");
const Brand = require("../models/brand.model");
const Order = require("../models/order.model");
const Vendor = require("../models/vendor.model");
const { resolveVendorFromInput } = require("../helpers/vendorRef");
const { assertBrandVendorAssociations } = require("../services/userDataAccess.service");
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

test("a merged vendor name and ID resolve to the surviving vendor for brand validation", async (t) => {
  const formerId = new Types.ObjectId();
  const survivingId = new Types.ObjectId();
  const brand = { _id: new Types.ObjectId(), name: "Giga" };
  const vendor = {
    _id: survivingId,
    name: "Canonical Vendor",
    country: "China",
    vendor_code: [{ brand: "Giga", code: "123" }],
    merge_aliases: [{ vendor_id: formerId, name: "Former Vendor" }],
  };

  t.mock.method(Brand, "find", () => query([brand]));
  t.mock.method(Order, "aggregate", async () => []);
  t.mock.method(Vendor, "find", () => query([vendor]));
  t.mock.method(Vendor, "findOne", (filter) => {
    assert.equal(filter.deleted_at, null);
    assert.ok(filter.$or.some((clause) => clause["merge_aliases.vendor_id"] === String(formerId)));
    return query(vendor);
  });

  const expected = { vendor_id: survivingId, name: vendor.name, country: vendor.country };
  assert.deepEqual(await resolveVendorFromInput("former   vendor"), expected);
  assert.deepEqual(await resolveVendorFromInput(String(formerId)), expected);
  await assertBrandVendorAssociations([{ brand: "Giga", vendor: "Former Vendor" }]);
  await assertBrandVendorAssociations([{ brand: "Giga", vendor: String(formerId) }]);
  await assert.rejects(
    assertBrandVendorAssociations([{ brand: "Other Brand", vendor: "Former Vendor" }]),
    { statusCode: 400 },
  );

  const listed = response();
  await getVendors({ user: { role: "admin" } }, listed);
  assert.equal(listed.code, 200);
  assert.deepEqual(listed.body.data.map((vendor) => ({ name: vendor.name, aliases: vendor.name_aliases })), [
    { name: "Canonical Vendor", aliases: ["Former Vendor"] },
  ]);
});
