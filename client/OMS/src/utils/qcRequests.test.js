import assert from "node:assert/strict";
import test from "node:test";

import { getTodayISODate } from "./date.js";
import { getUpdateQcDateWindow } from "./qcUpdateAccess.js";
import {
  getCurrentQcRequest,
  getQcUserUpdateRequestAvailability,
  isCurrentRequestInspectionRecordWithActivity,
  resolveLatestInspectionRecordForRequestEntry,
} from "./qcRequests.js";

const today = getTodayISODate();
const request = {
  _id: "request-1",
  request_date: today,
  inspector: "qc-user",
  status: "open",
};

test("a placeholder inspection record is not a QC rewrite", () => {
  const availability = getQcUserUpdateRequestAvailability(
    {
      request_history: [request],
      inspection_record: [{
        _id: "inspection-1",
        request_history_id: "request-1",
        requested_date: today,
        inspector: "qc-user",
      }],
    },
    { currentUserId: "qc-user" },
  );

  assert.equal(availability.isAvailable, true);
  assert.equal(availability.currentUpdateCount, 0);
  assert.ok(availability.latestInspectionRecord?._id);
});

test("an active current inspection can be rewritten regardless of its derived status", () => {
  assert.equal(isCurrentRequestInspectionRecordWithActivity({
    status: "Inspection Done",
    checked: 30,
    passed: 30,
    labels_added: [70081],
  }), true);
});

test("an inspected record is a QC rewrite", () => {
  const availability = getQcUserUpdateRequestAvailability(
    {
      request_history: [request],
      inspection_record: [{
        _id: "inspection-1",
        request_history_id: "request-1",
        requested_date: today,
        inspection_date: today,
        inspector: "qc-user",
        checked: 1,
        qc_update_count: 1,
        qc_update_window_started_at: new Date(),
      }],
    },
    { currentUserId: "qc-user" },
  );

  assert.equal(availability.isAvailable, true);
  assert.equal(availability.currentUpdateCount, 1);
});

test("QC actions and form dates use the request date and the following IST day", (t) => {
  t.mock.timers.enable({
    apis: ["Date"],
    now: new Date("2026-12-30T19:00:00.000Z"),
  });
  const cases = [
    ["2026-12-29", false],
    ["2026-12-30", true],
    ["2026-12-31", true],
    ["2027-01-01", false],
  ];

  for (const [requestDate, expected] of cases) {
    const availability = getQcUserUpdateRequestAvailability(
      { request_history: [{ ...request, request_date: requestDate }] },
      { currentUserId: "qc-user" },
    );

    assert.equal(availability.isAvailable, expected, requestDate);
    if (!expected) assert.match(availability.reason, /request date and the following day/);
  }

  const window = getUpdateQcDateWindow({ role: "qc", requestDateIso: "2026-12-31" });
  assert.equal(window.minDate, "2026-12-31");
  assert.equal(window.maxDate, "2027-01-01");
});

test("a shifted request uses its deadline instead of the old request date", () => {
  const availability = getQcUserUpdateRequestAvailability(
    {
      request_history: [{
        ...request,
        request_date: "2020-01-01",
        deadline: new Date(Date.now() + 60_000),
      }],
      inspection_record: [{
        request_history_id: "request-1",
        requested_date: "2020-01-01",
        inspector: "qc-user",
        status: "pending",
      }],
    },
    { currentUserId: "qc-user" },
  );

  assert.equal(availability.isAvailable, true);
});

test("a shifted request is unavailable at or after its deadline", () => {
  const availability = getQcUserUpdateRequestAvailability(
    {
      request_history: [{
        ...request,
        deadline: new Date(Date.now() - 1),
      }],
      inspection_record: [],
    },
    { currentUserId: "qc-user" },
  );

  assert.equal(availability.isAvailable, false);
  assert.match(availability.reason, /deadline expired/i);
});

test("same-date inspection records resolve by request history id", () => {
  const requestEntry = {
    _id: "request-2",
    request_date: today,
    inspector: "qc-user",
  };
  const resolved = resolveLatestInspectionRecordForRequestEntry(
    [
      {
        _id: "inspection-1",
        request_history_id: "request-1",
        requested_date: today,
      },
      {
        _id: "inspection-2",
        request_history_id: "request-2",
        requested_date: today,
      },
    ],
    requestEntry,
  );

  assert.equal(resolved?._id, "inspection-2");
});

test("QC permissions use the server's current assignment when same-day requests are both open", () => {
  const earlier = { ...request, _id: "earlier", inspector: "previous-inspector", createdAt: `${today}T09:00:00Z` };
  const current = { ...request, createdAt: `${today}T09:02:00Z` };
  const qc = { latest_request_history_id: current._id, request_history: [current, earlier] };

  assert.equal(getCurrentQcRequest(qc), current);
  assert.equal(getCurrentQcRequest({ request_history: [earlier, current] }), current);
  assert.equal(getQcUserUpdateRequestAvailability(qc, { currentUserId: "qc-user" }).isAvailable, true);
  assert.equal(getQcUserUpdateRequestAvailability(qc, { currentUserId: "previous-inspector" }).isAvailable, false);
});

test("only a uniquely matching unlinked legacy inspection can substitute for a missing request link", () => {
  const other = { _id: "other-inspection", request_history_id: "other-request", requested_date: today, inspector: "qc-user" };
  const legacy = { _id: "legacy-inspection", requested_date: today, inspector: "qc-user" };
  const differentInspector = { ...legacy, _id: "different-inspector", inspector: "other" };

  assert.equal(resolveLatestInspectionRecordForRequestEntry([other, differentInspector], request), null);
  assert.equal(resolveLatestInspectionRecordForRequestEntry([other, differentInspector, legacy], request), legacy);
  assert.equal(resolveLatestInspectionRecordForRequestEntry([legacy, { ...legacy, _id: "ambiguous" }], request), null);
});
