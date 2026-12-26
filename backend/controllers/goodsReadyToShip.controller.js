const mongoose = require("mongoose");
const Order = require("../models/order.model");
const { deriveOrderProgress } = require("../helpers/orderStatus");
const { normalizeUserRoleKey } = require("../helpers/userRole");
const { getVendorName } = require("../helpers/vendorRef");
const { classifyHsn } = require("../services/containerEudr.service");
const { buildGoodsReadyExport } = require("../services/goodsReadyToShipExport.service");
const {
  ACTIVE_ORDER_MATCH,
  fetchPackedGoodsOrders,
  fetchPackedGoodsItems,
} = require("../services/packedGoods.service");
const { applyDataAccessMatch } = require("../services/userDataAccess.service");

const itemCode = (order) => String(order.item?.item_code ?? "").trim();

function readinessRow(order, progress, hsCode) {
  const hsn = String(hsCode ?? "").trim();
  const status = classifyHsn(hsn);
  const confirmation = order.shipping_readiness;
  const ready = confirmation?.confirmed === true
    && confirmation.item_code === itemCode(order)
    && confirmation.hs_code === hsn
    && status !== "needs_hsn_review"
    && confirmation.passed_quantity === progress.passed_quantity
    && confirmation.available_quantity >= progress.inspected_unshipped_quantity;

  return {
    id: String(order._id),
    order_id: order.order_id,
    item_code: itemCode(order),
    description: order.item?.description || "",
    brand: order.brand,
    vendor: getVendorName(order.vendor),
    hs_code: hsn,
    eudr_status: status,
    qc_passed_quantity: progress.passed_quantity,
    available_quantity: progress.inspected_unshipped_quantity,
    ready_to_ship: ready && progress.inspected_unshipped_quantity > 0,
    needs_reconfirmation: confirmation?.confirmed === true && !ready,
    readiness_revision: confirmation?.revision ?? 0,
    confirmed_at: ready ? confirmation.updated_at : null,
    confirmed_by: ready ? confirmation.updated_by.name : null,
  };
}

async function readRows(user, orderId) {
  const orderMatch = orderId ? { ...ACTIVE_ORDER_MATCH, _id: orderId } : ACTIVE_ORDER_MATCH;
  const orders = await fetchPackedGoodsOrders({
    orderMatch,
    user,
    fields: "order_id item brand vendor quantity shipment.quantity qc_record updatedAt shipping_readiness",
    qcFields: "quantities.qc_passed",
  });
  const lines = orders.map((order) => ({ order, progress: deriveOrderProgress({ orderEntry: order }) }))
    .filter(({ progress }) => orderId || progress.inspected_unshipped_quantity > 0);
  const itemCodes = [...new Set(lines.map(({ order }) => itemCode(order)).filter(Boolean))];
  const items = await fetchPackedGoodsItems({ itemCodes, user, fields: "code hs_code" });
  const hsCodes = new Map(items.map((item) => [item.code, item.hs_code]));

  return lines.map(({ order, progress }) => ({ order, row: readinessRow(order, progress, hsCodes.get(itemCode(order))) }));
}

exports.list = async (req, res) => {
  try {
    const rows = await readRows(req.user);
    const data = rows.map(({ row }) => row);
    res.set("Cache-Control", "no-store");
    return res.json({ data });
  } catch (error) {
    console.error("Goods Ready to Ship list failed", error);
    return res.status(500).json({ message: "Could not load goods ready to ship." });
  }
};

exports.exportReport = async (req, res, format) => {
  const { search = "", brand = "", vendor = "", eudr_status = "", readiness = "" } = req.query;
  if ([search, brand, vendor, eudr_status, readiness].some((value) => typeof value !== "string")) {
    return res.status(400).json({ message: "Invalid Goods Ready to Ship export filters." });
  }

  try {
    const lines = await readRows(req.user);
    const { buffer, rowCount } = await buildGoodsReadyExport(lines.map(({ row }) => row), {
      search: search.trim(), brand, vendor, eudr_status, readiness,
    }, format);
    res.locals.exportRowCount = rowCount;
    res.set("Cache-Control", "no-store");
    res.attachment(`goods-ready-to-ship-${new Date().toISOString().slice(0, 10)}.${format}`);
    return res.send(buffer);
  } catch (error) {
    console.error("Goods Ready to Ship export failed", error);
    return res.status(500).json({ message: "Could not export goods ready to ship." });
  }
};

exports.update = async (req, res) => {
  if (normalizeUserRoleKey(req.user?.role) === "qc") {
    return res.status(403).json({ message: "QC users have read-only access to Goods Ready to Ship." });
  }

  const { id } = req.params;
  const { ready_to_ship: ready, readiness_revision: revision, ...expected } = req.body ?? {};
  if (!mongoose.isObjectIdOrHexString(id) || typeof ready !== "boolean"
    || !Number.isSafeInteger(revision) || revision < 0) {
    return res.status(400).json({ message: "Select a valid PO line and readiness setting." });
  }

  const stale = () => res.status(409).json({ message: "This PO line changed. Review the latest details and try again." });
  try {
    const [current] = await readRows(req.user, id);
    if (!current) return res.status(404).json({ message: "PO line not found." });
    const { order, row } = current;
    if (row.readiness_revision !== revision) return stale();
    if (ready) {
      if (row.eudr_status === "needs_hsn_review") {
        return res.status(409).json({ message: "Add a valid item HSN before marking this line ready." });
      }
      if (row.available_quantity <= 0) {
        return res.status(409).json({ message: "This PO line has no QC-passed units available to ship." });
      }
      if (expected.item_code !== row.item_code || expected.hs_code !== row.hs_code
        || expected.qc_passed_quantity !== row.qc_passed_quantity
        || expected.available_quantity !== row.available_quantity) return stale();
    }

    const confirmation = {
      confirmed: ready,
      revision: revision + 1,
      item_code: row.item_code,
      hs_code: row.hs_code,
      passed_quantity: row.qc_passed_quantity,
      available_quantity: row.available_quantity,
      updated_at: new Date(),
      updated_by: {
        user: req.user._id,
        name: String(req.user.name || req.user.username || req.user.email || "").trim(),
      },
    };
    const match = applyDataAccessMatch({
      ...ACTIVE_ORDER_MATCH,
      _id: id,
      updatedAt: order.updatedAt ?? null,
      "shipping_readiness.revision": order.shipping_readiness?.revision ?? null,
    }, req.user);
    const result = await Order.updateOne(match, { $set: { shipping_readiness: confirmation } }, {
      timestamps: false,
      runValidators: true,
    });
    if (!result.matchedCount) return stale();

    // QC and HSN are stored separately. Read again so the response reflects any concurrent change.
    const [updated] = await readRows(req.user, id);
    return res.json({ data: updated?.row?.available_quantity > 0 ? updated.row : null });
  } catch (error) {
    console.error("Goods Ready to Ship update failed", error);
    return res.status(500).json({ message: "Could not save readiness. Refresh the page to check the current status." });
  }
};
