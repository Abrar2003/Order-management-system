import assert from "node:assert/strict";
import test from "node:test";
import { sortClientRows } from "./clientSort.js";

test("ETD sorts chronologically with blank dates last in both directions", () => {
  const rows = [
    { id: "undated", shipping_ETD: null },
    { id: "later", shipping_ETD: "2026-09-14" },
    { id: "earlier", shipping_ETD: "2026-09-07" },
    { id: "blank", shipping_ETD: "" },
    { id: "earliest", shipping_ETD: "2026-08-31" },
  ];
  const getSortedIds = (sortOrder) => sortClientRows(rows, {
    sortBy: "shipping_ETD",
    sortOrder,
    getSortValue: (row, column) => row[column],
    blankLast: true,
  }).map((row) => row.id);

  assert.deepEqual(getSortedIds("asc"), ["earliest", "earlier", "later", "undated", "blank"]);
  assert.deepEqual(getSortedIds("desc"), ["later", "earlier", "earliest", "undated", "blank"]);
});
