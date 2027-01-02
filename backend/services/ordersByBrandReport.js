const XLSX = require("xlsx");
const { formatDateOnlyDDMMYYYY } = require("../helpers/dateOnly");

const ORDER_HEADERS = [
  "Order ID", "Items", "Pending Quantity", "Total CBM", "Pending CBM", "Order Date", "ETD", "Revised ETD",
];
const ITEM_HEADERS = ["Item Code", "Description", "Quantity", "Pending Quantity", "Item CBM", "Total CBM", "Pending CBM"];
const XLS_DATA_ROWS_PER_SHEET = 65_535;

const escapeHtml = (value) => String(value ?? "").replace(/[&<>"']/g, (character) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
})[character]);

const formatCbm = (value) => value === "N/A" ? value : Number(value).toFixed(2);

const orderCells = (order) => [
  order.order_id,
  order.items,
  order.item_details.reduce((sum, item) => sum + item.pending_quantity, 0),
  order.total_cbm,
  order.total_pending_cbm,
  formatDateOnlyDDMMYYYY(order.order_date, "N/A"),
  formatDateOnlyDDMMYYYY(order.ETD, "N/A"),
  formatDateOnlyDDMMYYYY(order.revised_ETD, "N/A"),
];

const itemCells = (item) => [
  item.item_code || "N/A",
  item.description || "N/A",
  item.quantity,
  item.pending_quantity,
  item.item_cbm > 0 ? item.item_cbm : "N/A",
  item.cbm > 0 ? item.cbm : "N/A",
  item.pending_quantity === 0 || item.cbm > 0 ? item.pending_cbm : "N/A",
];

const appendSheets = (workbook, name, headers, rows, widths) => {
  const cbmColumns = headers.map((header) => header.endsWith(" CBM"));
  for (let start = 0; start < rows.length; start += XLS_DATA_ROWS_PER_SHEET) {
    const sheetRows = rows.slice(start, start + XLS_DATA_ROWS_PER_SHEET).map((row) =>
      row.map((value, index) => cbmColumns[index] && typeof value === "number"
        ? { t: "n", v: Number(formatCbm(value)), z: "0.00" }
        : value),
    );
    const sheet = XLSX.utils.aoa_to_sheet([headers, ...sheetRows]);
    sheet["!cols"] = widths.map((wch) => ({ wch }));
    const sheetName = start === 0 ? name : `${name} ${start / XLS_DATA_ROWS_PER_SHEET + 1}`;
    XLSX.utils.book_append_sheet(workbook, sheet, sheetName);
  }
};

const buildOrdersByBrandWorkbook = (orders) => {
  const workbook = XLSX.utils.book_new();
  appendSheets(workbook, "Orders", [...ORDER_HEADERS, "Brand", "Vendor"],
    orders.map((order) => [...orderCells(order), order.brand, order.vendor]),
    [16, 8, 19, 13, 14, 14, 14, 14, 18, 32]);
  appendSheets(workbook, "Items", ["Order ID", ...ITEM_HEADERS],
    orders.flatMap((order) => order.item_details.map((item) => [order.order_id, ...itemCells(item)])),
    [16, 16, 55, 12, 19, 12, 13, 14]);
  return XLSX.write(workbook, { type: "buffer", bookType: "biff8" });
};

const renderItemRow = (tag, values) => `<tr${tag === "th" ? ' class="item-headings"' : ""}>
  ${values.map((value, index) => {
    const attributes = index === 1 ? ' colspan="2"' : index >= 2 ? ' class="number"' : "";
    return `<${tag}${attributes}>${escapeHtml(value)}</${tag}>`;
  }).join("")}
</tr>`;

const buildOrdersByBrandReport = (orders, { brand, vendor }) => {
  const context = [brand, vendor].filter(Boolean).map(escapeHtml).join(" / ");
  return {
    margin: { top: "12mm", bottom: "15mm" },
    html: `
      <article class="brand-orders">
        <header>
          <h1>Orders by Brand</h1>
          ${context ? `<p>${context}</p>` : ""}
        </header>
        ${orders.map((order) => `
          <table aria-label="Order ${escapeHtml(order.order_id)}">
            <colgroup>
              <col style="width:14%"><col style="width:7%"><col style="width:17%"><col style="width:10%">
              <col style="width:16%"><col style="width:11%"><col style="width:11%"><col style="width:14%">
            </colgroup>
            <thead>
              <tr>${ORDER_HEADERS.map((label) => `<th>${label}</th>`).join("")}</tr>
              <tr class="po-summary">
                ${orderCells(order).map((value, index) =>
                  `<td>${escapeHtml(index === 3 || index === 4 ? formatCbm(value) : value)}</td>`).join("")}
              </tr>
              ${renderItemRow("th", ITEM_HEADERS)}
            </thead>
            <tbody>
              ${order.item_details.map((item) => renderItemRow("td",
                itemCells(item).map((value, index) => index >= 4 ? formatCbm(value) : value),
              )).join("")}
            </tbody>
          </table>
        `).join("")}
      </article>
    `,
    extraCss: `
      @page {
        @bottom-right {
          content: "Page " counter(page) " of " counter(pages);
          color: #635951;
          font: 8pt Arial, sans-serif;
        }
      }
      .brand-orders { font-size: 9pt; }
      .brand-orders header { margin-bottom: 5mm; break-after: avoid; }
      .brand-orders header h1 { font-size: 20pt; margin-bottom: 1mm; }
      .brand-orders header p { color: #635951; margin: 0; overflow-wrap: anywhere; }
      .brand-orders table { margin-bottom: 5mm; text-align: left; }
      .brand-orders thead { break-inside: avoid; }
      .pdf-report .brand-orders thead th { border-bottom: 0.5pt solid #ccbba9 !important; }
      .brand-orders .po-summary td { background: #fbf8f3; font-weight: bold; }
      .pdf-report .brand-orders .item-headings th { background: #f8f5f0 !important; }
      .brand-orders tbody td { border-bottom: 0.5pt solid #ded4c8; }
      .brand-orders td, .brand-orders th { overflow-wrap: anywhere; }
      .brand-orders .number { text-align: right; }
    `,
  };
};

module.exports = { buildOrdersByBrandReport, buildOrdersByBrandWorkbook };
