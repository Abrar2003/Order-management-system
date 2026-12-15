const assert = require("node:assert/strict");
const test = require("node:test");
const cron = require("node-cron");
const mongoose = require("mongoose");
const SecurityActivityLog = require("../models/securityActivityLog.model");
const UserSecurityBaseline = require("../models/userSecurityBaseline.model");
const { recalculateUserBaseline } = require("../services/securityMonitoringService");
const {
  startSecurityBaselineCron,
  stopSecurityBaselineCron,
} = require("../services/securityBaselineCron");

test("recalculates baseline metrics from a batch cursor with a narrow projection", async (t) => {
  const user = new mongoose.Types.ObjectId();
  const rows = [
    {
      action: "export_excel",
      created_at: new Date("2026-01-10T04:00:00Z"),
      ip: " 192.0.2.10 ",
      device_hash: "device1",
      metadata: { rows: 12 },
    },
    {
      action: "view",
      created_at: new Date("2026-01-10T04:15:00Z"),
      ip: "192.0.2.10",
      device_hash: "device2",
      metadata: { records: 4 },
    },
    {
      action: "export_excel",
      created_at: new Date("2026-01-10T04:30:00Z"),
      ip: "192.0.2.11",
      device_hash: "device2",
      metadata: { rows: "invalid" },
    },
    {
      action: "view",
      created_at: new Date("2026-01-11T06:30:00Z"),
      metadata: { records: 0 },
    },
    {
      action: "export_excel",
      created_at: new Date("2026-01-12T06:30:00Z"),
      metadata: { rows: 6 },
    },
  ];
  const query = {
    select(projection) {
      assert.equal(projection, "ip device_hash created_at action metadata.rows metadata.records -_id");
      return this;
    },
    lean() {
      return this;
    },
    cursor(options) {
      assert.equal(options.batchSize, 500);
      return (async function* () {
        yield* rows;
      })();
    },
  };
  t.mock.method(SecurityActivityLog, "find", (filter) => {
    assert.deepEqual(filter.user, user);
    assert.equal(filter.created_at.$lte - filter.created_at.$gte, 7 * 24 * 60 * 60 * 1000);
    return query;
  });
  t.mock.method(UserSecurityBaseline, "findOneAndUpdate", (filter, update, options) => {
    assert.deepEqual(filter, { user });
    assert.equal(options.upsert, true);
    return update.$set;
  });

  const metrics = await recalculateUserBaseline(user, { windowDays: 7 });
  assert.deepEqual(metrics.top_ips, [
    { value: "192.0.2.10", count: 2 },
    { value: "192.0.2.11", count: 1 },
  ]);
  assert.deepEqual(metrics.top_devices, [
    { value: "device2", count: 2 },
    { value: "device1", count: 1 },
  ]);
  assert.deepEqual(metrics.common_hours, [9, 10, 12]);
  assert.equal(metrics.avg_daily_exports, 9.5);
  assert.equal(metrics.avg_daily_views, 2.5);
});

test("schedules the baseline once on the primary web instance", (t) => {
  const originalInstance = process.env.NODE_APP_INSTANCE;
  const task = { stop: t.mock.fn() };
  const schedule = t.mock.method(cron, "schedule", (expression, _callback, options) => {
    assert.equal(expression, "30 2 * * *");
    assert.equal(options.timezone, "Asia/Kolkata");
    assert.equal(options.noOverlap, true);
    return task;
  });

  try {
    process.env.NODE_APP_INSTANCE = "1";
    assert.equal(startSecurityBaselineCron(), null);
    assert.equal(schedule.mock.callCount(), 0);

    process.env.NODE_APP_INSTANCE = "0";
    assert.equal(startSecurityBaselineCron(), task);
    assert.equal(startSecurityBaselineCron(), task);
    assert.equal(schedule.mock.callCount(), 1);
    stopSecurityBaselineCron();
    assert.equal(task.stop.mock.callCount(), 1);

    delete process.env.NODE_APP_INSTANCE;
    assert.equal(startSecurityBaselineCron(), task);
    assert.equal(schedule.mock.callCount(), 2);
  } finally {
    stopSecurityBaselineCron();
    if (originalInstance === undefined) delete process.env.NODE_APP_INSTANCE;
    else process.env.NODE_APP_INSTANCE = originalInstance;
  }
});
