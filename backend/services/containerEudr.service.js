const Item = require("../models/item.model");
const Order = require("../models/order.model");
const Sample = require("../models/sample.model");
const { applyDataAccessMatch } = require("./userDataAccess.service");
const { key } = require("../integrations/eudrV2.source");

// EUDR Wood Products – HS Code Scope List.xlsx, In scope!A4:A38.
// Keep chapter and heading prefixes. Use only the international HS digits of longer entries.
const scopeCodes = [
  "47", "48",
  "4401", "4402", "4403", "4404", "4405", "4406", "4407", "4408", "4409", "4410", "4411",
  "4412", "4413", "4414", "4415", "4416", "4417", "4418", "4419", "4420", "4421",
  "940330", "940340", "940350", "940360", "940391",
  "940131", "940141", "940161", "940169", "940180", "940191", "940610",
];

function classifyHsn(value) {
  const raw = String(value ?? "").trim();
  if (!/^\d+(?:[ .]\d+)*$/.test(raw)) return "needs_hsn_review";
  const digits = raw.replace(/[ .]/g, "").slice(0, 6);
  if (digits.length < 4) return "needs_hsn_review";
  if (scopeCodes.some((code) => digits.startsWith(code))) return "required";
  if (scopeCodes.some((code) => code.startsWith(digits))) return "needs_hsn_review";
  return "not_required";
}

const normalizeItemCode = (value) => String(value ?? "").trim().replace(/\s+/g, " ");

async function getContainerEudrStatuses(containers, user, activeOrderMatch) {
  if (!containers.length) return new Map();
  const statuses = new Map(containers.map((number) => [key(number), "not_required"]));
  const orders = [];
  const samples = [];
  for (let offset = 0; offset < containers.length; offset += 500) {
    const numbers = containers.slice(offset, offset + 500).map((number) => {
      const escaped = number.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      return new RegExp("^\\s*" + escaped + "\\s*$", "i");
    });
    const shipmentMatch = { shipment: { $elemMatch: { container: { $in: numbers }, quantity: { $gt: 0 } } } };
    const [orderBatch, sampleBatch] = await Promise.all([
      Order.find(applyDataAccessMatch({ ...activeOrderMatch, ...shipmentMatch }, user))
        .select("item.item_code shipment.container shipment.quantity").lean(),
      Sample.find(applyDataAccessMatch(shipmentMatch, user))
        .select("hs_code shipment.container shipment.quantity").lean(),
    ]);
    orders.push(...orderBatch);
    samples.push(...sampleBatch);
  }

  const itemCodes = [...new Set(orders.map((order) => normalizeItemCode(order.item?.item_code)).filter(Boolean))];
  const items = itemCodes.length
    ? await Item.find(applyDataAccessMatch({ code: { $in: itemCodes } }, user, {
      brandFields: ["brand", "brand_name", "brands"],
      vendorFields: ["vendors"],
    })).select("code hs_code").lean()
    : [];
  const hsnByItem = new Map(items.map((item) => [item.code, item.hs_code]));

  function addShipments(shipments, value) {
    const status = classifyHsn(value);
    for (const shipment of shipments || []) {
      if (!(Number(shipment.quantity) > 0)) continue;
      const containerKey = key(shipment.container);
      const previous = statuses.get(containerKey);
      if (previous && (status === "required" || previous === "not_required")) {
        statuses.set(containerKey, status);
      }
    }
  }
  for (const order of orders) addShipments(order.shipment, hsnByItem.get(normalizeItemCode(order.item?.item_code)));
  for (const sample of samples) addShipments(sample.shipment, sample.hs_code);
  return statuses;
}

module.exports = { classifyHsn, getContainerEudrStatuses };
