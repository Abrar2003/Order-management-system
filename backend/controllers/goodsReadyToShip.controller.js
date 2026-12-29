const mongoose = require("mongoose");
const Order = require("../models/order.model");
const { escapeRegex } = require("../helpers/itemQuery");
const { deriveOrderProgress } = require("../helpers/orderStatus");
const { normalizeUserRoleKey } = require("../helpers/userRole");
const { getVendorName } = require("../helpers/vendorRef");
const { buildGoodsReadyExport } = require("../services/goodsReadyToShipExport.service");
const {
  ACTIVE_ORDER_MATCH,
  fetchPackedGoodsOrders,
  fetchPackedGoodsItems,
  normalizeOrderKey,
} = require("../services/packedGoods.service");
const { applyDataAccessMatch } = require("../services/userDataAccess.service");
const { getShippingItemCode, getShippingReadiness } = require("../services/shippingReadiness.service");
const { isConfigured: isWasabiConfigured, getSignedObjectUrl } = require("../services/wasabiStorage.service");

const getPoKey = (order) => JSON.stringify([
  normalizeOrderKey(order.order_id) || String(order._id),
  String(order.brand ?? "").trim().toLowerCase(),
  getVendorName(order.vendor).toLowerCase(),
]);

async function productImagePreview(image) {
  const key = String(image?.key || image?.public_id || "").trim();
  const originalName = String(image?.originalName || "").trim();
  let url = String(image?.link || image?.url || "").trim();

  if (key && isWasabiConfigured()) {
    try {
      url = await getSignedObjectUrl(key, { filename: originalName });
    } catch (error) {
      console.warn("Could not sign Goods Ready to Ship item photo", error.message);
    }
  }

  return url ? { product_image_url: url, product_image_name: originalName } : {};
}

function readinessRow(order, progress, hsCode) {
  const confirmation = order.shipping_readiness;
  const readiness = getShippingReadiness(order, progress, hsCode);

  return {
    id: String(order._id),
    order_id: order.order_id,
    item_code: getShippingItemCode(order),
    description: order.item?.description || "",
    brand: order.brand,
    vendor: getVendorName(order.vendor),
    hs_code: readiness.hsCode,
    eudr_status: readiness.eudrStatus,
    qc_passed_quantity: progress.passed_quantity,
    available_quantity: progress.inspected_unshipped_quantity,
    ready_to_ship: readiness.readyToShip,
    needs_reconfirmation: readiness.needsReconfirmation,
    readiness_revision: confirmation?.revision ?? 0,
    confirmed_at: readiness.confirmed ? confirmation.updated_at : null,
    confirmed_by: readiness.confirmed ? confirmation.updated_by.name : null,
  };
}

async function readRows(user, orderId, { includeProductImages = false } = {}) {
  const fetchOrders = (match) => fetchPackedGoodsOrders({
    orderMatch: { ...ACTIVE_ORDER_MATCH, ...match },
    user,
    fields: "order_id item brand vendor quantity shipment.quantity qc_record updatedAt shipping_readiness",
    qcFields: "quantities.qc_passed",
  });

  const orders = await fetchOrders(orderId ? { _id: orderId } : {});
  if (orderId && orders.length) {
    const poNumber = normalizeOrderKey(orders[0].order_id);
    if (poNumber) {
      const decimalSuffix = /^\d+$/.test(poNumber) ? "(?:\\.0+)?" : "";
      const siblings = await fetchOrders({
        _id: { $ne: orderId },
        order_id: new RegExp(`^\\s*${escapeRegex(poNumber)}${decimalSuffix}\\s*$`, "i"),
      });
      orders.push(...siblings);
    }
  }

  const progressByLine = orders.map((order) => ({
    order,
    poKey: getPoKey(order),
    progress: deriveOrderProgress({ orderEntry: order }),
  }));
  const incompletePos = new Set(progressByLine
    .filter(({ progress }) => progress.pending_inspection_quantity > 0)
    .map(({ poKey }) => poKey));
  const lines = progressByLine.filter(({ order, poKey, progress }) => orderId
    ? String(order._id) === orderId.toLowerCase()
    : !incompletePos.has(poKey) && progress.inspected_unshipped_quantity > 0);
  const itemCodes = [...new Set(lines.map(({ order }) => getShippingItemCode(order)).filter(Boolean))];
  const items = await fetchPackedGoodsItems({
    itemCodes, user, fields: includeProductImages ? "code hs_code image" : "code hs_code",
  });
  const itemsByCode = new Map(items.map((item) => [item.code, item]));
  const imagesByCode = new Map();
  if (includeProductImages) {
    await Promise.all(items.map(async (item) => {
      imagesByCode.set(item.code, await productImagePreview(item.image));
    }));
  }

  return lines.map(({ order, poKey, progress }) => {
    const code = getShippingItemCode(order);
    const row = readinessRow(order, progress, itemsByCode.get(code)?.hs_code);
    return { order, fullyPacked: !incompletePos.has(poKey), row: { ...row, ...imagesByCode.get(code) } };
  });
}

exports.list = async (req, res) => {
  try {
    const rows = await readRows(req.user, null, { includeProductImages: true });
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
    const { order, fullyPacked, row } = current;
    if (row.readiness_revision !== revision) return stale();
    if (ready) {
      if (!fullyPacked) {
        return res.status(409).json({ message: "The full order quantity must pass QC before marking this line ready." });
      }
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
    const [updated] = await readRows(req.user, id, { includeProductImages: true });
    return res.json({ data: updated?.fullyPacked && updated.row.available_quantity > 0 ? updated.row : null });
  } catch (error) {
    console.error("Goods Ready to Ship update failed", error);
    return res.status(500).json({ message: "Could not save readiness. Refresh the page to check the current status." });
  }
};
