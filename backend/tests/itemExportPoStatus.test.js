const assert = require("node:assert/strict");
const test = require("node:test");
const XLSX = require("xlsx");
const Item = require("../models/item.model");
const Order = require("../models/order.model");

const {
  exportItems,
  __test__: { buildItemPoStatusSummary },
} = require("../controllers/item.controller");

const order = (overrides = {}) => ({
  quantity: 10,
  shipment: [],
  qc_record: null,
  ...overrides,
});

test("item exports count each active PO status and omit shipped POs from current running rows", () => {
  const { summary, currentRunningPos } = buildItemPoStatusSummary([
    order(),
    order({
      qc_record: {
        quantities: { qc_passed: 5 },
        request_history: [{ status: "open", quantity_requested: 5 }],
      },
    }),
    order({ qc_record: { quantities: { qc_passed: 10 } } }),
    order({ qc_record: { quantities: { qc_passed: 10 } }, shipment: [{ quantity: 4 }] }),
    order({ qc_record: { quantities: { qc_passed: 10 } }, shipment: [{ quantity: 10 }] }),
  ]);

  assert.deepEqual(summary, {
    current_running_pos: 4,
    inspected_pos: 1,
    partially_inspected_pos: 1,
    shipped_pos: 1,
    partially_shipped_pos: 1,
    pending_pos: 1,
  });
  assert.equal(currentRunningPos.length, 4);
});

const exportItemsWorkbook = async (t, items) => {
  t.mock.method(Item, "find", () => ({
    sort() { return this; },
    lean: async () => items,
  }));
  t.mock.method(Order, "find", () => ({
    select() { return this; },
    populate() { return this; },
    sort() { return this; },
    lean: async () => [],
  }));

  const res = {
    headers: {},
    setHeader(key, value) { this.headers[key] = value; },
    status(code) { this.statusCode = code; return this; },
    send(body) { this.body = body; return this; },
    json(body) { this.body = body; return this; },
  };
  await exportItems({ query: {}, user: { role: "admin" } }, res);
  assert.equal(res.statusCode, 200);
  return {
    workbook: XLSX.read(res.body, { type: "buffer" }),
    filename: res.headers["Content-Disposition"],
  };
};

test("Items workbook aligns measurements by part and keeps missing values blank", async (t) => {
  const { workbook, filename } = await exportItemsWorkbook(t, [
    {
      code: "TABLE",
      pis_item_sizes: [
        { remark: "Base", L: 17.5, B: 10, H: 34.2 },
        { remark: "Top", L: 66.8, B: 53, H: 3.8, net_weight: 12 },
      ],
      pd_item_sizes: [{ remark: "Pedestal", L: 18, B: 18, H: 34 }],
      inspected_box_top_LBH: { L: 76, B: 13, H: 66 },
      inspected_weight: { top_gross: 23.85 },
      cbm: { calculated_pis_total: "0", total: "0.065" },
    },
    {
      code: "STOOL",
      pis_item_sizes: [{ L: 40, B: 40, H: 55, net_weight: 12 }],
      pis_box_sizes: [{ L: 47, B: 47, H: 62, gross_weight: 15 }],
    },
    {
      code: "SMALLER",
      cbm: { calculated_inspected_total: "0.045", calculated_pis_total: "0.06" },
    },
    {
      code: "MATCH",
      cbm: { calculated_inspected_total: "0.065", calculated_pis_total: "0.065" },
    },
    {
      code: "NO-PIS",
      cbm: { calculated_inspected_total: "0.065" },
    },
  ]);
  assert.match(filename, /\.xls"$/);
  assert.deepEqual(workbook.SheetNames, ["Items", "Current Running POs"]);
  const [table, stool, smaller, match, noPis] = XLSX.utils.sheet_to_json(workbook.Sheets.Items, { defval: "" });
  const [formattedTable] = XLSX.utils.sheet_to_json(workbook.Sheets.Items, { raw: false });
  assert.equal(table["PIS Item Top Size (cm)"], "66.8 x 53 x 3.8");
  assert.equal(table["PIS Item Base Size (cm)"], "17.5 x 10 x 34.2");
  assert.equal(table["PIS Item Top Net Weight (kg)"], 12);
  assert.equal(table["PD Item Pedestal Size (cm)"], "18 x 18 x 34");
  assert.equal(table["Inspected Box Top Size (cm)"], "76 x 13 x 66");
  assert.equal(table["Inspected Box Top Gross Weight (kg)"], 23.85);
  assert.equal(table["Inspected CBM"], 0.07);
  assert.equal(table["PIS CBM"], 0.07);
  assert.equal(table["CBM Difference"], 0);
  assert.equal(formattedTable["Inspected CBM"], "0.07");
  assert.equal(formattedTable["PIS CBM"], "0.07");
  assert.equal(formattedTable["CBM Difference"], "0.00");
  assert.equal(stool["PIS Item Size (cm)"], "40 x 40 x 55");
  assert.equal(stool["PIS Box Gross Weight (kg)"], 15);
  assert.equal(stool["PIS Item Top Size (cm)"], "");
  assert.equal(stool["Inspected CBM"], "");
  assert.equal(stool["PIS CBM"], 0.14);
  assert.equal(stool["CBM Difference"], "");
  assert.equal(smaller["Inspected CBM"], 0.05);
  assert.equal(smaller["PIS CBM"], 0.06);
  assert.equal(smaller["CBM Difference"], -0.02);
  assert.equal(match["CBM Difference"], 0);
  assert.equal(noPis["PIS CBM"], "");
  assert.equal(noPis["CBM Difference"], "");
});

test("Items exports all columns when part labels exceed the XLS column limit", async (t) => {
  const items = Array.from({ length: 120 }, (_, index) => ({
    code: `ITEM-${index + 1}`,
    pis_item_sizes: [{ remark: `Part ${index + 1}`, L: 20, B: 20, H: 20 }],
  }));
  items[119].cbm = { calculated_inspected_total: "0.108" };
  const { workbook, filename } = await exportItemsWorkbook(t, items);
  assert.match(filename, /\.xlsx"$/);
  const rows = XLSX.utils.sheet_to_json(workbook.Sheets.Items);
  assert.equal(rows[119]["PIS Item Part 120 Size (cm)"], "20 x 20 x 20");
  assert.equal(rows[119]["Inspected CBM"], 0.11);
  assert.equal(rows[119]["PIS CBM"], 0.01);
  assert.equal(rows[119]["CBM Difference"], 0.1);
  const formattedRows = XLSX.utils.sheet_to_json(workbook.Sheets.Items, { raw: false });
  assert.equal(formattedRows[119]["Inspected CBM"], "0.11");
  assert.equal(formattedRows[119]["PIS CBM"], "0.01");
  assert.equal(formattedRows[119]["CBM Difference"], "0.10");
  assert.ok(rows[119]["All Item Data"]);
});
