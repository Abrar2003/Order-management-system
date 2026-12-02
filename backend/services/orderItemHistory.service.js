const Order = require("../models/order.model");
const OrderEditLog = require("../models/orderEditLog.model");
const Item = require("../models/item.model");
const { applyItemDataAccess, escapeRegex } = require("../helpers/itemQuery");
const { getItemDescriptionCorrections, ITEM_DESCRIPTION_HISTORY_FIELDS } = require("../helpers/itemUpdateHistory");
const { getVendorName } = require("../helpers/vendorRef");
const { applyDataAccessMatch } = require("./userDataAccess.service");

const HISTORY_FIELDS = { "Item Code": "item_code", Description: "description" };
const IDENTITY_FIELDS = { "Order ID": "order_id", Brand: "brand", Vendor: "vendor", "Item Code": "item_code" };
const ORDER_ITEM_AUDIT_FIELDS = [...Object.keys(IDENTITY_FIELDS), "Description"];
const SORT_NEWEST = { createdAt: -1, _id: -1 };
const LOG_FIELDS = "order_row order_id item_code brand vendor changes createdAt edited_by_name remarks";

const text = (value) => String(value ?? "").trim();
const comparisonText = (value) => text(value).toLowerCase();
const auditText = (value) => text(value) || "Not Set";
const exactPo = (value) => new RegExp(`^${escapeRegex(value)}$`, "i");

const orderIdentity = (order) => ({
  order_id: text(order.order_id),
  brand: text(order.brand),
  vendor: getVendorName(order.vendor),
  item_code: text(order.item?.item_code),
  description: auditText(order.item?.description),
});

const matchesIdentity = (left, right) => Object.values(IDENTITY_FIELDS).every(
  (key) => comparisonText(left[key]) === comparisonText(right[key]),
);

const getLogStates = (log, description) => {
  const after = { ...log, vendor: getVendorName(log.vendor), description };
  const before = { ...after };
  for (const change of log.changes || []) {
    const field = change.field === "Description" ? "description" : IDENTITY_FIELDS[change.field];
    if (!field) continue;
    before[field] = auditText(change.before);
    after[field] = auditText(change.after);
  }
  return { before, after };
};

const isEarlier = (log, cursor) => !cursor || (
  log.createdAt < cursor.createdAt || (
    Number(log.createdAt) === Number(cursor.createdAt) && String(log._id) < String(cursor._id)
  )
);

const canFollowIdentity = (identity) => (
  identity.order_id && identity.order_id !== "Not Set" &&
  identity.item_code && identity.item_code !== "Not Set"
);

const getLegacyLogs = async (order, user, linked) => {
  if (!order.createdAt) return [];

  let identity = orderIdentity(order);
  for (const log of linked) {
    const { before, after } = getLogStates(log, identity.description);
    if (!matchesIdentity(identity, after) || identity.description !== after.description) return [];
    identity = before;
  }

  const history = [];
  let cursor = linked.at(-1);
  const poRows = new Map();
  while (canFollowIdentity(identity)) {
    const po = comparisonText(identity.order_id);
    if (!poRows.has(po)) {
      const orderId = exactPo(identity.order_id);
      const [logs, otherOrders] = await Promise.all([
        OrderEditLog.find(applyDataAccessMatch({
          createdAt: { $gte: order.createdAt },
          "changes.field": { $in: ORDER_ITEM_AUDIT_FIELDS },
          $or: [
            { order_id: orderId },
            { changes: { $elemMatch: { field: "Order ID", before: orderId } } },
          ],
        }, user)).select(LOG_FIELDS).sort(SORT_NEWEST).lean(),
        Order.find({ _id: { $ne: order._id }, order_id: orderId })
          .select("order_id item.item_code brand vendor createdAt").lean(),
      ]);
      poRows.set(po, { logs, otherOrders, index: 0 });
    }

    const candidates = poRows.get(po);
    let matched = false;
    while (candidates.index < candidates.logs.length) {
      const log = candidates.logs[candidates.index++];
      if (!isEarlier(log, cursor)) continue;
      const { before, after } = getLogStates(log, identity.description);
      if (!matchesIdentity(identity, after)) {
        // A different row used this identity, or a change back to it is missing.
        if (matchesIdentity(identity, before)) return history;
        continue;
      }
      if (log.order_row || identity.description !== after.description || candidates.otherOrders.some(
        (other) => (!other.createdAt || other.createdAt <= log.createdAt) && matchesIdentity(identity, orderIdentity(other)),
      )) return history;

      history.push(log);
      identity = before;
      cursor = log;
      matched = true;
      break;
    }
    if (!matched) break;
  }
  return history;
};

const getOrderItemHistory = async (order, user) => {
  const code = text(order.item?.item_code);
  const [linked, item] = await Promise.all([
    OrderEditLog.find(applyDataAccessMatch({ order_row: order._id }, user))
      .select(LOG_FIELDS).sort(SORT_NEWEST).lean(),
    code ? Item.findOne(applyItemDataAccess({ code }, user)).select(ITEM_DESCRIPTION_HISTORY_FIELDS).lean() : null,
  ]);
  const logs = [...linked, ...await getLegacyLogs(order, user, linked)];
  const history = { item_code: [], description: [] };

  for (const log of logs) {
    const remarks = (log.remarks || []).filter((remark) => (
      remark && !/^(edited fields:|requested fields:|no net changes detected)/i.test(remark)
    ));
    for (const { field, before, after } of log.changes || []) {
      const key = HISTORY_FIELDS[field];
      if (!Object.hasOwn(history, key)) continue;
      history[key].push({
        id: String(log._id), before, after, updated_at: log.createdAt,
        updated_by_name: log.edited_by_name, remarks,
      });
    }
  }

  const corrections = getItemDescriptionCorrections(item, order.item?.description);
  for (const [index, correction] of corrections.entries()) {
    history.description.push({
      id: `item-description-${index}`,
      before: auditText(correction.before?.description),
      after: auditText(correction.after?.description),
      updated_at: correction.timestamp,
      updated_by_name: correction.actor?.name,
      remarks: ["Description updated in Items."],
    });
  }
  history.description.sort((left, right) => new Date(right.updated_at) - new Date(left.updated_at));
  return history;
};

module.exports = { getOrderItemHistory, ORDER_ITEM_AUDIT_FIELDS };
