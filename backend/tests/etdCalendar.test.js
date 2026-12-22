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
        shipment: [{ stuffing_date: "2026-09-30" }],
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
      latest_shipment_date: "2026-09-30",
      shipped_late: false,
      shipment_delay_days: 0,
      brand: "Brand",
      country: "China",
      total_po_cbm: 3.75,
    },
  ]);
});

test("ETD calendar detects late completed POs using the latest shipment date and effective ETD", () => {
  const shared = {
    brand: "Brand",
    vendor: { name: "ABC Furniture", country: "China" },
    ETD: "2026-09-10",
    revised_ETD: "2026-09-28",
    status: "Shipped",
  };
  const orders = [
    {
      ...shared,
      order_id: "PO-EARLY",
      shipment: [{ stuffing_date: "2026-09-27" }],
    },
    {
      ...shared,
      order_id: "PO-SAME-DAY",
      shipment: [{ stuffing_date: new Date("2026-09-28T18:29:59.000Z") }],
    },
    {
      ...shared,
      order_id: "PO-LATE",
      shipment: [{ stuffing_date: "2026-09-27" }],
    },
    {
      ...shared,
      order_id: "PO-LATE",
      ETD: null,
      revised_ETD: null,
      shipment: [
        { stuffing_date: "2026-10-02" },
        { stuffing_date: "2026-09-29" },
      ],
    },
    {
      ...shared,
      order_id: "PO-ORIGINAL-ETD",
      revised_ETD: null,
      shipment: [{ stuffing_date: "2026-09-11" }],
    },
    {
      ...shared,
      order_id: "PO-UNDATED",
    },
  ];
  const rows = buildEtdCalendarRows(orders, {
    candidateGroupKeys: new Set(orders.map((order) => `${order.order_id}__brand__abc furniture`)),
    range: resolveEtdCalendarRange("2026-09-01", "2026-10-01"),
  });

  assert.ok(rows.every((row) => row.status === "Shipped"));
  assert.deepEqual(
    rows.map(({ order_id, etd, latest_shipment_date, shipped_late, shipment_delay_days }) =>
      [order_id, etd, latest_shipment_date, shipped_late, shipment_delay_days],
    ),
    [
      ["PO-ORIGINAL-ETD", "2026-09-10", "2026-09-11", true, 1],
      ["PO-EARLY", "2026-09-28", "2026-09-27", false, 0],
      ["PO-LATE", "2026-09-28", "2026-10-02", true, 4],
      ["PO-SAME-DAY", "2026-09-28", "2026-09-28", false, 0],
      ["PO-UNDATED", "2026-09-28", "", false, 0],
    ],
  );
});
