const XLSX = require("xlsx");
const { renderPdf } = require("./pdfRenderer");

const TITLE = "Goods Ready to Ship";
const EUDR_LABELS = {
  required: "EUDR required",
  needs_hsn_review: "HSN needed",
  not_required: "EUDR not required",
};
const READINESS_LABELS = { ready: "Ready", not_ready: "Not Ready" };
const COLUMNS = [
  { label: "PO", pdf: 10, excel: 18 },
  { label: "Item Code", pdf: 9, excel: 18 },
  { label: "Description", pdf: 19, excel: 40 },
  { label: "Brand", pdf: 8, excel: 18 },
  { label: "Vendor", pdf: 14, excel: 28 },
  { label: "QC Passed", pdf: 7, excel: 12, quantity: true },
  { label: "Available to Ship", pdf: 8, excel: 18, quantity: true },
  { label: "HSN", pdf: 7, excel: 14 },
  { label: "EUDR Status", pdf: 10, excel: 21 },
  { label: "Readiness", pdf: 8, excel: 14 },
];

const escapeHtml = (value) => String(value ?? "").replace(/[&<>"']/g, (character) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
})[character]);

const readinessOf = (row) => row.ready_to_ship ? "ready" : "not_ready";

function filterExportRows(rows, { search, brand, vendor, eudr_status, readiness }) {
  const query = search.toLowerCase();
  return rows.filter((row) => {
    if (brand && row.brand !== brand) return false;
    if (vendor && row.vendor !== vendor) return false;
    if (eudr_status && row.eudr_status !== eudr_status) return false;
    if (readiness && readinessOf(row) !== readiness) return false;

    return [row.item_code, row.description, row.order_id, row.brand, row.vendor]
      .some((value) => String(value ?? "").toLowerCase().includes(query));
  }).sort((a, b) => a.item_code.localeCompare(b.item_code, undefined, { numeric: true })
    || a.order_id.localeCompare(b.order_id, undefined, { numeric: true }));
}

function exportCells(row) {
  return [row.order_id, row.item_code, row.description, row.brand, row.vendor,
    row.qc_passed_quantity, row.available_quantity, row.hs_code,
    EUDR_LABELS[row.eudr_status], READINESS_LABELS[readinessOf(row)]];
}

function buildExcel(cells) {
  const workbook = XLSX.utils.book_new();
  const sheet = XLSX.utils.aoa_to_sheet([COLUMNS.map(({ label }) => label), ...cells]);
  sheet["!cols"] = COLUMNS.map(({ excel }) => ({ wch: excel }));
  sheet["!autofilter"] = { ref: sheet["!ref"] };
  XLSX.utils.book_append_sheet(workbook, sheet, TITLE);
  return XLSX.write(workbook, { type: "buffer", bookType: "xlsx" });
}

function buildPdf(cells, filters) {
  const filterSummary = [
    filters.brand && `Brand ${filters.brand}`,
    filters.vendor && `Vendor ${filters.vendor}`,
    EUDR_LABELS[filters.eudr_status],
    READINESS_LABELS[filters.readiness],
    filters.search && `Search ${filters.search}`,
  ].filter(Boolean).map(escapeHtml).join(" / ");
  const columns = COLUMNS.map(({ pdf }) => `<col style="width:${pdf}%">`).join("");
  const headers = COLUMNS.map(({ label, quantity }) =>
    `<th scope="col"${quantity ? ' class="quantity"' : ""}>${label}</th>`).join("");
  const body = cells.map((values) => `<tr>${values.map((value, index) =>
    `<td${COLUMNS[index].quantity ? ' class="quantity"' : ""}>${escapeHtml(value ?? "")}</td>`).join("")}</tr>`).join("");

  return renderPdf({
    landscape: true,
    html: `<article class="goods-ready-report">
      <h1>${TITLE}</h1>
      <p>${cells.length} ${cells.length === 1 ? "PO line" : "PO lines"}${filterSummary ? ` / ${filterSummary}` : ""}</p>
      <table><colgroup>${columns}</colgroup><thead><tr>${headers}</tr></thead>
        <tbody>${body || `<tr><td colspan="${COLUMNS.length}">No matching PO lines.</td></tr>`}</tbody>
      </table>
    </article>`,
    extraCss: `
      .goods-ready-report h1 { font-size: 20px; }
      .goods-ready-report p { margin: 0 0 3mm; color: #59524a; overflow-wrap: anywhere; }
      .goods-ready-report table > :not(caption) > * > * { padding: 1mm 1.5mm; }
      .goods-ready-report th, .goods-ready-report td { text-align: left; overflow-wrap: anywhere; }
      .goods-ready-report .quantity { text-align: right; }
      .goods-ready-report td { border-bottom: 1px solid #ded9d2; }
      @page { @bottom-right { content: "Page " counter(page) " of " counter(pages); color: #59524a; font-size: 8pt; } }
    `,
  });
}

async function buildGoodsReadyExport(rows, filters, format) {
  const cells = filterExportRows(rows, filters).map(exportCells);
  return {
    buffer: format === "pdf" ? await buildPdf(cells, filters) : buildExcel(cells),
    rowCount: cells.length,
  };
}

module.exports = { buildGoodsReadyExport };
