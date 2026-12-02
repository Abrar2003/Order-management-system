const assert = require("node:assert/strict");
const test = require("node:test");

const { deriveOrderProgress, getShippableQuantity } = require("../helpers/orderStatus");

test("shipment is capped at the inspected passed quantity", () => {
  assert.equal(
    getShippableQuantity({
      orderQuantity: 20,
      qcRecord: { quantities: { qc_passed: 19 } },
    }),
    19,
  );
});

test("a completed latest inspection takes priority over an older open request", () => {
  const progress = deriveOrderProgress({
    orderEntry: {
      quantity: 30,
      qc_record: {
        quantities: { qc_passed: 10 },
        request_history: [
          { request_date: "2026-08-01", quantity_requested: 30, status: "open" },
          { request_date: "2026-08-05", quantity_requested: 30, status: "inspected" },
        ],
        inspection_record: [
          { inspection_date: "2026-08-01", status: "pending" },
          { inspection_date: "2026-08-05", status: "Inspection Done", checked: 15, passed: 10 },
        ],
      },
    },
  });

  assert.equal(progress.status, "Pending");
});

test("a pending latest inspection remains under inspection", () => {
  const progress = deriveOrderProgress({
    orderEntry: {
      quantity: 30,
      qc_record: {
        quantities: { qc_passed: 10 },
        inspection_record: [
          { inspection_date: "2026-08-05", status: "pending" },
        ],
      },
    },
  });

  assert.equal(progress.status, "Under Inspection");
});

test("a completed inspection for another request does not hide the current open request", () => {
  const progress = deriveOrderProgress({
    orderEntry: { quantity: 30 },
    qcRecord: {
      request_history: [{ _id: "current", status: "open", quantity_requested: 20 }],
      inspection_record: [{ request_history_id: "previous", status: "Inspection Done", checked: 10 }],
    },
  });
  assert.equal(progress.status, "Under Inspection");
});
