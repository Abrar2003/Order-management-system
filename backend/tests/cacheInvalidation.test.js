const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const test = require("node:test");
const cache = require("../services/cache.service");

const { __test__ } = require("../services/cacheInvalidation.service");

test("item changes invalidate cached PIS diff responses", () => {
  assert.deepEqual(
    __test__.ITEM_CACHE_PATTERNS.filter((pattern) => pattern.startsWith("pis-diff")),
    ["pis-diffs-v3:*", "pis-diff-reports-v3:*"],
  );
});

test("QC deletion waits for cache invalidation and a pre-delete GET cannot restore stale data", async (t) => {
  const entries = new Map();
  let finishInvalidation;
  const pending = new Promise((resolve) => { finishInvalidation = resolve; });
  let generation = "old";
  t.mock.method(cache, "getCacheGeneration", async () => generation);
  t.mock.method(cache, "getCache", async (key) => entries.get(key) ?? null);
  t.mock.method(cache, "setCache", async (key, body) => entries.set(key, body));
  const { invalidateCacheOnSuccess, cacheRoute } = require("../middlewares/cache.middleware");
  const response = () => Object.assign(new EventEmitter(), {
    statusCode: 200,
    setHeader() {},
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  });
  const refresh = (userId, res, next) => cacheRoute("qc")({
    method: "GET", url: "/qc", user: { role: "admin", _id: userId },
  }, res, next);
  const late = response();
  await refresh("admin-1", late, () => {});
  const beforeDelete = response();
  await refresh("admin-2", beforeDelete, () => beforeDelete.json({ records: ["deleted"] }));
  const deletion = response();
  invalidateCacheOnSuccess(async () => {
    await pending;
    generation = "new";
  }, { beforeResponse: true })({}, deletion, () => {});
  const reply = deletion.json({ deleted: true });
  assert.equal(deletion.body, undefined);

  finishInvalidation();
  await reply;
  assert.deepEqual(deletion.body, { deleted: true });
  late.json({ records: ["deleted"] });
  for (const user of ["admin-1", "admin-2"]) {
    const current = response();
    await refresh(user, current, () => current.json({ records: [] }));
    assert.deepEqual(current.body, { records: [] });
  }
});
