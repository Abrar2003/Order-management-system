const { toDateOnlyIso } = require("./dateOnly");

const ORDER_STATUS_SEQUENCE = [
  "Pending",
  "Under Inspection",
  "Inspection Done",
  "Partial Shipped",
  "Shipped",
];

const toNonNegativeNumber = (value, fallback = 0) => {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(0, parsed);
};

const toSortableTimestamp = (value, fallback = 0) => {
  if (!value) return fallback;

  if (value instanceof Date) {
    const timestamp = value.getTime();
    return Number.isNaN(timestamp) ? fallback : timestamp;
  }

  const normalized = String(value || "").trim();
  if (!normalized) return fallback;

  if (/^\d{4}-\d{2}-\d{2}$/.test(normalized)) {
    const parsedIsoDate = new Date(`${normalized}T00:00:00Z`);
    return Number.isNaN(parsedIsoDate.getTime())
      ? fallback
      : parsedIsoDate.getTime();
  }

  const parsed = new Date(normalized);
  return Number.isNaN(parsed.getTime()) ? fallback : parsed.getTime();
};

const normalizeRequestHistoryStatus = (value = "") => {
  const normalized = String(value || "").trim().toLowerCase();
  if (normalized === "pending") return "open";
  if (normalized === "transferred") return "transfered";
  return normalized;
};

const resolveLatestRequestEntry = (requestHistory = []) =>
  Array.isArray(requestHistory) ? requestHistory.at(-1) || null : null;

const resolveLatestInspectionRecord = (inspectionRecords = []) => {
  const entries = (Array.isArray(inspectionRecords) ? inspectionRecords : [])
    .filter((entry) =>
      entry &&
      typeof entry === "object" &&
      (entry?.status ||
        entry?.inspection_date ||
        entry?.requested_date ||
        entry?.createdAt ||
        entry?.checked ||
        entry?.passed),
    );
  let latestEntry = null;
  let latestTimestamp = -1;

  entries.forEach((entry, index) => {
    const entryTimestamp = Math.max(
      toSortableTimestamp(entry?.inspection_date),
      toSortableTimestamp(entry?.requested_date),
      toSortableTimestamp(entry?.createdAt),
      index,
    );
    if (entryTimestamp >= latestTimestamp) {
      latestEntry = entry;
      latestTimestamp = entryTimestamp;
    }
  });

  return latestEntry;
};

const isOpenInspectionRecord = (inspectionRecord = null) => {
  if (!inspectionRecord) return null;
  if (inspectionRecord?.test_requirement_pending === true) return true;
  if (
    toNonNegativeNumber(inspectionRecord?.checked, 0) > 0 ||
    toNonNegativeNumber(inspectionRecord?.passed, 0) > 0
  ) {
    return false;
  }

  const status = String(inspectionRecord?.status || "").trim().toLowerCase();
  if (!status) return true;
  return ["pending", "open", "requested", "under inspection", "in progress", "in_progress"].includes(status);
};

const hasPendingTestRequirement = (qcRecord = null) =>
  qcRecord?.test_requirement_pending === true ||
  (Array.isArray(qcRecord?.inspection_record) &&
    qcRecord.inspection_record.some(
      (inspectionRecord) => inspectionRecord?.test_requirement_pending === true,
    ));

const normalizeOrderStatus = (value = "") => {
  const normalized = String(value || "").trim().toLowerCase();
  if (!normalized) return "";
  if (normalized === "partially shipped") return "Partial Shipped";
  if (normalized === "finalized") return "Inspection Done";

  return (
    ORDER_STATUS_SEQUENCE.find(
      (statusValue) => statusValue.toLowerCase() === normalized,
    ) || ""
  );
};

const getShipmentQuantityTotal = (shipmentEntries = []) =>
  (Array.isArray(shipmentEntries) ? shipmentEntries : []).reduce(
    (sum, entry) => sum + toNonNegativeNumber(entry?.quantity, 0),
    0,
  );

