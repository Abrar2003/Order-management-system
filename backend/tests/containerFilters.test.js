const assert = require("node:assert/strict");
const test = require("node:test");
const XLSX = require("xlsx");

test("container date ranges and exports use the selected container date and keep totals intact", async (t) => {
  const Order = require("../models/order.model");
  const Sample = require("../models/sample.model");
  const eudrStatus = require("../services/containerEudr.service");
  const eudrChains = require("../integrations/eudrV2.chains");
  const { key } = require("../integrations/eudrV2.source");
  const pdfRenderer = require("../services/pdfRenderer");
  const getStatuses = t.mock.method(eudrStatus, "getContainerEudrStatuses", async (containers) => new Map(
    containers.map((container) => [key(container), container === "HSN" ? "needs_hsn_review" : container === "NO-EUDR" ? "not_required" : "required"]),
  ));
  const getChains = t.mock.method(eudrChains, "getContainerChainLinks", async (containers) => ({
    links: new Map(containers.filter((container) => ["LINKED", "SHIPPING"].includes(container))
      .map((container) => [key(container), { container_key: key(container) }])),
    unavailable: false,
  }));
  t.mock.method(pdfRenderer, "renderPdf", async (report) => report);
  const { getContainersDb, exportContainersDb, exportFilteredContainerReport } = require("../controllers/order.controller");

  const shipment = (container, stuffing_date, shipping_ETD, shipping_ETA, checked = false) => ({
    container, stuffing_date, shipping_ETD, shipping_ETA, quantity: 5, checked: { checked },
  });
  const order = (order_id, shipment, country = "India") => ({
    order_id, brand: "Brand A", vendor: { name: "Vendor A", country }, status: "Shipped",
    quantity: shipment.length * 5, shipment,
  });
  const query = (rows) => ({
    select() { return this; }, populate() { return this; }, sort() { return this; },
    lean: async () => rows,
  });
  t.mock.method(Order, "find", () => query([
    order("PO-1", [
      shipment("SHIPPING", "2026-12-10", "2026-12-19", "2026-12-27", true),
      shipment("SHIPPING", "2026-12-11", "2026-12-19", "2026-12-27"),
    ]),
    order("PO-2", [shipment("DEPARTING", "2026-12-01", "2026-12-11", "2026-12-19")]),
    order("PO-3", [shipment("ARRIVING", "2026-12-02", "2026-12-05", "2026-12-11")], "Vietnam"),
    order("PO-4", [shipment("LATER", "2026-12-03", "2026-12-06", "2026-12-28")]),
    order("PO-5", [shipment("MISSING", "2026-12-01", null, null)]),
    order("PO-6", [shipment("HSN", "2026-12-03", "2026-12-06", "2026-12-29")]),
    order("PO-7", [shipment("NO-EUDR", "2026-12-03", "2026-12-06", "2026-12-30")]),
    order("PO-8", [shipment("LINKED", "2026-12-03", "2026-12-06", "2026-12-31")]),
  ]));
  t.mock.method(Sample, "find", () => query([{
    brand: "Brand A", vendor: [{ name: "Vendor A", country: "India" }],
    shipment: [shipment("DEPARTING", "2026-12-02", "2026-12-11", "2026-12-19", true)],
  }]));
  t.mock.method(Order, "distinct", async () => ["Brand A"]);
  t.mock.method(Sample, "distinct", async () => ["Brand A"]);

  const user = { role: "admin" };
  const range = { from_date: "2026-12-11", to_date: "2026-12-11" };
  const list = async (filters) => {
    const response = { status(code) { this.code = code; return this; }, json(body) { this.body = body; } };
    await getContainersDb({ query: filters, user }, response);
    assert.equal(response.code, 200);
    return response.body;
  };

  const shipping = await list(range);
  assert.deepEqual(shipping.data.map((row) => row.container), ["SHIPPING"]);
  assert.equal(shipping.data[0].shipment_count, 2);
  assert.equal(shipping.data[0].checked_status, "Partially Checked");
  assert.equal(shipping.data[0].total_quantity, 10);

  const departing = await list({ ...range, date_type: "etd" });
  assert.deepEqual(departing.data.map((row) => row.container), ["DEPARTING"]);
  assert.equal(departing.data[0].shipment_count, 2);
  assert.equal(departing.data[0].total_quantity, 10);
  assert.equal(departing.filters.date_type, "etd");

  const arriving = await list({ ...range, date_type: "eta" });
  assert.deepEqual(arriving.data.map((row) => row.container), ["ARRIVING"]);
  assert.equal(arriving.summary.total, 1);
  assert.equal((await list({ ...range, date_type: "eta", country: "India" })).summary.total, 0);
  assert.deepEqual((await list({ date_type: "eta", to_date: "2026-12-11" })).data.map((row) => row.container), ["ARRIVING"]);
  assert.equal((await list({ date_type: "eta" })).summary.total, 8);

  const applicableContainers = ["HSN", "LATER", "LINKED", "NO-EUDR"];
  const withEudr = await list({ include_eudr_status: "true" });
  const rowsByContainer = new Map(withEudr.data.map((row) => [row.container, row]));
  assert.deepEqual([...getStatuses.mock.calls[0].arguments[0]].sort(), applicableContainers);
  assert.deepEqual([...getChains.mock.calls[0].arguments[0]].sort(), applicableContainers);
  for (const container of ["SHIPPING", "DEPARTING", "ARRIVING", "MISSING"]) {
    assert.equal(rowsByContainer.get(container).eudr_status, "not_applicable");
    assert.equal(rowsByContainer.get(container).eudr_chain, null);
  }
  assert.equal(rowsByContainer.get("LATER").eudr_status, "required");
  assert.equal(rowsByContainer.get("HSN").eudr_status, "needs_hsn_review");
  assert.equal(rowsByContainer.get("NO-EUDR").eudr_status, "not_required");
  assert.deepEqual(rowsByContainer.get("LINKED").eudr_chain, { container_key: key("LINKED") });

  const filters = { ...range, date_type: "etd", country: "India", checked_status: "partially checked" };
  const filtered = await list(filters);
  assert.equal(filtered.summary.total, 1);
  const exported = {
    setHeader() {}, status(code) { this.code = code; return this; }, send(body) { this.body = body; },
  };
  await exportContainersDb({ query: filters, user }, exported);
  assert.equal(exported.code, 200);
  const workbook = XLSX.read(exported.body, { type: "buffer" });
  const records = XLSX.utils.sheet_to_json(workbook.Sheets.Containers);
  assert.deepEqual(records.map((row) => row.Container), filtered.data.map((row) => row.container));
  assert.equal(records[0].ETD, "11/12/2026");
  assert.equal(records[0].Country, "India");
  assert.equal(records[0]["Checked Status"], "Partially Checked");
  assert.equal(records[0]["EUDR Required"], "NA");

  await exportContainersDb({ query: {}, user }, exported);
  const allWorkbook = XLSX.read(exported.body, { type: "buffer" });
  const eudrLabels = new Map(XLSX.utils.sheet_to_json(allWorkbook.Sheets.Containers)
    .map((row) => [row.Container, row["EUDR Required"]]));
  assert.equal(eudrLabels.get("SHIPPING"), "NA");
  assert.equal(eudrLabels.get("MISSING"), "NA");
  assert.equal(eudrLabels.get("LATER"), "EUDR required");
  assert.equal(eudrLabels.get("HSN"), "Needs HSN review");
  assert.equal(eudrLabels.get("NO-EUDR"), "Not required");
  assert.equal(eudrLabels.get("LINKED"), "EUDR chain started");

  const pdfResponse = {
    attachment(filename) { this.filename = filename; return this; },
    send(body) { this.body = body; },
  };
  await exportFilteredContainerReport({ query: filters, user }, pdfResponse);
  assert.match(pdfResponse.filename, /^container-filtered-report-\d{4}-\d{2}-\d{2}\.pdf$/);
  assert.equal(pdfResponse.body.format, "A4");
  assert.equal(pdfResponse.body.landscape, false);
  assert.match(pdfResponse.body.html, /ETD \/ 11 Dec 2026 - 11 Dec 2026/);
  assert.match(pdfResponse.body.html, /Country: India/);
  assert.match(pdfResponse.body.html, /Checked status: partially checked/);
  assert.match(pdfResponse.body.html, /<td>DEPARTING<\/td>/);
  assert.doesNotMatch(pdfResponse.body.html, /<td>(SHIPPING|ARRIVING|LATER|MISSING)<\/td>/);

  await exportFilteredContainerReport({ query: { date_type: "eta", to_date: "2026-12-11" }, user }, pdfResponse);
  assert.match(pdfResponse.body.html, /ETA \/ Through 11 Dec 2026/);
  assert.match(pdfResponse.body.html, /<td>ARRIVING<\/td>/);
  assert.doesNotMatch(pdfResponse.body.html, /<td>DEPARTING<\/td>/);

  await exportFilteredContainerReport({ query: { ...range, date_type: "eta", country: "India" }, user }, pdfResponse);
  assert.match(pdfResponse.body.html, /No containers match the selected filters/);
});
