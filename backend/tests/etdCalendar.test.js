const assert = require("node:assert/strict");
const test = require("node:test");
const {
  __test__: {
    buildEtdCalendarRows,
    buildEffectiveEtdCalendarMatch,
    resolveEtdCalendarRange,
  },
} = require("../controllers/order.controller");

test("ETD calendar shows each PO once at its revised ETD with CBM from all lines", () => {
  const range = resolveEtdCalendarRange("2026-09-01", "2026-10-01");
  const match = buildEffectiveEtdCalendarMatch(range);
  const rows = buildEtdCalendarRows(
    [
      {
        _id: "first-item",
        order_id: "PO-234",
        brand: "Brand",
        vendor: { name: "ABC Furniture", country: "China" },
        ETD: "2026-09-10",
        revised_ETD: "2026-09-28",
        status: "Inspection Done",
        item: { item_code: "Item-A" },
        quantity: 4,
        total_po_cbm: 99,
      },
      {
        _id: "second-item",
        order_id: "PO-234",
        brand: "Brand",
        vendor: { name: "ABC Furniture", country: "China" },
        ETD: "2026-09-10",
        revised_ETD: "2026-09-28",
        status: "Shipped",
        total_po_cbm: 1.5,
      },
      {
        _id: "undated-item",
        order_id: "PO-234",
        brand: "Brand",
        vendor: { name: "ABC Furniture", country: "China" },
        total_po_cbm: 0.25,
      },
    ],
    {
      candidateGroupKeys: new Set(["PO-234__brand__abc furniture"]),
      range,
      itemMap: new Map([["item-a", { cbm: { total: 0.5 } }]]),
    },
  );

  assert.equal(match.$or[0].revised_ETD.$gte.toISOString(), "2026-08-31T18:30:00.000Z");
  assert.deepEqual(rows, [
    {
      id: "first-item",
      order_id: "PO-234",
      vendor: "ABC Furniture",
      etd: "2026-09-28",
      status: "Partial Shipped",
      brand: "Brand",
      country: "China",
      total_po_cbm: 3.75,
    },
  ]);
});