const getShippableQuantity = ({ orderQuantity = 0, qcRecord = null } = {}) => {
  const passedQuantity = toNonNegativeNumber(qcRecord?.quantities?.qc_passed, 0);
  const normalizedOrderQuantity = toNonNegativeNumber(orderQuantity, 0);
  return normalizedOrderQuantity > 0
    ? Math.min(normalizedOrderQuantity, passedQuantity)
    : passedQuantity;
};

const resolveShippedQuantity = ({
  shipmentEntries = [],
  shippedQuantity = null,
  orderQuantity = 0,
} = {}) => {
  const totalQuantity = toNonNegativeNumber(orderQuantity, 0);
  const resolvedQuantity =
    shippedQuantity === null || shippedQuantity === undefined
      ? getShipmentQuantityTotal(shipmentEntries)
      : toNonNegativeNumber(shippedQuantity, 0);

  if (totalQuantity <= 0) return resolvedQuantity;
  return Math.min(totalQuantity, resolvedQuantity);
};

const getInspectionRecordsForRequestEntry = (
  inspectionRecords = [],
  requestEntry = null,
) => {
  if (!requestEntry) return [];

  const records = Array.isArray(inspectionRecords) ? inspectionRecords : [];
  const requestHistoryId = String(
    requestEntry?._id ||
      requestEntry?.request_history_id ||
      requestEntry?.id ||
      "",
  ).trim();
  const requestDateKey = toDateOnlyIso(
    requestEntry?.request_date || requestEntry?.requested_date,
  );
  const requestInspectorId = String(
    requestEntry?.inspector?._id ||
      requestEntry?.inspector ||
      requestEntry?.inspector_id ||
      "",
  ).trim();

  if (requestHistoryId) {
    const exactMatches = records.filter(
      (record) => String(record?.request_history_id || "").trim() === requestHistoryId,
    );
    if (exactMatches.length > 0) return exactMatches;
  }

  if (!requestDateKey || !requestInspectorId) return [];
  const legacy = records.filter((record) => !record?.request_history_id &&
    toDateOnlyIso(record?.requested_date || record?.inspection_date || record?.createdAt) === requestDateKey &&
    String(record?.inspector?._id || record?.inspector || "").trim() === requestInspectorId);
  return legacy.length === 1 ? legacy : [];
};

const hasOpenQcRequest = ({
  qcRecord = null,
  remainingInspectionQuantity = 0,
} = {}) => {
  if (!qcRecord || remainingInspectionQuantity <= 0) return false;

  const latestRequest = resolveLatestRequestEntry(qcRecord.request_history);
  const inspections = latestRequest?._id
    ? getInspectionRecordsForRequestEntry(qcRecord.inspection_record, latestRequest)
    : qcRecord.inspection_record;
  const latestInspectionOpen = isOpenInspectionRecord(resolveLatestInspectionRecord(inspections));
  if (latestInspectionOpen !== null) return latestInspectionOpen;

  if (latestRequest) {
    return (
      normalizeRequestHistoryStatus(latestRequest?.status) === "open" &&
      toNonNegativeNumber(latestRequest?.quantity_requested, 0) > 0
    );
  }

  return toNonNegativeNumber(qcRecord?.quantities?.quantity_requested, 0) > 0;
};

