const assert = require("node:assert/strict");
const test = require("node:test");
const { getContainerEtaWeek, buildWeeklyContainerReport, buildFilteredContainerReport } = require("../services/weeklyContainerReport");

test("weekly container reports use the same Monday to Sunday range for every day in the week", () => {
  const expected = { start: "2026-12-28", end: "2027-01-03" };
  assert.deepEqual(getContainerEtaWeek("2026-12-28"), expected);
  assert.deepEqual(getContainerEtaWeek("2027-01-01"), expected);
  assert.deepEqual(getContainerEtaWeek("2027-01-03"), expected);
  assert.equal(getContainerEtaWeek("2026-02-30"), null);
});

test("container PDFs include both ETA boundaries and omit missing or out-of-week ETAs", () => {
  const week = getContainerEtaWeek("2027-01-01");
  const rows = [
    { container: "OUT-BEFORE", shipping_ETA: "2026-12-27", shipping_date: "2026-12-28", total_cbm: 99 },
    { container: "IN-MONDAY", shipping_ETA: "2026-12-28", shipping_date: "2026-11-18", vendor: "Wood & <Co>", country: "Trinidad & Tobago", total_cbm: 68.36 },
    { container: "IN-SUNDAY", shipping_ETA: "2027-01-03", total_cbm: 20.124 },
    { container: "OUT-AFTER", shipping_ETA: "2027-01-04" },
    { container: "OUT-MISSING", shipping_ETA: null },
  ];
  const { html, landscape, format } = buildWeeklyContainerReport(rows, week);
  assert.equal(landscape, false);
  assert.equal(format, "A4");
  assert.match(html, /28 Dec 2026 - 03 Jan 2027/);
  assert.match(html, /<th>Country<\/th>/);
  assert.match(html, /IN-MONDAY[\s\S]*Wood &amp; &lt;Co&gt;<\/td><td>Trinidad &amp; Tobago<\/td>[\s\S]*18 Nov 2026[\s\S]*68\.36/);
  assert.match(html, /IN-SUNDAY<\/td><td><\/td><td><\/td><td>-<\/td>/);
  assert.doesNotMatch(html, /OUT-/);
  assert.match(html, /<tr class="register-totals">[\s\S]*Total containers: 2[\s\S]*Total CBM \(m³\): 88\.48/);
  const emptyHtml = buildWeeklyContainerReport([], week).html;
  assert.match(emptyHtml, /colspan="8">No containers have an ETA in this week/);
  assert.match(emptyHtml, /Total containers: 0[\s\S]*Total CBM \(m³\): 0\.00/);
});

test("filtered reports share the weekly register and retain all selected filter labels", () => {
  const rows = [{ container: "A-1", brand: "Brand & Co", vendor: "Vendor <A>", shipping_date: "2026-12-20", total_cbm: 123.45 }];
  const report = buildFilteredContainerReport(rows, {
    dateType: "shipping_date",
    fromDate: "2026-12-20",
    brand: "Brand & Co",
    vendor: "Vendor <A>",
    country: "India",
    container: "A-1",
    checkedStatus: "checked",
  });
  assert.match(report.html, /Shipping Date \/ From 20 Dec 2026/);
  assert.match(report.html, /Brand: Brand &amp; Co/);
  assert.match(report.html, /Vendor: Vendor &lt;A&gt;/);
  assert.match(report.html, /Country: India/);
  assert.match(report.html, /Container: A-1/);
  assert.match(report.html, /Checked status: checked/);
  assert.match(report.html, /A-1<\/td>/);
  assert.match(report.html, /Total containers: 1[\s\S]*Total CBM \(m³\): 123\.45/);
  assert.match(buildFilteredContainerReport(rows, { dateType: "eta" }).html, /ETA \/ All dates/);
});

test("container country filtering and weekly exports keep mixed-country containers whole", async (t) => {
  const Order = require("../models/order.model");
  const Sample = require("../models/sample.model");
  const Vendor = require("../models/vendor.model");
  const pdfRenderer = require("../services/pdfRenderer");
  t.mock.method(pdfRenderer, "renderPdf", async ({ html }) => html);
  const { exportWeeklyContainerReport, getContainersDb } = require("../controllers/order.controller");

  const shipment = (container, quantity) => ({
    container, quantity, stuffing_date: "2026-12-20", shipping_ETA: "2026-12-28",
  });
  const order = (order_id, brand, vendor, container) => ({
    order_id, brand, status: "Shipped", vendor, quantity: 5,
    shipment: [shipment(container, 5)],
  });
  const query = (rows) => ({
    select() { return this; }, populate() { return this; }, sort() { return this; },
    lean: async () => rows,
  });
  t.mock.method(Order, "find", () => query([
    order("PO-1", "By Boo", { name: "Vendor A", country: "India" }, "MIXED"),
    order("PO-2", "Eleonora", " Legacy   Vendor ", "MIXED"),
    order("PO-3", "Giga", { name: "Vendor B", country: "Vietnam" }, "GIGA-ONLY"),
    order("PO-4", "Isaa", { name: "Vendor C" }, "ISAA-ONLY"),
  ]));
  const vendorId = "62b75a3ec0b1ad43a25871b4";
  t.mock.method(Sample, "find", () => query([{
    brand: "By Boo",
    vendor: [{ name: "Sample Vendor", vendor_id: vendorId }, { name: "Vendor A", country: "india" }],
    shipment: [shipment("MIXED", 2)],
  }]));
  t.mock.method(Vendor, "find", () => query([
    { name: "Legacy Vendor", country: "Vietnam" },
    { _id: vendorId, name: "Renamed Sample Vendor", country: "Indonesia" },
  ]));
  t.mock.method(Order, "distinct", async () => ["By Boo", "Eleonora", "Giga", "Isaa"]);
  t.mock.method(Sample, "distinct", async () => ["By Boo"]);

  const listResponse = { status() { return this; }, json(body) { this.body = body; } };
  await getContainersDb({ query: { country: " indonesia " }, user: { role: "admin" } }, listResponse);
  assert.deepEqual(listResponse.body.filters.countries, ["India", "Indonesia", "Vietnam"]);
  assert.deepEqual(listResponse.body.data.map((row) => row.container), ["MIXED"]);
  assert.equal(listResponse.body.data[0].total_quantity, 12);
  assert.equal(listResponse.body.data[0].country, "India, Indonesia, Vietnam");
  assert.equal(listResponse.body.summary.total, 1);

  const res = { attachment() { return this; }, send(html) { this.html = html; } };
  await exportWeeklyContainerReport({
    query: { date: "2026-12-29", brand: ["By Boo", "Giga"] }, user: { role: "admin" },
  }, res);

  assert.match(res.html, /By Boo, Giga/);
  assert.match(res.html, /MIXED<\/td><td>By Boo, Eleonora<\/td>/);
  assert.match(res.html, /<td>India, Indonesia, Vietnam<\/td>/);
  assert.match(res.html, /<td>Vietnam<\/td>/);
  assert.match(res.html, /GIGA-ONLY/);
  assert.doesNotMatch(res.html, /ISAA-ONLY/);

  await exportWeeklyContainerReport({ query: { date: "2026-12-29" }, user: { role: "admin" } }, res);
  assert.match(res.html, /All containers/);
  assert.match(res.html, /ISAA-ONLY/);
});
