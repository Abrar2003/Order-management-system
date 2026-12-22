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
      referenceDate: "2026-10-02",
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
      shipment_overdue_days: 4,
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
    referenceDate: "2026-10-10",
  });

  assert.ok(rows.every((row) => row.status === "Shipped"));
  assert.ok(rows.every((row) => row.shipment_overdue_days === 0));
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

test("ETD calendar counts days overdue only for POs with shipment still outstanding", () => {
  const shared = {
    brand: "Brand",
    vendor: { name: "ABC Furniture", country: "China" },
    ETD: "2026-09-28",
    status: "Pending",
  };
  const orders = [
    { ...shared, order_id: "PO-PENDING" },
    { ...shared, order_id: "PO-INSPECTING", status: "Under Inspection" },
    { ...shared, order_id: "PO-PACKED", status: "Inspection Done" },
    {
      ...shared,
      order_id: "PO-PARTIAL",
      status: "Partial Shipped",
      shipment: [{ stuffing_date: "2026-09-30" }],
    },
    { ...shared, order_id: "PO-DUE-TODAY", ETD: "2026-10-02" },
    { ...shared, order_id: "PO-REVISED", revised_ETD: "2026-10-03" },
    {
      ...shared,
      order_id: "PO-UNDATED-ITEM",
      status: "Shipped",
      shipment: [{ stuffing_date: "2026-09-29" }],
    },
    { ...shared, order_id: "PO-UNDATED-ITEM", ETD: null },
  ];
  const rows = buildEtdCalendarRows(orders, {
    candidateGroupKeys: new Set(orders.map((order) => `${order.order_id}__brand__abc furniture`)),
    range: resolveEtdCalendarRange("2026-09-01", "2026-11-01"),
    referenceDate: new Date("2026-10-01T18:30:00.000Z"),
  });

  assert.ok(rows.every((row) => !row.shipped_late && row.shipment_delay_days === 0));
  assert.deepEqual(
    rows.map(({ order_id, status, shipment_overdue_days }) => [order_id, status, shipment_overdue_days]),
    [
      ["PO-INSPECTING", "Under Inspection", 4],
      ["PO-PACKED", "Inspection Done", 4],
      ["PO-PARTIAL", "Partial Shipped", 4],
      ["PO-PENDING", "Pending", 4],
      ["PO-UNDATED-ITEM", "Pending", 4],
      ["PO-DUE-TODAY", "Pending", 0],
      ["PO-REVISED", "Pending", 0],
    ],
  );
});