const deriveOrderProgress = ({
  orderEntry = null,
  orderQuantity = null,
  shipmentEntries = null,
  shippedQuantity = null,
  qcRecord = null,
} = {}) => {
  const resolvedOrderQuantity = toNonNegativeNumber(
    orderQuantity ?? orderEntry?.quantity,
    0,
  );
  const resolvedShipmentEntries =
    shipmentEntries ?? orderEntry?.shipment ?? [];
  const resolvedQcRecord = qcRecord ?? orderEntry?.qc_record ?? null;
  const resolvedShippedQuantity = resolveShippedQuantity({
    shipmentEntries: resolvedShipmentEntries,
    shippedQuantity,
    orderQuantity: resolvedOrderQuantity,
  });
  const passedQuantity = getShippableQuantity({
    orderQuantity: resolvedOrderQuantity,
    qcRecord: resolvedQcRecord,
  });
  const pendingInspectionQuantity = Math.max(
    0,
    resolvedOrderQuantity - passedQuantity,
  );
  const inspectedUnshippedQuantity = Math.max(
    0,
    Math.min(
      resolvedOrderQuantity - resolvedShippedQuantity,
      passedQuantity - resolvedShippedQuantity,
    ),
  );
  const hasPendingTest = hasPendingTestRequirement(resolvedQcRecord);
  const hasOpenRequest = hasPendingTest || hasOpenQcRequest({
    qcRecord: resolvedQcRecord,
    remainingInspectionQuantity: pendingInspectionQuantity,
  });

  let status = "Pending";
  if (
    resolvedOrderQuantity > 0 &&
    resolvedShippedQuantity >= resolvedOrderQuantity
  ) {
    status = "Shipped";
  } else if (hasPendingTest) {
    status = "Under Inspection";
  } else if (
    resolvedOrderQuantity > 0 &&
    (!resolvedQcRecord || passedQuantity >= resolvedOrderQuantity) &&
    resolvedShippedQuantity > 0
  ) {
    status = "Partial Shipped";
  } else if (
    resolvedOrderQuantity > 0 &&
    passedQuantity >= resolvedOrderQuantity
  ) {
    status = "Inspection Done";
  } else if (hasOpenRequest) {
    status = "Under Inspection";
  }

  return {
    order_quantity: resolvedOrderQuantity,
    shipped_quantity: resolvedShippedQuantity,
    passed_quantity: passedQuantity,
    inspected_unshipped_quantity: inspectedUnshippedQuantity,
    pending_inspection_quantity: pendingInspectionQuantity,
    has_open_request: hasOpenRequest,
    status,
  };
};

const deriveOrderStatus = ({
  orderEntry = null,
  orderQuantity = null,
  shipmentEntries = null,
  shippedQuantity = null,
  qcRecord = null,
  allowCancelledOnZero = false,
} = {}) => {
  const resolvedOrderQuantity = toNonNegativeNumber(
    orderQuantity ?? orderEntry?.quantity,
    0,
  );

  if (allowCancelledOnZero && resolvedOrderQuantity <= 0) {
    return "Cancelled";
  }

  return deriveOrderProgress({
    orderEntry,
    orderQuantity: resolvedOrderQuantity,
    shipmentEntries,
    shippedQuantity,
    qcRecord,
  }).status;
};

const deriveGroupedOrderStatus = (statuses = []) => {
  const normalizedStatuses = [
    ...new Set(
      (Array.isArray(statuses) ? statuses : [])
        .map(normalizeOrderStatus)
        .filter(Boolean),
    ),
  ];

  if (normalizedStatuses.length === 0) return "Pending";
  if (normalizedStatuses.includes("Pending")) return "Pending";
  if (normalizedStatuses.includes("Under Inspection")) return "Under Inspection";
  if (normalizedStatuses.every((statusValue) => statusValue === "Shipped")) {
    return "Shipped";
  }
  if (
    normalizedStatuses.includes("Partial Shipped") ||
    normalizedStatuses.includes("Shipped")
  ) {
    return "Partial Shipped";
  }
  if (normalizedStatuses.includes("Inspection Done")) {
    return "Inspection Done";
  }

  return normalizedStatuses[0] || "Pending";
};

module.exports = {
  ORDER_STATUS_SEQUENCE,
  deriveGroupedOrderStatus,
  deriveOrderProgress,
  deriveOrderStatus,
  getInspectionRecordsForRequestEntry,
  getShipmentQuantityTotal,
  getShippableQuantity,
  hasOpenQcRequest,
  hasPendingTestRequirement,
  normalizeOrderStatus,
  normalizeRequestHistoryStatus,
  resolveLatestRequestEntry,
};
