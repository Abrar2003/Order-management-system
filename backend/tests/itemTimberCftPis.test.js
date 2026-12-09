const test = require("node:test");
const assert = require("node:assert/strict");
const Item = require("../models/item.model");
const PisUpdateLog = require("../models/pisUpdateLog.model");
const WoodSpecies = require("../models/woodSpecies.model");
const { createItem, updateItem, updateItemPis } = require("../controllers/item.controller");

const itemId = "507f1f77bcf86cd799439011";
const response = () => ({
  status(code) { this.code = code; return this; },
  json(body) { this.body = body; return this; },
});

test("Timber_CFT can be set and cleared through PIS with an audit entry", async (t) => {
  const item = new Item({ _id: itemId, code: "TEST-1", barcode_exempted: true });
  const logs = [];
  t.mock.method(Item, "findOne", async () => item);
  t.mock.method(item, "save", async () => item);
  t.mock.method(PisUpdateLog, "create", async (entry) => { logs.push(entry); });

  for (const [input, expected] of [["1.234", 1.234], ["", null]]) {
    const res = response();
    await updateItemPis({ params: { id: itemId }, body: { timber_cft: input }, user: { role: "admin" } }, res);
    assert.equal(res.code, 200);
    assert.equal(item.timber_cft, expected);
  }
  assert.equal(logs.length, 2);
  assert.match(JSON.stringify(logs), /Timber CFT per item/);
  assert.equal(item.update_history.at(-1).action, "pis_update");

  const invalid = response();
  await updateItemPis({ params: { id: itemId }, body: { timber_cft: "1.2345678" }, user: { role: "admin" } }, invalid);
  assert.equal(invalid.code, 400);
  assert.equal(item.timber_cft, null);
});

test("item endpoints reject client-authored volume history", async (t) => {
  t.mock.method(Item, "findOne", () => { throw new Error("should not query item"); });
  const updated = response();
  await updateItem({ params: { id: itemId }, body: { timber_cft_history: [] }, user: { role: "admin" } }, updated);
  assert.equal(updated.code, 400);
  assert.match(updated.body.message, /read-only.*timber_cft_history/i);

  const created = response();
  await createItem({ body: { timber_cft_history: [] }, user: { role: "admin" } }, created);
  assert.equal(created.code, 400);
  assert.match(created.body.message, /read-only/);
});

test("PIS saves HS metadata on its own without a legacy ledger", async (t) => {
  const item = new Item({ _id: itemId, code: "TEST-HS", barcode_exempted: true, timber_cft: 2 });
  t.mock.method(Item, "findOne", async () => item);
  t.mock.method(item, "save", async () => item);
  t.mock.method(PisUpdateLog, "create", async () => {});
  const res = response();
  await updateItemPis({ params: { id: itemId }, body: { hs_code: "9403 60" }, user: { role: "admin" } }, res);
  assert.equal(res.code, 200);
  assert.equal(item.hs_code, "940360");
  assert.equal(item.timber_cft, 2);
});

test("PIS accepts the wood editor payload and preserves the original volume unit", async (t) => {
  const speciesId = "507f1f77bcf86cd799439012";
  const item = new Item({ _id: itemId, code: "TEST-WOOD", barcode_exempted: true });
  t.mock.method(Item, "findOne", async () => item);
  t.mock.method(item, "save", async () => item);
  t.mock.method(PisUpdateLog, "create", async () => {});
  t.mock.method(WoodSpecies, "countDocuments", async () => 1);

  const volume = { value: "0.028316846592", unit: "m3" };
  const req = { params: { id: itemId }, user: { role: "admin" } };
  const saved = response();
  await updateItemPis({
    ...req,
    body: {
      hs_code: "9403 60",
      finished_wood_volume: volume,
      species_composition: [{ species: speciesId, share_bp: 10000 }],
    },
  }, saved);
  assert.equal(saved.code, 200);
  assert.deepEqual(saved.body.data.timber_volume_input, volume);
  assert.equal(saved.body.data.timber_cft, 1);
  assert.equal(saved.body.data.hs_code, "940360");
  assert.equal(String(saved.body.data.species_composition[0].species), speciesId);

  const cleared = response();
  await updateItemPis({
    ...req,
    body: { hs_code: "", finished_wood_volume: { value: "0", unit: "m3" }, species_composition: [] },
  }, cleared);
  assert.equal(cleared.code, 200);
  assert.equal(cleared.body.data.timber_cft, 0);
  assert.equal(cleared.body.data.hs_code, "");
  assert.deepEqual(cleared.body.data.species_composition, []);
});
