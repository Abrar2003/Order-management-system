const assert = require("node:assert/strict");
const { randomBytes } = require("node:crypto");
const { once } = require("node:events");
const test = require("node:test");
const express = require("express");
const { Types } = require("mongoose");
const replicaSet = require("./helpers/labelReplicaSet");
const Order = require("../models/order.model");
const Sample = require("../models/sample.model");
const User = require("../models/user.model");
const Vendor = require("../models/vendor.model");
const storage = require("../services/wasabiStorage.service");
const { signAccessToken } = require("../services/authToken.service");
const ordersRouter = require("../routers/orders.routes");

test("container documents use scoped shipment records across bulk uploads, downloads, and container updates", { timeout: 60_000 }, async (t) => {
  const replica = await replicaSet();
  t.after(replica.close);
  t.mock.method(storage, "isConfigured", () => true);
  const objects = new Map();
  let failPackingList = true;
  let failReplacement = false;
  const upload = t.mock.method(storage, "uploadBuffer", async (file) => {
    if (failPackingList && file.key.endsWith("/packing_list")) {
      failPackingList = false;
      throw new Error("Transient document storage failure");
    }
    if (failReplacement && file.key.includes("/invoice/")) {
      failReplacement = false;
      throw new Error("Transient replacement storage failure");
    }
    objects.set(file.key, file);
  });
  t.mock.method(storage, "getSignedObjectUrl", async (key, options) => {
    assert.ok(objects.has(key));
    assert.equal(options.download, true);
    return `https://storage.example.test/${key}`;
  });
  const previousSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = randomBytes(32).toString("hex");
  t.after(() => {
    if (previousSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previousSecret;
  });

  const owner = { _id: new Types.ObjectId(), role: "admin", allowed_vendors: ["Main Vendor"] };
  const reader = { _id: new Types.ObjectId(), role: "user", allowed_vendors: ["Other Vendor"] };
  await User.collection.insertMany([owner, reader]);
  const mainVendor = await Vendor.create({ name: "Main Vendor" });
  const otherVendor = await Vendor.create({ name: "Other Vendor" });
  const container = "ABCD-123456-1";
  const shipped = { container, stuffing_date: "2026-10-01", quantity: 1 };
  const order = await Order.create({
    order_id: "PO-100", brand: "Giga", vendor: { vendor_id: mainVendor._id, name: mainVendor.name },
    item: { item_code: "ITEM-100" }, quantity: 1, status: "Shipped", shipment: [shipped],
  });
  const sample = await Sample.create({
    code: "SAMPLE-100", brand: "Giga", vendor: [{ vendor_id: mainVendor._id, name: mainVendor.name }],
    shipment: [shipped],
  });
  const otherOrder = await Order.create({
    order_id: "PO-200", brand: "Giga", vendor: { vendor_id: otherVendor._id, name: otherVendor.name },
    item: { item_code: "ITEM-200" }, quantity: 1, status: "Shipped",
    shipment: [{ ...shipped, _id: order.shipment[0]._id }],
  });

  const app = express();
  app.use(express.json());
  app.use("/orders", ordersRouter);
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const request = (path, { user = owner, ...options } = {}) =>
    fetch(`http://127.0.0.1:${server.address().port}/orders/containers${path}`, {
      ...options,
      redirect: "manual",
      headers: { authorization: `Bearer ${signAccessToken(user)}` },
    });

  const bulkUpload = (filename = "Faktúra.pdf", shipmentIds = [order.shipment[0]._id, sample.shipment[0]._id]) => {
    const body = new FormData();
    body.set("current_container", container);
    body.set("shipment_ids", JSON.stringify(shipmentIds));
    body.set("invoice_file", new Blob(["%PDF-1.7"]), filename);
    body.set("packing_list_file", new Blob(["sku,qty\n100,1"]), "packing.csv");
    return request("/documents", { method: "POST", body });
  };
  assert.equal((await bulkUpload("invoice.exe")).status, 400);
  assert.equal((await bulkUpload("invoice.pdf", [new Types.ObjectId()])).status, 404);
  assert.equal(upload.mock.callCount(), 0);
  const list = async (user) => {
    const response = await request("?include_item_details=true", { user });
    assert.equal(response.status, 200);
    return (await response.json()).data[0];
  };
  assert.equal((await bulkUpload()).status, 502);
  assert.equal((await list(owner)).documents.length, 0);
  assert.equal((await bulkUpload()).status, 204);
  assert.equal((await bulkUpload()).status, 204);
  assert.equal(upload.mock.callCount(), 4);

  const row = await list(owner);
  assert.deepEqual(row.item_details.map((item) => item.order_id).sort(), ["PO-100", null].sort());
  assert.equal(row.documents.length, 2);
  const invoice = row.documents.find((file) => file.kind === "invoice");
  assert.equal(invoice.name, "Faktúra.pdf");

  const downloadPath = `/documents/${invoice.id}/invoice/`;
  assert.equal((await request(downloadPath + encodeURIComponent(invoice.shipment_key))).status, 302);
  assert.equal((await list(reader)).documents.length, 0);
  assert.equal((await request(downloadPath + encodeURIComponent(invoice.shipment_key), { user: reader })).status, 404);
  const spoofedKey = `order:${otherOrder._id}:${order.shipment[0]._id}`;
  assert.equal((await request(downloadPath + encodeURIComponent(spoofedKey), { user: reader })).status, 404);

  const body = new FormData();
  body.set("current_container", container);
  body.set("container", "WXYZ-123456-1");
  body.set("packing_list_file", new Blob(["sku,qty\n200,1"]), "additional-packing.csv");
  const update = await request("/update", { method: "PATCH", body });
  assert.equal(update.status, 200);
  const renamed = await list(owner);
  assert.equal(renamed.container, "WXYZ-123456-1");
  assert.equal(renamed.documents.length, 3);
  assert.ok(renamed.documents.some((file) => file.name === "additional-packing.csv"));
  assert.equal((await list(reader)).container, container);

  const packing = renamed.documents.find((file) => file.name === "packing.csv");
  const replace = (currentContainer, files, user = owner) => {
    const body = new FormData();
    body.set("current_container", currentContainer);
    const replacements = {};
    for (const [oldFile, filename, content] of files) {
      const field = `${oldFile.kind}_file`;
      body.set(field, new Blob([content]), filename);
      const { id, version, shipment_key } = oldFile;
      replacements[field] = { id, version, shipment_key };
    }
    body.set("document_replacements", JSON.stringify(replacements));
    return request("/update", { method: "PATCH", body, user });
  };
  const newFiles = [
    [invoice, "invoice-revised.pdf", "%PDF-1.7 revised"],
    [packing, "packing-revised.csv", "sku,qty\n100,2"],
  ];
  const downloadInvoice = () => request(downloadPath + encodeURIComponent(invoice.shipment_key));
  const originalDownload = (await downloadInvoice()).headers.get("location");

  failReplacement = true;
  assert.equal((await replace(renamed.container, newFiles)).status, 502);
  assert.equal((await downloadInvoice()).headers.get("location"), originalDownload);
  assert.deepEqual((await list(owner)).documents.map((file) => file.name).sort(),
    ["Faktúra.pdf", "additional-packing.csv", "packing.csv"]);

  assert.equal((await replace(renamed.container, newFiles)).status, 200);
  const revised = await list(owner);
  assert.deepEqual(revised.documents.map((file) => file.name).sort(),
    ["additional-packing.csv", "invoice-revised.pdf", "packing-revised.csv"]);
  const newDownload = (await downloadInvoice()).headers.get("location");
  assert.notEqual(newDownload, originalDownload);
  assert.equal(objects.get(new URL(newDownload).pathname.slice(1)).buffer.toString(), "%PDF-1.7 revised");
  const uploadCountAfterReplacement = upload.mock.callCount();
  assert.equal((await replace(renamed.container, newFiles)).status, 200);
  assert.equal(upload.mock.callCount(), uploadCountAfterReplacement);
  assert.equal((await replace(renamed.container, [[invoice, "stale.pdf", "%PDF-1.7 stale"]])).status, 409);
  assert.equal((await replace(container, newFiles, reader)).status, 403);

  // A shared upload can be replaced for the linked shipments within an editor's scope.
  await Order.updateOne({ _id: otherOrder._id }, { $set: { "shipment.0.container": renamed.container } });
  const unrestricted = { _id: new Types.ObjectId(), role: "admin", allowed_vendors: ["all"] };
  await User.collection.insertOne(unrestricted);
  const sharedBody = new FormData();
  sharedBody.set("current_container", renamed.container);
  sharedBody.set("shipment_ids", JSON.stringify([order.shipment[0]._id]));
  sharedBody.set("invoice_file", new Blob(["%PDF-1.7 shared"]), "shared.pdf");
  assert.equal((await request("/documents", { method: "POST", body: sharedBody, user: unrestricted })).status, 204);
  const sharedInvoice = (await list(owner)).documents.find((file) => file.name === "shared.pdf");
  assert.equal((await replace(renamed.container, [[sharedInvoice, "main-only.pdf", "%PDF-1.7 main"]])).status, 200);
  assert.ok((await list(owner)).documents.some((file) => file.name === "main-only.pdf"));
  assert.deepEqual((await list(reader)).documents.map((file) => file.name), ["shared.pdf"]);
});
