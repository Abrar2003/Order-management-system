const { formatDateOnlyDDMMYYYY } = require("../helpers/dateOnly");

const escapeHtml = (value) => String(value ?? "").replace(/[&<>"']/g, (character) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
})[character]);

const cbmFormat = new Intl.NumberFormat("en-GB", {
  useGrouping: false,
  minimumFractionDigits: 2,
  maximumFractionDigits: 6,
});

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
              <col style="width:17%"><col style="width:8%"><col style="width:14%">
              <col style="width:15%"><col style="width:16%"><col style="width:14%"><col style="width:16%">
            </colgroup>
            <thead>
              <tr>
                <th>Order ID</th><th>Items</th><th>Total CBM</th><th>Pending CBM</th>
                <th>Order Date</th><th>ETD</th><th>Revised ETD</th>
              </tr>
              <tr class="po-summary">
                <td>${escapeHtml(order.order_id)}</td><td>${order.items}</td>
                <td>${cbmFormat.format(order.total_cbm)}</td><td>${cbmFormat.format(order.total_pending_cbm)}</td>
                <td>${formatDateOnlyDDMMYYYY(order.order_date, "N/A")}</td>
                <td>${formatDateOnlyDDMMYYYY(order.ETD, "N/A")}</td>
                <td>${formatDateOnlyDDMMYYYY(order.revised_ETD, "N/A")}</td>
              </tr>
              <tr class="item-headings">
                <th>Item Code</th><th colspan="3">Description</th>
                <th class="number">Quantity</th><th class="number">Item CBM</th><th class="number">Total CBM</th>
              </tr>
            </thead>
            <tbody>
              ${order.item_details.map((item) => `
                <tr>
                  <td>${escapeHtml(item.item_code || "N/A")}</td>
                  <td colspan="3">${escapeHtml(item.description || "N/A")}</td>
                  <td class="number">${item.quantity}</td>
                  <td class="number">${item.item_cbm > 0 ? cbmFormat.format(item.item_cbm) : "N/A"}</td>
                  <td class="number">${item.cbm > 0 ? cbmFormat.format(item.cbm) : "N/A"}</td>
                </tr>
              `).join("")}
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

module.exports = { buildOrdersByBrandReport };
