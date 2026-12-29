const { classifyHsn } = require("./containerEudr.service");

const getShippingItemCode = (order) => String(order.item?.item_code ?? "").trim();

function getShippingReadiness(order, progress, hsCode) {
  const hsn = String(hsCode ?? "").trim();
  const status = classifyHsn(hsn);
  const confirmation = order.shipping_readiness;
  const confirmed = confirmation?.confirmed === true
    && confirmation.item_code === getShippingItemCode(order)
    && confirmation.hs_code === hsn
    && status !== "needs_hsn_review"
    && confirmation.passed_quantity === progress.passed_quantity
    && confirmation.available_quantity >= progress.inspected_unshipped_quantity;

  return {
    hsCode: hsn,
    eudrStatus: status,
    confirmed,
    readyToShip: confirmed && progress.inspected_unshipped_quantity > 0,
    needsReconfirmation: confirmation?.confirmed === true && !confirmed,
  };
}

module.exports = { getShippingItemCode, getShippingReadiness };
