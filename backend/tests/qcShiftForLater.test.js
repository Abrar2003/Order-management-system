const assert = require("node:assert/strict");
const test = require("node:test");

const QC = require("../models/qc.model");
const Inspection = require("../models/inspection.model");
const { __test__ } = require("../controllers/qc.controller");

test("shift deadline is requested-date midnight IST plus 96 hours", () => {
  assert.equal(
    __test__.buildShiftedRequestDeadline("2026-08-24").toISOString(),
    "2026-08-27T18:30:00.000Z",
  );
});

test("shifted records stay shifted during status derivation and sync", () => {
  assert.equal(
    __test__.resolveInspectionRecordStatus({
      checked: 0,
      explicitStatus: "shifted for later",
    }),
    "shifted for later",
  );
  assert.equal(
    __test__.hasInspectionRecordActivity({ status: "shifted for later" }),
    true,
  );

  const qc = {
    request_history: [{ _id: "request-1", status: "open" }],
  };
  __test__.syncQcRequestHistoryStatuses(qc, [
    {
      request_history_id: "request-1",
      status: "shifted for later",
    },
  ]);
  assert.equal(qc.request_history[0].status, "shifted for later");
});

test("shift schemas preserve transfer compatibility", () => {
  const inspectionStatuses = Inspection.schema.path("status").enumValues;
  const requestStatuses =
    QC.schema.path("request_history").schema.path("status").enumValues;

  for (const statuses of [inspectionStatuses, requestStatuses]) {
    assert.ok(statuses.includes("transfered"));
    assert.ok(statuses.includes("transferred"));
    assert.ok(statuses.includes("shifted for later"));
  }
  assert.equal(
    QC.schema.path("request_history").schema.path("deadline").instance,
    "Date",
  );
});

test("QC can update from the request date through the end of the next day in IST", (t) => {
  t.mock.timers.enable({
    apis: ["Date"],
    now: new Date("2026-12-08T18:29:59.999Z"),
  });
  const request = {
    _id: "request-1",
    request_date: "2026-12-09",
    inspector: "qc-user",
    status: "open",
  };
  const qc = { request_history: [request] };
  const options = { currentUserId: "qc-user" };
  const cases = [
    ["2026-12-08T18:29:59.999Z", false],
    ["2026-12-08T18:30:00.000Z", true],
    ["2026-12-10T18:29:59.999Z", true],
    ["2026-12-10T18:30:00.000Z", false],
  ];

  for (const [now, expected] of cases) {
    t.mock.timers.setTime(Date.parse(now));
    const availability = __test__.getQcUserLatestRequestAvailability(qc, [], options);
    assert.equal(availability.isAvailable, expected, now);
    if (!expected) assert.match(availability.reason, /request date and the following day/);
  }

  t.mock.timers.setTime(Date.parse("2026-12-10T09:00:00.000Z"));
  for (const [inspectionDate, expected] of [
    ["08/12/2026", false],
    ["09/12/2026", true],
    ["10/12/2026", true],
    ["11/12/2026", false],
  ]) {
    const availability = __test__.getQcUserLatestRequestAvailability(
      qc,
      [],
      { ...options, inspectionDate },
    );
    assert.equal(availability.isAvailable, expected, inspectionDate);
  }
});

test("backend availability honors shifted deadlines", () => {
  const request = {
    _id: "request-1",
    request_date: "2020-01-01",
    inspector: "qc-user",
    status: "open",
  };
  const inspection = {
    request_history_id: "request-1",
    requested_date: "2020-01-01",
    inspector: "qc-user",
    status: "pending",
  };

  const active = __test__.getQcUserLatestRequestAvailability(
    {
      request_history: [{
        ...request,
        deadline: new Date(Date.now() + 60_000),
      }],
    },
    [inspection],
    { currentUserId: "qc-user" },
  );
  assert.equal(active.isAvailable, true);

  const expired = __test__.getQcUserLatestRequestAvailability(
    {
      request_history: [{
        ...request,
        deadline: new Date(Date.now() - 1),
      }],
    },
    [inspection],
    { currentUserId: "qc-user" },
  );
  assert.equal(expired.isAvailable, false);
  assert.match(expired.reason, /deadline has expired/i);
});
