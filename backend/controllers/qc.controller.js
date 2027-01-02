const { canViewQc, ownsQc, QC_READ_ORDER_MATCH, hasViewableQcOrder, getLinkedQcInspectionIds } = require("../services/qcVendorAccess.service");
const QC = require("../models/qc.model");
const Test = require("../models/tests.model");
const Inspection = require("../models/inspection.model");
const Inspector = require("../models/inspector.model");
const User = require("../models/user.model");
const Item = require("../models/item.model");
const Tenure = require("../models/tenure.model");
const Finish = require("../models/finish.model");
const QcEditLog = require("../models/qcEditLog.model");
const OrderEditLog = require("../models/orderEditLog.model");
const { QcUpdateFollowUp } = require("../models/qcUpdateFollowUp.model");
const QcFormDraft = require("../models/qcFormDraft.model");
const XLSX = require("xlsx");
const fsp = require("fs/promises");
const path = require("path");
const {
  isAdminLikeRole,
  isManagerLikeRole,
  normalizeUserRoleKey,
} = require("../helpers/userRole");
const {
  getQcUserInspectionUpdateAllowance,
} = require("../helpers/qcUpdateWindow");

const Order = require("../models/order.model");
const mongoose = require("mongoose");
const {
  isTransactionUnsupportedError,
  isWriteConflictError,
  runTransactionalController,
} = require("../helpers/transactionalController");
const { upsertItemFromQc } = require("../services/itemSync");
const {
  applyTotalPoCbmToOrder,
} = require("../services/orderCbm.service");
const {
  resolveShipmentRowCbm,
} = require("../services/shipmentCbmAllocation.service");
const { applyDataAccessMatch, combineMongoMatches } = require("../services/userDataAccess.service");
const {
  getSignedObjectUrl,
  isConfigured: isWasabiConfigured,
  deleteObject,
} = require("../services/wasabiStorage.service");
const {
  addIntentImagesToInspection,
  commitImageUploadIntent,
  getOpenIntent,
} = require("../services/qcImageUploadIntent.service");
const {
  APP_DATE_TIMEZONE,
  formatDateOnlyDDMMYYYY,
  parseDateOnly,
  toDateOnlyIso,
} = require("../helpers/dateOnly");
const {
  applyInspectionRecordPendingAfter,
  buildApprovedGoodsQuantityByInspectionId,
  buildInspectionPassedStages,
  buildEffectivePassedQuantityByInspectionId,
  calculateQcAggregateMetrics,
  getEffectiveRequestPassedQuantity,
  getInspectionPassedFields,
  normalizeQcRequestType,
  resolveInspectionRequestGroupKey,
} = require("../helpers/inspectionPassedQuantity");
const {
  isLabelExemptUser,
  parseUserIdList,
} = require("../helpers/labelExemptUsers");
const { loadInspectionPassedHistory } = require("../services/inspectionPassedQuantity.service");
const labelStorageService = require("../services/labels/labelStorage.service");
const liveLabelProjection = require("../services/labels/liveLabelProjection.service");
const {
  BOX_PACKAGING_MODES,
  BOX_SIZE_REMARK_OPTIONS,
  buildBoxMeasurementCbmSummary,
  calculateEffectiveBoxEntriesCbmTotal,
  detectBoxPackagingMode,
  normalizeStoredBoxEntries,
  requiresInnerBarcode,
} = require("../helpers/boxMeasurement");
const {
  buildInspectionSizeSnapshot,
} = require("../helpers/inspectionSizeSnapshot");
const {
  cleanupLegacyItemSizeFields,
} = require("../helpers/itemLegacySizeCleanup");
const {
  deriveGroupedOrderStatus,
  deriveOrderProgress,
  deriveOrderStatus,
  getInspectionRecordsForRequestEntry,
  getShipmentQuantityTotal,
  normalizeOrderStatus,
  resolveLatestRequestEntry,
} = require("../helpers/orderStatus");
const { buildRequirementStatus } = require("../helpers/dropTest");
const { userHasPermission } = require("../services/permission.service");
const { findDropTestWaiver } = require("../services/dropTestRequirement.service");
const {
  QC_IMAGE_UPLOAD_MODES,
  QC_IMAGE_UPLOAD_LIMIT_PER_INSPECTION_RECORD,
  HARDWARE_INSPECTION_IMAGE_LIMIT,
  MAX_QC_IMAGE_UPLOAD_COUNT,
} = require("../config/qcImageUpload.config");
const {
  flattenUploadedFiles,
  buildStoredQcImageEntry,
  prepareSingleQcImageUpload,
  uploadPreparedQcImage,
  cleanupUploadedQcImageObject,
  cleanupLocalQcImageFiles,
  processQcImageBatch,
} = require("../services/qcImageUpload.service");
const {
  scanBarcodeFromUpload,
} = require("../services/qcBarcodeScan.service");
const {
  createQcImagesArchiveFile,
} = require("../services/qcImageDownload.service");
const {
  INSPECTION_IMAGE_ARRAY_FIELDS,
  resolveInspectionImageUploadTarget,
  sortInspectionRecordsLatestFirst,
} = require("../services/qcInspectionImageOwnership.service");
const {
  formatEan13BarcodeDisplay,
  isValidEan13,
  normalizeEan13Input,
} = require("../helpers/barcodeFormat");
const {
  findFormDraft,
  getDraftUserId,
  serializeFormDraft,
  upsertFormDraft,
} = require("../helpers/formDrafts");
const {
  buildInspectorUsedLabelState,
  recalculateInspectorUsedLabels,
} = require("../services/inspectorLabelCache.service");
const { appendItemUpdateHistory } = require("../helpers/itemUpdateHistory");
const {
  buildVendorCountryMatch,
  buildVendorFilter,
  getVendorCountry,
  getVendorName,
  normalizeVendorDisplayList,
  normalizeVendorText,
} = require("../helpers/vendorRef");
const {
  buildPoSections,
  buildEffectiveEtdMatch,
  resolveEtdDateRange,
} = require("./vendorPerformanceReport.controller");
const {
  REMINDER_TYPES,
  findPendingAdminReminderWarnings,
  getUnacknowledgedReminderWarnings,
  normalizeReminderStatus,
  normalizeReminderType,
  parseAcknowledgedReminderIds,
  serializeReminder,
} = require("../services/orderReminder.service");

const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj || {}, key);
const MIN_REJECTION_IMAGE_COUNT = 2;
const MAX_REJECTION_IMAGE_COUNT = 10;

const normalizeLabels = (labels = []) => {
  if (!Array.isArray(labels)) return [];
  const numericLabels = labels
    .map((label) => Number(label))
    .filter((label) => Number.isFinite(label));
  return [...new Set(numericLabels)].sort((a, b) => a - b);
};

const buildLabelRangesFromLabels = (labels = []) => {
  const normalizedLabels = normalizeLabels(labels);
  if (normalizedLabels.length === 0) return [];

  const ranges = [];
  let start = normalizedLabels[0];
  let end = normalizedLabels[0];

  for (let index = 1; index < normalizedLabels.length; index += 1) {
    const label = normalizedLabels[index];
    if (label === end + 1) {
      end = label;
      continue;
    }

    ranges.push({ start, end });
    start = label;
    end = label;
  }

  ranges.push({ start, end });
  return ranges;
};

const parseTransferLabelsInput = (value) => {
  if (Array.isArray(value)) {
    return normalizeLabels(value);
  }

  const normalized = String(value || "").trim();
  if (!normalized) return [];

  const labels = [];
  const segments = normalized.split(",").map((segment) => segment.trim()).filter(Boolean);
  for (const segment of segments) {
    if (/^\d+$/.test(segment)) {
      labels.push(Number(segment));
      continue;
    }

    const rangeMatch = segment.match(/^(\d+)\s*-\s*(\d+)$/);
    if (!rangeMatch) {
      throw new Error(
        "labels must be a comma-separated list like 101,102 or ranges like 101-105",
      );
    }

    const start = Number(rangeMatch[1]);
    const end = Number(rangeMatch[2]);
    if (!Number.isInteger(start) || !Number.isInteger(end) || start > end) {
      throw new Error("labels contains an invalid range");
    }

    for (let label = start; label <= end; label += 1) {
      labels.push(label);
    }
  }

  return normalizeLabels(labels);
};

const toNonNegativeNumber = (value, fallback = 0) => {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) return fallback;
  return parsed;
};
const INSPECTED_WEIGHT_FIELD_KEYS = Object.freeze([
  "top_net",
  "top_gross",
  "bottom_net",
  "bottom_gross",
  "total_net",
  "total_gross",
]);
const getWeightFieldValue = (weight = {}, fieldKey = "", fallback = 0) => {
  const normalizedFieldKey = String(fieldKey || "").trim();
  if (!normalizedFieldKey) return fallback;

  const rawValue = weight?.[normalizedFieldKey];
  return toNonNegativeNumber(rawValue, fallback);
};
const toNormalizedCbmString = (value) => {
  const safe = toNonNegativeNumber(value, 0);
  if (safe <= 0) return "0";
  const fixed = safe.toFixed(6);
  return fixed.replace(/\.?0+$/, "") || "0";
};

const normalizeText = (value) => normalizeVendorText(value);
const normalizeComparableBarcode = (value) => {
  const normalized = normalizeText(value).replace(/\s+/g, "");
  if (!normalized) return "";
  if (!/^\d+$/.test(normalized)) return normalized;

  const withoutLeadingZeroes = normalized.replace(/^0+/, "");
  return withoutLeadingZeroes || "0";
};
const resolveBarcodeWithPisDefault = ({
  currentValue,
  requestedValue,
  pisValue,
} = {}) => {
  const normalizedPisValue = normalizeComparableBarcode(pisValue);
  if (!normalizedPisValue || normalizedPisValue === "0") return "";

  if (requestedValue !== undefined) {
    const normalizedRequestedValue = normalizeComparableBarcode(requestedValue);
    return normalizedRequestedValue && normalizedRequestedValue !== "0"
      ? normalizeText(requestedValue)
      : normalizeText(pisValue);
  }

  const normalizedCurrentValue = normalizeComparableBarcode(currentValue);
  return normalizedCurrentValue && normalizedCurrentValue !== "0"
    ? normalizeText(currentValue)
    : normalizeText(pisValue);
};
const hasStoredLogisticsEan = (file = {}) =>
  Boolean(String(file?.key || file?.url || file?.link || file?.public_id || "").trim());
const getPisLogisticsEans = (item = {}) => {
  const values = Array.isArray(item?.pis_logistics_eans) && item.pis_logistics_eans.length
    ? item.pis_logistics_eans
    : [item?.pis_logistics_ean || item?.pis_master_barcode || item?.pis_barcode];
  return values.map(normalizeEan13Input).filter(isValidEan13);
};
const getPisLogisticsEan = (item = {}) => getPisLogisticsEans(item)[0] || "";
const getPisMasterBarcode = (item = {}) =>
  normalizeText(
    item?.pis_master_barcode || item?.pis_barcode || getPisLogisticsEan(item),
  );
const requiresPisBarcodeValidation = (item = {}) => item?.barcode_exempted !== true;
const requiresLogisticsEanScanValidation = (item = {}) =>
  requiresPisBarcodeValidation(item) &&
  detectBoxPackagingMode(item?.pis_box_mode, item?.pis_box_sizes) ===
    BOX_PACKAGING_MODES.INDIVIDUAL &&
  Array.isArray(item?.pis_box_sizes) && item.pis_box_sizes.length >= 2 &&
  Boolean(getPisLogisticsEan(item)) &&
  hasStoredLogisticsEan(item?.logistics_ean);
const QC_BARCODE_VALIDATION_TYPES = Object.freeze({
  individual: {
    label: "individual",
    requirements: [
      {
        label: "PIS master",
        pisKey: "pis_master_barcode",
        scannedField: "master",
      },
    ],
  },
  inner_master: {
    label: "inner + master",
    requirements: [
      {
        label: "PIS master",
        pisKey: "pis_master_barcode",
        scannedField: "master",
      },
      {
        label: "inner",
        pisKey: "pis_inner_barcode",
        scannedField: "inner",
      },
    ],
  },
});
const getQcBarcodeValidationRequirements = (type, item = {}) => {
  const config = QC_BARCODE_VALIDATION_TYPES[type];
  if (!config) return [];

  const requirements = [...config.requirements];
  if (requiresLogisticsEanScanValidation(item)) {
    for (const [logisticsIndex] of getPisLogisticsEans(item).entries()) {
      requirements.push({
        label: `Logistics EAN ${logisticsIndex + 1}`,
        pisKey: "pis_logistics_ean",
        scannedField: "logistics",
        logisticsIndex,
      });
    }
  }
  return requirements;
};
const getPisBarcodeForRequirement = (item = {}, requirement = {}) =>
  requirement.pisKey === "pis_logistics_ean"
    ? getPisLogisticsEans(item)[requirement.logisticsIndex || 0] || ""
    : requirement.pisKey === "pis_master_barcode"
      ? getPisMasterBarcode(item)
      : normalizeText(item?.[requirement.pisKey] || "");
const resolveQcBarcodeValidationType = (value) => {
  const normalized = normalizeText(value).toLowerCase();
  return QC_BARCODE_VALIDATION_TYPES[normalized] ? normalized : "";
};
const getBoxModeForQcBarcodeValidationType = (value) =>
  resolveQcBarcodeValidationType(value) === "inner_master"
    ? BOX_PACKAGING_MODES.CARTON
    : BOX_PACKAGING_MODES.INDIVIDUAL;
const getQcInspectionRecordCount = (qc = {}) =>
  Array.isArray(qc?.inspection_record) ? qc.inspection_record.length : 0;
const getQcImageUploadTotalLimit = (qc = {}) =>
  getQcInspectionRecordCount(qc) * QC_IMAGE_UPLOAD_LIMIT_PER_INSPECTION_RECORD;
const getQcImageCurrentCount = (qc = {}) =>
  Array.isArray(qc?.qc_images) ? qc.qc_images.length : 0;
const getRemainingQcImageUploadSlots = (qc = {}) =>
  Math.max(0, getQcImageUploadTotalLimit(qc) - getQcImageCurrentCount(qc));
const buildQcImageUploadLimitMessage = (qc = {}) => {
  const inspectionRecordCount = getQcInspectionRecordCount(qc);
  const totalLimit = getQcImageUploadTotalLimit(qc);
  const currentCount = getQcImageCurrentCount(qc);

  if (inspectionRecordCount <= 0) {
    return "QC image uploads are available only after at least one inspection record exists.";
  }

  return `QC image limit reached. ${currentCount} of ${totalLimit} images already uploaded (${inspectionRecordCount} inspection record${inspectionRecordCount === 1 ? "" : "s"} x ${QC_IMAGE_UPLOAD_LIMIT_PER_INSPECTION_RECORD}).`;
};
const pad2 = (value) => String(value).padStart(2, "0");
const QC_REQUEST_TYPES = Object.freeze({
  FULL: "FULL",
  AQL: "AQL",
});
const REQUEST_HISTORY_STATUS = Object.freeze({
  OPEN: "open",
  INSPECTED: "inspected",
  SHIFTED_FOR_LATER: "shifted for later",
  REJECTED: "rejected",
  TRANSFERRED: "transfered",
});
const INSPECTION_RECORD_STATUS = Object.freeze({
  PENDING: "pending",
  DONE: "Inspection Done",
  GOODS_NOT_READY: "goods not ready",
  SHIFTED_FOR_LATER: "shifted for later",
  REJECTED: "rejected",
  TRANSFERRED: "transfered",
});
const QC_INSPECTION_STATUS_LABEL = Object.freeze({
  PENDING: "Pending",
  DONE: "Inspection Done",
  GOODS_NOT_READY: "Goods Not Ready",
  SHIFTED_FOR_LATER: "Shifted for Later",
  REJECTED: "Rejected",
  TRANSFERRED: "Transferred",
});
const SHIFT_FOR_LATER_WINDOW_MS = 96 * 60 * 60 * 1000;
const CLOSED_ORDER_STATUSES = ["Shipped", "Cancelled"];
const MANAGER_ALLOWED_PAST_DAYS = 2;
const QC_UPDATE_GRACE_DAYS = 1;
const STRICT_ADMIN_ROLE_KEYS = new Set(["admin", "super_admin"]);
const isStrictAdminRoleKey = (role = "") =>
  STRICT_ADMIN_ROLE_KEYS.has(normalizeUserRoleKey(role));
const UPDATE_QC_PAST_DAYS_OVERRIDE_BY_USER = Object.freeze({
  "6993ff47473290fa1cf76b65": 3,
});
const ACTIVE_ORDER_MATCH = {
  archived: { $ne: true },
  status: { $ne: "Cancelled" },
};
const ITEM_SIZE_ENTRY_LIMIT = 5;
const BOX_SIZE_ENTRY_LIMIT = 4;
const ITEM_SIZE_REMARK_OPTIONS = Object.freeze([
  "item",
  "top",
  "base",
  "base2",
  "pedestal",
  "stretcher",
  "item1",
  "item2",
  "item3",
]);
const getSizeEntryLimitForField = (fieldName = "") =>
  fieldName === "inspected_box_sizes" ? BOX_SIZE_ENTRY_LIMIT : ITEM_SIZE_ENTRY_LIMIT;
const resolveQcOrderStatus = (qcDoc = null, orderDoc = null) => {
  const resolvedOrder = orderDoc || qcDoc?.order || null;
  if (!resolvedOrder) return "Pending";

  return deriveOrderStatus({
    orderEntry: resolvedOrder,
    qcRecord: qcDoc,
  });
};

const applyQcOrderStatus = (qcDoc = null, orderDoc = null) => {
  const resolvedOrder = orderDoc || qcDoc?.order || null;
  if (!resolvedOrder) return "Pending";

  const nextStatus = resolveQcOrderStatus(qcDoc, resolvedOrder);
  resolvedOrder.status = nextStatus;
  return nextStatus;
};

const applyQcOrderPoCbm = async (orderDoc = null) => {
  if (!orderDoc) return null;
  try {
    return await applyTotalPoCbmToOrder(orderDoc);
  } catch (error) {
    console.error("Order total_po_cbm recalculation failed:", {
      orderId: orderDoc?._id,
      order_id: orderDoc?.order_id,
      item_code: orderDoc?.item?.item_code,
      error: error?.message || String(error),
    });
    return null;
  }
};

const isQcOrderInspectionDone = (qcDoc = null, orderDoc = null) =>
  normalizeOrderStatus(resolveQcOrderStatus(qcDoc, orderDoc)) ===
  "Inspection Done";

const buildActiveOrderLookupStage = (asField = "order", user = null) => ({
  $lookup: {
    from: "orders",
    let: { orderId: "$order" },
    pipeline: [
      {
        $match: {
          $expr: { $eq: ["$_id", "$$orderId"] },
        },
      },
      {
        $match: applyDataAccessMatch(ACTIVE_ORDER_MATCH, user),
      },
      { $unset: "order_reference_documents" },
    ],
    as: asField,
  },
});
const getQcLabelRequirement = ({
  totalPassed = 0,
  boxSizesCount = 0,
  boxMode = BOX_PACKAGING_MODES.INDIVIDUAL,
  boxSizes = [],
}) => {
  const safePassed = toNonNegativeNumber(totalPassed, 0);
  const safeBoxSizesCount = toNonNegativeNumber(boxSizesCount, 0);
  const safeBoxMode = detectBoxPackagingMode(boxMode, boxSizes);
  const multiplier =
    safeBoxMode === BOX_PACKAGING_MODES.CARTON ? 1 : safeBoxSizesCount;

  return {
    requiredCount: safePassed * multiplier,
    basisQuantity: safePassed,
    boxSizesCount: safeBoxSizesCount,
    boxMode: safeBoxMode,
    multiplier,
  };
};

const buildQcLabelRequirementMessage = ({
  totalPassed = 0,
  boxSizesCount = 0,
  boxMode = BOX_PACKAGING_MODES.INDIVIDUAL,
  boxSizes = [],
  actualCount = 0,
}) => {
  const requirement = getQcLabelRequirement({
    totalPassed,
    boxSizesCount,
    boxMode,
    boxSizes,
  });

  if (requirement.boxMode === BOX_PACKAGING_MODES.CARTON) {
    return `Total labels must equal passed quantity (${requirement.requiredCount}). Actual total labels: ${toNonNegativeNumber(actualCount, 0)}. Expected: passed quantity ${requirement.basisQuantity}.`;
  }

  return `Total labels must equal passed quantity x box sizes count (${requirement.requiredCount}). Actual total labels: ${toNonNegativeNumber(actualCount, 0)}. Expected: passed quantity ${requirement.basisQuantity} x box sizes ${requirement.boxSizesCount}.`;
};

const normalizeInspectionStatus = (value) => {
  const normalized = String(value || "").trim().toLowerCase();
  return normalized === "transferred"
    ? INSPECTION_RECORD_STATUS.TRANSFERRED
    : normalized;
};

const isInspectionStatusMatching = (value, expectedStatus) =>
  normalizeInspectionStatus(value) === normalizeInspectionStatus(expectedStatus);

const isGoodsNotReadyText = (value = "") =>
  normalizeInspectionStatus(value) ===
  normalizeInspectionStatus(INSPECTION_RECORD_STATUS.GOODS_NOT_READY);

const isGoodsNotReadyMarked = (
  goodsNotReady = null,
  explicitStatus = "",
) => {
  if (isGoodsNotReadyText(explicitStatus)) {
    return true;
  }

  if (typeof goodsNotReady === "boolean") {
    return goodsNotReady;
  }

  if (typeof goodsNotReady === "string") {
    return isGoodsNotReadyText(goodsNotReady) || normalizeActionBoolean(goodsNotReady, false);
  }

  if (!goodsNotReady || typeof goodsNotReady !== "object") {
    return false;
  }

  if (goodsNotReady.ready !== undefined) {
    return (
      normalizeActionBoolean(goodsNotReady.ready, false) ||
      isGoodsNotReadyText(goodsNotReady.reason)
    );
  }

  return Boolean(normalizeText(goodsNotReady.reason || ""));
};

const isGoodsNotReadyInspectionRecord = (record = {}) =>
  isGoodsNotReadyMarked(record?.goods_not_ready, record?.status) ||
  isGoodsNotReadyText(record?.remarks);

const getGoodsNotReadyReason = (goodsNotReady = null, fallback = "") => {
  if (goodsNotReady && typeof goodsNotReady === "object") {
    const reason = normalizeText(goodsNotReady.reason || "");
    if (reason) return reason;
  }

  return normalizeText(fallback || "");
};

const normalizeRequestHistoryStatus = (value) => {
  const normalized = String(value || "").trim().toLowerCase();
  return normalized === "transferred" ? REQUEST_HISTORY_STATUS.TRANSFERRED : normalized;
};

const normalizeActionBoolean = (value, fallback = false) => {
  if (typeof value === "boolean") return value;

  const normalized = String(value ?? "")
    .trim()
    .toLowerCase();
  if (!normalized) return fallback;

  if (["true", "1", "yes", "y"].includes(normalized)) return true;
  if (["false", "0", "no", "n"].includes(normalized)) return false;
  return fallback;
};

const buildAuditActor = (user = null, fallbackName = "") => ({
  user:
    user?._id && mongoose.Types.ObjectId.isValid(user._id)
      ? user._id
      : null,
  name: normalizeText(
    user?.name || user?.username || user?.email || fallbackName || "",
  ),
});

const stampRequestHistoryEntry = (
  entry,
  { user = null, updatedAt = new Date(), fallbackName = "" } = {},
) => {
  if (!entry) return;
  entry.updatedAt = updatedAt;
  entry.updated_by = buildAuditActor(user, fallbackName);
};

const hasInspectionRecordActivity = ({
  checked = 0,
  passed = 0,
  rejected = 0,
  vendorOffered = 0,
  labelsAdded = [],
  labelRanges = [],
  goodsNotReady = null,
  status = "",
} = {}) =>
  isInspectionStatusMatching(status, INSPECTION_RECORD_STATUS.REJECTED) ||
  isInspectionStatusMatching(
    status,
    INSPECTION_RECORD_STATUS.SHIFTED_FOR_LATER,
  ) ||
  isInspectionStatusMatching(status, INSPECTION_RECORD_STATUS.GOODS_NOT_READY) ||
  isInspectionStatusMatching(status, INSPECTION_RECORD_STATUS.DONE) ||
  isGoodsNotReadyMarked(goodsNotReady, status) ||
  toNonNegativeNumber(checked, 0) > 0 ||
  toNonNegativeNumber(passed, 0) > 0 ||
  toNonNegativeNumber(rejected, 0) > 0 ||
  toNonNegativeNumber(vendorOffered, 0) > 0 ||
  (Array.isArray(labelsAdded) && labelsAdded.length > 0) ||
  (Array.isArray(labelRanges) && labelRanges.length > 0);

const isCurrentRequestInspectionRecordWithActivity = (record = {}) =>
  hasInspectionRecordActivity({
    checked: record?.checked,
    passed: record?.passed,
    rejected: record?.rejected,
    vendorOffered: record?.vendor_offered,
    labelsAdded: record?.labels_added,
    labelRanges: record?.label_ranges,
    goodsNotReady: record?.goods_not_ready,
    status: record?.status,
  });

const resolveInspectionRecordStatus = ({
  checked = 0,
  goodsNotReady = null,
  explicitStatus = "",
  testRequirementPending = false,
} = {}) => {
  if (isInspectionStatusMatching(explicitStatus, INSPECTION_RECORD_STATUS.TRANSFERRED)) {
    return INSPECTION_RECORD_STATUS.TRANSFERRED;
  }

  if (isInspectionStatusMatching(explicitStatus, INSPECTION_RECORD_STATUS.REJECTED)) {
    return INSPECTION_RECORD_STATUS.REJECTED;
  }

  if (
    isInspectionStatusMatching(
      explicitStatus,
      INSPECTION_RECORD_STATUS.SHIFTED_FOR_LATER,
    )
  ) {
    return INSPECTION_RECORD_STATUS.SHIFTED_FOR_LATER;
  }

  if (isGoodsNotReadyMarked(goodsNotReady, explicitStatus)) {
    return INSPECTION_RECORD_STATUS.GOODS_NOT_READY;
  }

  if (testRequirementPending) {
    return INSPECTION_RECORD_STATUS.PENDING;
  }

  if (
    toNonNegativeNumber(checked, 0) > 0 ||
    isInspectionStatusMatching(explicitStatus, INSPECTION_RECORD_STATUS.DONE)
  ) {
    return INSPECTION_RECORD_STATUS.DONE;
  }

  return INSPECTION_RECORD_STATUS.PENDING;
};

const syncQcRequestHistoryStatuses = (
  qcDoc,
  inspectionRecords = [],
  { user = null, updatedAt = new Date(), fallbackName = "" } = {},
) => {
  if (!Array.isArray(qcDoc?.request_history)) return false;

  const statusPriority = {
    [REQUEST_HISTORY_STATUS.OPEN]: 0,
    [REQUEST_HISTORY_STATUS.INSPECTED]: 1,
    [REQUEST_HISTORY_STATUS.SHIFTED_FOR_LATER]: 2,
    [REQUEST_HISTORY_STATUS.REJECTED]: 3,
    [REQUEST_HISTORY_STATUS.TRANSFERRED]: 4,
  };
  const mergeRequestHistoryStatus = (currentStatus, nextStatus) => {
    const normalizedCurrent = normalizeRequestHistoryStatus(
      currentStatus || REQUEST_HISTORY_STATUS.OPEN,
    );
    const normalizedNext = normalizeRequestHistoryStatus(
      nextStatus || REQUEST_HISTORY_STATUS.OPEN,
    );

    return (statusPriority[normalizedNext] || 0) >= (statusPriority[normalizedCurrent] || 0)
      ? normalizedNext
      : normalizedCurrent;
  };
  const inspectionStatusByRequestId = new Map();
  const inspectionStatusByRequestKey = new Map();
  for (const record of Array.isArray(inspectionRecords) ? inspectionRecords : []) {
    const requestHistoryId = String(record?.request_history_id || "").trim();
    const requestedDateKey = toISODateString(
      record?.requested_date || record?.inspection_date || record?.createdAt,
    );
    const inspectorId = String(record?.inspector?._id || record?.inspector || "").trim();
    const resolvedInspectionStatus = resolveInspectionRecordStatus({
      checked: record?.checked,
      goodsNotReady: record?.goods_not_ready,
      explicitStatus: record?.status,
      testRequirementPending: record?.test_requirement_pending,
    });

    const hasActivity = hasInspectionRecordActivity({
      checked: record?.checked,
      passed: record?.passed,
      rejected: record?.rejected,
      vendorOffered: record?.vendor_offered,
      labelsAdded: record?.labels_added,
      labelRanges: record?.label_ranges,
      goodsNotReady: record?.goods_not_ready,
      status: resolvedInspectionStatus,
    });
    const nextRequestHistoryStatus =
      record?.test_requirement_pending === true
        ? REQUEST_HISTORY_STATUS.OPEN
        : normalizeInspectionStatus(resolvedInspectionStatus) ===
      normalizeInspectionStatus(INSPECTION_RECORD_STATUS.TRANSFERRED)
        ? REQUEST_HISTORY_STATUS.TRANSFERRED
        : normalizeInspectionStatus(resolvedInspectionStatus) ===
            normalizeInspectionStatus(INSPECTION_RECORD_STATUS.REJECTED)
          ? REQUEST_HISTORY_STATUS.REJECTED
        : normalizeInspectionStatus(resolvedInspectionStatus) ===
            normalizeInspectionStatus(
              INSPECTION_RECORD_STATUS.SHIFTED_FOR_LATER,
            )
          ? REQUEST_HISTORY_STATUS.SHIFTED_FOR_LATER
        : hasActivity
          ? REQUEST_HISTORY_STATUS.INSPECTED
          : REQUEST_HISTORY_STATUS.OPEN;

    if (requestHistoryId) {
      inspectionStatusByRequestId.set(
        requestHistoryId,
        mergeRequestHistoryStatus(
          inspectionStatusByRequestId.get(requestHistoryId),
          nextRequestHistoryStatus,
        ),
      );
    }

    if (requestedDateKey && !requestHistoryId) {
      const dateOnlyKey = `date:${requestedDateKey}`;
      const dateInspectorKey = inspectorId
        ? `${dateOnlyKey}:inspector:${inspectorId}`
        : "";
      inspectionStatusByRequestKey.set(
        dateOnlyKey,
        mergeRequestHistoryStatus(
          inspectionStatusByRequestKey.get(dateOnlyKey),
          nextRequestHistoryStatus,
        ),
      );
      if (dateInspectorKey) {
        inspectionStatusByRequestKey.set(
          dateInspectorKey,
          mergeRequestHistoryStatus(
            inspectionStatusByRequestKey.get(dateInspectorKey),
            nextRequestHistoryStatus,
          ),
        );
      }
    }
  }

  let hasChanges = false;
  for (const entry of qcDoc.request_history) {
    const requestId = String(entry?._id || "").trim();
    if (!requestId) continue;

    const requestDateKey = toISODateString(entry?.request_date);
    const requestInspectorId = String(
      entry?.inspector?._id || entry?.inspector || "",
    ).trim();
    const fallbackStatus = requestDateKey
      ? inspectionStatusByRequestKey.get(
          requestInspectorId
            ? `date:${requestDateKey}:inspector:${requestInspectorId}`
            : `date:${requestDateKey}`,
        ) ?? inspectionStatusByRequestKey.get(`date:${requestDateKey}`)
      : REQUEST_HISTORY_STATUS.OPEN;
    const nextStatus =
      inspectionStatusByRequestId.get(requestId) ||
      fallbackStatus ||
      REQUEST_HISTORY_STATUS.OPEN;
    if (normalizeRequestHistoryStatus(entry?.status || "") !== nextStatus) {
      entry.status = nextStatus;
      stampRequestHistoryEntry(entry, {
        user,
        updatedAt,
        fallbackName,
      });
      hasChanges = true;
    }
  }

  return hasChanges;
};

const toISODateString = (value) => toDateOnlyIso(value);

const buildShiftedRequestDeadline = (requestDate) => {
  const requestDateIso = toISODateString(requestDate);
  if (!requestDateIso) return null;
  const requestStartIst = new Date(`${requestDateIso}T00:00:00+05:30`);
  if (Number.isNaN(requestStartIst.getTime())) return null;
  return new Date(requestStartIst.getTime() + SHIFT_FOR_LATER_WINDOW_MS);
};

const parseIsoDateToUtcDate = (isoDate) => {
  return parseDateOnly(isoDate);
};

const isIsoDateWithinDaysInclusive = (
  isoDate,
  { daysBack = 0, daysAhead = 0 },
  referenceDay = toUtcDayStart(),
) => {
  const target = parseIsoDateToUtcDate(isoDate);
  if (!target || !referenceDay) return false;
  return target >= addUtcDays(referenceDay, -daysBack) &&
    target <= addUtcDays(referenceDay, daysAhead);
};

const getUpdateQcDateWindow = (role = "", userId = "") => {
  const normalizedUserId = String(userId || "").trim();
  if (isLabelExemptUser(normalizedUserId)) {
    return null;
  }

  const override = UPDATE_QC_PAST_DAYS_OVERRIDE_BY_USER[normalizedUserId];
  if (Number.isInteger(override) && override >= 0) {
    return { daysBack: override };
  }

  const normalizedRole = normalizeUserRoleKey(role);
  if (!isAdminLikeRole(normalizedRole) && isManagerLikeRole(normalizedRole)) {
    return { daysBack: MANAGER_ALLOWED_PAST_DAYS };
  }
  if (normalizedRole === "qc") return { daysAhead: QC_UPDATE_GRACE_DAYS };
  return {};
};

const buildUpdateQcDateWindowMessage = (
  role,
  { daysBack = 0, daysAhead = 0 },
  useRequestDate = false,
) => {
  if (useRequestDate) return "QC can update only on the request date and the following day.";
  if (daysAhead) return "QC can update QC only for today and tomorrow.";
  const normalizedRole = normalizeUserRoleKey(role);
  const actorLabel =
    !isAdminLikeRole(normalizedRole) && isManagerLikeRole(normalizedRole)
      ? "Manager"
      : "QC";
  const dayLabel = daysBack === 1 ? "day" : "days";
  return `${actorLabel} can update QC only for today and previous ${daysBack} ${dayLabel}`;
};

const formatDateDDMMYYYY = (value, fallback = "") =>
  formatDateOnlyDDMMYYYY(value, fallback);

const formatAuditBoolean = (value) => (value ? "Yes" : "No");

const formatAuditList = (values = []) => {
  const normalized = (Array.isArray(values) ? values : [])
    .map((value) => normalizeText(value))
    .filter(Boolean);
  return normalized.length > 0 ? normalized.join(", ") : "None";
};

const formatRequestHistoryForAudit = (entries = []) => {
  const rows = Array.isArray(entries) ? entries : [];
  if (rows.length === 0) return "None";

  return rows
    .map((entry, index) => {
      const requestDate = formatDateDDMMYYYY(entry?.request_date, "Not Set");
      const requestType = normalizeText(entry?.request_type) || "Not Set";
      const quantityRequested = toNonNegativeNumber(
        entry?.quantity_requested,
        0,
      );
      const inspectorName =
        normalizeText(entry?.inspector?.name || entry?.updated_by?.name || "") ||
        "Not Set";
      const status = normalizeText(entry?.status) || "open";
      const parsedDeadline = entry?.deadline ? new Date(entry.deadline) : null;
      const deadline =
        parsedDeadline && !Number.isNaN(parsedDeadline.getTime())
          ? parsedDeadline.toISOString()
          : "None";
      const remarks = normalizeText(entry?.remarks) || "None";
      return `${index + 1}) ${requestDate} | ${requestType} | qty ${quantityRequested} | inspector ${inspectorName} | ${status} | deadline ${deadline} | remarks: ${remarks}`;
    })
    .join(" || ");
};

const formatInspectionRecordsForAudit = (entries = []) => {
  const rows = Array.isArray(entries) ? entries : [];
  if (rows.length === 0) return "None";

  return rows
    .map((entry, index) => {
      const inspectorName =
        normalizeText(entry?.inspector?.name || entry?.inspector?.email || "") ||
        normalizeText(entry?.inspector) ||
        "Unassigned";
      const requestedDate = formatDateDDMMYYYY(
        entry?.requested_date || entry?.request_date,
        "Not Set",
      );
      const inspectionDate = formatDateDDMMYYYY(
        entry?.inspection_date || entry?.createdAt,
        "Not Set",
      );
      const status = normalizeText(entry?.status) || "pending";
      const requested = toNonNegativeNumber(entry?.vendor_requested, 0);
      const checked = toNonNegativeNumber(entry?.checked, 0);
      const passed = toNonNegativeNumber(entry?.passed, 0);
      const rejected = toNonNegativeNumber(entry?.rejected, 0);
      const offered = toNonNegativeNumber(entry?.vendor_offered, 0);
      const pendingAfter = toNonNegativeNumber(entry?.pending_after, 0);
      const cbmSnapshot = buildNormalizedCbmSnapshot(entry?.cbm);
      const labels = formatAuditList(entry?.labels_added);
      const barcode = [
        `master ${formatEan13BarcodeDisplay(entry?.master_barcode ?? entry?.barcode)}`,
        `inner ${formatEan13BarcodeDisplay(entry?.inner_barcode)}`,
      ].join(" | ");
      const flags = [
        `K/D ${formatAuditBoolean(entry?.kd)}`,
        `packed ${formatAuditBoolean(entry?.packed_size)}`,
        `finishing ${formatAuditBoolean(entry?.finishing)}`,
        `branding ${formatAuditBoolean(entry?.branding)}`,
      ].join(" | ");
      const remarks = normalizeText(entry?.remarks) || "None";
      return `${index + 1}) inspector ${inspectorName} | requested date ${requestedDate} | inspection date ${inspectionDate} | requested ${requested} | offered ${offered} | checked ${checked} | passed ${passed} | rejected ${rejected} | pending ${pendingAfter} | ${status} | labels ${labels} | cbm ${normalizeText(cbmSnapshot?.total) || "0"} | ${barcode} | ${flags} | remarks: ${remarks}`;
    })
    .join(" || ");
};

const buildQcEditLogSnapshot = (qcDoc = {}, inspectionRecords = []) => ({
  order_id: normalizeText(qcDoc?.order_meta?.order_id),
  brand: normalizeText(qcDoc?.order_meta?.brand),
  vendor: normalizeText(qcDoc?.order_meta?.vendor),
  item_code: normalizeText(qcDoc?.item?.item_code),
  inspector:
    normalizeText(qcDoc?.inspector?.name || qcDoc?.inspector?.email || "") ||
    normalizeText(qcDoc?.inspector),
  request_type: normalizeText(qcDoc?.request_type) || "Not Set",
  request_date: formatDateDDMMYYYY(qcDoc?.request_date, "Not Set"),
  last_inspected_date: formatDateDDMMYYYY(
    qcDoc?.last_inspected_date,
    "Not Set",
  ),
  client_demand: String(toNonNegativeNumber(qcDoc?.quantities?.client_demand, 0)),
  quantity_requested: String(
    toNonNegativeNumber(qcDoc?.quantities?.quantity_requested, 0),
  ),
  vendor_provision: String(
    toNonNegativeNumber(qcDoc?.quantities?.vendor_provision, 0),
  ),
  qc_checked: String(toNonNegativeNumber(qcDoc?.quantities?.qc_checked, 0)),
  qc_passed: String(toNonNegativeNumber(qcDoc?.quantities?.qc_passed, 0)),
  pending: String(toNonNegativeNumber(qcDoc?.quantities?.pending, 0)),
  qc_rejected: String(toNonNegativeNumber(qcDoc?.quantities?.qc_rejected, 0)),
  barcode: [
    `master ${formatEan13BarcodeDisplay(qcDoc?.master_barcode ?? qcDoc?.barcode)}`,
    `inner ${formatEan13BarcodeDisplay(qcDoc?.inner_barcode)}`,
  ].join(" | "),
  packed_size: formatAuditBoolean(qcDoc?.packed_size),
  finishing: formatAuditBoolean(qcDoc?.finishing),
  branding: formatAuditBoolean(qcDoc?.branding),
  cbm: (() => {
    const cbmSnapshot = buildNormalizedCbmSnapshot(qcDoc?.cbm);
    return [
      `box1 ${normalizeText(cbmSnapshot?.box1) || "0"}`,
      `box2 ${normalizeText(cbmSnapshot?.box2) || "0"}`,
      `box3 ${normalizeText(cbmSnapshot?.box3) || "0"}`,
      `total ${normalizeText(cbmSnapshot?.total) || "0"}`,
    ].join(" | ");
  })(),
  labels: formatAuditList(qcDoc?.labels),
  remarks: normalizeText(qcDoc?.remarks) || "None",
  request_history: formatRequestHistoryForAudit(qcDoc?.request_history),
  inspection_record: formatInspectionRecordsForAudit(inspectionRecords),
});

const buildAuditChanges = (
  beforeSnapshot = {},
  afterSnapshot = {},
  fields = [],
) => {
  const toDisplayText = (value) => {
    const normalized = String(value ?? "").trim();
    return normalized || "Not Set";
  };

  return fields.reduce((changes, { key, label }) => {
    const beforeValue = toDisplayText(beforeSnapshot?.[key]);
    const afterValue = toDisplayText(afterSnapshot?.[key]);
    if (beforeValue === afterValue) return changes;
    changes.push({
      field: label,
      before: beforeValue,
      after: afterValue,
    });
    return changes;
  }, []);
};

const buildQcEditLogPayload = ({
  reqUser = null,
  qcDoc = null,
  beforeSnapshot = {},
  afterSnapshot = {},
  operationType = "qc_update",
  extraRemarks = [],
} = {}) => {
  const changes = buildAuditChanges(beforeSnapshot, afterSnapshot, [
    { key: "inspector", label: "Inspector" },
    { key: "request_type", label: "Request Type" },
    { key: "request_date", label: "Request Date" },
    { key: "last_inspected_date", label: "Last Inspected Date" },
    { key: "client_demand", label: "Client Demand" },
    { key: "quantity_requested", label: "Quantity Requested" },
    { key: "vendor_provision", label: "Vendor Provision" },
    { key: "qc_checked", label: "QC Checked" },
    { key: "qc_passed", label: "QC Passed" },
    { key: "pending", label: "Pending" },
    { key: "qc_rejected", label: "QC Rejected" },
    { key: "barcode", label: "Barcode" },
    { key: "packed_size", label: "Packed Size" },
    { key: "finishing", label: "Finishing" },
    { key: "branding", label: "Branding" },
    { key: "cbm", label: "CBM" },
    { key: "labels", label: "Labels" },
    { key: "remarks", label: "Remarks" },
    { key: "request_history", label: "Request History" },
    { key: "inspection_record", label: "Inspection Record" },
  ]);

  const remarks = [
    changes.length > 0
      ? `Edited fields: ${changes.map((entry) => entry.field).join(", ")}.`
      : "No net changes detected in audited QC fields.",
    ...(Array.isArray(extraRemarks) ? extraRemarks : [])
      .map((entry) => normalizeText(entry))
      .filter(Boolean),
  ];

  if (changes.length === 0) return null;

  return {
    edited_by:
      reqUser?._id && mongoose.Types.ObjectId.isValid(reqUser._id)
        ? reqUser._id
        : null,
    edited_by_name: normalizeText(
      reqUser?.name || reqUser?.username || reqUser?.email || "",
    ),
    qc: qcDoc?._id || null,
    order: qcDoc?.order?._id || qcDoc?.order || null,
    order_id: afterSnapshot?.order_id || beforeSnapshot?.order_id || "",
    brand: afterSnapshot?.brand || beforeSnapshot?.brand || "",
    vendor: afterSnapshot?.vendor || beforeSnapshot?.vendor || "",
    item_code: afterSnapshot?.item_code || beforeSnapshot?.item_code || "",
    operation_type: operationType,
    changed_fields_count: changes.length,
    changed_fields: changes.map((entry) => entry.field),
    changes,
    remarks,
  };
};

const createQcEditLog = async (options = {}) => {
  try {
    const payload = buildQcEditLogPayload(options);
    if (payload) await QcEditLog.create(payload);
  } catch (error) {
    console.error("QC edit log save failed:", {
      qcId: options.qcDoc?._id,
      error: error?.message || String(error),
    });
  }
};

const buildOrderAuditSnapshotForQc = (orderDoc = {}) => ({
  order_row: orderDoc?._id,
  order_id: normalizeText(orderDoc?.order_id),
  brand: normalizeText(orderDoc?.brand),
  vendor: normalizeText(orderDoc?.vendor),
  item_code: normalizeText(orderDoc?.item?.item_code),
  status: normalizeText(orderDoc?.status) || "Not Set",
  qc_record: normalizeText(orderDoc?.qc_record) || "Not Set",
});

const refreshQcAggregateState = async (qcDoc, reqUser) => {
  if (!qcDoc?._id) return [];

  const refreshedInspections = await Inspection.find({ qc: qcDoc._id })
    .select(
      "inspection_date requested_date request_history_id inspector checked passed rejected vendor_requested vendor_offered labels_added label_ranges goods_not_ready status test_requirement_pending createdAt",
    )
    .lean();

  const mergedLabels = normalizeLabels(
    refreshedInspections.flatMap((record) =>
      Array.isArray(record?.labels_added) ? record.labels_added : [],
    ),
  );

  recalculateQcAggregateQuantities(qcDoc, refreshedInspections);
  qcDoc.labels = mergedLabels;
  syncQcRequestHistoryStatuses(qcDoc, refreshedInspections, {
    user: reqUser,
  });
  syncQcCurrentRequestFieldsFromHistory(qcDoc, refreshedInspections);

  if (refreshedInspections.length > 0) {
    const latestRecord = [...refreshedInspections].sort((a, b) => {
      const aTime = Math.max(
        toSortableTimestamp(a?.inspection_date),
        toSortableTimestamp(a?.createdAt),
      );
      const bTime = Math.max(
        toSortableTimestamp(b?.inspection_date),
        toSortableTimestamp(b?.createdAt),
      );
      return bTime - aTime;
    })[0];

    qcDoc.last_inspected_date = String(
      latestRecord?.inspection_date ||
        toDateInputValue(latestRecord?.createdAt) ||
        qcDoc.request_date ||
        qcDoc.last_inspected_date ||
        "",
    );
  } else {
    qcDoc.last_inspected_date = String(
      qcDoc.request_date || qcDoc.last_inspected_date || "",
    );
  }

  qcDoc.updated_by = buildAuditActor(reqUser);
  await qcDoc.save();

  return refreshedInspections;
};

const buildOrderEditLogPayload = ({
  reqUser = null,
  orderDoc = null,
  beforeSnapshot = {},
  afterSnapshot = {},
  extraRemarks = [],
} = {}) => {
  const changes = buildAuditChanges(beforeSnapshot, afterSnapshot, [
    { key: "status", label: "Status" },
    { key: "qc_record", label: "QC Record" },
  ]);

  if (changes.length === 0) return null;

  const remarks = [
    changes.length > 0
      ? `Edited fields: ${changes.map((entry) => entry.field).join(", ")}.`
      : "No net changes detected in audited order fields.",
    ...(Array.isArray(extraRemarks) ? extraRemarks : [])
      .map((entry) => normalizeText(entry))
      .filter(Boolean),
  ];

  return {
    edited_by:
      reqUser?._id && mongoose.Types.ObjectId.isValid(reqUser._id)
        ? reqUser._id
        : null,
    edited_by_name: normalizeText(
      reqUser?.name || reqUser?.username || reqUser?.email || "",
    ),
    order_row: orderDoc?._id || afterSnapshot?.order_row || beforeSnapshot?.order_row,
    order_id: afterSnapshot?.order_id || beforeSnapshot?.order_id || "UNKNOWN",
    brand: afterSnapshot?.brand || beforeSnapshot?.brand || "",
    vendor: afterSnapshot?.vendor || beforeSnapshot?.vendor || "",
    item_code: afterSnapshot?.item_code || beforeSnapshot?.item_code || "",
    operation_type: "order_edit",
    changed_fields_count: changes.length,
    changed_fields: changes.map((entry) => entry.field),
    changes,
    remarks,
  };
};

const createOrderEditLogFromQc = async (options = {}) => {
  try {
    const payload = buildOrderEditLogPayload(options);
    if (payload) await OrderEditLog.create(payload);
  } catch (error) {
    console.error("Order edit log save failed from QC flow:", {
      orderId: options.afterSnapshot?.order_id || options.beforeSnapshot?.order_id,
      error: error?.message || String(error),
    });
  }
};

const formatLbh = (dimensions = {}) => {
  const L = toNonNegativeNumber(dimensions?.L, 0);
  const B = toNonNegativeNumber(dimensions?.B, 0);
  const H = toNonNegativeNumber(dimensions?.H, 0);
  if (L === 0 && B === 0 && H === 0) return "";
  return `${L} x ${B} x ${H}`;
};

const calculateCbmFromLbh = (dimensions = {}) => {
  const L = toNonNegativeNumber(dimensions?.L, 0);
  const B = toNonNegativeNumber(dimensions?.B, 0);
  const H = toNonNegativeNumber(dimensions?.H, 0);
  if (L <= 0 || B <= 0 || H <= 0) return "0";

  const cubicMeters = (L * B * H) / 1000000;
  return toNormalizedCbmString(cubicMeters);
};

const hasCompletePositiveLbh = (dimensions = {}) => {
  const L = toNonNegativeNumber(dimensions?.L, 0);
  const B = toNonNegativeNumber(dimensions?.B, 0);
  const H = toNonNegativeNumber(dimensions?.H, 0);
  return L > 0 && B > 0 && H > 0;
};

const normalizeStoredSizeEntries = (
  entries = [],
  { weightKey = "", limit = ITEM_SIZE_ENTRY_LIMIT } = {},
) =>
  (Array.isArray(entries) ? entries : [])
    .map((entry) => {
      const L = toNonNegativeNumber(entry?.L, 0);
      const B = toNonNegativeNumber(entry?.B, 0);
      const H = toNonNegativeNumber(entry?.H, 0);
      const weightValue = weightKey
        ? toNonNegativeNumber(entry?.[weightKey], 0)
        : 0;
      const remark = normalizeText(entry?.remark || entry?.type || "").toLowerCase();
      return {
        L,
        B,
        H,
        remark,
        ...(weightKey ? { [weightKey]: weightValue } : {}),
      };
    })
    .filter((entry) => hasCompletePositiveLbh(entry))
    .slice(0, limit);

const hasCompletePositiveWeightedSizeEntry = (entries = [], weightKey = "") =>
  (Array.isArray(entries) ? entries : []).some(
    (entry) =>
      hasCompletePositiveLbh(entry) &&
      (!weightKey || toNonNegativeNumber(entry?.[weightKey], 0) > 0),
  );

const getQcInspectionMeasurementRequirementMessage = () =>
  "QC users cannot update an inspection record with 0 checked quantity or without inspected item sizes, inspected box sizes, net weight, and gross weight.";

const validateQcInspectionUpdateRequirements = ({
  checked = 0,
  itemSizes = [],
  boxSizes = [],
} = {}) => {
  if (toNonNegativeNumber(checked, 0) <= 0) {
    return getQcInspectionMeasurementRequirementMessage();
  }

  if (!hasCompletePositiveWeightedSizeEntry(itemSizes, "net_weight")) {
    return getQcInspectionMeasurementRequirementMessage();
  }

  if (!hasCompletePositiveWeightedSizeEntry(boxSizes, "gross_weight")) {
    return getQcInspectionMeasurementRequirementMessage();
  }

  return "";
};

const buildSizeEntriesFromLegacy = ({
  sizes = [],
  weightKey = "",
} = {}) => {
  return normalizeStoredSizeEntries(sizes, { weightKey });
};

const sortSizeEntriesByRemark = (entries = [], remarkOptions = []) =>
  [...(Array.isArray(entries) ? entries : [])].sort((left, right) => {
    const leftIndex = remarkOptions.indexOf(
      normalizeText(left?.remark).toLowerCase(),
    );
    const rightIndex = remarkOptions.indexOf(
      normalizeText(right?.remark).toLowerCase(),
    );
    const safeLeftIndex = leftIndex >= 0 ? leftIndex : remarkOptions.length + 1;
    const safeRightIndex = rightIndex >= 0 ? rightIndex : remarkOptions.length + 1;
    return safeLeftIndex - safeRightIndex;
  });

const calculateSizeEntriesCbmTotal = (entries = []) => {
  const itemEntries = normalizeStoredSizeEntries(entries).filter(entry => 
    String(entry?.remark || "").trim().toLowerCase().startsWith("item")
  );
  return itemEntries.reduce(
    (sum, entry) => sum + toPositiveCbmNumber(calculateCbmFromLbh(entry)),
    0,
  );
};

const sumSizeEntriesWeight = (entries = [], weightKey = "") =>
  normalizeStoredSizeEntries(entries, { weightKey }).reduce(
    (sum, entry) => sum + toNonNegativeNumber(entry?.[weightKey], 0),
    0,
  );

const getPrimaryLbhFromSizeEntries = (entries = [], fallback = {}) => {
  const normalizedEntries = normalizeStoredSizeEntries(entries);
  if (normalizedEntries.length > 0) {
    const firstEntry = normalizedEntries[0];
    return {
      L: firstEntry.L,
      B: firstEntry.B,
      H: firstEntry.H,
    };
  }
  return fallback || {};
};

const normalizeItemCodeKey = (value) => normalizeText(value).toLowerCase();
const getItemInspectedCbmTotal = (itemDoc = {}) =>
  normalizeText(
    itemDoc?.cbm?.calculated_inspected_total ??
      itemDoc?.cbm?.inspected_total ??
      itemDoc?.cbm?.calculated_total ??
      itemDoc?.cbm?.qc_total ??
      itemDoc?.cbm?.total ??
      "",
  );
const getItemWeightNet = (itemDoc = {}) =>
  toNonNegativeNumber(
    sumSizeEntriesWeight(itemDoc?.inspected_item_sizes, "net_weight") ||
      sumSizeEntriesWeight(itemDoc?.pis_item_sizes, "net_weight"),
    0,
  );
const getItemWeightGross = (itemDoc = {}) =>
  toNonNegativeNumber(
    sumSizeEntriesWeight(itemDoc?.inspected_box_sizes, "gross_weight") ||
      sumSizeEntriesWeight(itemDoc?.pis_box_sizes, "gross_weight"),
    0,
  );
const getItemItemLbh = (itemDoc = {}) =>
  getPrimaryLbhFromSizeEntries(
    Array.isArray(itemDoc?.inspected_item_sizes) && itemDoc.inspected_item_sizes.length > 0
      ? itemDoc.inspected_item_sizes
      : itemDoc?.pis_item_sizes,
    {},
  );
const getItemBoxLbh = (itemDoc = {}) =>
  getPrimaryLbhFromSizeEntries(
    Array.isArray(itemDoc?.inspected_box_sizes) && itemDoc.inspected_box_sizes.length > 0
      ? itemDoc.inspected_box_sizes
      : itemDoc?.pis_box_sizes,
    {},
  );

const buildSignedItemFile = async (file = {}, { logLabel = "Item file" } = {}) => {
  const key = normalizeText(file?.key || file?.public_id || "");
  const originalName = normalizeText(file?.originalName || "");
  const contentType = normalizeText(file?.contentType || "");
  const size = toNonNegativeNumber(file?.size, 0);
  const legacyUrl = normalizeText(file?.url || file?.link || "");

  if (key) {
    try {
      return {
        key,
        originalName,
        contentType,
        size,
        url: await getSignedObjectUrl(key, {
          expiresIn: 24 * 60 * 60,
          filename: originalName,
        }),
      };
    } catch (error) {
      console.error(`${logLabel} signed URL generation failed:`, {
        key,
        error: error?.message || String(error),
      });
    }
  }

  if (legacyUrl) {
    return {
      key: "",
      originalName,
      contentType,
      size,
      url: legacyUrl,
    };
  }

  return null;
};

const buildSignedItemImage = async (image = {}) =>
  buildSignedItemFile(image, { logLabel: "Item image" });

const buildSignedItemFileList = async (files = [], { logLabel = "Item file" } = {}) =>
  Promise.all(
    (Array.isArray(files) ? files : [])
      .filter(Boolean)
      .map((file, index) =>
        buildSignedItemFile(file, { logLabel: `${logLabel} ${index + 1}` }),
      ),
  ).then((signedFiles) => signedFiles.filter(Boolean));

const buildSignedQcImage = async (image = {}) => {
  const signedImage = await buildSignedItemFile(image, { logLabel: "QC image" });
  const sourceKey = normalizeText(image?.storage?.source_key || "");
  const previewKey = normalizeText(image?.preview?.key || "");
  const thumbnailKey = normalizeText(image?.thumbnail?.key || image?.thumbnail_key || "");
  const sourceContentType = normalizeText(
    image?.storage?.source_content_type || image?.contentType || "",
  );
  let thumbnailUrl = thumbnailKey ? "" : normalizeText(image?.thumbnail_url || "");
  let sourceUrl = "";
  let previewUrl = "";

  if (thumbnailKey) {
    try {
      thumbnailUrl = await getSignedObjectUrl(thumbnailKey, {
        expiresIn: 24 * 60 * 60,
        filename: path.basename(thumbnailKey) || "qc-image-thumbnail.webp",
      });
    } catch (error) {
      console.error("QC image thumbnail signed URL generation failed:", {
        key: thumbnailKey,
        error: error?.message || String(error),
      });
    }
  }
  if (sourceKey) {
    try {
      sourceUrl = await getSignedObjectUrl(sourceKey, {
        expiresIn: 24 * 60 * 60,
        filename: path.basename(sourceKey) || "qc-image-source",
      });
    } catch (error) {
      console.error("QC image source signed URL generation failed:", {
        key: sourceKey,
        error: error?.message || String(error),
      });
    }
  }
  if (previewKey) {
    try {
      previewUrl = await getSignedObjectUrl(previewKey, {
        expiresIn: 24 * 60 * 60,
        filename: path.basename(previewKey) || "qc-image-preview.webp",
      });
    } catch (error) {
      console.error("QC image preview signed URL generation failed:", {
        key: previewKey,
        error: error?.message || String(error),
      });
    }
  }

  return {
    ...(signedImage || {}),
    storage: {
      ...(image?.storage || {}),
      source_url: sourceUrl,
      source_content_type: sourceContentType,
    },
    preview: {
      ...(image?.preview || {}),
      url: previewUrl || signedImage?.url || "",
    },
    thumbnail: {
      ...(image?.thumbnail || {}),
      key: thumbnailKey,
      url: thumbnailUrl,
    },
    processing: image?.processing || {},
    upload: image?.upload || {},
    thumbnail_key: thumbnailKey,
    thumbnail_url: thumbnailUrl,
    thumbnail_generated_at: image?.thumbnail_generated_at || null,
    thumbnail_status: normalizeText(image?.thumbnail_status || ""),
    thumbnail_error: normalizeText(image?.thumbnail_error || ""),
    thumbnail_attempts: toNonNegativeNumber(image?.thumbnail_attempts, 0),
  };
};

const buildSignedQcImageList = async (images = []) =>
  Promise.all(
    (Array.isArray(images) ? [...images] : [])
      .sort(
        (a, b) =>
          toSortableTimestamp(b?.uploadedAt || b?.createdAt) -
          toSortableTimestamp(a?.uploadedAt || a?.createdAt),
      )
      .map(async (image) => {
        const signedImage = await buildSignedQcImage(image);
        return {
          ...image,
          ...(signedImage || {}),
          comment: normalizeText(image?.comment || ""),
        };
      }),
  );

const getImageListFromQc = (qcDoc = {}, field = "qc_images") =>
  Array.isArray(qcDoc?.[field]) ? qcDoc[field] : [];

const getStoredImageReference = (image = {}) =>
  normalizeText(
    image?.key ||
      image?.storage?.source_key ||
      image?.preview?.key ||
      image?.thumbnail?.key ||
      image?.thumbnail_key ||
      image?.url ||
      image?.link ||
      "",
  );

const hasStoredImageReference = (image = {}) =>
  Boolean(getStoredImageReference(image));

const getSingleImageAsList = (image = null) =>
  image && hasStoredImageReference(image) ? [image] : [];

const getRejectionEvidenceImages = (inspection = {}) => [
  ...getImageListFromQc(inspection, "rejected_images"),
  ...getSingleImageAsList(inspection?.rejected_image),
]
  .filter(hasStoredImageReference)
  .filter((image, index, images) => {
    const reference = getStoredImageReference(image);
    return images.findIndex(
      (candidate) => getStoredImageReference(candidate) === reference,
    ) === index;
  });

const getRejectionEvidenceError = ({
  rejected = 0,
  inspection = {},
  previousRejected = 0,
  newImages = [],
} = {}) => {
  if (isGoodsNotReadyInspectionRecord(inspection)) return "";
  if (toNonNegativeNumber(rejected, 0) <= 0) return "";
  const rejectionIncreased = rejected > previousRejected;
  if (!rejectionIncreased && newImages.length === 0) return "";

  const images = getRejectionEvidenceImages(inspection);
  if (rejectionIncreased && images.length < MIN_REJECTION_IMAGE_COUNT) {
    return `At least ${MIN_REJECTION_IMAGE_COUNT} rejection images are required when rejected quantity is greater than 0`;
  }
  if (images.length > MAX_REJECTION_IMAGE_COUNT) {
    return `You can upload up to ${MAX_REJECTION_IMAGE_COUNT} rejection images per inspection record`;
  }
  if ((rejectionIncreased ? images : newImages).some((image) => !normalizeText(image?.comment))) {
    return "A rejection remark is required for every rejection image";
  }

  return "";
};

const getInspectionQuantityError = ({
  checked = 0,
  passed = 0,
  rejected = 0,
  offered = 0,
  requested = Infinity,
} = {}) => {
  const quantities = [
    ["Checked", checked],
    ["Passed", passed],
    ["Rejected", rejected],
  ];
  const invalid = quantities.find(
    ([, value]) => !Number.isFinite(value) || !Number.isInteger(value) || value < 0,
  );
  if (invalid) return `${invalid[0]} quantity must be a non-negative whole number`;
  if ([offered, checked, passed, rejected].some((value) => value > requested)) {
    return `Inspection quantities cannot exceed requested quantity (${requested})`;
  }
  if (checked > offered) return "Checked quantity cannot exceed offered quantity";
  if (passed + rejected > checked) {
    return "Passed and rejected quantities cannot exceed checked quantity";
  }
  return "";
};

const getInspectionImageEntriesForField = (inspections = [], field = "qc_images") =>
  (Array.isArray(inspections) ? inspections : []).flatMap((inspection) =>
    getImageListFromQc(inspection, field),
  );

const getQcWideImageEntriesForField = ({
  qc = null,
  inspections = [],
  field = "qc_images",
} = {}) => [
  ...getImageListFromQc(qc, field),
  ...getInspectionImageEntriesForField(inspections, field),
];

const getLatestRejectedInspectionImage = (inspectionRecords = []) =>
  (Array.isArray(inspectionRecords) ? [...inspectionRecords] : [])
    .sort(sortInspectionRecordsLatestFirst)
    .map((record) => record?.rejected_image)
    .find((image) => hasStoredImageReference(image)) || null;

const buildImageObjectKeysForCleanup = (image = {}) => [
  normalizeText(image?.key || ""),
  normalizeText(image?.thumbnail_key || ""),
  normalizeText(image?.storage?.source_key || ""),
  normalizeText(image?.preview?.key || ""),
  normalizeText(image?.thumbnail?.key || ""),
].filter(Boolean);

const buildOwnedImageBuckets = ({
  qc = null,
  inspections = [],
  includeSingleImages = false,
  fields = INSPECTION_IMAGE_ARRAY_FIELDS,
} = {}) => {
  const buckets = [];
  const arrayFields = Array.isArray(fields) ? fields : INSPECTION_IMAGE_ARRAY_FIELDS;

  arrayFields.forEach((field) => {
    buckets.push({
      ownerModel: "qc",
      ownerId: String(qc?._id || ""),
      field,
      isArray: true,
      images: getImageListFromQc(qc, field),
    });
  });

  if (includeSingleImages) {
    buckets.push({
      ownerModel: "qc",
      ownerId: String(qc?._id || ""),
      field: "rejected_image",
      isArray: false,
      images: getSingleImageAsList(qc?.rejected_image),
    });
  }

  (Array.isArray(inspections) ? inspections : []).forEach((inspection) => {
    arrayFields.forEach((field) => {
      buckets.push({
        ownerModel: "inspection",
        ownerId: String(inspection?._id || ""),
        qcId: String(inspection?.qc || qc?._id || ""),
        field,
        isArray: true,
        images: getImageListFromQc(inspection, field),
      });
    });

    if (includeSingleImages) {
      buckets.push({
        ownerModel: "inspection",
        ownerId: String(inspection?._id || ""),
        qcId: String(inspection?.qc || qc?._id || ""),
        field: "rejected_image",
        isArray: false,
        images: getSingleImageAsList(inspection?.rejected_image),
      });
    }
  });

  return buckets;
};

const findMatchingOwnedImages = ({
  buckets = [],
  requestedImageIds = [],
  requestedImageKeys = [],
} = {}) =>
  (Array.isArray(buckets) ? buckets : []).flatMap((bucket) =>
    (Array.isArray(bucket.images) ? bucket.images : [])
      .filter((image) => {
        const imageId = String(image?._id || "").trim();
        const imageKey = normalizeText(image?.key || "");
        return (
          (imageId && requestedImageIds.includes(imageId)) ||
          (imageKey && requestedImageKeys.includes(imageKey))
        );
      })
      .map((image) => ({
        ...bucket,
        image,
      })),
  );

const normalizeUploadIdempotencyKeys = (body = {}, expectedCount = 0) => {
  const rawValue =
    body?.idempotency_keys ??
    body?.idempotencyKeys ??
    body?.idempotency_key ??
    body?.idempotencyKey ??
    [];
  const rawValues = Array.isArray(rawValue) ? rawValue : [rawValue];
  const normalizedValues = rawValues
    .map((value) => normalizeText(value).toLowerCase())
    .filter(Boolean);

  if (normalizedValues.length >= expectedCount) {
    return normalizedValues.slice(0, expectedCount);
  }

  return [
    ...normalizedValues,
    ...Array.from({ length: Math.max(0, expectedCount - normalizedValues.length) }, () => ""),
  ];
};

const PREVIOUS_PO_IMAGE_LOOKBACK_MS = 60 * 24 * 60 * 60 * 1000;

const getPreviousPoOrderKey = (record = {}) => {
  const orderReference = record?.order;
  const orderId =
    orderReference && typeof orderReference === "object"
      ? orderReference?._id
      : orderReference;

  return (
    normalizeText(orderId) ||
    normalizeText(
      record?.order_meta?.order_id ||
        record?.order?.order_id ||
        record?.order_id ||
        "",
    ).toLowerCase()
  );
};

const getPreviousPoHistoryOwner = (entry = {}) =>
  entry?.history_source === "inspection"
    ? entry?.inspection_record
    : entry?.qc_record;

const getPreviousPoHistoryImages = (entry = {}) => {
  const owner = getPreviousPoHistoryOwner(entry);
  return [
    ...INSPECTION_IMAGE_ARRAY_FIELDS.flatMap((field) =>
      getImageListFromQc(owner, field).filter(hasStoredImageReference),
    ),
    ...getSingleImageAsList(owner?.rejected_image),
  ];
};

const hasPreviousPoHistoryImages = (owner = {}) =>
  INSPECTION_IMAGE_ARRAY_FIELDS.some((field) =>
    getImageListFromQc(owner, field).some(hasStoredImageReference),
  ) || getSingleImageAsList(owner?.rejected_image).length > 0;

const getInspectionHistoryTime = (record = {}) =>
  toSortableTimestamp(record?.inspection_date) ||
  toSortableTimestamp(record?.createdAt);

const getQcHistoryTime = (record = {}) =>
  toSortableTimestamp(record?.last_inspected_date) ||
  toSortableTimestamp(record?.request_date) ||
  toSortableTimestamp(record?.createdAt);

const sortPreviousPoHistoryLatestFirst = (left = {}, right = {}) =>
  right.history_time - left.history_time ||
  String(right?.inspection_record?._id || right?.qc_record?._id || "").localeCompare(
    String(left?.inspection_record?._id || left?.qc_record?._id || ""),
  );

const selectPreviousPoImageHistory = ({
  qcRecords = [],
  inspectionRecords = [],
  referenceTime = 0,
} = {}) => {
  const normalizedReferenceTime = Number(referenceTime) || 0;
  if (normalizedReferenceTime <= 0) return [];

  const cutoffTime = normalizedReferenceTime - PREVIOUS_PO_IMAGE_LOOKBACK_MS;
  const inspections = Array.isArray(inspectionRecords) ? inspectionRecords : [];
  const inspectionById = new Map(inspections.map((record) => [
    String(record?._id || ""),
    record,
  ]));
  const qcById = new Map(
    (Array.isArray(qcRecords) ? qcRecords : [])
      .filter((record) => {
        if (record?.order?.archived !== true) return true;
        return getLinkedQcInspectionIds(record).some((inspectionId) => {
          const inspection = inspectionById.get(String(inspectionId));
          return inspection && String(inspection.qc?._id || inspection.qc) === String(record._id);
        });
      })
      .map((record) => [String(record?._id || ""), record]),
  );
  const inspectionEntries = inspections
    .map((record) => {
      const qcRecord = qcById.get(String(record?.qc?._id || record?.qc || ""));
      return {
        history_source: "inspection",
        history_time: getInspectionHistoryTime(record),
        order_key: getPreviousPoOrderKey(qcRecord),
        qc_record: qcRecord,
        inspection_record: record,
      };
    })
    .filter(
      (entry) =>
        entry.qc_record &&
        entry.order_key &&
        entry.history_time > 0 &&
        entry.history_time <= normalizedReferenceTime &&
        hasPreviousPoHistoryImages(entry.inspection_record),
    );
  const qcEntries = [...qcById.values()]
    .map((record) => ({
      history_source: "qc",
      history_time: getQcHistoryTime(record),
      order_key: getPreviousPoOrderKey(record),
      qc_record: record,
      inspection_record: null,
    }))
    .filter(
      (entry) =>
        entry.order_key &&
        entry.history_time > 0 &&
        entry.history_time <= normalizedReferenceTime &&
        hasPreviousPoHistoryImages(entry.qc_record),
    );

  const recentInspectionEntries = inspectionEntries.filter(
    (entry) => entry.history_time >= cutoffTime,
  );
  const recentQcEntries = qcEntries.filter(
    (entry) => entry.history_time >= cutoffTime,
  );
  const allEntries = [...inspectionEntries, ...qcEntries].sort(
    sortPreviousPoHistoryLatestFirst,
  );
  const recentEntries = recentInspectionEntries.length > 0
    ? recentInspectionEntries
    : recentQcEntries;
  // The lookback selects POs. Include earlier photo groups from each selected PO.
  const orderKeys = new Set(recentEntries.map((entry) => entry.order_key));
  if (orderKeys.size === 0) {
    for (const { order_key } of allEntries) {
      orderKeys.add(order_key);
      if (orderKeys.size === 2) break;
    }
  }

  const selectedEntries = allEntries.filter((entry) => orderKeys.has(entry.order_key));
  const inspectionImageReferences = new Map();
  for (const entry of selectedEntries) {
    if (entry.history_source !== "inspection") continue;
    const qcId = String(entry.qc_record._id);
    const references = inspectionImageReferences.get(qcId) || new Set();
    for (const image of getPreviousPoHistoryImages(entry)) {
      references.add(getStoredImageReference(image));
    }
    inspectionImageReferences.set(qcId, references);
  }

  return selectedEntries.flatMap((entry) => {
    if (entry.history_source === "inspection") return [entry];
    const references = inspectionImageReferences.get(String(entry.qc_record._id));
    if (!references) return [entry];

    const qcRecord = { ...entry.qc_record };
    for (const field of INSPECTION_IMAGE_ARRAY_FIELDS) {
      qcRecord[field] = getImageListFromQc(qcRecord, field).filter(
        (image) => !references.has(getStoredImageReference(image)),
      );
    }
    if (references.has(getStoredImageReference(qcRecord.rejected_image))) {
      qcRecord.rejected_image = null;
    }
    return hasPreviousPoHistoryImages(qcRecord)
      ? [{ ...entry, qc_record: qcRecord }]
      : [];
  });
};

const findPreviousPoImageHistoryForItem = async ({
  qcDoc = {},
  user = null,
} = {}) => {
  const itemCode = normalizeText(
    qcDoc?.item?.item_code || qcDoc?.order?.item?.item_code || "",
  );
  const referenceTime =
    toSortableTimestamp(qcDoc?.last_inspected_date) ||
    toSortableTimestamp(qcDoc?.request_date);

  if (!itemCode || referenceTime <= 0) return [];

  const currentOrderKey = getPreviousPoOrderKey(qcDoc);
  const photoHistoryUser = normalizeUserRoleKey(user?.role) === "qc"
    ? { ...user, qc_vendor_scope: [qcDoc.order?.vendor] }
    : user;
  const candidateRecords = await QC.find({
    _id: { $ne: qcDoc?._id },
    "item.item_code": {
      $regex: `^${escapeRegex(itemCode)}$`,
      $options: "i",
    },
  })
    .select(
      "_id order order_id order_meta item inspector request_date last_inspected_date createdAt inspection_record qc_images hardware_inspection goods_not_ready_images rejected_images rejected_image",
    )
    .populate({
      path: "order",
      match: applyDataAccessMatch(QC_READ_ORDER_MATCH, photoHistoryUser),
      select: "_id order_id brand vendor archived",
    })
    .populate("inspector", "name")
    .lean();
  const accessiblePreviousQcs = (Array.isArray(candidateRecords)
    ? candidateRecords
    : []
  ).filter(
    (record) =>
      record?.order &&
      (!currentOrderKey || getPreviousPoOrderKey(record) !== currentOrderKey),
  );

  if (accessiblePreviousQcs.length === 0) return [];

  const inspectionRecords = await Inspection.find({
    qc: { $in: accessiblePreviousQcs.map((record) => record._id) },
  })
    .select(
      "_id qc inspector inspection_date createdAt qc_images hardware_inspection goods_not_ready_images rejected_images rejected_image",
    )
    .populate("inspector", "name")
    .lean();

  return selectPreviousPoImageHistory({
    qcRecords: accessiblePreviousQcs,
    inspectionRecords,
    referenceTime,
  });
};

const findItemRemindersForQc = async ({ qcDoc = {}, user = null } = {}) => {
  const currentUserId = String(user?._id || user?.id || "").trim();
  if (
    normalizeUserRoleKey(user?.role) !== "qc" ||
    !currentUserId ||
    String(qcDoc?.inspector?._id || qcDoc?.inspector || "") !== currentUserId
  ) {
    return [];
  }
  const itemCode = normalizeText(
    qcDoc?.item?.item_code || qcDoc?.order?.item?.item_code || "",
  );
  if (!itemCode) return [];

  const reminderOrders = await Order.find(
    applyDataAccessMatch(
      {
        ...ACTIVE_ORDER_MATCH,
        "item.item_code": { $regex: `^${escapeRegex(itemCode)}$`, $options: "i" },
        "reminders.0": { $exists: true },
      },
      user,
    ),
  ).select("_id order_id reminders").lean();

  const reminders = (Array.isArray(reminderOrders) ? reminderOrders : [])
    .flatMap((order) =>
      (Array.isArray(order?.reminders) ? order.reminders : [])
        .filter(
          (reminder) =>
            normalizeReminderType(reminder?.type) === REMINDER_TYPES.QC &&
            normalizeReminderStatus(reminder?.status) === "pending",
        )
        .map((reminder) => serializeReminder({ reminder, order })),
    )
    .sort((left, right) => toSortableTimestamp(right?.createdAt) - toSortableTimestamp(left?.createdAt));

  return Promise.all(
    reminders.map(async (reminder) => ({
      ...reminder,
      image: reminder?.image
        ? {
            ...reminder.image,
            ...(await buildSignedQcImage(reminder.image)),
          }
        : null,
    })),
  );
};

const canUseModernLabelWrites = (state = {}) =>
  Number(state?.schema_version) >= 2 &&
  ["verified", "modern"].includes(String(state?.migration_status || "")) &&
  ["dual", "modern"].includes(String(state?.write_mode || ""));

const loadLabelProjectionContext = async (inspectorUserId) => {
  const normalizedUserId = String(inspectorUserId || "").trim();
  if (!mongoose.Types.ObjectId.isValid(normalizedUserId)) return null;

  const inspector = await Inspector.findOne({ user: normalizedUserId })
    .select("_id")
    .lean();
  if (!inspector) return null;

  return {
    inspector,
    state: await labelStorageService.getState(inspector._id),
  };
};

const syncInspectionLabelUsageProjection = async ({
  context = null,
  inspection = null,
  inspectorUserId = "",
  qcDoc = null,
} = {}) => {
  const resolvedContext = context || await loadLabelProjectionContext(
    inspectorUserId || inspection?.inspector,
  );
  if (!resolvedContext || !canUseModernLabelWrites(resolvedContext.state)) {
    return false;
  }

  await liveLabelProjection.syncInspectionUsage({
    inspectorId: resolvedContext.inspector._id,
    inspection,
    qc: qcDoc,
  });
  return true;
};

const mirrorInspectionLabelUsageProjection = async ({
  inspection = null,
  qcDoc = null,
} = {}) => {
  const context = await loadLabelProjectionContext(inspection?.inspector);
  if (!context || !canUseModernLabelWrites(context.state)) return;

  if (context.state.write_mode === "modern") {
    await liveLabelProjection.syncInspectionUsage({
      inspectorId: context.inspector._id,
      inspection,
      qc: qcDoc,
    });
    return;
  }

  await labelStorageService.mirrorLegacyWrite(
    context.inspector._id,
    "inspection_usage",
    {
      payload: {
        inspection_record: String(inspection?._id || ""),
        labels: normalizeLabels(inspection?.labels_added || []),
      },
      modernWrite: () => liveLabelProjection.syncInspectionUsage({
        inspectorId: context.inspector._id,
        inspection,
        qc: qcDoc,
      }),
    },
  );
};

const hasInspectionLabelProjectionChange = (before = {}, after = {}) => {
  const inspectorId = (record = {}) =>
    String(record?.inspector?._id || record?.inspector || "").trim();
  const requestHistoryId = (record = {}) =>
    String(record?.request_history_id || "").trim();
  const inspectionDate = (record = {}) =>
    toISODateString(record?.inspection_date) || "";
  const labels = (record = {}) => normalizeLabels(record?.labels_added || []).join(",");

  return (
    inspectorId(before) !== inspectorId(after) ||
    requestHistoryId(before) !== requestHistoryId(after) ||
    inspectionDate(before) !== inspectionDate(after) ||
    labels(before) !== labels(after)
  );
};

const getRequestBaseUrl = (req = {}) => {
  const protocol = String(req.get?.("x-forwarded-proto") || req.protocol || "http")
    .split(",")[0]
    .trim();
  const host = String(req.get?.("x-forwarded-host") || req.get?.("host") || "")
    .split(",")[0]
    .trim();
  return host ? `${protocol}://${host}` : "";
};

const buildFinishImagePublicUrl = (finishEntry = {}, baseUrl = "", image = {}, side = "front") => {
  const uniqueCode = String(finishEntry?.unique_code || "").trim().toUpperCase();
  if (!uniqueCode) return null;
  const version = String(image?.key || image?.public_id || image?.link || "").trim();
  const path = `/finishes/public/image?unique_code=${encodeURIComponent(uniqueCode)}&side=${side}${version ? `&v=${encodeURIComponent(version)}` : ""}`;
  
  return {
    key: "",
    originalName: "",
    contentType: "",
    size: 0,
    url: `${String(baseUrl || "").replace(/\/$/, "")}${path}`,
  };
};

const recalculateQcAggregateQuantities = (qcDoc, inspectionRecords = []) => {
  if (!qcDoc?.quantities) return;

  const {
    totalChecked,
    totalVendorOffered,
    totalRejected,
    totalEffectivePassed,
  } = calculateQcAggregateMetrics(qcDoc, inspectionRecords);
  const clientDemandQty = toNonNegativeNumber(qcDoc?.quantities?.client_demand, 0);

  qcDoc.quantities.qc_checked = totalChecked;
  qcDoc.quantities.qc_passed = totalEffectivePassed;
  qcDoc.quantities.vendor_provision = totalVendorOffered;
  qcDoc.quantities.pending = Math.max(0, clientDemandQty - totalEffectivePassed);
  qcDoc.quantities.qc_rejected = totalRejected;
};

const toPositiveCbmNumber = (value) => {
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric <= 0) return 0;
  return numeric;
};

const buildNormalizedCbmSnapshot = (value = {}) => {
  const box1 = toPositiveCbmNumber(value?.box1 ?? value?.top);
  const box2 = toPositiveCbmNumber(value?.box2 ?? value?.bottom);
  const box3 = toPositiveCbmNumber(value?.box3);
  const totalFromBoxes = box1 + box2 + box3;
  const explicitTotal = toPositiveCbmNumber(value?.total);
  const total =
    explicitTotal > 0
      ? explicitTotal
      : totalFromBoxes > 0
      ? totalFromBoxes
      : toPositiveCbmNumber(value?.total);

  return {
    box1: toNormalizedCbmString(box1),
    box2: toNormalizedCbmString(box2),
    box3: toNormalizedCbmString(box3),
    total: toNormalizedCbmString(total),
  };
};

const buildSingleBoxCbmSnapshot = (total = 0) => {
  const normalizedTotal = toPositiveCbmNumber(total);
  return buildNormalizedCbmSnapshot({
    box1: normalizedTotal,
    box2: 0,
    box3: 0,
    total: normalizedTotal,
  });
};

const getNormalizedCbmTotalNumber = (value = {}) =>
  toPositiveCbmNumber(buildNormalizedCbmSnapshot(value).total);

const hasExplicitCbmBoxInput = (value = {}) =>
  value?.box1 !== undefined ||
  value?.box2 !== undefined ||
  value?.box3 !== undefined ||
  value?.top !== undefined ||
  value?.bottom !== undefined;

const buildCbmSnapshotFromBoxSizeSource = ({
  sizes = [],
  mode = BOX_PACKAGING_MODES.INDIVIDUAL,
} = {}) => {
  const summary = buildBoxMeasurementCbmSummary({
    sizes,
    mode,
  });
  return buildNormalizedCbmSnapshot({
    box1: summary.first,
    box2: summary.second,
    box3: summary.third,
    total: summary.total,
  });
};

const buildItemInspectedBoxCbmSnapshot = (itemDoc = null) =>
  buildCbmSnapshotFromBoxSizeSource({
    sizes: itemDoc?.inspected_box_sizes,
    mode: detectBoxPackagingMode(
      itemDoc?.inspected_box_mode,
      itemDoc?.inspected_box_sizes,
    ),
  });

const buildInspectionCbmSnapshot = ({
  inspectionSizeSnapshot = {},
  fallbackCbm = {},
} = {}) => {
  const boxSnapshot = buildCbmSnapshotFromBoxSizeSource({
    sizes: inspectionSizeSnapshot?.inspected_box_sizes,
    mode: inspectionSizeSnapshot?.inspected_box_mode,
  });
  if (getNormalizedCbmTotalNumber(boxSnapshot) > 0) return boxSnapshot;

  const itemCbm = calculateSizeEntriesCbmTotal(
    inspectionSizeSnapshot?.inspected_item_sizes,
  );
  return itemCbm > 0
    ? buildSingleBoxCbmSnapshot(itemCbm)
    : buildNormalizedCbmSnapshot(fallbackCbm);
};

const resolveItemInspectedCbmPerUnit = (itemDoc = null) => {
  return getNormalizedCbmTotalNumber(buildItemInspectedBoxCbmSnapshot(itemDoc));
};

const resolveItemStoredCbmPerUnit = (itemDoc = null) =>
  [
    itemDoc?.cbm?.calculated_inspected_total,
    itemDoc?.cbm?.inspected_total,
    itemDoc?.cbm?.calculated_total,
    itemDoc?.cbm?.qc_total,
    itemDoc?.cbm?.total,
  ]
    .map((value) => toPositiveCbmNumber(value))
    .find((value) => value > 0) || 0;

const resolveWeeklySummaryCbmPerUnit = (itemDoc = null, qcDoc = null) => {
  const sizeDerivedCbm = resolveItemInspectedCbmPerUnit(itemDoc);
  if (sizeDerivedCbm > 0) {
    return sizeDerivedCbm;
  }

  const qcCbmTotal = getNormalizedCbmTotalNumber(qcDoc?.cbm);
  if (qcCbmTotal > 0) {
    return qcCbmTotal;
  }

  return resolveItemStoredCbmPerUnit(itemDoc);
};

const resolveItemReportCbmPerUnit = (
  itemDoc = null,
  inspection = null,
  { allowPlainInspectionFallback = true } = {},
) => {
  const inspectedBoxMode = detectBoxPackagingMode(
    itemDoc?.inspected_box_mode,
    itemDoc?.inspected_box_sizes,
  );
  const inspectedSizeEntriesCbm =
    calculateEffectiveBoxEntriesCbmTotal(
      itemDoc?.inspected_box_sizes,
      inspectedBoxMode,
    ) ||
    calculateSizeEntriesCbmTotal(itemDoc?.inspected_item_sizes);
  if (inspectedSizeEntriesCbm > 0) {
    return inspectedSizeEntriesCbm;
  }

  const pisBoxMode = detectBoxPackagingMode(
    itemDoc?.pis_box_mode,
    itemDoc?.pis_box_sizes,
  );
  const pisSizeEntriesCbm =
    calculateEffectiveBoxEntriesCbmTotal(itemDoc?.pis_box_sizes, pisBoxMode) ||
    calculateSizeEntriesCbmTotal(itemDoc?.pis_item_sizes);
  if (pisSizeEntriesCbm > 0) {
    return pisSizeEntriesCbm;
  }

  const inspectedStoredCbm = [
    itemDoc?.cbm?.calculated_inspected_total,
    itemDoc?.cbm?.inspected_total,
  ]
    .map((value) => toPositiveCbmNumber(value))
    .find((value) => value > 0);
  if (inspectedStoredCbm) {
    return inspectedStoredCbm;
  }

  const pisTopCbm = toPositiveCbmNumber(itemDoc?.cbm?.top);
  const pisBottomCbm = toPositiveCbmNumber(itemDoc?.cbm?.bottom);
  if (pisTopCbm > 0 && pisBottomCbm > 0) {
    return pisTopCbm + pisBottomCbm;
  }

  const pisStoredCbm = [
    itemDoc?.cbm?.calculated_pis_total,
    itemDoc?.cbm?.total,
  ]
    .map((value) => toPositiveCbmNumber(value))
    .find((value) => value > 0);
  if (pisStoredCbm) {
    return pisStoredCbm;
  }

  if (!allowPlainInspectionFallback) {
    return 0;
  }

  return getNormalizedCbmTotalNumber(inspection?.cbm);
};

const hasMeaningfulItemQcDetails = (itemDoc) => {
  if (!itemDoc || typeof itemDoc !== "object") return false;

  const itemDescription = normalizeText(
    itemDoc?.description || itemDoc?.name || "",
  );
  const cbmTotal = getItemInspectedCbmTotal(itemDoc);
  const itemQc = itemDoc?.qc || {};
  const barcode = Number(itemQc?.master_barcode || itemQc?.barcode || 0);
  const innerBarcode = Number(itemQc?.inner_barcode || 0);
  const lastInspectedDate = normalizeText(itemQc?.last_inspected_date || "");

  return Boolean(
    itemDescription ||
    (cbmTotal && cbmTotal !== "0") ||
    barcode > 0 ||
    innerBarcode > 0 ||
    itemQc?.packed_size === true ||
    itemQc?.finishing === true ||
    itemQc?.branding === true ||
    lastInspectedDate,
  );
};

const buildQcItemDetailsPatch = ({
  qcSnapshot,
  itemDoc,
  onlyUpdatedItems = true,
} = {}) => {
  if (!qcSnapshot || !itemDoc) {
    return { set: null, reason: "missing_qc_or_item" };
  }

  if (onlyUpdatedItems && !hasMeaningfulItemQcDetails(itemDoc)) {
    return { set: null, reason: "item_details_not_updated" };
  }

  const set = {};
  const itemDescription = normalizeText(
    itemDoc?.description || itemDoc?.name || "",
  );
  const itemCode = normalizeText(
    itemDoc?.code || qcSnapshot?.item?.item_code || "",
  );
  const cbmTotal = getItemInspectedCbmTotal(itemDoc);
  const itemQc = itemDoc?.qc || {};
  const barcode = Math.max(0, Number(itemQc?.master_barcode || itemQc?.barcode || 0));
  const innerBarcode = Math.max(0, Number(itemQc?.inner_barcode || 0));
  const lastInspectedDate = normalizeText(itemQc?.last_inspected_date || "");

  if (
    itemDescription &&
    normalizeText(qcSnapshot?.item?.description) !== itemDescription
  ) {
    set["item.description"] = itemDescription;
  }

  if (itemCode && normalizeText(qcSnapshot?.item?.item_code) !== itemCode) {
    set["item.item_code"] = itemCode;
  }

  if (
    cbmTotal &&
    cbmTotal !== "0" &&
    normalizeText(qcSnapshot?.cbm?.total) !== cbmTotal
  ) {
    set["cbm.total"] = cbmTotal;
  }

  if (barcode > 0 && Number(qcSnapshot?.barcode || 0) !== barcode) {
    set.barcode = barcode;
  }
  if (barcode > 0 && Number(qcSnapshot?.master_barcode || 0) !== barcode) {
    set.master_barcode = barcode;
  }
  if (innerBarcode > 0 && Number(qcSnapshot?.inner_barcode || 0) !== innerBarcode) {
    set.inner_barcode = innerBarcode;
  }

  if (itemQc?.packed_size === true && qcSnapshot?.packed_size !== true) {
    set.packed_size = true;
  }

  if (itemQc?.finishing === true && qcSnapshot?.finishing !== true) {
    set.finishing = true;
  }

  if (itemQc?.branding === true && qcSnapshot?.branding !== true) {
    set.branding = true;
  }

  if (
    lastInspectedDate &&
    normalizeText(qcSnapshot?.last_inspected_date) !== lastInspectedDate
  ) {
    set.last_inspected_date = lastInspectedDate;
  }

  if (Object.keys(set).length === 0) {
    return { set: null, reason: "no_changes" };
  }

  return { set, reason: "updated" };
};

const applyQcItemDetailsPatch = (qcDoc, patch = {}) => {
  if (
    !qcDoc ||
    typeof qcDoc.set !== "function" ||
    !patch ||
    typeof patch !== "object"
  ) {
    return;
  }

  for (const [path, value] of Object.entries(patch)) {
    qcDoc.set(path, value);
  }
};

const resolveLatestInspectionRecordForRequestEntry = (inspectionRecords = [], requestEntry = null) =>
  getInspectionRecordsForRequestEntry(inspectionRecords, requestEntry).reduce((latest, candidate) => {
    const timestamp = (record) => Math.max(
      toSortableTimestamp(record?.inspection_date),
      toSortableTimestamp(record?.requested_date),
      toSortableTimestamp(record?.createdAt),
    );
    return !latest || timestamp(candidate) >= timestamp(latest) ? candidate : latest;
  }, null);

const validateCurrentRequest = (req, res, latestRequest) => {
  // Older OMS tabs omit the request ID and still go through the current inspector checks.
  if (!hasOwn(req.body, "request_history_id")) return true;
  if (String(req.body?.request_history_id || "") === String(latestRequest?._id || "")) return true;
  res.status(409).json({
    code: "QC_REQUEST_CHANGED",
    message: "The QC request changed. Refresh and reopen the form before saving.",
  });
  return false;
};

const syncRequestHistoryInspectorsFromInspections = (
  requestHistory = [],
  inspectionRecords = [],
) => {
  const changedEntries = [];

  for (const requestEntry of Array.isArray(requestHistory) ? requestHistory : []) {
    const latestInspection = resolveLatestInspectionRecordForRequestEntry(
      inspectionRecords,
      requestEntry,
    );
    const nextInspectorId = String(
      latestInspection?.inspector?._id || latestInspection?.inspector || "",
    ).trim();
    const currentInspectorId = String(
      requestEntry?.inspector?._id || requestEntry?.inspector || "",
    ).trim();

    if (!nextInspectorId || nextInspectorId === currentInspectorId) continue;
    requestEntry.inspector = nextInspectorId;
    changedEntries.push(requestEntry);
  }

  return changedEntries;
};

const resolveRequestedQuantityFromQc = (qcDoc = {}) => {
  const requestHistory = Array.isArray(qcDoc?.request_history)
    ? qcDoc.request_history
    : [];
  const latestRequestEntry = resolveLatestRequestEntry(requestHistory);
  const latestRequestedQuantity = Number(latestRequestEntry?.quantity_requested);
  if (Number.isFinite(latestRequestedQuantity) && latestRequestedQuantity > 0) {
    return latestRequestedQuantity;
  }

  const storedRequestedQuantity = Number(qcDoc?.quantities?.quantity_requested);
  if (Number.isFinite(storedRequestedQuantity) && storedRequestedQuantity > 0) {
    return storedRequestedQuantity;
  }

  for (let index = requestHistory.length - 1; index >= 0; index -= 1) {
    const historicalQuantity = Number(requestHistory[index]?.quantity_requested);
    if (Number.isFinite(historicalQuantity) && historicalQuantity > 0) {
      return historicalQuantity;
    }
  }

  if (Number.isFinite(latestRequestedQuantity) && latestRequestedQuantity >= 0) {
    return latestRequestedQuantity;
  }

  if (Number.isFinite(storedRequestedQuantity) && storedRequestedQuantity >= 0) {
    return storedRequestedQuantity;
  }

  const clientDemandQuantity = Number(qcDoc?.quantities?.client_demand);
  if (Number.isFinite(clientDemandQuantity) && clientDemandQuantity > 0) {
    return clientDemandQuantity;
  }

  return 0;
};

const resolveLatestInspectionRecordFromList = (inspectionRecords = []) => {
  const records = Array.isArray(inspectionRecords) ? inspectionRecords : [];
  const recordsWithRequestDate = records.filter(
    (record) =>
      toSortableTimestamp(record?.requested_date || record?.request_date) > 0,
  );
  const candidates = recordsWithRequestDate.length > 0 ? recordsWithRequestDate : records;
  let latestRecord = null;
  let latestRequestTimestamp = 0;
  let latestActivityTimestamp = 0;

  for (const record of candidates) {
    const requestTimestamp = toSortableTimestamp(
      record?.requested_date || record?.request_date,
    );
    const activityTimestamp = Math.max(
      toSortableTimestamp(record?.inspection_date),
      toSortableTimestamp(record?.createdAt),
    );
    if (
      !latestRecord ||
      requestTimestamp > latestRequestTimestamp ||
      (
        requestTimestamp === latestRequestTimestamp &&
        activityTimestamp >= latestActivityTimestamp
      )
    ) {
      latestRecord = record;
      latestRequestTimestamp = requestTimestamp;
      latestActivityTimestamp = activityTimestamp;
    }
  }

  return latestRecord;
};

const resolveLatestRequestEntryForInspector = (
  requestHistory = [],
  inspectorId = "",
) => {
  const normalizedInspectorId = String(inspectorId || "").trim();
  if (!normalizedInspectorId) return null;

  return resolveLatestRequestEntry(
    (Array.isArray(requestHistory) ? requestHistory : []).filter((entry) => {
      const entryInspectorId = String(
        entry?.inspector?._id ||
          entry?.inspector ||
          entry?.inspector_id ||
          "",
      ).trim();
      return entryInspectorId === normalizedInspectorId;
    }),
  );
};

const getQcUserLatestRequestAvailability = (
  qcDoc = {},
  inspectionRecords = [],
  { currentUserId = "", inspectionDate = "" } = {},
) => {
  const updateDateWindow = getUpdateQcDateWindow("qc", currentUserId);
  const latestRequestEntry = resolveLatestRequestEntry(qcDoc?.request_history || []);
  if (!latestRequestEntry) {
    return {
      isAvailable: false,
      latestRequestEntry: null,
      latestInspectionRecord: null,
      reason: "A new QC request is required before QC can update this record.",
    };
  }

  const requestDateIso = toISODateString(
    latestRequestEntry?.request_date || qcDoc?.request_date || "",
  );
  if (!requestDateIso) {
    return {
      isAvailable: false,
      latestRequestEntry,
      latestInspectionRecord: null,
      reason: "QC request date is invalid.",
    };
  }

  const deadlineValue = latestRequestEntry?.deadline;
  const deadline = deadlineValue ? new Date(deadlineValue) : null;
  if (deadlineValue && Number.isNaN(deadline.getTime())) {
    return {
      isAvailable: false,
      latestRequestEntry,
      latestInspectionRecord: null,
      reason: "QC request deadline is invalid.",
    };
  }
  if (deadline && Date.now() >= deadline.getTime()) {
    return {
      isAvailable: false,
      latestRequestEntry,
      latestInspectionRecord: null,
      reason: "The shifted QC request deadline has expired.",
    };
  }

  const useRequestDate = !deadline && Boolean(updateDateWindow?.daysAhead);
  const now = new Date();
  const referenceDay = useRequestDate
    ? parseIsoDateToUtcDate(requestDateIso)
    : toUtcDayStart(now);
  const dateToCheck = useRequestDate ? toISODateString(now) : requestDateIso;
  if (
    !deadline &&
    updateDateWindow &&
    !isIsoDateWithinDaysInclusive(dateToCheck, updateDateWindow, referenceDay)
  ) {
    return {
      isAvailable: false,
      latestRequestEntry,
      latestInspectionRecord: null,
      reason: buildUpdateQcDateWindowMessage("qc", updateDateWindow, useRequestDate),
    };
  }

  const submittedInspectionDateIso = toISODateString(inspectionDate);
  if (
    inspectionDate &&
    updateDateWindow &&
    (!submittedInspectionDateIso ||
      !isIsoDateWithinDaysInclusive(submittedInspectionDateIso, updateDateWindow, referenceDay))
  ) {
    return {
      isAvailable: false,
      latestRequestEntry,
      latestInspectionRecord: null,
      reason: useRequestDate
        ? "The inspection date must be the request date or the following day."
        : buildUpdateQcDateWindowMessage("qc", updateDateWindow),
    };
  }

  const requestInspectorId = String(
    latestRequestEntry?.inspector?._id ||
      latestRequestEntry?.inspector ||
      qcDoc?.inspector?._id ||
      qcDoc?.inspector ||
      "",
  ).trim();
  const normalizedCurrentUserId = String(currentUserId || "").trim();
  if (!normalizedCurrentUserId) {
    return {
      isAvailable: false,
      latestRequestEntry,
      latestInspectionRecord: null,
      reason: "Unauthorized",
      statusCode: 401,
    };
  }

  if (!requestInspectorId || requestInspectorId !== normalizedCurrentUserId) {
    const latestRequestForCurrentUser = resolveLatestRequestEntryForInspector(
      qcDoc?.request_history,
      normalizedCurrentUserId,
    );
    const latestRequestForCurrentUserStatus = normalizeRequestHistoryStatus(
      latestRequestForCurrentUser?.status || "",
    );
    return {
      isAvailable: false,
      latestRequestEntry,
      latestInspectionRecord: null,
      reason:
        latestRequestForCurrentUserStatus === REQUEST_HISTORY_STATUS.TRANSFERRED
          ? "This QC request was transferred to another inspector and cannot be updated by you."
          : "Only the inspector assigned to this QC request can update it.",
    };
  }

  const latestRequestStatus = normalizeRequestHistoryStatus(
    latestRequestEntry?.status || REQUEST_HISTORY_STATUS.OPEN,
  );
  if (
    latestRequestStatus !== REQUEST_HISTORY_STATUS.OPEN &&
    latestRequestStatus !== REQUEST_HISTORY_STATUS.INSPECTED
  ) {
    return {
      isAvailable: false,
      latestRequestEntry,
      latestInspectionRecord: null,
      reason: "This QC request is already closed and cannot be updated again.",
    };
  }

  const requestInspectionRecords = getInspectionRecordsForRequestEntry(
    inspectionRecords,
    latestRequestEntry,
  );
  const latestInspectionRecord =
    resolveLatestInspectionRecordFromList(requestInspectionRecords);
  const latestRecordInspectorId = String(
    latestInspectionRecord?.inspector?._id ||
      latestInspectionRecord?.inspector ||
      "",
  ).trim();
  if (
    latestRecordInspectorId &&
    latestRecordInspectorId !== normalizedCurrentUserId
  ) {
    return {
      isAvailable: false,
      latestRequestEntry,
      latestInspectionRecord,
      reason: "QC users can update only their own inspection record.",
    };
  }
  const latestRequestHasActivity = requestInspectionRecords.some((record) =>
    hasInspectionRecordActivity({
      checked: record?.checked,
      passed: record?.passed,
      rejected: record?.rejected,
      vendorOffered: record?.vendor_offered,
      labelsAdded: record?.labels_added,
      labelRanges: record?.label_ranges,
      goodsNotReady: record?.goods_not_ready,
      status: record?.status,
    }),
  );

  if (latestRequestHasActivity) {
    const updateAllowance = getQcUserInspectionUpdateAllowance({
      inspectionRecord: latestInspectionRecord,
      userId: normalizedCurrentUserId,
      hasExistingUpdate: true,
    });
    return {
      isAvailable: updateAllowance.isAvailable,
      latestRequestEntry,
      latestInspectionRecord,
      reason: updateAllowance.reason,
      currentUpdateCount: updateAllowance.currentUpdateCount,
      remainingUpdates: updateAllowance.remainingUpdates,
      windowStartedAt: updateAllowance.windowStartedAt,
    };
  }

  if (latestRequestStatus !== REQUEST_HISTORY_STATUS.OPEN) {
    return {
      isAvailable: false,
      latestRequestEntry,
      latestInspectionRecord,
      reason: "This QC request is already closed and cannot be updated again.",
    };
  }

  return {
    isAvailable: true,
    latestRequestEntry,
    latestInspectionRecord,
    reason: "",
    currentUpdateCount: 0,
    remainingUpdates: 3,
    windowStartedAt: null,
  };
};

const syncQcCurrentRequestFieldsFromHistory = (
  qcDoc,
  inspectionRecords = [],
) => {
  if (!qcDoc) return false;

  let latestRequestEntry = resolveLatestRequestEntry(qcDoc?.request_history || []);

  if (!latestRequestEntry) {
    const latestInspection = [...(Array.isArray(inspectionRecords) ? inspectionRecords : [])]
      .sort((left, right) => {
        const leftTime = Math.max(
          toSortableTimestamp(left?.requested_date),
          toSortableTimestamp(left?.inspection_date),
          toSortableTimestamp(left?.createdAt),
        );
        const rightTime = Math.max(
          toSortableTimestamp(right?.requested_date),
          toSortableTimestamp(right?.inspection_date),
          toSortableTimestamp(right?.createdAt),
        );
        return rightTime - leftTime;
      })[0];

    if (!latestInspection) return false;

    latestRequestEntry = {
      request_date:
        latestInspection?.requested_date ||
        latestInspection?.inspection_date ||
        qcDoc?.request_date ||
        "",
      request_type: qcDoc?.request_type || QC_REQUEST_TYPES.FULL,
      quantity_requested:
        latestInspection?.vendor_requested ??
        qcDoc?.quantities?.quantity_requested ??
        0,
      inspector: latestInspection?.inspector || qcDoc?.inspector || null,
      remarks: qcDoc?.remarks || "",
    };
  }

  let hasChanges = false;
  const nextRequestDate = normalizeText(
    latestRequestEntry?.request_date || qcDoc?.request_date || "",
  );
  if (nextRequestDate && String(qcDoc?.request_date || "") !== nextRequestDate) {
    qcDoc.request_date = nextRequestDate;
    hasChanges = true;
  }

  const nextRequestType = normalizeQcRequestType(
    latestRequestEntry?.request_type || qcDoc?.request_type,
  );
  if (String(qcDoc?.request_type || "") !== nextRequestType) {
    qcDoc.request_type = nextRequestType;
    hasChanges = true;
  }

  const currentInspectorId = String(
    qcDoc?.inspector?._id || qcDoc?.inspector || "",
  ).trim();
  const nextInspectorId = String(
    latestRequestEntry?.inspector?._id || latestRequestEntry?.inspector || "",
  ).trim();
  if (nextInspectorId !== currentInspectorId) {
    qcDoc.inspector = nextInspectorId || null;
    hasChanges = true;
  }

  const currentRequestedQty = toNonNegativeNumber(
    qcDoc?.quantities?.quantity_requested,
    0,
  );
  const nextRequestedQty = toNonNegativeNumber(
    latestRequestEntry?.quantity_requested,
    currentRequestedQty,
  );
  if (currentRequestedQty !== nextRequestedQty && qcDoc?.quantities) {
    qcDoc.quantities.quantity_requested = nextRequestedQty;
    hasChanges = true;
  }

  const nextRemarks = String(latestRequestEntry?.remarks || "");
  if (String(qcDoc?.remarks || "") !== nextRemarks) {
    qcDoc.remarks = nextRemarks;
    hasChanges = true;
  }

  return hasChanges;
};

const buildInspectionBarcodeSnapshotFromQc = (qcDoc = {}) => {
  const masterBarcode = normalizeText(
    qcDoc?.master_barcode || qcDoc?.barcode || "0",
  );
  const innerBarcode = normalizeText(qcDoc?.inner_barcode || "0");

  return {
    barcode: masterBarcode,
    master_barcode: masterBarcode,
    inner_barcode: innerBarcode,
  };
};

const findInspectionForRequest = async ({
  qcId, requestHistoryId, inspectorId, requestDate, allowDateFallback = true, restrictToInspectorId = "",
}) => {
  if (requestHistoryId) {
    const exact = await Inspection.findOne({
      qc: qcId,
      request_history_id: requestHistoryId,
      ...(restrictToInspectorId ? { inspector: restrictToInspectorId } : {}),
    }).sort({ createdAt: -1 });
    if (exact) return exact;
  }
  const legacyInspectorId = restrictToInspectorId || inspectorId;
  if (!allowDateFallback || !legacyInspectorId) return null;
  const legacy = await Inspection.find({
    qc: qcId,
    inspector: legacyInspectorId,
    requested_date: requestDate,
    request_history_id: null,
  }).limit(2);
  return legacy.length === 1 ? legacy[0] : null;
};

const upsertInspectionRecordForRequest = async ({
  qcDoc,
  inspectorId,
  requestDate,
  requestHistoryId = null,
  requestedQuantity = 0,
  inspectionDate = "",
  remarks = "",
  createdBy,
  auditUser = null,
  addChecked = 0,
  addPassed = 0,
  addRejected = 0,
  addProvision = 0,
  appendLabelRanges = [],
  appendLabels = [],
  replaceCurrentRecord = false,
  replaceCbmSnapshot = false,
  allowRequestedDateFallback = true,
  goodsNotReady = null,
  explicitStatus = "",
  testRequirementPending = false,
  currentSizeSource = null,
  sizeSnapshotPayload = {},
  restrictToInspectorId = "",
}) => {
  if (!qcDoc?._id) return null;

  const resolvedInspectorId = String(inspectorId || "").trim();
  const resolvedRequestDate = String(requestDate || "").trim();
  const resolvedInspectionDate = String(
    inspectionDate || resolvedRequestDate,
  ).trim();

  if (
    !resolvedInspectorId ||
    !resolvedRequestDate ||
    !resolvedInspectionDate ||
    !createdBy
  ) {
    return null;
  }

  let inspectionRecord = await findInspectionForRequest({
    qcId: qcDoc._id,
    requestHistoryId,
    inspectorId: resolvedInspectorId,
    requestDate: resolvedRequestDate,
    allowDateFallback: allowRequestedDateFallback,
    restrictToInspectorId,
  });

  const requestedQty = toNonNegativeNumber(requestedQuantity, 0);
  const pendingAfter = toNonNegativeNumber(
    qcDoc?.quantities?.pending ??
      (qcDoc?.quantities?.client_demand || 0) -
        (qcDoc?.quantities?.qc_passed || 0),
    0,
  );
  const labelRangesToAppend = Array.isArray(appendLabelRanges)
    ? appendLabelRanges
    : [];
  const labelsToAppend = normalizeLabels(appendLabels);
  const normalizedGoodsNotReady =
    goodsNotReady && typeof goodsNotReady === "object"
      ? {
          ready: Boolean(goodsNotReady.ready),
          reason: String(goodsNotReady.reason || "").trim(),
        }
      : null;
  const normalizedExplicitStatus = normalizeText(explicitStatus);
  const qcCbmSnapshot = buildNormalizedCbmSnapshot(qcDoc?.cbm);
  const inspectionSizeSnapshot = buildInspectionSizeSnapshot({
    qcDoc,
    currentSource: currentSizeSource,
    updatePayload: sizeSnapshotPayload,
  });
  const inspectionCbmSnapshot = buildInspectionCbmSnapshot({
    inspectionSizeSnapshot,
    fallbackCbm: qcCbmSnapshot,
  });
  const inspectionKd = hasOwn(sizeSnapshotPayload, "kd")
    ? Boolean(sizeSnapshotPayload.kd)
    : Boolean(
        currentSizeSource?.kd ??
          currentSizeSource?.inspected_k_d ??
          currentSizeSource?.pis_k_d,
      );
  const inspectionBarcodeSnapshot = buildInspectionBarcodeSnapshotFromQc(qcDoc);

  if (!inspectionRecord) {
    inspectionRecord = new Inspection({
      qc: qcDoc._id,
      inspector: resolvedInspectorId,
      inspection_date: resolvedInspectionDate,
      status: resolveInspectionRecordStatus({
        checked: addChecked,
        passed: addPassed,
        vendorOffered: addProvision,
        labelsAdded: labelsToAppend,
        labelRanges: labelRangesToAppend,
        goodsNotReady: normalizedGoodsNotReady,
        explicitStatus: normalizedExplicitStatus,
        testRequirementPending,
        requestType: qcDoc?.request_type,
      }),
      request_history_id: requestHistoryId || null,
      test_requirement_pending: Boolean(testRequirementPending),
      requested_date: resolvedRequestDate,
      checked: toNonNegativeNumber(addChecked, 0),
      passed: toNonNegativeNumber(addPassed, 0),
      rejected: toNonNegativeNumber(addRejected, 0),
      vendor_requested: requestedQty,
      vendor_offered: toNonNegativeNumber(addProvision, 0),
      pending_after: pendingAfter,
      cbm: inspectionCbmSnapshot,
      ...inspectionBarcodeSnapshot,
      inspected_item_sizes: inspectionSizeSnapshot.inspected_item_sizes,
      inspected_box_sizes: inspectionSizeSnapshot.inspected_box_sizes,
      inspected_box_mode: inspectionSizeSnapshot.inspected_box_mode,
      kd: inspectionKd,
      label_ranges: labelRangesToAppend,
      labels_added: labelsToAppend,
      ...(normalizedGoodsNotReady
        ? { goods_not_ready: normalizedGoodsNotReady }
        : {}),
      remarks: String(remarks || "").trim(),
      createdBy,
      updated_by: buildAuditActor(auditUser),
    });

    inspectionRecord.$locals.qcDoc = qcDoc;
    await inspectionRecord.save();

    qcDoc.inspection_record = qcDoc.inspection_record || [];
    if (
      !qcDoc.inspection_record.some(
        (entry) => String(entry) === String(inspectionRecord._id),
      )
    ) {
      qcDoc.inspection_record.push(inspectionRecord._id);
    }

    return inspectionRecord;
  }

  inspectionRecord.inspector = resolvedInspectorId;
  inspectionRecord.requested_date = resolvedRequestDate;
  inspectionRecord.request_history_id =
    requestHistoryId || inspectionRecord.request_history_id || null;
  inspectionRecord.test_requirement_pending = Boolean(testRequirementPending);
  inspectionRecord.inspection_date = resolvedInspectionDate;
  inspectionRecord.vendor_requested = requestedQty;

  const nextChecked = replaceCurrentRecord
    ? toNonNegativeNumber(addChecked, 0)
    : toNonNegativeNumber(inspectionRecord.checked, 0) +
      toNonNegativeNumber(addChecked, 0);
  const nextPassed = replaceCurrentRecord
    ? toNonNegativeNumber(addPassed, 0)
    : toNonNegativeNumber(inspectionRecord.passed, 0) +
      toNonNegativeNumber(addPassed, 0);
  const nextRejected = replaceCurrentRecord
    ? toNonNegativeNumber(addRejected, 0)
    : toNonNegativeNumber(inspectionRecord.rejected, 0) +
      toNonNegativeNumber(addRejected, 0);
  const nextOffered = replaceCurrentRecord
    ? toNonNegativeNumber(addProvision, 0)
    : toNonNegativeNumber(inspectionRecord.vendor_offered, 0) +
      toNonNegativeNumber(addProvision, 0);

  inspectionRecord.checked = nextChecked;
  inspectionRecord.passed = nextPassed;
  inspectionRecord.rejected = nextRejected;
  inspectionRecord.vendor_offered = nextOffered;
  inspectionRecord.pending_after = pendingAfter;
  inspectionRecord.barcode = inspectionBarcodeSnapshot.barcode;
  inspectionRecord.master_barcode = inspectionBarcodeSnapshot.master_barcode;
  inspectionRecord.inner_barcode = inspectionBarcodeSnapshot.inner_barcode;
  inspectionRecord.inspected_item_sizes =
    inspectionSizeSnapshot.inspected_item_sizes;
  inspectionRecord.inspected_box_sizes =
    inspectionSizeSnapshot.inspected_box_sizes;
  inspectionRecord.inspected_box_mode =
    inspectionSizeSnapshot.inspected_box_mode;
  inspectionRecord.kd = inspectionKd;

  if (replaceCbmSnapshot) {
    inspectionRecord.cbm = inspectionCbmSnapshot;
  }

  if (replaceCurrentRecord) {
    inspectionRecord.label_ranges = labelRangesToAppend;
    inspectionRecord.labels_added = labelsToAppend;
  } else if (labelRangesToAppend.length > 0) {
    const existingRanges = Array.isArray(inspectionRecord.label_ranges)
      ? inspectionRecord.label_ranges
      : [];
    const rangeKeys = new Set(
      existingRanges.map(
        (range) => `${Number(range?.start)}-${Number(range?.end)}`,
      ),
    );
    for (const range of labelRangesToAppend) {
      const start = Number(range?.start);
      const end = Number(range?.end);
      if (!Number.isInteger(start) || !Number.isInteger(end)) continue;
      const key = `${start}-${end}`;
      if (rangeKeys.has(key)) continue;
      existingRanges.push({ start, end });
      rangeKeys.add(key);
    }
    inspectionRecord.label_ranges = existingRanges;
  }

  if (!replaceCurrentRecord && labelsToAppend.length > 0) {
    const existingLabels = normalizeLabels(inspectionRecord.labels_added || []);
    inspectionRecord.labels_added = normalizeLabels([
      ...existingLabels,
      ...labelsToAppend,
    ]);
  }

  if (normalizedGoodsNotReady) {
    inspectionRecord.goods_not_ready = normalizedGoodsNotReady;
  }

  inspectionRecord.status = resolveInspectionRecordStatus({
    checked: nextChecked,
    passed: nextPassed,
    vendorOffered: nextOffered,
    labelsAdded: inspectionRecord.labels_added,
    labelRanges: inspectionRecord.label_ranges,
    goodsNotReady: inspectionRecord.goods_not_ready,
    explicitStatus: normalizedExplicitStatus,
    testRequirementPending,
    requestType: qcDoc?.request_type,
  });

  if (String(remarks || "").trim()) {
    inspectionRecord.remarks = String(remarks || "").trim();
  }
  inspectionRecord.updated_by = buildAuditActor(auditUser);

  inspectionRecord.$locals.qcDoc = qcDoc;
  await inspectionRecord.save();

  qcDoc.inspection_record = qcDoc.inspection_record || [];
  if (
    !qcDoc.inspection_record.some(
      (entry) => String(entry) === String(inspectionRecord._id),
    )
  ) {
    qcDoc.inspection_record.push(inspectionRecord._id);
  }

  return inspectionRecord;
};

const findTransferTargetOrderAndQc = async ({
  poNumber = "",
  itemCode = "",
  sourceOrderId = "",
  user = null,
} = {}) => {
  const normalizedPoNumber = normalizeText(poNumber);
  const normalizedItemCode = normalizeText(itemCode);
  if (!normalizedPoNumber || !normalizedItemCode) {
    return {
      targetOrder: null,
      targetQc: null,
      openQuantity: 0,
    };
  }

  const targetOrder = await Order.findOne(
    applyDataAccessMatch(
      {
        ...ACTIVE_ORDER_MATCH,
        ...(sourceOrderId && mongoose.Types.ObjectId.isValid(sourceOrderId)
          ? { _id: { $ne: new mongoose.Types.ObjectId(sourceOrderId) } }
          : {}),
        order_id: {
          $regex: `^${escapeRegex(normalizedPoNumber)}$`,
          $options: "i",
        },
        "item.item_code": {
          $regex: `^${escapeRegex(normalizedItemCode)}$`,
          $options: "i",
        },
      },
      user,
    ),
  );

  if (!targetOrder) {
    return {
      targetOrder: null,
      targetQc: null,
      openQuantity: 0,
    };
  }

  let targetQc = null;
  if (targetOrder.qc_record && mongoose.Types.ObjectId.isValid(targetOrder.qc_record)) {
    targetQc = await QC.findById(targetOrder.qc_record);
  }
  if (!targetQc) {
    targetQc = await QC.findOne({ order: targetOrder._id });
  }

  const orderProgress = deriveOrderProgress({
    orderEntry: targetOrder,
    qcRecord: targetQc,
  });

  return {
    targetOrder,
    targetQc,
    openQuantity: toNonNegativeNumber(orderProgress?.pending_inspection_quantity, 0),
  };
};

const resolveLatestShipmentRemainingQuantity = (shipmentEntries = []) => {
  const entries = Array.isArray(shipmentEntries) ? shipmentEntries : [];
  let latestRemaining = null;

  entries.forEach((entry) => {
    if (entry?.pending === null || entry?.pending === undefined) return;
    const pending = Number(entry.pending);
    if (!Number.isFinite(pending)) return;
    latestRemaining = Math.max(0, pending);
  });

  return latestRemaining;
};

const resolveInspectionTransferAvailability = ({
  sourceOrder = null,
  sourceQc = null,
  sourceInspection = null,
} = {}) => {
  const passedQuantity = toNonNegativeNumber(sourceInspection?.passed, 0);
  const sourceProgress = deriveOrderProgress({
    orderEntry: sourceOrder,
    qcRecord: sourceQc,
  });
  const shippedQuantity = toNonNegativeNumber(sourceProgress?.shipped_quantity, 0);
  const nonShippedPassedQuantity = toNonNegativeNumber(
    sourceProgress?.inspected_unshipped_quantity,
    0,
  );
  const shippingRemainingQuantity = resolveLatestShipmentRemainingQuantity(
    sourceOrder?.shipment,
  );
  const sourceRemainingQuantity =
    shippingRemainingQuantity === null
      ? nonShippedPassedQuantity
      : Math.min(nonShippedPassedQuantity, shippingRemainingQuantity);
  const transferableQuantity = Math.max(
    0,
    Math.min(passedQuantity, sourceRemainingQuantity),
  );

  return {
    passedQuantity,
    shippedQuantity,
    nonShippedPassedQuantity,
    shippingRemainingQuantity,
    sourceRemainingQuantity,
    transferableQuantity,
  };
};

const applyInspectionQuantityTransfer = ({
  sourceInspection = null,
  transferQuantity = 0,
  transferLabels = [],
  transferNote = "",
} = {}) => {
  if (!sourceInspection) return { fullyTransferred: false };

  const quantity = toNonNegativeNumber(transferQuantity, 0);
  const passed = toNonNegativeNumber(sourceInspection?.passed, 0);
  const checked = toNonNegativeNumber(sourceInspection?.checked, 0);
  const offered = toNonNegativeNumber(sourceInspection?.vendor_offered, 0);
  const rejected = toNonNegativeNumber(sourceInspection?.rejected, 0);
  const fullyTransferred =
    quantity >= passed &&
    Math.max(offered, checked, passed + rejected) <= quantity;
  const transferredLabels = new Set(normalizeLabels(transferLabels));

  sourceInspection.labels_added = normalizeLabels(
    normalizeLabels(sourceInspection?.labels_added).filter(
      (label) => !transferredLabels.has(label),
    ),
  );
  sourceInspection.label_ranges = buildLabelRangesFromLabels(
    sourceInspection.labels_added,
  );
  sourceInspection.remarks = normalizeText(
    [sourceInspection.remarks, transferNote].filter(Boolean).join(" | "),
  );

  if (fullyTransferred) {
    sourceInspection.status = INSPECTION_RECORD_STATUS.TRANSFERRED;
    return { fullyTransferred: true };
  }

  sourceInspection.vendor_offered = Math.max(0, offered - quantity);
  sourceInspection.checked = Math.max(0, checked - quantity);
  sourceInspection.passed = Math.max(0, passed - quantity);
  sourceInspection.pending_after = Math.max(
    0,
    toNonNegativeNumber(sourceInspection?.pending_after, 0) + quantity,
  );

  return { fullyTransferred: false };
};

/**
 * GET /qclist
 * Fetch all QC records (pagination optional)
 */
const escapeRegex = (value = "") =>
  String(value)
    .trim()
    .replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const buildFirstInspectionAlignmentPolicy = ({
  hasPassedQuantity = false,
  qcUsers = [],
  allowedUserIds = [],
} = {}) => {
  const inspectors = (Array.isArray(qcUsers) ? qcUsers : []).filter(
    (user) => String(user?.role || "").trim().toLowerCase() === "qc",
  );
  if (hasPassedQuantity) {
    return {
      first_inspection: false,
      can_align: true,
      inspectors,
      message: "",
    };
  }

  const allowedIds = new Set(
    parseUserIdList(allowedUserIds)
      .filter((userId) => mongoose.Types.ObjectId.isValid(userId))
      .map((userId) => userId.toLowerCase()),
  );
  const allowedInspectors = inspectors.filter((user) =>
    allowedIds.has(String(user?._id || "").trim().toLowerCase()),
  );

  return {
    first_inspection: true,
    can_align: allowedInspectors.length > 0,
    inspectors: allowedInspectors,
    message:
      allowedInspectors.length > 0
        ? ""
        : "No valid QC users are configured in first_inspection_allowed_users.",
  };
};

const buildAlignmentItemPattern = (itemCode) =>
  new RegExp(`^\\s*${escapeRegex(itemCode)}\\s*$`, "i");

const findAlignmentInspectors = () => User.find({ role: "QC" })
  .select("_id name role email")
  .sort({ name: 1 })
  .lean();

const getFirstInspectionAlignmentPolicy = async (itemCode = "") => {
  const normalizedItemCode = normalizeText(itemCode);
  if (!normalizedItemCode) {
    throw new Error("item code is required");
  }

  const [passedQc, qcUsers] = await Promise.all([
    QC.exists({
      "item.item_code": buildAlignmentItemPattern(normalizedItemCode),
      "quantities.qc_passed": { $gt: 0 },
    }),
    findAlignmentInspectors(),
  ]);

  return buildFirstInspectionAlignmentPolicy({
    hasPassedQuantity: Boolean(passedQc),
    qcUsers,
    allowedUserIds: process.env.first_inspection_allowed_users,
  });
};

const getFirstInspectionAssignmentError = (policy = {}, inspectorId = "") => {
  if (!policy.can_align) {
    return {
      status: 503,
      code: "FIRST_INSPECTION_ALLOWLIST_NOT_CONFIGURED",
      message: policy.message,
    };
  }

  const normalizedInspectorId = String(inspectorId || "").toLowerCase();
  const isEligible = (Array.isArray(policy.inspectors) ? policy.inspectors : [])
    .some(
      (qcInspector) =>
        String(qcInspector?._id || "").toLowerCase() === normalizedInspectorId,
    );
  if (isEligible) return null;

  return {
    status: policy.first_inspection ? 403 : 400,
    code: policy.first_inspection
      ? "FIRST_INSPECTION_INSPECTOR_NOT_ALLOWED"
      : "INVALID_QC_INSPECTOR",
    message: policy.first_inspection
      ? "Selected inspector is not allowed for first-time inspections."
      : "Selected user is not a QC inspector.",
  };
};

const INSPECTION_SIZE_SOURCE_SELECT = [
  "code",
  "inspected_item_sizes",
  "inspected_box_sizes",
  "inspected_box_mode",
  "kd",
].join(" ");

const resolveQcInspectionSizeItemCode = (qcDoc = {}) =>
  normalizeText(qcDoc?.item?.item_code || qcDoc?.order?.item?.item_code || "");

const findInspectionSizeSourceForQc = async (
  qcDoc = {},
  existingSource = null,
  user = null,
) => {
  if (existingSource && typeof existingSource === "object") {
    return existingSource;
  }

  const itemCode = resolveQcInspectionSizeItemCode(qcDoc);
  if (!itemCode) return null;

  return Item.findOne(
    applyDataAccessMatch(
      {
        code: {
          $regex: `^${escapeRegex(itemCode)}$`,
          $options: "i",
        },
      },
      user,
      {
        brandFields: ["brand", "brand_name", "brands"],
        vendorFields: ["vendors"],
      },
    ),
  )
    .select(INSPECTION_SIZE_SOURCE_SELECT)
    .lean();
};

const toDateInputValue = (value = new Date()) => toISODateString(value) || null;

const resolveReportDate = (value) => {
  const asString = String(value || "").trim();
  if (!asString) return toDateInputValue(new Date());
  return toISODateString(asString) || null;
};

const toSortableTimestamp = (value) => {
  const asString = String(value || "").trim();
  if (!asString) return 0;

  if (/^\d{4}-\d{2}-\d{2}$/.test(asString)) {
    const parsed = new Date(`${asString}T00:00:00Z`);
    return Number.isNaN(parsed.getTime()) ? 0 : parsed.getTime();
  }

  if (/^\d{2}[/-]\d{2}[/-]\d{4}$/.test(asString)) {
    const parts = asString.split(/[/-]/);
    const parsed = new Date(
      Date.UTC(Number(parts[2]), Number(parts[1]) - 1, Number(parts[0])),
    );
    return Number.isNaN(parsed.getTime()) ? 0 : parsed.getTime();
  }

  const parsed = new Date(asString);
  return Number.isNaN(parsed.getTime()) ? 0 : parsed.getTime();
};

const MS_PER_DAY = 24 * 60 * 60 * 1000;
const REPORT_TIMELINE_DAYS = Object.freeze({
  "1m": 30,
  "3m": 90,
  "6m": 180,
});

const toUtcDayStart = (value = new Date()) => parseDateOnly(value);

const addUtcDays = (date, days = 0) => {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return null;
  const cloned = new Date(date);
  cloned.setUTCDate(cloned.getUTCDate() + Number(days || 0));
  return cloned;
};

const parseCustomDaysInput = (value, fallback = 30) => {
  const parsed = Number.parseInt(String(value ?? "").trim(), 10);
  if (!Number.isFinite(parsed) || parsed < 1) return fallback;
  return Math.min(parsed, 3650);
};

const resolveTimelineRange = ({ timeline = "1m", customDays = "" } = {}) => {
  const normalizedTimelineInput = String(timeline || "")
    .trim()
    .toLowerCase();
  const timelineKey = Object.prototype.hasOwnProperty.call(
    REPORT_TIMELINE_DAYS,
    normalizedTimelineInput,
  )
    ? normalizedTimelineInput
    : normalizedTimelineInput === "custom"
      ? "custom"
      : "1m";

  const days =
    timelineKey === "custom"
      ? parseCustomDaysInput(customDays, 30)
      : REPORT_TIMELINE_DAYS[timelineKey];

  const todayStart = toUtcDayStart(new Date());
  if (!todayStart) return null;

  const fromDateUtc = addUtcDays(todayStart, -(Math.max(1, days) - 1));
  const toDateExclusiveUtc = addUtcDays(todayStart, 1);
  if (!fromDateUtc || !toDateExclusiveUtc) return null;

  const toDateInclusiveUtc = addUtcDays(toDateExclusiveUtc, -1);
  if (!toDateInclusiveUtc) return null;

  return {
    timeline: timelineKey,
    days,
    from_date_iso: toISODateString(fromDateUtc),
    to_date_iso: toISODateString(toDateInclusiveUtc),
    from_date_utc: fromDateUtc,
    to_date_exclusive_utc: toDateExclusiveUtc,
  };
};

const resolveExplicitDateRange = ({ fromDate = "", toDate = "" } = {}) => {
  const normalizedFrom = toISODateString(fromDate);
  const normalizedTo = toISODateString(toDate);

  if (!normalizedFrom && !normalizedTo) {
    return null;
  }

  const fromDateIso = normalizedFrom || normalizedTo;
  const toDateIso = normalizedTo || normalizedFrom;
  const fromDateUtc = parseIsoDateToUtcDate(fromDateIso);
  const toDateInclusiveUtc = parseIsoDateToUtcDate(toDateIso);
  if (!fromDateUtc || !toDateInclusiveUtc) return null;
  if (fromDateUtc.getTime() > toDateInclusiveUtc.getTime()) return null;

  const toDateExclusiveUtc = addUtcDays(toDateInclusiveUtc, 1);
  if (!toDateExclusiveUtc) return null;

  return {
    timeline: null,
    days: null,
    from_date_iso: fromDateIso,
    to_date_iso: toDateIso,
    from_date_utc: fromDateUtc,
    to_date_exclusive_utc: toDateExclusiveUtc,
  };
};

const resolveInspectorReportRange = ({
  fromDate = "",
  toDate = "",
  timeline = "1m",
  customDays = "",
} = {}) => {
  const explicitRange = resolveExplicitDateRange({ fromDate, toDate });
  if (explicitRange) return explicitRange;
  return resolveTimelineRange({ timeline, customDays });
};

const toUtcDateOnly = (value) => {
  if (!value) return null;
  const asIso = toISODateString(value);
  if (asIso) {
    return parseIsoDateToUtcDate(asIso);
  }

  const parsed = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(parsed.getTime())) return null;
  return toUtcDayStart(parsed);
};

const getWeekStartIsoDate = (value) => {
  const dayStart = toUtcDateOnly(value);
  if (!dayStart) return "";

  const dayOfWeek = dayStart.getUTCDay();
  const diffToMonday = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
  const monday = addUtcDays(dayStart, diffToMonday);
  return monday ? toISODateString(monday) : "";
};

const getWeekEndIsoDate = (weekStartValue) => {
  const weekStart = toUtcDateOnly(weekStartValue);
  if (!weekStart) return "";

  const sunday = addUtcDays(weekStart, 6);
  return sunday ? toISODateString(sunday) : "";
};

const resolveInspectionReportDateIso = (inspection = {}) =>
  toISODateString(inspection?.inspection_date) ||
  toISODateString(inspection?.createdAt) ||
  "";

exports.__test__ = {
  applyInspectionQuantityTransfer,
  buildFirstInspectionAlignmentPolicy,
  buildInspectorUsedLabelState,
  buildApprovedGoodsQuantityByInspectionId,
  calculateQcAggregateMetrics,
  recalculateQcAggregateQuantities,
  getFirstInspectionAssignmentError,
  getRejectionEvidenceError,
  getInspectionQuantityError,
  buildShiftedRequestDeadline,
  getQcUserLatestRequestAvailability,
  hasInspectionRecordActivity,
  resolveInspectionRecordStatus,
  resolveBarcodeWithPisDefault,
  selectPreviousPoImageHistory,
  syncQcCurrentRequestFieldsFromHistory,
  syncQcRequestHistoryStatuses,
  syncRequestHistoryInspectorsFromInspections,
  getQcBarcodeValidationRequirements,
  requiresPisBarcodeValidation,
  requiresLogisticsEanScanValidation,
  recalculateInspectorUsedLabels,
  buildInspectionCbmSnapshot,
  hasInspectionLabelProjectionChange,
};

const isIsoDateWithinInclusiveRange = (
  isoDate = "",
  fromDateIso = "",
  toDateIso = "",
) => {
  const normalizedIso = toISODateString(isoDate);
  if (!normalizedIso || !fromDateIso || !toDateIso) return false;
  return normalizedIso >= fromDateIso && normalizedIso <= toDateIso;
};

const getPreviousUtcWeekRange = (referenceDate = new Date()) => {
  const todayStart = toUtcDayStart(referenceDate);
  if (!todayStart) return null;

  const yesterdayUtc = addUtcDays(todayStart, -1);
  const startUtc = addUtcDays(yesterdayUtc, -6);
  const toDateExclusiveUtc = addUtcDays(yesterdayUtc, 1);

  if (!yesterdayUtc || !startUtc || !toDateExclusiveUtc) {
    return null;
  }

  return {
    label: "Yesterday - 6 days to Yesterday",
    from_date_utc: startUtc,
    to_date_exclusive_utc: toDateExclusiveUtc,
    from_date_iso: toISODateString(startUtc),
    to_date_iso: toISODateString(yesterdayUtc),
  };
};

const toRoundedNumber = (value, decimals = 2) => {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return 0;
  const precision = 10 ** Math.max(0, Number(decimals) || 0);
  return Math.round(numeric * precision) / precision;
};

const resolveOrderStatusFromSet = (statuses = []) => {
  return deriveGroupedOrderStatus(statuses);
};

const normalizeOptionalReportFilter = (value) => {
  const normalized = normalizeText(value);
  if (!normalized) return "";
  const lowered = normalized.toLowerCase();
  if (lowered === "all" || lowered === "undefined" || lowered === "null") {
    return "";
  }
  return normalized;
};

const resolveWeeklySummaryRange = ({ fromDate = "", toDate = "" } = {}) => {
  const explicitRange = resolveExplicitDateRange({ fromDate, toDate });
  if (explicitRange) return explicitRange;
  return getPreviousUtcWeekRange(new Date());
};

const buildWeeklySummaryPoKey = ({
  orderId = "",
  vendor = "",
  brand = "",
} = {}) =>
  [
    normalizeText(orderId).toLowerCase(),
    normalizeText(vendor).toLowerCase(),
    normalizeText(brand).toLowerCase(),
  ].join("__");

const resolveWeeklySummaryPoMeta = (qcDoc = {}) => ({
  order_id: normalizeText(qcDoc?.order_meta?.order_id || qcDoc?.order?.order_id || ""),
  vendor: normalizeText(qcDoc?.order_meta?.vendor || qcDoc?.order?.vendor || ""),
  brand: normalizeText(qcDoc?.order_meta?.brand || qcDoc?.order?.brand || ""),
});

const buildStringDateToDateExpression = (fieldPath) => ({
  $let: {
    vars: {
      rawDate: {
        $trim: {
          input: { $toString: { $ifNull: [fieldPath, ""] } },
        },
      },
    },
    in: {
      $switch: {
        branches: [
          {
            case: {
              $regexMatch: {
                input: "$$rawDate",
                regex: /^\d{4}-\d{2}-\d{2}$/,
              },
            },
            then: {
              $dateFromString: {
                dateString: "$$rawDate",
                format: "%Y-%m-%d",
                onError: null,
                onNull: null,
              },
            },
          },
          {
            case: {
              $regexMatch: {
                input: "$$rawDate",
                regex: /^\d{2}\/\d{2}\/\d{4}$/,
              },
            },
            then: {
              $dateFromString: {
                dateString: "$$rawDate",
                format: "%d/%m/%Y",
                onError: null,
                onNull: null,
              },
            },
          },
          {
            case: {
              $regexMatch: {
                input: "$$rawDate",
                regex: /^\d{2}-\d{2}-\d{4}$/,
              },
            },
            then: {
              $dateFromString: {
                dateString: "$$rawDate",
                format: "%d-%m-%Y",
                onError: null,
                onNull: null,
              },
            },
          },
        ],
        default: {
          $convert: {
            input: "$$rawDate",
            to: "date",
            onError: null,
            onNull: null,
          },
        },
      },
    },
  },
});

const requestDateToDateExpression =
  buildStringDateToDateExpression("$request_date");
const inspectionDateToDateExpression =
  buildStringDateToDateExpression("$inspection_date");
const lastInspectedDateToDateExpression = buildStringDateToDateExpression(
  "$last_inspected_date",
);

const normalizeDistinctValues = (values = []) =>
  [
    ...new Set(
      (Array.isArray(values) ? values : [values])
        .flatMap((value) => (Array.isArray(value) ? value : [value]))
        .map((value) => normalizeText(value))
        .filter(Boolean),
    ),
  ].sort((a, b) => a.localeCompare(b));

const buildQcListMatch = ({
  inspector = "",
  vendor = "",
  brand = "",
  order = "",
  search = "",
  from = "",
  to = "",
  checkedStatus = "",
  includeVendor = true,
  includeOrder = true,
  includeSearch = true,
} = {}) => {
  const match = {};

  const inspectorId = String(inspector || "").trim();
  const vendorValue = normalizeText(vendor);
  const brandValue = String(brand || "").trim();
  const orderValue = String(order || "").trim();
  const searchValue = String(search || "").trim();
  const checkedStatusValue = String(checkedStatus || "").trim().toLowerCase();
  const fromDate = toISODateString(from);
  const toDate = toISODateString(to);

  if (inspectorId) {
    match.inspector = new mongoose.Types.ObjectId(inspectorId);
  }

  if (includeVendor && vendorValue) {
    Object.assign(match, buildVendorFilter({
      field: "order_meta.vendor",
      vendorId: vendorValue,
      vendorName: vendorValue,
    }));
  }

  if (brandValue) {
    match["order_meta.brand"] = brandValue;
  }

  if (includeOrder && orderValue) {
    const q = escapeRegex(orderValue);
    match["order_meta.order_id"] = { $regex: `^${q}`, $options: "i" };
  }

  if (includeSearch && searchValue) {
    const q = escapeRegex(searchValue);
    match["item.item_code"] = { $regex: q, $options: "i" };
  }

  if (fromDate || toDate) {
    match.request_date = {};
    if (fromDate) match.request_date.$gte = fromDate;
    if (toDate) match.request_date.$lte = toDate;
  }

  if (checkedStatusValue === "checked" || checkedStatusValue === "true") {
    match["checked.checked_status"] = true;
  } else if (
    checkedStatusValue === "unchecked"
    || checkedStatusValue === "false"
  ) {
    match["checked.checked_status"] = { $ne: true };
  }

  return match;
};

const buildQcItemLookupStage = () => ({
  $lookup: {
    from: Item.collection.name,
    localField: "item.item_code",
    foreignField: "code",
    pipeline: [{ $project: { country_of_origin: 1, shipping_mark_updated: 1 } }],
    as: "qc_item_master",
  },
});

const buildQcReportFilterStages = ({ country = "", workloadTask = "", workloadStatus = "all" } = {}) => {
  const normalizedCountry = normalizeText(country);
  const normalizedTask = normalizeText(workloadTask).toLowerCase();
  const normalizedStatus = normalizeText(workloadStatus).toLowerCase() || "all";
  if (!["", "inspection_approval"].includes(normalizedTask)
    || !["all", "pending", "completed"].includes(normalizedStatus)) {
    return null;
  }

  const stages = [];

  if (normalizedCountry && normalizedCountry.toLowerCase() !== "all") {
    stages.push(buildQcItemLookupStage(), {
      $match: normalizedCountry.toLowerCase() === "unspecified"
        ? {
            $or: [
              { "qc_item_master.country_of_origin": { $in: [null, ""] } },
              { "qc_item_master.country_of_origin": { $regex: "^\\s*$" } },
            ],
          }
        : {
            "qc_item_master.country_of_origin": {
              $regex: `^${escapeRegex(normalizedCountry)}$`,
              $options: "i",
            },
          },
    });
  }

  if (normalizedTask === "inspection_approval") {
    stages.push({
      $lookup: {
        from: Inspection.collection.name,
        let: { qcId: "$_id" },
        pipeline: [{
          $match: {
            $expr: {
              $and: [
                { $eq: ["$qc", "$$qcId"] },
                { $eq: ["$status", "Inspection Done"] },
              ],
            },
          },
        }],
        as: "inspection_approval_rows",
      },
    });
    if (normalizedStatus === "all") {
      stages.push({ $match: { "inspection_approval_rows.0": { $exists: true } } });
    } else {
      stages.push({
        $match: {
          inspection_approval_rows: {
            $elemMatch: normalizedStatus === "pending"
              ? { is_approved: { $ne: true } }
              : { is_approved: true },
          },
        },
      });
    }
  }

  return stages;
};

const resolveQcListSortConfig = ({
  sortToken = "",
  sortByInput = "",
  sortOrderInput = "",
} = {}) => {
  const normalizedSortToken = String(sortToken || "").trim();
  const rawSortBy = String(sortByInput || "").trim();
  const sortTokenDirection = normalizedSortToken.startsWith("-")
    ? "desc"
    : normalizedSortToken.startsWith("+")
      ? "asc"
      : null;
  const normalizedSortKey = String(
    rawSortBy || normalizedSortToken.replace(/^[+-]/, "") || "request_date",
  )
    .trim()
    .replace(/[^a-zA-Z0-9_]/g, "")
    .toLowerCase();
  const sortAliases = {
    po: "order_id",
    order: "order_id",
    orderid: "order_id",
    order_id: "order_id",
    date: "request_date",
    requestdate: "request_date",
    request_date: "request_date",
    createdat: "createdAt",
    created_at: "createdAt",
  };
  const sortBy = sortAliases[normalizedSortKey] || "request_date";
  const explicitSortOrder = String(sortOrderInput || "")
    .trim()
    .toLowerCase();
  let sortOrder = sortBy === "order_id" ? "asc" : "desc";
  if (sortTokenDirection) {
    sortOrder = sortTokenDirection;
  }
  if (explicitSortOrder === "asc" || explicitSortOrder === "desc") {
    sortOrder = explicitSortOrder;
  }

  const sortDirection = sortOrder === "asc" ? 1 : -1;
  let sortStage = {
    request_date_sort_key: -1,
    "order_meta.order_id": 1,
    createdAt: -1,
  };
  if (sortBy === "request_date") {
    sortStage = {
      request_date_sort_key: sortDirection,
      "order_meta.order_id": 1,
      createdAt: -1,
    };
  } else if (sortBy === "order_id") {
    sortStage = {
      "order_meta.order_id": sortDirection,
      request_date_sort_key: -1,
      createdAt: -1,
    };
  } else if (sortBy === "createdAt") {
    sortStage = {
      createdAt: sortDirection,
      "order_meta.order_id": 1,
    };
  }

  return {
    sortBy,
    sortOrder,
    sortStage,
  };
};

const normalizeQcInspectionStatusFilter = (value = "") => {
  const normalized = normalizeInspectionStatus(value);
  if (!normalized || normalized === "all") return "";
  if (normalized === "pending") return QC_INSPECTION_STATUS_LABEL.PENDING;
  if (normalized === "inspection done") return QC_INSPECTION_STATUS_LABEL.DONE;
  if (normalized === "goods not ready") {
    return QC_INSPECTION_STATUS_LABEL.GOODS_NOT_READY;
  }
  if (normalized === "shifted for later") {
    return QC_INSPECTION_STATUS_LABEL.SHIFTED_FOR_LATER;
  }
  if (normalized === "rejected") return QC_INSPECTION_STATUS_LABEL.REJECTED;
  if (normalized === "transfered" || normalized === "transferred") {
    return QC_INSPECTION_STATUS_LABEL.TRANSFERRED;
  }
  return "";
};

const buildLatestInspectionLookupStages = () => [
  {
    $lookup: {
      from: "inspections",
      let: { qcId: "$_id" },
      pipeline: [
        {
          $match: {
            $expr: { $eq: ["$qc", "$$qcId"] },
          },
        },
        {
          $addFields: {
            inspection_date_sort_key: {
              $ifNull: [inspectionDateToDateExpression, "$createdAt"],
            },
          },
        },
        { $sort: { inspection_date_sort_key: -1, createdAt: -1 } },
        { $limit: 1 },
        {
          $project: {
            inspection_date_sort_key: 0,
            __v: 0,
          },
        },
      ],
      as: "last_inspection",
    },
  },
  {
    $addFields: {
      last_inspection: { $arrayElemAt: ["$last_inspection", 0] },
    },
  },
];

const buildQcInspectionStatusExpression = () => {
  const truthyStrings = ["true", "1", "yes", "y"];
  const goodsNotReadyFlagExpression = {
    $let: {
      vars: {
        goodsNotReady: "$last_inspection.goods_not_ready",
        goodsNotReadyType: { $type: "$last_inspection.goods_not_ready" },
      },
      in: {
        $or: [
          { $eq: ["$$goodsNotReady", true] },
          {
            $and: [
              { $eq: ["$$goodsNotReadyType", "string"] },
              {
                $in: [
                  {
                    $toLower: {
                      $trim: {
                        input: {
                          $cond: [
                            { $eq: ["$$goodsNotReadyType", "string"] },
                            "$$goodsNotReady",
                            "",
                          ],
                        },
                      },
                    },
                  },
                  truthyStrings,
                ],
              },
            ],
          },
          {
            $and: [
              { $eq: ["$$goodsNotReadyType", "object"] },
              {
                $or: [
                  {
                    $in: [
                      {
                        $toLower: {
                          $trim: {
                            input: {
                              $toString: {
                                $ifNull: ["$$goodsNotReady.ready", ""],
                              },
                            },
                          },
                        },
                      },
                      truthyStrings,
                    ],
                  },
                  {
                    $gt: [
                      {
                        $strLenCP: {
                          $trim: {
                            input: {
                              $toString: {
                                $ifNull: ["$$goodsNotReady.reason", ""],
                              },
                            },
                          },
                        },
                      },
                      0,
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
    },
  };

  return {
    $let: {
      vars: {
        explicitStatus: {
          $toLower: {
            $trim: {
              input: {
                $toString: { $ifNull: ["$last_inspection.status", ""] },
              },
            },
          },
        },
        checkedQuantity: {
          $convert: {
            input: "$last_inspection.checked",
            to: "double",
            onError: 0,
            onNull: 0,
          },
        },
      },
      in: {
        $switch: {
          branches: [
            {
              case: {
                $eq: [
                  "$$explicitStatus",
                  normalizeInspectionStatus(INSPECTION_RECORD_STATUS.REJECTED),
                ],
              },
              then: QC_INSPECTION_STATUS_LABEL.REJECTED,
            },
            {
              case: {
                $in: [
                  "$$explicitStatus",
                  [
                    normalizeInspectionStatus(INSPECTION_RECORD_STATUS.TRANSFERRED),
                    "transferred",
                  ],
                ],
              },
              then: QC_INSPECTION_STATUS_LABEL.TRANSFERRED,
            },
            {
              case: {
                $or: [
                  {
                    $eq: [
                      "$$explicitStatus",
                      normalizeInspectionStatus(
                        INSPECTION_RECORD_STATUS.GOODS_NOT_READY,
                      ),
                    ],
                  },
                  goodsNotReadyFlagExpression,
                ],
              },
              then: QC_INSPECTION_STATUS_LABEL.GOODS_NOT_READY,
            },
            {
              case: {
                $eq: [
                  "$$explicitStatus",
                  normalizeInspectionStatus(
                    INSPECTION_RECORD_STATUS.SHIFTED_FOR_LATER,
                  ),
                ],
              },
              then: QC_INSPECTION_STATUS_LABEL.SHIFTED_FOR_LATER,
            },
            {
              case: {
                $or: [
                  { $gt: ["$$checkedQuantity", 0] },
                  {
                    $eq: [
                      "$$explicitStatus",
                      normalizeInspectionStatus(INSPECTION_RECORD_STATUS.DONE),
                    ],
                  },
                ],
              },
              then: QC_INSPECTION_STATUS_LABEL.DONE,
            },
          ],
          default: QC_INSPECTION_STATUS_LABEL.PENDING,
        },
      },
    },
  };
};

const buildQcInspectionStatusStages = (selectedStatus = "") => [
  ...buildLatestInspectionLookupStages(),
  {
    $addFields: {
      inspection_status: buildQcInspectionStatusExpression(),
    },
  },
  ...(selectedStatus ? [{ $match: { inspection_status: selectedStatus } }] : []),
];

const qcListSummaryFields = {
  request_date: 1,
  last_inspected_date: 1,
  request_type: 1,
  latest_request_history_id: 1,
  request_history: 1,
  quantities: 1,
  checked: 1,
  item: 1,
  order_meta: 1,
  inspector: 1,
  "order._id": 1,
  "order.order_id": 1,
  "order.vendor": 1,
  "order.quantity": 1,
  "order.item": 1,
};

exports.getQcAlignmentOptions = async (req, res) => {
  try {
    const itemCode = normalizeText(req.query?.item_code || req.query?.itemCode);
    if (!itemCode) {
      return res.status(400).json({ message: "item code is required" });
    }

    return res.status(200).json(
      await getFirstInspectionAlignmentPolicy(itemCode),
    );
  } catch (err) {
    console.error("QC Alignment Options Error:", err);
    return res.status(500).json({
      message: err?.message || "Failed to load QC alignment options",
    });
  }
};

const ALIGNMENT_LIMIT_OPTIONS = new Set([10, 20, 50, 100]);
const ALIGNMENT_REQUEST_STATUSES = new Set(["all", "unaligned", "open_request"]);

const buildAlignmentOrderRow = ({
  row,
  progress,
  latestRequest,
  inspectorNameById,
  passedItemKeys,
}) => {
  const qc = row.qc || null;
  const itemCode = normalizeText(row.item?.item_code);
  const latestInspectorId = latestRequest?.inspector?._id || latestRequest?.inspector || qc?.inspector || null;
  const latestInspectorKey = latestInspectorId ? String(latestInspectorId) : "";
  const latestRequestDate = toISODateString(latestRequest?.request_date || qc?.request_date) || null;
  const latestRequestStatus = normalizeText(latestRequest?.status);
  const latestRequestQty = latestRequest?.quantity_requested ?? qc?.quantities?.quantity_requested ?? null;
  const hasLatestRequest = Boolean(qc?._id && (latestRequest || latestRequestDate || latestInspectorKey));
  const daysSinceEtd = row.days_since_etd;

  return {
    _id: row._id,
    order_id: row.order_id,
    order_date: toISODateString(row.order_date) || null,
    item: row.item,
    vendor: getVendorName(row.vendor),
    vendor_country: getVendorCountry(row.vendor),
    brand: normalizeText(row.brand),
    quantity: Number(row.quantity || 0),
    passed_quantity: progress.passed_quantity,
    open_quantity: progress.pending_inspection_quantity,
    status: progress.status,
    ETD: toISODateString(row.ETD) || null,
    revised_ETD: toISODateString(row.revised_ETD) || null,
    days_until_etd: Number.isInteger(daysSinceEtd) ? Math.max(0, -daysSinceEtd) : null,
    delay_days: Number.isInteger(daysSinceEtd) ? Math.max(0, daysSinceEtd) : null,
    qc_id: qc?._id ? String(qc._id) : null,
    has_open_request: progress.has_open_request,
    request_type: normalizeQcRequestType(latestRequest?.request_type || qc?.request_type),
    latest_request: hasLatestRequest
      ? {
          request_date: latestRequestDate,
          request_type: normalizeQcRequestType(latestRequest?.request_type || qc?.request_type),
          quantity_requested: Number.isFinite(Number(latestRequestQty)) ? Number(latestRequestQty) : 0,
          status: latestRequestStatus || (progress.has_open_request ? "open" : ""),
          inspector_id: latestInspectorKey || null,
          inspector_name: inspectorNameById.get(latestInspectorKey) || "",
        }
      : null,
    first_inspection: !passedItemKeys.has(itemCode.toLowerCase()),
  };
};

exports.getQcAlignmentOrders = async (req, res) => {
  try {
    const pageInput = Number(req.query.page);
    const page = Number.isSafeInteger(pageInput) && pageInput > 0 ? pageInput : 1;
    const limitInput = Number(req.query.limit);
    const limit = Number.isSafeInteger(limitInput) && ALIGNMENT_LIMIT_OPTIONS.has(limitInput)
      ? limitInput
      : 20;
    const vendor = normalizeText(req.query.vendor);
    const brand = normalizeText(req.query.brand);
    const po = normalizeText(req.query.order);
    const item = normalizeText(req.query.item);
    const requestStatusInput = normalizeText(req.query.request_status).toLowerCase();
    const requestStatus = ALIGNMENT_REQUEST_STATUSES.has(requestStatusInput)
      ? requestStatusInput
      : "all";
    const itemPattern = item ? new RegExp(escapeRegex(item), "i") : null;
    const countryMatch = await buildVendorCountryMatch(req.query.country);
    const baseMatch = applyDataAccessMatch(combineMongoMatches(countryMatch, {
      archived: { $ne: true },
      status: { $nin: CLOSED_ORDER_STATUSES },
      quantity: { $gt: 0 },
      "item.item_code": /\S/,
      $expr: { $lt: [{ $sum: "$shipment.quantity" }, "$quantity"] },
    }), req.user);
    const lineMatch = combineMongoMatches(
      baseMatch,
      buildVendorFilter({ vendorName: vendor }),
      brand ? { brand: new RegExp(`^\\s*${escapeRegex(brand)}\\s*$`, "i") } : {},
      po ? { order_id: new RegExp(escapeRegex(po), "i") } : {},
      itemPattern ? { $or: [{ "item.item_code": itemPattern }, { "item.description": itemPattern }] } : {},
    );
    const qcLookupStages = (qcProject) => ([
      { $lookup: {
        from: QC.collection.name,
        localField: "qc_record",
        foreignField: "_id",
        pipeline: [{ $project: qcProject }],
        as: "linked_qc",
      } },
      { $lookup: {
        from: QC.collection.name,
        localField: "_id",
        foreignField: "order",
        let: { needsFallback: { $eq: [{ $size: "$linked_qc" }, 0] } },
        pipeline: [
          { $match: { $expr: "$$needsFallback" } },
          { $sort: { updatedAt: -1, _id: -1 } },
          { $limit: 1 },
          { $project: qcProject },
        ],
        as: "fallback_qc",
      } },
      { $set: { qc: { $first: { $concatArrays: ["$linked_qc", "$fallback_qc"] } } } },
      { $set: { open_quantity: {
        $subtract: ["$quantity", { $max: [0, { $ifNull: ["$qc.quantities.qc_passed", 0] }] }],
      } } },
      { $match: { open_quantity: { $gt: 0 } } },
    ]);
    const qcFields = {
      _id: 1,
      "quantities.qc_passed": 1,
      "quantities.quantity_requested": 1,
      request_type: 1,
      request_date: 1,
      inspector: 1,
      test_requirement_pending: 1,
      request_history: 1,
      inspection_record: 1,
    };
    const rowProject = { linked_qc: 0, fallback_qc: 0, qc_record: 0 };
    const toEtdDate = (input) => ({ $convert: { input, to: "date", onError: null, onNull: null } });
    const sortByEtd = { $sort: { days_since_etd: -1, order_date: -1, order_id: 1, _id: 1 } };

    const [optionsResult, dataResult] = await Promise.all([
      Order.aggregate([
        { $match: baseMatch },
        { $project: { vendor: 1, brand: 1, quantity: 1, qc_record: 1 } },
        ...qcLookupStages({ "quantities.qc_passed": 1 }),
        { $facet: {
          vendors: [{ $group: { _id: "$vendor" } }],
          brands: [{ $group: { _id: "$brand" } }],
        } },
      ]),
      Order.aggregate([
        { $match: lineMatch },
        { $project: {
          order_id: 1,
          item: 1,
          vendor: 1,
          brand: 1,
          quantity: 1,
          ETD: 1,
          revised_ETD: 1,
          status: 1,
          shipment: 1,
          order_date: 1,
          qc_record: 1,
        } },
        ...qcLookupStages(qcFields),
        { $set: { days_since_etd: { $dateDiff: {
          startDate: { $ifNull: [toEtdDate("$revised_ETD"), toEtdDate("$ETD")] },
          endDate: "$$NOW",
          unit: "day",
          timezone: APP_DATE_TIMEZONE,
        } } } },
        ...(requestStatus === "all"
          ? [{ $facet: {
              rows: [
                sortByEtd,
                { $skip: (page - 1) * limit },
                { $limit: limit },
                { $project: rowProject },
              ],
              total: [{ $count: "count" }],
            } }]
          : [
              sortByEtd,
              { $project: rowProject },
            ]),
      ]),
    ]);

    const optionsFacet = optionsResult?.[0] || {};
    let rows = [];
    let totalRecords = 0;

    if (requestStatus === "all") {
      const facet = dataResult?.[0] || {};
      rows = (facet.rows || []).map((row) => ({
        row,
        progress: deriveOrderProgress({ orderEntry: row, qcRecord: row.qc || null }),
        latestRequest: resolveLatestRequestEntry(row.qc?.request_history),
      }));
      totalRecords = facet.total?.[0]?.count || 0;
    } else {
      const enrichedAll = (dataResult || []).map((row) => ({
        row,
        progress: deriveOrderProgress({ orderEntry: row, qcRecord: row.qc || null }),
        latestRequest: resolveLatestRequestEntry(row.qc?.request_history),
      }));
      const filtered = enrichedAll.filter(({ progress }) => (
        requestStatus === "open_request" ? progress.has_open_request : !progress.has_open_request
      ));
      totalRecords = filtered.length;
      const start = (page - 1) * limit;
      rows = filtered.slice(start, start + limit);
    }

    const itemKeys = [...new Set(rows.map(({ row }) => normalizeText(row.item?.item_code).toLowerCase()).filter(Boolean))];
    const [passedCodes, qcUsers] = itemKeys.length ? await Promise.all([
      QC.distinct("item.item_code", {
        "item.item_code": { $in: itemKeys.map(buildAlignmentItemPattern) },
        "quantities.qc_passed": { $gt: 0 },
      }),
      findAlignmentInspectors(),
    ]) : [[], []];
    const inspectorNameById = new Map(
      qcUsers.map((user) => [String(user._id), normalizeText(user.name)]),
    );
    const missingInspectorIds = [...new Set(
      rows
        .map(({ row, latestRequest }) => latestRequest?.inspector?._id || latestRequest?.inspector || row.qc?.inspector)
        .filter((id) => id && mongoose.Types.ObjectId.isValid(String(id)) && !inspectorNameById.has(String(id)))
        .map((id) => String(id)),
    )];
    if (missingInspectorIds.length > 0) {
      const historicalUsers = await User.find({ _id: { $in: missingInspectorIds } })
        .select("_id name")
        .lean();
      historicalUsers.forEach((user) => {
        inspectorNameById.set(String(user._id), normalizeText(user.name));
      });
    }

    const passedItemKeys = new Set(passedCodes.map((code) => normalizeText(code).toLowerCase()));
    const firstInspectionPolicy = buildFirstInspectionAlignmentPolicy({
      qcUsers,
      allowedUserIds: process.env.first_inspection_allowed_users,
    });
    const brands = [...new Set(
      (optionsFacet.brands || []).map((group) => normalizeText(group?._id)).filter(Boolean),
    )].sort((a, b) => a.localeCompare(b));

    res.set("Cache-Control", "private, no-store");
    return res.json({
      data: rows.map((entry) => buildAlignmentOrderRow({
        ...entry,
        inspectorNameById,
        passedItemKeys,
      })),
      vendors: normalizeVendorDisplayList((optionsFacet.vendors || []).map((group) => group._id)),
      brands,
      inspectors: qcUsers.map(({ _id, name }) => ({ _id: String(_id), name })),
      first_inspection_inspectors: firstInspectionPolicy.inspectors.map(({ _id }) => String(_id)),
      first_inspection_message: firstInspectionPolicy.message,
      pagination: { page, limit, totalRecords, totalPages: Math.max(1, Math.ceil(totalRecords / limit)) },
    });
  } catch (error) {
    console.error("QC Alignment Orders Error:", error);
    return res.status(500).json({ message: "Could not load PO lines for inspector alignment." });
  }
};

exports.getQCList = async (req, res) => {
  try {
    const {
      page = 1,
      limit = 20,
      search = "",
      inspector = "",
      vendor = "",
      brand = "",
      order = "",
      from = "",
      to = "",
      checked_status = "",
      sort = "-request_date",
    } = req.query;
    const country = normalizeText(req.query.country);
    const hasCountryFilter = Boolean(country && country.toLowerCase() !== "all");
    const summary = req.query.view === "summary";
    const workloadTask = req.query.workload_task ?? req.query.workloadTask ?? "";
    const workloadStatus = req.query.workload_status ?? req.query.workloadStatus ?? "all";
    const selectedInspectionStatus = normalizeQcInspectionStatusFilter(
      req.query.inspection_status ?? req.query.inspectionStatus,
    );
    const requestedInspectorId = String(inspector || "").trim();
    const normalizedRole = String(req.user?.role || "")
      .trim()
      .toLowerCase();
    const isQcUser = normalizedRole === "qc";
    const currentUserId = String(req.user?._id || req.user?.id || "").trim();
    const inspectorId = isQcUser ? currentUserId : requestedInspectorId;

    if (inspectorId && !mongoose.Types.ObjectId.isValid(inspectorId)) {
      return res.status(400).json({ message: "Invalid inspector id" });
    }

    if (isQcUser && !inspectorId) {
      return res.status(401).json({ message: "Unauthorized" });
    }

    const pageNum = Math.max(1, Number(page));
    const limitNum = Math.min(100, Math.max(1, Number(limit)));
    const skip = (pageNum - 1) * limitNum;
    const { sortBy, sortOrder, sortStage } = resolveQcListSortConfig({
      sortToken: sort,
      sortByInput: req.query.sort_by ?? req.query.sortBy ?? "",
      sortOrderInput: req.query.sort_order ?? req.query.sortOrder ?? "",
    });
    const filterInput = {
      inspector: inspectorId,
      vendor,
      brand,
      order,
      search,
      from,
      to,
      checkedStatus: checked_status,
    };
    const match = applyDataAccessMatch(
      buildQcListMatch(filterInput),
      req.user,
      {
        brandFields: ["order_meta.brand"],
        vendorFields: ["order_meta.vendor"],
      },
    );
    const workloadFilterStages = buildQcReportFilterStages({
      country,
      workloadTask,
      workloadStatus,
    });
    if (workloadFilterStages === null) {
      return res.status(400).json({ message: "Invalid workload task or status" });
    }
    const inspectionStatusFilterStages = selectedInspectionStatus
      ? buildQcInspectionStatusStages(selectedInspectionStatus)
      : [];

    const pipeline = [
      { $match: match },
      buildActiveOrderLookupStage("order", req.user),
      { $unwind: { path: "$order", preserveNullAndEmptyArrays: false } },
      ...workloadFilterStages,
      {
        $addFields: {
          request_date_sort_key: {
            $ifNull: [requestDateToDateExpression, "$createdAt"],
          },
        },
      },
      ...inspectionStatusFilterStages,
      { $sort: sortStage },
      {
        $facet: {
          data: [
            { $skip: skip },
            { $limit: limitNum },
            ...(selectedInspectionStatus ? [] : buildQcInspectionStatusStages()),
            ...(summary ? [] : [
              ...(hasCountryFilter ? [] : [buildQcItemLookupStage()]),
              {
                $addFields: {
                  shipping_mark_updated: {
                    $eq: [{ $arrayElemAt: ["$qc_item_master.shipping_mark_updated", 0] }, true],
                  },
                },
              },
            ]),
            {
              $lookup: {
                from: "users",
                localField: "inspector",
                foreignField: "_id",
                pipeline: [{ $project: { name: 1, email: 1, role: 1 } }],
                as: "inspector",
              },
            },
            {
              $unwind: { path: "$inspector", preserveNullAndEmptyArrays: true },
            },
            {
              $project: summary ? {
                ...qcListSummaryFields,
                inspection_status: 1,
                "last_inspection.passed": 1,
              } : { request_date_sort_key: 0, qc_item_master: 0, inspection_approval_rows: 0 },
            },
          ],
          totalCount: [{ $count: "count" }],
        },
      },
    ];

    const [result, vendorsRaw, ordersRaw, itemCodesRaw] = await Promise.all([
      QC.aggregate(pipeline).allowDiskUse(true),
      QC.aggregate([
        { $match: applyDataAccessMatch(buildQcListMatch({ ...filterInput, includeVendor: false }), req.user, { brandFields: ["order_meta.brand"], vendorFields: ["order_meta.vendor"] }) },
        buildActiveOrderLookupStage("order", req.user),
        { $unwind: { path: "$order", preserveNullAndEmptyArrays: false } },
        ...workloadFilterStages,
        ...inspectionStatusFilterStages,
        { $group: { _id: "$order_meta.vendor" } },
        { $project: { _id: 0, value: "$_id" } },
      ]).allowDiskUse(true),
      QC.aggregate([
        { $match: applyDataAccessMatch(buildQcListMatch({ ...filterInput, includeOrder: false }), req.user, { brandFields: ["order_meta.brand"], vendorFields: ["order_meta.vendor"] }) },
        buildActiveOrderLookupStage("order", req.user),
        { $unwind: { path: "$order", preserveNullAndEmptyArrays: false } },
        ...workloadFilterStages,
        ...inspectionStatusFilterStages,
        { $group: { _id: "$order_meta.order_id" } },
        { $project: { _id: 0, value: "$_id" } },
      ]).allowDiskUse(true),
      QC.aggregate([
        { $match: applyDataAccessMatch(buildQcListMatch({ ...filterInput, includeSearch: false }), req.user, { brandFields: ["order_meta.brand"], vendorFields: ["order_meta.vendor"] }) },
        buildActiveOrderLookupStage("order", req.user),
        { $unwind: { path: "$order", preserveNullAndEmptyArrays: false } },
        ...workloadFilterStages,
        ...inspectionStatusFilterStages,
        { $group: { _id: "$item.item_code" } },
        { $project: { _id: 0, value: "$_id" } },
      ]).allowDiskUse(true),
    ]);

    const rawData = result?.[0]?.data || [];
    const timberCftByCode = new Map();
    if (req.query.include_timber_cft === "1") {
      const codes = [...new Set(rawData.map((entry) => String(entry?.item?.item_code || entry?.order?.item?.item_code || "").trim()).filter(Boolean))];
      const timberItems = await Item.find({ code: { $in: codes } }).select("code timber_cft timber_volume_input hs_code species_composition -_id").lean();
      timberItems.forEach(({ code, ...metadata }) => timberCftByCode.set(String(code).trim().toLowerCase(), metadata));
    }
    const data = rawData.map((entry) => ({
      ...entry,
      ...(req.query.include_timber_cft === "1" ? { item: { ...entry.item, timber_cft: null, ...timberCftByCode.get(String(entry?.item?.item_code || entry?.order?.item?.item_code || "").trim().toLowerCase()) } } : {}),
      order: !summary && entry?.order
        ? {
            ...entry.order,
            status: resolveQcOrderStatus(entry, entry.order),
          }
        : entry?.order || null,
    }));
    const totalRecords = result?.[0]?.totalCount?.[0]?.count || 0;

    res.json({
      data,
      pagination: {
        page: pageNum,
        totalPages: Math.ceil(totalRecords / limitNum) || 1,
        totalRecords,
      },
      sort: {
        sort_by: sortBy,
        sort_order: sortOrder,
      },
      filters: {
        vendors: normalizeVendorDisplayList(
          vendorsRaw.map((entry) => entry?.value),
        ),
        orders: normalizeDistinctValues(ordersRaw.map((entry) => entry?.value)),
        item_codes: normalizeDistinctValues(
          itemCodesRaw.map((entry) => entry?.value),
        ),
        inspection_status_options: Object.values(QC_INSPECTION_STATUS_LABEL),
      },
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: err.message });
  }
};

exports.exportQCList = async (req, res) => {
  await QC.createIndexes();
  try {
    const {
      search = "",
      inspector = "",
      vendor = "",
      brand = "",
      order = "",
      from = "",
      to = "",
      checked_status = "",
      sort = "-request_date",
      format = "xlsx",
    } = req.query;
    const exportFormat =
      String(format || "")
        .trim()
        .toLowerCase() === "csv"
        ? "csv"
        : "xlsx";
    const selectedInspectionStatus = normalizeQcInspectionStatusFilter(
      req.query.inspection_status ?? req.query.inspectionStatus,
    );

    const inspectorId = String(inspector || "").trim();
    if (inspectorId && !mongoose.Types.ObjectId.isValid(inspectorId)) {
      return res.status(400).json({ message: "Invalid inspector id" });
    }

    const filterInput = {
      inspector: inspectorId,
      vendor,
      brand,
      order,
      search,
      from,
      to,
      checkedStatus: checked_status,
    };
    const match = buildQcListMatch(filterInput);
    const inspectionStatusStages =
      buildQcInspectionStatusStages(selectedInspectionStatus);
    const { sortStage } = resolveQcListSortConfig({
      sortToken: sort,
      sortByInput: req.query.sort_by ?? req.query.sortBy ?? "",
      sortOrderInput: req.query.sort_order ?? req.query.sortOrder ?? "",
    });

    const pipeline = [
      { $match: match },
      {
        $addFields: {
          request_date_sort_key: {
            $ifNull: [requestDateToDateExpression, "$createdAt"],
          },
        },
      },
      ...inspectionStatusStages,
      { $sort: sortStage },
      {
        $lookup: {
          from: "users",
          localField: "inspector",
          foreignField: "_id",
          as: "inspector",
        },
      },
      { $unwind: { path: "$inspector", preserveNullAndEmptyArrays: true } },
      {
        $lookup: {
          from: "users",
          localField: "createdBy",
          foreignField: "_id",
          as: "createdByUser",
        },
      },
      { $unwind: { path: "$createdByUser", preserveNullAndEmptyArrays: true } },
      buildActiveOrderLookupStage("order", req.user),
      { $unwind: { path: "$order", preserveNullAndEmptyArrays: false } },
      {
        $project: {
          request_date_sort_key: 0,
          inspection_record: 0,
          __v: 0,
          "order.__v": 0,
          "inspector.password": 0,
          "createdByUser.password": 0,
        },
      },
    ];

    const qcRows = (await QC.aggregate(pipeline).allowDiskUse(true)).map((entry) => ({
      ...entry,
      order: entry?.order
        ? {
            ...entry.order,
            status: resolveQcOrderStatus(entry, entry.order),
          }
        : entry?.order || null,
    }));
    const itemCodeKeys = [
      ...new Set(
        qcRows
          .map((entry) =>
            normalizeItemCodeKey(
              entry?.item?.item_code || entry?.order?.item?.item_code || "",
            ),
          )
          .filter(Boolean),
      ),
    ];
    const itemMasterMap = new Map();
    if (itemCodeKeys.length > 0) {
      const matchedItems = await Item.aggregate([
        {
          $addFields: {
            __code_key: {
              $toLower: {
                $trim: {
                  input: { $toString: { $ifNull: ["$code", ""] } },
                },
              },
            },
          },
        },
        { $match: { __code_key: { $in: itemCodeKeys } } },
        {
          $project: {
            __code_key: 1,
            code: 1,
            name: 1,
            description: 1,
            brands: 1,
            vendors: 1,
            inspected_weight: 1,
            pis_weight: 1,
            weight: 1,
            cbm: 1,
            inspected_item_LBH: 1,
            inspected_item_sizes: 1,
            inspected_item_top_LBH: 1,
            inspected_item_bottom_LBH: 1,
            pis_item_LBH: 1,
            pis_item_sizes: 1,
            pis_item_top_LBH: 1,
            pis_item_bottom_LBH: 1,
            item_LBH: 1,
            inspected_box_LBH: 1,
            inspected_box_sizes: 1,
            inspected_box_top_LBH: 1,
            inspected_box_bottom_LBH: 1,
            inspected_top_LBH: 1,
            inspected_bottom_LBH: 1,
            pis_box_LBH: 1,
            pis_box_sizes: 1,
            pis_box_top_LBH: 1,
            pis_box_bottom_LBH: 1,
            box_LBH: 1,
          },
        },
      ]).allowDiskUse(true);

      for (const itemDoc of matchedItems) {
        const key = normalizeItemCodeKey(itemDoc?.__code_key);
        if (key && !itemMasterMap.has(key)) {
          itemMasterMap.set(key, itemDoc);
        }
      }
    }

    const columns = [
      { key: "po", header: "PO" },
      { key: "brand", header: "Brand" },
      { key: "vendor", header: "Vendor" },
      { key: "qc_request_type", header: "QC Request Type" },
      { key: "item_code", header: "QC Item Code" },
      { key: "description", header: "QC Item Description" },
      { key: "order_item_code", header: "Order Item Code" },
      { key: "order_item_description", header: "Order Item Description" },
      { key: "item_master_code", header: "Item Master Code" },
      { key: "item_master_name", header: "Item Master Name" },
      { key: "item_master_description", header: "Item Master Description" },
      { key: "item_master_brands", header: "Item Master Brands" },
      { key: "item_master_vendors", header: "Item Master Vendors" },
      { key: "item_master_weight_net", header: "Item Weight Net" },
      { key: "item_master_weight_gross", header: "Item Weight Gross" },
      { key: "item_master_cbm_total", header: "Item Master CBM Total" },
      { key: "item_master_item_lbh", header: "Item Master Item LBH" },
      { key: "item_master_box_lbh", header: "Item Master Box LBH" },
      { key: "request_date", header: "Request Date" },
      { key: "last_inspected_date", header: "Last Inspected Date" },
      { key: "inspection_status", header: "Inspection Status" },
      { key: "order_date", header: "Order Date" },
      { key: "etd", header: "ETD" },
      { key: "order_status", header: "Order Status" },
      { key: "order_quantity", header: "Order Quantity" },
      { key: "quantity_requested", header: "Quantity Requested" },
      { key: "vendor_provision", header: "Vendor Provision" },
      { key: "qc_checked", header: "QC Checked" },
      { key: "qc_passed", header: "QC Passed" },
      { key: "pending", header: "Pending" },
      { key: "qc_rejected", header: "QC Rejected" },
      { key: "cbm_box1", header: "CBM Box 1" },
      { key: "cbm_box2", header: "CBM Box 2" },
      { key: "cbm_box3", header: "CBM Box 3" },
      { key: "cbm_total", header: "CBM Total" },
      { key: "barcode", header: "Barcode" },
      { key: "packed_size", header: "Packed Size" },
      { key: "finishing", header: "Finishing" },
      { key: "branding", header: "Branding" },
      { key: "labels", header: "Labels" },
      { key: "inspector_name", header: "Inspector Name" },
      { key: "inspector_email", header: "Inspector Email" },
      { key: "created_by", header: "Created By" },
      { key: "created_at", header: "Created At" },
      { key: "updated_at", header: "Updated At" },
      { key: "remarks", header: "QC Remarks" },
      { key: "request_history_count", header: "Request History Count" },
      { key: "shipment_count", header: "Shipment Count" },
      { key: "shipped_quantity", header: "Shipped Quantity" },
      { key: "shipment_containers", header: "Shipment Containers" },
      { key: "shipment_dates", header: "Shipment Dates" },
      { key: "shipment_quantities", header: "Shipment Quantities" },
      { key: "shipment_pending", header: "Shipment Pending" },
      { key: "shipment_remarks", header: "Shipment Remarks" },
      {
        key: "shipment_rows",
        header: "Shipment Rows (Date/Container/Qty/Pending/Remarks)",
      },
    ];

    const exportRows = qcRows.map((entry) => {
      const qcItemCode = normalizeText(entry?.item?.item_code || "");
      const qcItemDescription = normalizeText(entry?.item?.description || "");
      const orderItemCode = normalizeText(entry?.order?.item?.item_code || "");
      const orderItemDescription = normalizeText(
        entry?.order?.item?.description || "",
      );
      const itemMaster = itemMasterMap.get(
        normalizeItemCodeKey(qcItemCode || orderItemCode),
      );
      const shipmentEntries = Array.isArray(entry?.order?.shipment)
        ? entry.order.shipment
        : [];
      const shippedQuantity = shipmentEntries.reduce(
        (sum, shipment) => sum + toNonNegativeNumber(shipment?.quantity, 0),
        0,
      );
      const shipmentContainers = shipmentEntries.map((shipment) =>
        normalizeText(shipment?.container || ""),
      );
      const shipmentDates = shipmentEntries.map((shipment) =>
        formatDateDDMMYYYY(shipment?.stuffing_date, ""),
      );
      const shipmentQuantities = shipmentEntries.map((shipment) =>
        String(toNonNegativeNumber(shipment?.quantity, 0)),
      );
      const shipmentPending = shipmentEntries.map((shipment) =>
        String(toNonNegativeNumber(shipment?.pending, 0)),
      );
      const shipmentRemarks = shipmentEntries.map((shipment) =>
        normalizeText(shipment?.remaining_remarks || ""),
      );
      const shipmentRowsText = shipmentEntries.map((shipment) =>
        [
          formatDateDDMMYYYY(shipment?.stuffing_date, ""),
          normalizeText(shipment?.container || ""),
          toNonNegativeNumber(shipment?.quantity, 0),
          toNonNegativeNumber(shipment?.pending, 0),
          normalizeText(shipment?.remaining_remarks || ""),
        ].join(" / "),
      );
      const sortedLabels = normalizeLabels(entry?.labels);
      const labelsText = sortedLabels.length > 0 ? sortedLabels.join(", ") : "";
      const inspectorName = normalizeText(entry?.inspector?.name || "");
      const inspectorEmail = normalizeText(entry?.inspector?.email || "");
      const createdByName =
        normalizeText(entry?.createdByUser?.name) ||
        normalizeText(entry?.createdByUser?.email) ||
        "";

      return {
        po: normalizeText(
          entry?.order_meta?.order_id || entry?.order?.order_id || "",
        ),
        brand: normalizeText(
          entry?.order_meta?.brand || entry?.order?.brand || "",
        ),
        vendor: normalizeText(
          entry?.order_meta?.vendor || entry?.order?.vendor || "",
        ),
        qc_request_type: normalizeQcRequestType(entry?.request_type),
        item_code: qcItemCode,
        description: qcItemDescription,
        order_item_code: orderItemCode,
        order_item_description: orderItemDescription,
        item_master_code: normalizeText(itemMaster?.code || ""),
        item_master_name: normalizeText(itemMaster?.name || ""),
        item_master_description: normalizeText(itemMaster?.description || ""),
        item_master_brands: Array.isArray(itemMaster?.brands)
          ? itemMaster.brands
              .map((brandValue) => normalizeText(brandValue))
              .filter(Boolean)
              .join(" | ")
          : "",
        item_master_vendors: Array.isArray(itemMaster?.vendors)
          ? itemMaster.vendors
              .map((vendorValue) => normalizeText(vendorValue))
              .filter(Boolean)
              .join(" | ")
          : "",
        item_master_weight_net: getItemWeightNet(itemMaster),
        item_master_weight_gross: getItemWeightGross(itemMaster),
        item_master_cbm_total: getItemInspectedCbmTotal(itemMaster),
        item_master_item_lbh: formatLbh(getItemItemLbh(itemMaster)),
        item_master_box_lbh: formatLbh(getItemBoxLbh(itemMaster)),
        request_date: formatDateDDMMYYYY(entry?.request_date, ""),
        last_inspected_date: formatDateDDMMYYYY(entry?.last_inspected_date, ""),
        inspection_status: normalizeText(entry?.inspection_status || ""),
        order_date: formatDateDDMMYYYY(entry?.order?.order_date, ""),
        etd: formatDateDDMMYYYY(entry?.order?.ETD, ""),
        order_status: resolveQcOrderStatus(entry, entry?.order),
        order_quantity: toNonNegativeNumber(entry?.order?.quantity, 0),
        quantity_requested: toNonNegativeNumber(
          entry?.quantities?.quantity_requested,
          0,
        ),
        vendor_provision: toNonNegativeNumber(
          entry?.quantities?.vendor_provision,
          0,
        ),
        qc_checked: toNonNegativeNumber(entry?.quantities?.qc_checked, 0),
        qc_passed: toNonNegativeNumber(entry?.quantities?.qc_passed, 0),
        pending: toNonNegativeNumber(entry?.quantities?.pending, 0),
        qc_rejected: toNonNegativeNumber(entry?.quantities?.qc_rejected, 0),
        cbm_box1: normalizeText(
          buildNormalizedCbmSnapshot(entry?.cbm)?.box1 || "0",
        ),
        cbm_box2: normalizeText(
          buildNormalizedCbmSnapshot(entry?.cbm)?.box2 || "0",
        ),
        cbm_box3: normalizeText(
          buildNormalizedCbmSnapshot(entry?.cbm)?.box3 || "0",
        ),
        cbm_total: normalizeText(
          buildNormalizedCbmSnapshot(entry?.cbm)?.total || "0",
        ),
        barcode: toNonNegativeNumber(entry?.barcode, 0),
        packed_size: entry?.packed_size ? "Yes" : "No",
        finishing: entry?.finishing ? "Yes" : "No",
        branding: entry?.branding ? "Yes" : "No",
        labels: labelsText,
        inspector_name: inspectorName,
        inspector_email: inspectorEmail,
        created_by: createdByName,
        created_at: formatDateDDMMYYYY(entry?.createdAt, ""),
        updated_at: formatDateDDMMYYYY(entry?.updatedAt, ""),
        remarks: normalizeText(entry?.remarks || ""),
        request_history_count: Array.isArray(entry?.request_history)
          ? entry.request_history.length
          : 0,
        shipment_count: shipmentEntries.length,
        shipped_quantity: shippedQuantity,
        shipment_containers: shipmentContainers.join(" | "),
        shipment_dates: shipmentDates.join(" | "),
        shipment_quantities: shipmentQuantities.join(" | "),
        shipment_pending: shipmentPending.join(" | "),
        shipment_remarks: shipmentRemarks.join(" | "),
        shipment_rows: shipmentRowsText.join(" | "),
      };
    });

    const headerRow = columns.map((column) => column.header);
    const dataRows = exportRows.map((row) =>
      columns.map((column) => row[column.key] ?? ""),
    );
    const fileDate = toISODateString(new Date()) || "export";
    const baseFileName = `qc-records-${fileDate}`;

    if (exportFormat === "csv") {
      const escapeCsvValue = (value) => {
        const normalized = String(value ?? "")
          .replace(/\r\n/g, "\n")
          .replace(/\r/g, "\n");
        if (/["\n,]/.test(normalized)) {
          return `"${normalized.replace(/"/g, '""')}"`;
        }
        return normalized;
      };

      const csvLines = [headerRow, ...dataRows].map((row) =>
        row.map((cell) => escapeCsvValue(cell)).join(","),
      );
      const csvContent = `\uFEFF${csvLines.join("\r\n")}`;
      const fileName = `${baseFileName}.csv`;

      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="${fileName}"`,
      );
      return res.status(200).send(csvContent);
    }

    const worksheet = XLSX.utils.aoa_to_sheet([headerRow, ...dataRows]);
    worksheet["!cols"] = columns.map((column, columnIndex) => {
      const maxDataLength = Math.max(
        ...dataRows.map((row) => String(row[columnIndex] ?? "").length),
        column.header.length,
      );
      return { wch: Math.min(50, Math.max(12, maxDataLength + 2)) };
    });

    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, "QC Records");
    const fileBuffer = XLSX.write(workbook, {
      type: "buffer",
      bookType: "xlsx",
    });
    const fileName = `${baseFileName}.xlsx`;

    res.setHeader(
      "Content-Type",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    );
    res.setHeader("Content-Disposition", `attachment; filename="${fileName}"`);
    return res.status(200).send(fileBuffer);
  } catch (err) {
    console.error("QC Export Error:", err);
    return res.status(500).json({
      message: "Failed to export QC records",
      error: err.message,
    });
  }
};

/**
 * POST /align-qc
 * Manager/Admin aligns QC + vendor provision
 */
exports.alignQC = async (req, res) => {
  try {
    const {
      order,
      item,
      inspector,
      quantities,
      remarks,
      request_date,
      request_type,
    } = req.body;
    const ignoreUnworkedRequest = normalizeActionBoolean(
      req.body?.ignore_unworked_request ?? req.body?.ignoreUnworkedRequest,
      false,
    );

    const inspectorId = String(inspector || "").trim();
    if (!inspectorId) {
      return res.status(400).json({ message: "inspector is required" });
    }
    if (!mongoose.Types.ObjectId.isValid(inspectorId)) {
      return res.status(400).json({ message: "invalid inspector id" });
    }

    const existingQC = await QC.findOne({
      order: order,
      "item.item_code": item.item_code,
    });
    const orderRecord = await Order.findOne(
      applyDataAccessMatch({ _id: order, archived: { $ne: true } }, req.user),
    );
    if (!orderRecord) {
      return res.status(404).json({ message: "Order not found" });
    }
    if (CLOSED_ORDER_STATUSES.includes(String(orderRecord.status || ""))) {
      return res.status(400).json({ message: "Order is already closed" });
    }

    const clientDemand = Number(quantities?.client_demand);
    const quantityRequestedInput = Number(
      quantities?.quantity_requested ?? quantities?.vendor_provision,
    );
    const normalizedRequestType = normalizeQcRequestType(
      request_type ?? quantities?.request_type,
    );
    const hasVendorProvisionInput =
      quantities?.vendor_provision !== undefined &&
      quantities?.vendor_provision !== null &&
      quantities?.vendor_provision !== "";
    const vendorProvision = !hasVendorProvisionInput
      ? 0
      : Number(quantities?.vendor_provision);

    const quantityRequested = quantityRequestedInput;
    if (vendorProvision > quantityRequested) {
      return res.status(400).json({ message: "Offered quantity cannot exceed requested quantity" });
    }

    if (
      Number.isNaN(clientDemand) ||
      Number.isNaN(vendorProvision) ||
      Number.isNaN(quantityRequestedInput)
    ) {
      return res.status(400).json({
        message:
          "client demand, quantity requested and vendor provision must be valid numbers",
      });
    }

    if (
      clientDemand < 0 ||
      vendorProvision < 0 ||
      quantityRequestedInput < 0
    ) {
      return res.status(400).json({
        message: "Quantity values must be valid non-negative numbers",
      });
    }

    if (
      normalizedRequestType === QC_REQUEST_TYPES.AQL &&
      quantityRequested <= 0
    ) {
      return res.status(400).json({
        message: "quantity requested must be greater than 0 for AQL",
      });
    }

    if (quantityRequested > clientDemand) {
      return res.status(400).json({
        message: "quantity requested can't be greater than client demand",
      });
    }

    const requestDateValue = toISODateString(request_date);
    if (!requestDateValue) {
      return res.status(400).json({ message: "request date is required" });
    }

    const parsedRequestDate = new Date(`${requestDateValue}T00:00:00Z`);

    if (Number.isNaN(parsedRequestDate.getTime())) {
      return res
        .status(400)
        .json({ message: "request date must be a valid date" });
    }

    const normalizedRole = normalizeUserRoleKey(req.user?.role);
    const isAdmin = isAdminLikeRole(normalizedRole);
    const isInspectionManager = normalizedRole === "inspection_manager";
    const isManager = !isAdmin && isManagerLikeRole(normalizedRole);
    const isStandardManager = isManager && !isInspectionManager;

    if (
      isStandardManager &&
      !isIsoDateWithinDaysInclusive(requestDateValue, {
        daysBack: MANAGER_ALLOWED_PAST_DAYS,
      })
    ) {
      return res.status(403).json({
        message: "Manager can align QC only for today and previous 2 days",
      });
    }

    if (!isAdmin && !isManager) {
      return res.status(403).json({
        message: "You are not authorized to align QC requests",
      });
    }

    const normalizedItemCode = normalizeText(
      orderRecord?.item?.item_code || item?.item_code || "",
    );
    const pendingAdminReminders = getUnacknowledgedReminderWarnings({
      warnings: await findPendingAdminReminderWarnings({
        targets: [{
          itemCode: normalizedItemCode,
          targetOrderId: orderRecord?.order_id,
        }],
        user: req.user,
      }),
      acknowledgedReminderIds: parseAcknowledgedReminderIds(
        req.body?.acknowledged_admin_reminder_ids ?? req.body?.acknowledgedAdminReminderIds,
      ),
    });
    if (pendingAdminReminders.length > 0) {
      return res.status(409).json({
        code: "PENDING_ADMIN_REMINDERS",
        message: "Resolve or acknowledge the pending Admin reminders before raising this QC request.",
        reminders: pendingAdminReminders,
      });
    }
    const firstInspectionPolicy = await getFirstInspectionAlignmentPolicy(
      normalizedItemCode,
    );
    const assignmentError = getFirstInspectionAssignmentError(
      firstInspectionPolicy,
      inspectorId,
    );
    if (assignmentError) {
      return res.status(assignmentError.status).json({
        code: assignmentError.code,
        message: assignmentError.message,
      });
    }

    const matchedItem = normalizedItemCode
      ? await Item.findOne(
        applyDataAccessMatch(
          {
            code: {
              $regex: `^${escapeRegex(normalizedItemCode)}$`,
              $options: "i",
            },
          },
          req.user,
          {
            brandFields: ["brand", "brand_name", "brands"],
            vendorFields: ["vendors"],
          },
        ),
      )
          .select("code name description cbm qc")
          .lean()
      : null;

    if (existingQC) {
      const auditTimestamp = new Date();
      const beforeQcInspectionRecords = await Inspection.find({
        qc: existingQC._id,
      }).lean();
      const latestRequestEntry = resolveLatestRequestEntry(
        existingQC.request_history || [],
      );
      const latestRequestInspection = resolveLatestInspectionRecordForRequestEntry(
        beforeQcInspectionRecords,
        latestRequestEntry,
      );
      const latestRequestHasActivity = latestRequestInspection
        ? hasInspectionRecordActivity({
            checked: latestRequestInspection?.checked,
            passed: latestRequestInspection?.passed,
            rejected: latestRequestInspection?.rejected,
            vendorOffered: latestRequestInspection?.vendor_offered,
            labelsAdded: latestRequestInspection?.labels_added,
            labelRanges: latestRequestInspection?.label_ranges,
            goodsNotReady: latestRequestInspection?.goods_not_ready,
            status: latestRequestInspection?.status,
          })
        : false;
      const latestRequestStatus = normalizeRequestHistoryStatus(
        latestRequestEntry?.status || REQUEST_HISTORY_STATUS.OPEN,
      );

      if (
        latestRequestEntry &&
        !ignoreUnworkedRequest &&
        latestRequestStatus !== REQUEST_HISTORY_STATUS.TRANSFERRED &&
        latestRequestStatus !== REQUEST_HISTORY_STATUS.INSPECTED &&
        latestRequestStatus !== REQUEST_HISTORY_STATUS.REJECTED &&
        !latestRequestHasActivity
      ) {
        return res.status(409).json({
          message:
            "The last request for this item has not been worked upon yet. Consider transferring that request from QC Details instead of creating a new one.",
          suggest_transfer: true,
          code: "LATEST_REQUEST_NOT_WORKED",
          data: {
            qc_id: existingQC._id,
            latest_request: {
              request_history_id: latestRequestEntry?._id || null,
              request_date:
                toISODateString(latestRequestEntry?.request_date) || "",
              quantity_requested: toNonNegativeNumber(
                latestRequestEntry?.quantity_requested,
                0,
              ),
            },
          },
        });
      }

      const beforeQcSnapshot = buildQcEditLogSnapshot(
        existingQC.toObject(),
        beforeQcInspectionRecords,
      );
      const beforeOrderSnapshot = buildOrderAuditSnapshotForQc(orderRecord);

      // QC totals are derived from inspection rows. Refresh legacy/stale totals
      // before applying alignment validation.
      recalculateQcAggregateQuantities(existingQC, beforeQcInspectionRecords);

      if (clientDemand < existingQC.quantities.qc_passed) {
        return res.status(400).json({
          message: "client demand cannot be less than already passed quantity",
        });
      }

      const existingPendingRaw = Number(
        existingQC?.quantities?.pending ??
          (existingQC?.quantities?.client_demand || 0) -
            (existingQC?.quantities?.qc_passed || 0),
      );
      const existingPendingQuantity = Number.isFinite(existingPendingRaw)
        ? Math.max(0, existingPendingRaw)
        : 0;

      if (quantityRequested > existingPendingQuantity) {
        return res.status(400).json({
          message: "quantity requested cannot be greater than pending quantity",
        });
      }

      const totalOffered = hasVendorProvisionInput
        ? vendorProvision
        : existingQC.quantities.vendor_provision || 0;

      if ((existingQC.quantities.qc_checked || 0) > totalOffered) {
        return res.status(400).json({
          message:
            "vendor provision cannot be less than already checked quantity",
        });
      }

      // const dateOnly = new Date(req.body.request_date)

      existingQC.inspector = inspectorId;
      existingQC.request_type = normalizedRequestType;
      existingQC.request_date = requestDateValue;
      existingQC.item = item;
      existingQC.quantities.client_demand = clientDemand;
      existingQC.quantities.quantity_requested = quantityRequested;
      if (hasVendorProvisionInput) {
        existingQC.quantities.vendor_provision = vendorProvision;
      }
      existingQC.quantities.pending =
        clientDemand - (existingQC.quantities.qc_passed || 0);

      if (remarks !== undefined) {
        existingQC.remarks = remarks;
      }

      const existingPatchResult = buildQcItemDetailsPatch({
        qcSnapshot: existingQC,
        itemDoc: matchedItem,
        onlyUpdatedItems: true,
      });
      if (existingPatchResult?.set) {
        applyQcItemDetailsPatch(existingQC, existingPatchResult.set);
      }

      existingQC.request_history = existingQC.request_history || [];
      const requestHistoryEntry = {
        request_date: requestDateValue,
        request_type: normalizedRequestType,
        quantity_requested: quantityRequested,
        inspector: inspectorId,
        is_first_inspection: firstInspectionPolicy.first_inspection,
        status: "open",
        remarks: remarks || "",
        createdBy: req.user._id,
        updatedAt: auditTimestamp,
        updated_by: buildAuditActor(req.user),
      };
      existingQC.request_history.push(requestHistoryEntry);
      existingQC.updated_by = buildAuditActor(req.user);

      await upsertInspectionRecordForRequest({
        qcDoc: existingQC,
        inspectorId,
        requestDate: requestDateValue,
        requestHistoryId:
          resolveLatestRequestEntry(existingQC.request_history)?._id || null,
        requestedQuantity: quantityRequested,
        inspectionDate: requestDateValue,
        remarks: remarks || "",
        createdBy: req.user._id,
        auditUser: req.user,
        addChecked: 0,
        addPassed: 0,
        addRejected: 0,
        addProvision: 0,
        appendLabelRanges: [],
        appendLabels: [],
        replaceCbmSnapshot: true,
        allowRequestedDateFallback: false,
        currentSizeSource: matchedItem || null,
      });

      await existingQC.save();

      if (orderRecord) {
        applyQcOrderStatus(existingQC, orderRecord);
        orderRecord.qc_record = existingQC._id;
        orderRecord.updated_by = buildAuditActor(req.user);
        await applyQcOrderPoCbm(orderRecord);
        await orderRecord.save();
      }

      const afterQcInspectionRecords = await Inspection.find({
        qc: existingQC._id,
      }).lean();
      await createQcEditLog({
        reqUser: req.user,
        qcDoc: existingQC,
        beforeSnapshot: beforeQcSnapshot,
        afterSnapshot: buildQcEditLogSnapshot(
          existingQC.toObject(),
          afterQcInspectionRecords,
        ),
        operationType: "qc_align",
        extraRemarks: ["QC request re-aligned through align-qc route."],
      });
      await createOrderEditLogFromQc({
        reqUser: req.user,
        orderDoc: orderRecord,
        beforeSnapshot: beforeOrderSnapshot,
        afterSnapshot: buildOrderAuditSnapshotForQc(orderRecord),
        extraRemarks: ["Order updated from align-qc flow."],
      });

      try {
        await upsertItemFromQc(existingQC);
      } catch (itemSyncError) {
        console.error("Item sync after QC re-align failed:", {
          qcId: existingQC?._id,
          error: itemSyncError?.message || String(itemSyncError),
        });
      }

      return res.status(200).json({
        message: "QC re-aligned successfully",
        data: existingQC,
      });
    }

    const auditTimestamp = new Date();
    const beforeOrderSnapshot = buildOrderAuditSnapshotForQc(orderRecord);
    const requestHistoryEntry = {
      request_date: requestDateValue,
      request_type: normalizedRequestType,
      quantity_requested: quantityRequested,
      inspector: inspectorId,
      is_first_inspection: firstInspectionPolicy.first_inspection,
      status: "open",
      remarks: remarks || "",
      createdBy: req.user._id,
      updatedAt: auditTimestamp,
      updated_by: buildAuditActor(req.user),
    };

    const qc = await QC.create({
      order,
      item,
      inspector: inspectorId,
      request_type: normalizedRequestType,
      order_meta: {
        order_id: orderRecord.order_id,
        vendor: orderRecord.vendor,
        brand: orderRecord.brand,
      },
      request_date: requestDateValue,
      last_inspected_date: requestDateValue,
      quantities: {
        client_demand: clientDemand,
        quantity_requested: quantityRequested,
        vendor_provision: hasVendorProvisionInput ? vendorProvision : 0,
        qc_checked: 0,
        qc_passed: 0,
        pending: clientDemand,
      },
      request_history: [requestHistoryEntry],
      remarks,
      createdBy: req.user._id,
      updated_by: buildAuditActor(req.user),
    });

    const createPatchResult = buildQcItemDetailsPatch({
      qcSnapshot: qc,
      itemDoc: matchedItem,
      onlyUpdatedItems: true,
    });
    if (createPatchResult?.set) {
      applyQcItemDetailsPatch(qc, createPatchResult.set);
    }

    await upsertInspectionRecordForRequest({
      qcDoc: qc,
      inspectorId,
      requestDate: requestDateValue,
      requestHistoryId:
        resolveLatestRequestEntry(qc.request_history)?._id || null,
      requestedQuantity: quantityRequested,
      inspectionDate: requestDateValue,
      remarks: remarks || "",
      createdBy: req.user._id,
      auditUser: req.user,
      addChecked: 0,
      addPassed: 0,
      addRejected: 0,
      addProvision: 0,
      appendLabelRanges: [],
      appendLabels: [],
      replaceCbmSnapshot: true,
      allowRequestedDateFallback: false,
      currentSizeSource: matchedItem || null,
    });

    applyQcOrderStatus(qc, orderRecord);
    orderRecord.qc_record = qc._id;
    orderRecord.updated_by = buildAuditActor(req.user);

    await qc.save();
    await applyQcOrderPoCbm(orderRecord);
    await orderRecord.save();

    const afterQcInspectionRecords = await Inspection.find({ qc: qc._id }).lean();
    await createQcEditLog({
      reqUser: req.user,
      qcDoc: qc,
      beforeSnapshot: {},
      afterSnapshot: buildQcEditLogSnapshot(qc.toObject(), afterQcInspectionRecords),
      operationType: "qc_align",
      extraRemarks: ["QC created through align-qc route."],
    });
    await createOrderEditLogFromQc({
      reqUser: req.user,
      orderDoc: orderRecord,
      beforeSnapshot: beforeOrderSnapshot,
      afterSnapshot: buildOrderAuditSnapshotForQc(orderRecord),
      extraRemarks: ["Order updated from align-qc flow."],
    });

    try {
      await upsertItemFromQc(qc);
    } catch (itemSyncError) {
      console.error("Item sync after QC align failed:", {
        qcId: qc?._id,
        error: itemSyncError?.message || String(itemSyncError),
      });
    }

    res.status(201).json({
      message: "QC aligned successfully",
      data: qc,
    });
  } catch (err) {
    res.status(400).json({ message: err.message });
  }
};

exports.getQcFormDraft = async (req, res) => {
  try {
    const qc = await QC.findById(req.params.id).select("_id order form_drafts").populate({
      path: "order",
      match: applyDataAccessMatch(ACTIVE_ORDER_MATCH, req.user),
      select: "_id",
    });
    if (!qc || !qc.order) {
      return res.status(404).json({ message: "QC record not found" });
    }

    const now = new Date();
    const userId = getDraftUserId(req.user);
    const mode = req.query?.mode;
    const recordId = req.query?.record_id;
    const draft = await QcFormDraft.findOne({
      qc: qc._id,
      user: userId,
      mode: String(mode || "").trim().toLowerCase(),
      record_id: String(recordId || "").trim(),
      expires_at: { $gt: now },
    }).lean();

    if (draft) {
      return res.json({
        success: true,
        data: draft.discarded_at ? null : serializeFormDraft(draft),
      });
    }

    const legacyDraft = findFormDraft(qc, {
      userId: getDraftUserId(req.user),
      mode,
      recordId,
    }, now);

    return res.json({
      success: true,
      data: serializeFormDraft(legacyDraft),
    });
  } catch (err) {
    return res.status(400).json({ message: err.message || "Failed to load QC draft" });
  }
};

exports.saveQcFormDraft = async (req, res) => {
  try {
    const qc = await QC.findById(req.params.id).select("_id order").populate({
      path: "order",
      match: applyDataAccessMatch(ACTIVE_ORDER_MATCH, req.user),
      select: "_id",
    });
    if (!qc || !qc.order) {
      return res.status(404).json({ message: "QC record not found" });
    }

    const now = new Date();
    const draftHolder = { form_drafts: [] };
    const draft = upsertFormDraft(draftHolder, {
      userId: getDraftUserId(req.user),
      mode: req.body?.mode,
      recordId: req.body?.record_id,
      payload: req.body?.payload,
    }, now);
    const nextDraft = await QcFormDraft.findOneAndUpdate(
      {
        qc: qc._id,
        user: draft.user,
        mode: draft.mode,
        record_id: draft.record_id,
      },
      {
        $set: {
          payload: draft.payload,
          updated_at: draft.updated_at,
          expires_at: draft.expires_at,
          discarded_at: null,
        },
      },
      { new: true, upsert: true, setDefaultsOnInsert: true },
    ).lean();

    return res.json({
      success: true,
      data: serializeFormDraft(nextDraft),
    });
  } catch (err) {
    return res.status(400).json({ message: err.message || "Failed to save QC draft" });
  }
};

exports.deleteQcFormDraft = async (req, res) => {
  try {
    const qc = await QC.findById(req.params.id).select("_id order").populate({
      path: "order",
      match: applyDataAccessMatch(ACTIVE_ORDER_MATCH, req.user),
      select: "_id",
    });
    if (!qc || !qc.order) {
      return res.status(404).json({ message: "QC record not found" });
    }

    const now = new Date();
    await QcFormDraft.findOneAndUpdate(
      {
        qc: qc._id,
        user: getDraftUserId(req.user),
        mode: String(req.query?.mode || req.body?.mode || "").trim().toLowerCase(),
        record_id: String(req.query?.record_id || req.body?.record_id || "").trim(),
      },
      {
        $set: {
          payload: {},
          updated_at: now,
          expires_at: new Date(now.getTime() + 24 * 60 * 60 * 1000),
          discarded_at: now,
        },
      },
      { upsert: true, setDefaultsOnInsert: true },
    );

    return res.json({
      success: true,
      data: null,
    });
  } catch (err) {
    return res.status(400).json({ message: err.message || "Failed to delete QC draft" });
  }
};

exports.updateQcCheckedStatus = async (req, res) => {
  try {
    const normalizedRole = normalizeUserRoleKey(req.user?.role);
    const canUpdateCheckedStatus =
      isStrictAdminRoleKey(normalizedRole)
      || normalizedRole === "inspection_manager";

    if (!canUpdateCheckedStatus) {
      return res.status(403).json({
        message:
          "Only inspection managers and admins can update QC checked status",
      });
    }

    if (!hasOwn(req.body, "checked_status")) {
      return res.status(400).json({ message: "checked_status is required" });
    }

    const rawCheckedStatus = req.body.checked_status;
    const normalizedCheckedStatus = String(rawCheckedStatus ?? "")
      .trim()
      .toLowerCase();
    const isValidCheckedStatus =
      typeof rawCheckedStatus === "boolean"
      || ["true", "false", "1", "0"].includes(normalizedCheckedStatus);

    if (!isValidCheckedStatus) {
      return res.status(400).json({
        message: "checked_status must be true or false",
      });
    }

    const checkedStatus =
      rawCheckedStatus === true
      || normalizedCheckedStatus === "true"
      || normalizedCheckedStatus === "1";
    const checkedAt = new Date();
    const qc = await QC.findOneAndUpdate(
      applyDataAccessMatch({ _id: req.params.id }, req.user),
      {
        $set: {
          "checked.checked_status": checkedStatus,
          "checked.checked_by": req.user?._id || req.user?.id || null,
          "checked.checked_at": checkedAt,
          updated_by: buildAuditActor(req.user),
        },
      },
      { new: true, runValidators: true },
    )
      .populate("checked.checked_by", "name email role")
      .lean();

    if (!qc) {
      return res.status(404).json({ message: "QC record not found" });
    }

    return res.json({
      message: `QC marked as ${checkedStatus ? "checked" : "unchecked"}`,
      checked: qc.checked,
    });
  } catch (err) {
    return res.status(400).json({
      message: err.message || "Failed to update QC checked status",
    });
  }
};

exports.updateShippingMarkUpdated = async (req, res) => {
  try {
    if (!isManagerLikeRole(req.user?.role)) {
      return res.status(403).json({
        message: "Only managers and admins can update shipping mark status",
      });
    }
    if (!hasOwn(req.body, "shipping_mark_updated")) {
      return res.status(400).json({ message: "shipping_mark_updated is required" });
    }

    const rawValue = req.body.shipping_mark_updated;
    const normalizedValue = String(rawValue ?? "").trim().toLowerCase();
    if (
      typeof rawValue !== "boolean" &&
      !["true", "false", "1", "0"].includes(normalizedValue)
    ) {
      return res.status(400).json({
        message: "shipping_mark_updated must be true or false",
      });
    }

    const shippingMarkUpdated = rawValue === true || normalizedValue === "true" || normalizedValue === "1";
    const qc = await QC.findOne(
      applyDataAccessMatch({ _id: req.params.id }, req.user),
    ).select("item.item_code").lean();
    if (!qc) return res.status(404).json({ message: "QC record not found" });

    const itemCode = normalizeText(qc?.item?.item_code);
    const item = itemCode
      ? await Item.findOneAndUpdate(
        { code: { $regex: `^${escapeRegex(itemCode)}$`, $options: "i" } },
        { $set: { shipping_mark_updated: shippingMarkUpdated } },
        { new: true, runValidators: true },
      ).lean()
      : null;
    if (!item) return res.status(404).json({ message: "Item not found for this QC record" });
    return res.json({ shipping_mark_updated: item.shipping_mark_updated });
  } catch (err) {
    return res.status(400).json({
      message: err.message || "Failed to update shipping mark status",
    });
  }
};

/**
 * PATCH /update-qc/:id
 * QC inspector updates checked / passed with allocated labels
 */
const updateQC = async (req, res) => {
  try {
    const idempotencyKey = normalizeText(req.get?.("Idempotency-Key")).slice(0, 200);
    if (idempotencyKey) {
      const existingFollowUp = await QcUpdateFollowUp.findOne({
        qc: req.params.id,
        idempotency_key: idempotencyKey,
      }).lean();
      if (existingFollowUp) {
        const existingQc = await QC.findOne(
          applyDataAccessMatch({ _id: req.params.id }, req.user),
        );
        if (existingQc) {
          return res.json({
            message: "QC updated successfully",
            data: existingQc,
            follow_up: { id: String(existingFollowUp._id), status: existingFollowUp.state },
            idempotent: true,
          });
        }
      }
    }

    const {
      qc_checked,
      qc_passed,
      qc_rejected,
      remarks,
      labels,
      label_ranges,
      inspector,
      vendor_provision,
      barcode,
      master_barcode,
      inner_barcode,
      barcode_scanned,
      inner_barcode_scanned,
      inspected_logistics_ean,
      inspected_logistics_eans,
      logistics_ean_scanned,
      barcode_validation_type,
      barcode_validated,
      packed_size,
      finishing,
      branding,
      kd,
      mounting_file_needed,
      last_inspected_date,
      CBM_box1,
      CBM_box2,
      CBM_box3,
      CBM_top,
      CBM_bottom,
      CBM,
      inspected_item_sizes,
      inspected_box_mode,
      inspected_box_sizes,
      inspected_item_LBH,
      inspected_item_top_LBH,
      inspected_item_bottom_LBH,
      inspected_box_LBH,
      inspected_box_top_LBH,
      inspected_box_bottom_LBH,
      inspected_top_LBH,
      inspected_bottom_LBH,
      inspected_weight,
      qc_rewrite_current_request_record,
      rewrite_pending_request_record,
      image_upload_intent_id,
    } = req.body;

    const qc = await QC.findById(req.params.id)
      .populate("inspector")
      .populate({
        path: "order",
        match: applyDataAccessMatch(ACTIVE_ORDER_MATCH, req.user),
        select: "status quantity shipment order_id brand vendor",
      });

    if (!qc || !qc.order) {
      return res.status(404).json({ message: "QC record not found" });
    }
    const beforeInspectionRecords = await Inspection.find({ qc: qc._id }).lean();
    const beforeQcSnapshot = buildQcEditLogSnapshot(
      qc.toObject(),
      beforeInspectionRecords,
    );
    const linkedOrderId = qc?.order?._id || qc.order;
    const linkedOrderBefore =
      linkedOrderId && mongoose.Types.ObjectId.isValid(linkedOrderId)
        ? await Order.findOne(applyDataAccessMatch({ _id: linkedOrderId }, req.user))
        : null;
    const beforeOrderSnapshot = buildOrderAuditSnapshotForQc(linkedOrderBefore);

    const normalizedRole = normalizeUserRoleKey(req.user?.role);
    const isAdmin = isAdminLikeRole(normalizedRole);
    const isManager = !isAdmin && isManagerLikeRole(normalizedRole);
    const isQcUser = normalizedRole === "qc";
    const hasElevatedAccess = isAdmin || isManager;
    const currentUserId = String(req.user?._id || req.user?.id || "").trim();
    const updateDateWindow = getUpdateQcDateWindow(
      normalizedRole,
      currentUserId,
    );
    const isCurrentUserLabelExempt =
      isAdmin || isLabelExemptUser(currentUserId);
    const adminRewriteLatestRecord =
      isAdmin &&
      (req.body?.admin_rewrite_latest_record === true ||
        String(req.body?.admin_rewrite_latest_record || "")
          .trim()
          .toLowerCase() === "true");
    const allowAdminRewrite = adminRewriteLatestRecord;
    const qcRewriteCurrentRequestRecord =
      isQcUser &&
      (qc_rewrite_current_request_record === true ||
        String(qc_rewrite_current_request_record || "").trim().toLowerCase() === "true");
    const pendingRequestRewriteRequested =
      rewrite_pending_request_record === true ||
      String(rewrite_pending_request_record || "").trim().toLowerCase() === "true";
    let allowQcRequestRewrite = false;
    const allowQcFieldEdits = allowAdminRewrite || isQcUser;
    const allowQcSizeFieldEdits =
      allowAdminRewrite || isQcUser || isManager;
    const barcodeScannedByQcUser =
      barcode_scanned === true ||
      String(barcode_scanned || "").trim().toLowerCase() === "true";
    const innerBarcodeScannedByQcUser =
      inner_barcode_scanned === true ||
      String(inner_barcode_scanned || "").trim().toLowerCase() === "true";
    const logisticsEanScannedByQcUser = (Array.isArray(logistics_ean_scanned)
      ? logistics_ean_scanned
      : [logistics_ean_scanned]
    ).map((value) =>
      value === true || String(value || "").trim().toLowerCase() === "true",
    );
    const barcodeValidatedByQcUser =
      barcode_validated === true ||
      String(barcode_validated || "").trim().toLowerCase() === "true";

    const requestedInspectorId =
      inspector !== undefined &&
      inspector !== null &&
      String(inspector).trim() !== ""
        ? String(inspector).trim()
        : null;

    const hasStartedInspection =
      Number(qc.quantities?.qc_checked || 0) > 0 ||
      Number(qc.quantities?.qc_passed || 0) > 0 ||
      Number(qc.quantities?.vendor_provision || 0) > 0 ||
      normalizeLabels(qc.labels).length > 0;

    const latestRequestEntry = resolveLatestRequestEntry(
      qc?.request_history || [],
    );
    if (!validateCurrentRequest(req, res, latestRequestEntry)) return;
    const latestRequestedQuantity = resolveRequestedQuantityFromQc(qc);
    const hasQcRequest =
      (Array.isArray(qc?.request_history) && qc.request_history.length > 0) ||
      latestRequestedQuantity > 0;

    if (!hasQcRequest) {
      return res.status(400).json({
        message: "QC is not requested yet. Align QC request before updating.",
      });
    }
    const pendingRequestRecord = resolveLatestInspectionRecordForRequestEntry(
      beforeInspectionRecords,
      latestRequestEntry,
    );
    const allowCurrentRequestRewrite =
      pendingRequestRewriteRequested &&
      isCurrentRequestInspectionRecordWithActivity(pendingRequestRecord);

    const inspectionDateForPermissionRaw =
      last_inspected_date !== undefined &&
      String(last_inspected_date).trim() !== ""
        ? String(last_inspected_date).trim()
        : String(
            latestRequestEntry?.request_date ||
              qc?.request_date ||
              qc?.last_inspected_date ||
              "",
          ).trim();
    let qcUserRequestAvailability = null;
    if (isQcUser && !hasElevatedAccess) {
      qcUserRequestAvailability = getQcUserLatestRequestAvailability(
        qc,
        beforeInspectionRecords,
        {
          currentUserId,
          inspectionDate:
            last_inspected_date !== undefined
              ? inspectionDateForPermissionRaw
              : "",
        },
      );
      if (!qcUserRequestAvailability.isAvailable) {
        return res
          .status(qcUserRequestAvailability.statusCode || 403)
          .json({
            message: qcUserRequestAvailability.reason,
          });
      }

      const activeRequestInspectorId = String(
        qcUserRequestAvailability?.latestRequestEntry?.inspector?._id ||
          qcUserRequestAvailability?.latestRequestEntry?.inspector ||
          qc?.inspector?._id ||
          qc?.inspector ||
          "",
      ).trim();
      if (requestedInspectorId && requestedInspectorId !== activeRequestInspectorId) {
        return res.status(403).json({
          message: "QC cannot change the requested inspector",
        });
      }

      if (qcRewriteCurrentRequestRecord) {
        const activeRecordRewrite = isCurrentRequestInspectionRecordWithActivity(
          qcUserRequestAvailability?.latestInspectionRecord,
        );
        if (
          !qcUserRequestAvailability?.latestInspectionRecord?._id ||
          (
            Number(qcUserRequestAvailability.currentUpdateCount || 0) <= 0 &&
            !activeRecordRewrite
          )
        ) {
          return res.status(400).json({
            message: "Only an existing inspection record can be rewritten.",
          });
        }
        allowQcRequestRewrite = true;
      }
    }
    const allowRecordRewrite =
      allowAdminRewrite || allowQcRequestRewrite || allowCurrentRequestRewrite;

    if (requestedInspectorId) {
      if (!mongoose.Types.ObjectId.isValid(requestedInspectorId)) {
        return res.status(400).json({ message: "Invalid inspector id" });
      }
      qc.inspector = requestedInspectorId;
    }

    /* ────────────────────────
         📐 LBH → CBM HELPERS
      ──────────────────────── */

    const hasCbmUpdate =
      CBM !== undefined ||
      CBM_box1 !== undefined ||
      CBM_box2 !== undefined ||
      CBM_box3 !== undefined ||
      CBM_top !== undefined ||
      CBM_bottom !== undefined;

    const legacyInspectedSizeUpdateFields = [
      "inspected_item_LBH",
      "inspected_item_top_LBH",
      "inspected_item_bottom_LBH",
      "inspected_box_LBH",
      "inspected_box_top_LBH",
      "inspected_box_bottom_LBH",
      "inspected_top_LBH",
      "inspected_bottom_LBH",
    ];
    const touchedLegacyInspectedSizeFields = legacyInspectedSizeUpdateFields.filter(
      (field) => Object.prototype.hasOwnProperty.call(req.body || {}, field),
    );
    if (touchedLegacyInspectedSizeFields.length > 0) {
      return res.status(400).json({
        message: `Use inspected_item_sizes and inspected_box_sizes for size updates. Legacy fields are read-only: ${touchedLegacyInspectedSizeFields.join(", ")}`,
      });
    }

    const parseCbmField = (value, fieldName) => {
      if (value === undefined) return { hasInput: false, value: null };
      if (value === null || String(value).trim() === "") {
        return { hasInput: true, value: 0 };
      }

      const parsed = Number(value);
      if (!Number.isFinite(parsed) || parsed < 0) {
        throw new Error(`${fieldName} must be a valid non-negative number`);
      }
      return { hasInput: true, value: parsed };
    };

    const parsedCbmTotal = parseCbmField(CBM, "CBM");
    const parsedCbmBox1 = parseCbmField(
      CBM_box1 !== undefined ? CBM_box1 : CBM_top,
      "CBM box1",
    );
    const parsedCbmBox2 = parseCbmField(
      CBM_box2 !== undefined ? CBM_box2 : CBM_bottom,
      "CBM box2",
    );
    const parsedCbmBox3 = parseCbmField(CBM_box3, "CBM box3");

    const parseSizeEntriesPayload = (
      value,
      fieldName,
      { remarkOptions = [], weightKey = "", mode = "" } = {},
    ) => {
      if (value === undefined) return { hasInput: false, value: null };
      if (value === null) {
        return allowAdminRewrite
          ? { hasInput: true, value: [] }
          : { hasInput: false, value: null };
      }
      if (!Array.isArray(value)) {
        throw new Error(`${fieldName} must be an array`);
      }

      const nonEmptyEntries = value.filter((entry) => {
        if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
          return false;
        }
        return (
          normalizeText(entry?.remark || entry?.type || "") !== "" ||
          normalizeText(entry?.L) !== "" ||
          normalizeText(entry?.B) !== "" ||
          normalizeText(entry?.H) !== "" ||
          (weightKey ? normalizeText(entry?.[weightKey]) !== "" : false)
        );
      });

      if (nonEmptyEntries.length === 0) {
        return allowAdminRewrite
          ? { hasInput: true, value: [] }
          : { hasInput: false, value: null };
      }

      const sizeEntryLimit = getSizeEntryLimitForField(fieldName);
      if (nonEmptyEntries.length > sizeEntryLimit) {
        throw new Error(`${fieldName} cannot exceed ${sizeEntryLimit} entries`);
      }

      const resolvedBoxMode =
        fieldName === "inspected_box_sizes"
          ? detectBoxPackagingMode(mode, nonEmptyEntries)
          : BOX_PACKAGING_MODES.INDIVIDUAL;
      const allowedRemarkValues = new Set(
        (Array.isArray(remarkOptions) ? remarkOptions : [])
          .map((option) => normalizeText(option).toLowerCase())
          .filter(Boolean),
      );
      const allowedRemarkList = [...allowedRemarkValues].join(", ");

      if (
        fieldName === "inspected_box_sizes" &&
        resolvedBoxMode === BOX_PACKAGING_MODES.CARTON &&
        nonEmptyEntries.length !== 2
      ) {
        throw new Error(`${fieldName} must contain exactly 2 entries in carton mode`);
      }

      if (
        fieldName === "inspected_box_sizes" &&
        resolvedBoxMode === BOX_PACKAGING_MODES.INDIVIDUAL_MASTER &&
        nonEmptyEntries.length > 1
      ) {
        throw new Error(`${fieldName} must contain exactly 1 entry in individual packing + master mode`);
      }

      const seenRemarks = new Set();
      const parsedEntries = nonEmptyEntries.map((entry, entryIndex) => {
        const L = toNonNegativeNumber(entry?.L, NaN);
        const B = toNonNegativeNumber(entry?.B, NaN);
        const H = toNonNegativeNumber(entry?.H, NaN);
        if (
          !Number.isFinite(L) ||
          !Number.isFinite(B) ||
          !Number.isFinite(H) ||
          L <= 0 ||
          B <= 0 ||
          H <= 0
        ) {
          throw new Error(
            `${fieldName}[${entryIndex}] must include valid L, B and H values greater than 0`,
          );
        }

        const normalizedRemark = normalizeText(
          entry?.remark || entry?.type || "",
        ).toLowerCase();
        const isCartonBoxEntry =
          fieldName === "inspected_box_sizes" &&
          resolvedBoxMode === BOX_PACKAGING_MODES.CARTON;
        const isIndividualMasterBoxEntry =
          fieldName === "inspected_box_sizes" &&
          resolvedBoxMode === BOX_PACKAGING_MODES.INDIVIDUAL_MASTER;
        const cartonRemark = isCartonBoxEntry
          ? entryIndex === 0 ? "inner" : "master"
          : "";
        const defaultSingleRemark =
          fieldName === "inspected_box_sizes" ? "box" : "item";
        const nextRemark =
          isCartonBoxEntry || isIndividualMasterBoxEntry
            ? isIndividualMasterBoxEntry
              ? "master"
              : cartonRemark
            : nonEmptyEntries.length === 1
              ? normalizedRemark || defaultSingleRemark
              : normalizedRemark;

        if (nonEmptyEntries.length > 1 && !isCartonBoxEntry && !isIndividualMasterBoxEntry) {
          if (!nextRemark) {
            throw new Error(
              `${fieldName}[${entryIndex}] remark is required when multiple entries are provided`,
            );
          }
          if (allowedRemarkValues.size > 0 && !allowedRemarkValues.has(nextRemark)) {
            throw new Error(
              `${fieldName}[${entryIndex}] remark must be one of: ${allowedRemarkList}`,
            );
          }
          if (seenRemarks.has(nextRemark)) {
            throw new Error(`${fieldName} remarks must be unique`);
          }
          seenRemarks.add(nextRemark);
        }

        const parsedEntry = {
          L,
          B,
          H,
          remark: nextRemark,
        };

        if (weightKey) {
          parsedEntry[weightKey] = toNonNegativeNumber(entry?.[weightKey], 0);
          if (parsedEntry[weightKey] <= 0) {
            throw new Error(
              `${fieldName}[${entryIndex}].${weightKey} must be greater than 0`,
            );
          }
        }

        if (fieldName === "inspected_box_sizes") {
          if (resolvedBoxMode === BOX_PACKAGING_MODES.CARTON) {
            const boxType = cartonRemark;
            parsedEntry.remark = boxType;
            parsedEntry.box_type = boxType;
            parsedEntry.item_count_in_inner =
              boxType === "inner"
                ? toNonNegativeNumber(entry?.item_count_in_inner, 0)
                : 0;
            parsedEntry.box_count_in_master =
              boxType === "master"
                ? toNonNegativeNumber(entry?.box_count_in_master, 0)
                : 0;

            if (boxType === "inner" && parsedEntry.item_count_in_inner <= 0) {
              throw new Error(
                `${fieldName}[${entryIndex}].item_count_in_inner must be greater than 0`,
              );
            }
            if (boxType === "master" && parsedEntry.box_count_in_master <= 0) {
              throw new Error(
                `${fieldName}[${entryIndex}].box_count_in_master must be greater than 0`,
              );
            }
          } else if (resolvedBoxMode === BOX_PACKAGING_MODES.INDIVIDUAL_MASTER) {
            parsedEntry.remark = "master";
            parsedEntry.box_type = "master";
            parsedEntry.item_count_in_inner = 0;
            parsedEntry.box_count_in_master = toNonNegativeNumber(
              entry?.box_count_in_master,
              0,
            );
            if (parsedEntry.box_count_in_master <= 0) {
              throw new Error(
                `${fieldName}[${entryIndex}].box_count_in_master must be greater than 0`,
              );
            }
          } else {
            parsedEntry.box_type = "individual";
            parsedEntry.item_count_in_inner = 0;
            parsedEntry.box_count_in_master = 0;
          }
        }

        return parsedEntry;
      });

      return {
        hasInput: true,
        value: parsedEntries,
        mode:
          fieldName === "inspected_box_sizes"
            ? resolvedBoxMode
            : BOX_PACKAGING_MODES.INDIVIDUAL,
      };
    };
    const buildSizeEntryWeightSummary = (entries = [], weightKey = "") => {
      const safeEntries = Array.isArray(entries) ? entries : [];
      return {
        totalWeight: safeEntries.reduce(
          (sum, entry) => sum + toNonNegativeNumber(entry?.[weightKey], 0),
          0,
        ),
        topWeight:
          safeEntries.length >= 2
            ? toNonNegativeNumber(safeEntries[0]?.[weightKey], 0)
            : 0,
        bottomWeight:
          safeEntries.length >= 2
            ? toNonNegativeNumber(safeEntries[1]?.[weightKey], 0)
            : 0,
      };
    };
    const parseInspectedWeightPayloadField = (value, fieldName) => {
      if (value === undefined) return { hasInput: false, value: null };
      const normalized = String(value ?? "").trim();
      if (!normalized) {
        if (allowAdminRewrite) {
          return { hasInput: true, value: 0 };
        }
        throw new Error(`${fieldName} must be greater than 0`);
      }

      const parsed = toNonNegativeNumber(normalized, NaN);
      if (!Number.isFinite(parsed) || parsed <= 0) {
        throw new Error(`${fieldName} must be greater than 0`);
      }
      return { hasInput: true, value: parsed };
    };
    const hasSameNumericValue = (left, right) =>
      Math.abs(toNonNegativeNumber(left, 0) - toNonNegativeNumber(right, 0)) <
      0.000001;

    const parsedInspectedItemSizeEntries = parseSizeEntriesPayload(
      inspected_item_sizes,
      "inspected_item_sizes",
      {
        remarkOptions: ITEM_SIZE_REMARK_OPTIONS,
        weightKey: "net_weight",
      },
    );
    const parsedInspectedBoxMode = detectBoxPackagingMode(
      inspected_box_mode,
      inspected_box_sizes,
    );
    const parsedInspectedBoxSizeEntries = parseSizeEntriesPayload(
      inspected_box_sizes,
      "inspected_box_sizes",
      {
        remarkOptions: BOX_SIZE_REMARK_OPTIONS,
        weightKey: "gross_weight",
        mode: parsedInspectedBoxMode,
      },
    );
    const inspectedItemWeightSummary = parsedInspectedItemSizeEntries.hasInput
      ? buildSizeEntryWeightSummary(
          parsedInspectedItemSizeEntries.value || [],
          "net_weight",
        )
      : null;
    const inspectedBoxWeightSummary = parsedInspectedBoxSizeEntries.hasInput
      ? buildSizeEntryWeightSummary(
          parsedInspectedBoxSizeEntries.value || [],
          "gross_weight",
        )
      : null;

    const hasInspectedSizeEntryUpdate = Boolean(
      parsedInspectedItemSizeEntries.hasInput ||
      parsedInspectedBoxSizeEntries.hasInput
    );

    if (
      inspected_weight !== undefined &&
      (inspected_weight === null ||
        typeof inspected_weight !== "object" ||
        Array.isArray(inspected_weight))
    ) {
      return res.status(400).json({
        message:
          "inspected_weight must be an object with top/bottom/total net/gross values",
      });
    }
    const parsedInspectedWeightFields = INSPECTED_WEIGHT_FIELD_KEYS.reduce(
      (accumulator, fieldKey) => {
        if (parsedInspectedItemSizeEntries.hasInput || parsedInspectedBoxSizeEntries.hasInput) {
          const derivedWeightValue =
            fieldKey === "total_net"
              ? inspectedItemWeightSummary?.totalWeight
              : fieldKey === "top_net"
                ? inspectedItemWeightSummary?.topWeight
                : fieldKey === "bottom_net"
                  ? inspectedItemWeightSummary?.bottomWeight
                  : fieldKey === "total_gross"
                    ? inspectedBoxWeightSummary?.totalWeight
                    : fieldKey === "top_gross"
                      ? inspectedBoxWeightSummary?.topWeight
                      : fieldKey === "bottom_gross"
                        ? inspectedBoxWeightSummary?.bottomWeight
                        : undefined;
          accumulator[fieldKey] = {
            hasInput: true,
            value: toNonNegativeNumber(derivedWeightValue, 0),
          };
          return accumulator;
        }

        const rawValue = inspected_weight?.[fieldKey];
        accumulator[fieldKey] = parseInspectedWeightPayloadField(
          rawValue,
          `inspected_weight.${fieldKey}`,
        );
        return accumulator;
      },
      {},
    );
    const hasInspectedWeightUpdate = INSPECTED_WEIGHT_FIELD_KEYS.some(
      (fieldKey) => parsedInspectedWeightFields[fieldKey]?.hasInput,
    );
    const hasInspectedBoxModeUpdate = inspected_box_mode !== undefined;
    const hasKdUpdate = hasOwn(req.body || {}, "kd");
    if (hasKdUpdate && typeof kd !== "boolean") {
      return res.status(400).json({
        message: "kd must be boolean",
      });
    }
    const hasMountingFileNeededUpdate = hasOwn(req.body || {}, "mounting_file_needed");
    if (
      hasMountingFileNeededUpdate &&
      typeof mounting_file_needed !== "boolean"
    ) {
      return res.status(400).json({
        message: "mounting_file_needed must be boolean",
      });
    }

    const hasItemMasterUpdate =
      hasInspectedSizeEntryUpdate ||
      hasInspectedWeightUpdate ||
      hasInspectedBoxModeUpdate ||
      hasKdUpdate ||
      hasMountingFileNeededUpdate;
    const itemCodeForInspectedSizeUpdate =
      hasItemMasterUpdate || hasCbmUpdate || (isQcUser && !allowAdminRewrite)
        ? normalizeText(qc?.item?.item_code || "")
        : "";
    if (
      (hasItemMasterUpdate || hasCbmUpdate) &&
      !itemCodeForInspectedSizeUpdate
    ) {
      return res.status(400).json({
        message:
          "Item code is required to update inspected sizes, weight, or CBM fields",
      });
    }

    let itemDocForInspectedSizeUpdate = null;
    if (itemCodeForInspectedSizeUpdate) {
      itemDocForInspectedSizeUpdate = await Item.findOne(
        applyDataAccessMatch(
          {
            code: {
              $regex: `^${escapeRegex(itemCodeForInspectedSizeUpdate)}$`,
              $options: "i",
            },
          },
          req.user,
          {
            brandFields: ["brand", "brand_name", "brands"],
            vendorFields: ["vendors"],
          },
        ),
      );
    }

    if (hasItemMasterUpdate && !itemDocForInspectedSizeUpdate) {
      return res.status(404).json({
        message: "Item master record not found for this item code",
      });
    }

    if (hasInspectedWeightUpdate && !allowQcSizeFieldEdits) {
      for (const fieldKey of INSPECTED_WEIGHT_FIELD_KEYS) {
        const parsedField = parsedInspectedWeightFields[fieldKey];
        if (!parsedField?.hasInput) continue;

        const existingWeightValue = getWeightFieldValue(
          itemDocForInspectedSizeUpdate?.inspected_weight,
          fieldKey,
          0,
        );

        if (
          existingWeightValue > 0 &&
          !hasSameNumericValue(existingWeightValue, parsedField.value)
        ) {
          throw new Error(`inspected_weight.${fieldKey} can only be set once`);
        }
      }
    }

    const existingCbmSnapshot = buildNormalizedCbmSnapshot(qc?.cbm);
    const existingCbmTotal = toNonNegativeNumber(existingCbmSnapshot?.total, 0);
    const existingCbmBox1 = toNonNegativeNumber(existingCbmSnapshot?.box1, 0);
    const existingCbmBox2 = toNonNegativeNumber(existingCbmSnapshot?.box2, 0);
    const existingCbmBox3 = toNonNegativeNumber(existingCbmSnapshot?.box3, 0);
    const effectiveInspectedItemSizeEntries =
      parsedInspectedItemSizeEntries.hasInput
        ? parsedInspectedItemSizeEntries.value || []
        : itemDocForInspectedSizeUpdate?.inspected_item_sizes || [];
    const effectiveInspectedBoxSizeEntries =
      parsedInspectedBoxSizeEntries.hasInput
        ? parsedInspectedBoxSizeEntries.value || []
        : itemDocForInspectedSizeUpdate?.inspected_box_sizes || [];
    const hasEffectiveInspectedSizeEntries =
      (Array.isArray(effectiveInspectedItemSizeEntries)
        ? effectiveInspectedItemSizeEntries
        : []
      ).some((entry) => hasCompletePositiveLbh(entry)) ||
      (Array.isArray(effectiveInspectedBoxSizeEntries)
        ? effectiveInspectedBoxSizeEntries
        : []
      ).some((entry) => hasCompletePositiveLbh(entry));
    const cbmLockedByLbh = hasEffectiveInspectedSizeEntries;

    if (hasCbmUpdate && cbmLockedByLbh && !allowQcSizeFieldEdits) {
      return res.status(400).json({
        message:
          "CBM fields are locked because inspected sizes are present. Update size entries instead.",
      });
    }

    if (hasCbmUpdate) {
      const hasExplicitBoxUpdate =
        parsedCbmBox1.hasInput ||
        parsedCbmBox2.hasInput ||
        parsedCbmBox3.hasInput;

      if (hasExplicitBoxUpdate) {
        qc.cbm = buildNormalizedCbmSnapshot({
          box1: parsedCbmBox1.hasInput ? parsedCbmBox1.value : existingCbmBox1,
          box2: parsedCbmBox2.hasInput ? parsedCbmBox2.value : existingCbmBox2,
          box3: parsedCbmBox3.hasInput ? parsedCbmBox3.value : existingCbmBox3,
          total: parsedCbmTotal.hasInput ? parsedCbmTotal.value : existingCbmTotal,
        });
      } else if (parsedCbmTotal.hasInput) {
        qc.cbm = buildSingleBoxCbmSnapshot(parsedCbmTotal.value);
      }
    }

    if (last_inspected_date !== undefined) {
      const normalizedLastInspectedDate = toISODateString(last_inspected_date);
      if (!normalizedLastInspectedDate) {
        return res.status(400).json({
          message:
            "last_inspected_date must be a valid date in DD/MM/YYYY or YYYY-MM-DD format",
        });
      }
      if (
        isManager &&
        updateDateWindow &&
        !isIsoDateWithinDaysInclusive(
          normalizedLastInspectedDate,
          updateDateWindow,
        )
      ) {
        return res.status(403).json({
          message: buildUpdateQcDateWindowMessage(
            normalizedRole,
            updateDateWindow,
          ),
        });
      }
      qc.last_inspected_date = normalizedLastInspectedDate;
    }

    let itemDocForBarcodeRequirement = itemDocForInspectedSizeUpdate;
    const qcItemCodeForBarcodeRequirement = normalizeText(
      qc?.item?.item_code || itemCodeForInspectedSizeUpdate || "",
    );
    if (!itemDocForBarcodeRequirement && qcItemCodeForBarcodeRequirement) {
      itemDocForBarcodeRequirement = await Item.findOne(
        applyDataAccessMatch(
          {
            code: {
              $regex: `^${escapeRegex(qcItemCodeForBarcodeRequirement)}$`,
              $options: "i",
            },
          },
          req.user,
          {
            brandFields: ["brand", "brand_name", "brands"],
            vendorFields: ["vendors"],
          },
        ),
      );
    }
    const barcodeBoxMode =
      parsedInspectedBoxSizeEntries.hasInput || hasInspectedBoxModeUpdate
        ? parsedInspectedBoxMode
        : detectBoxPackagingMode(
            itemDocForBarcodeRequirement?.inspected_box_mode ||
              itemDocForBarcodeRequirement?.pis_box_mode,
            itemDocForBarcodeRequirement?.inspected_box_sizes ||
              itemDocForBarcodeRequirement?.pis_box_sizes,
          );
    const pisMasterBarcode = getPisMasterBarcode(itemDocForBarcodeRequirement);
    const requiresPisBarcode = requiresPisBarcodeValidation(
      itemDocForBarcodeRequirement,
    );
    if (
      !itemDocForBarcodeRequirement ||
      (requiresPisBarcode &&
        (!Number.isFinite(Number(pisMasterBarcode)) ||
          Number(pisMasterBarcode) <= 0))
    ) {
      return res.status(400).json({
        message: "A valid PIS master barcode is required before updating this QC record.",
      });
    }

    /* ────────────────────────
         🔢 BARCODE
      ──────────────────────── */

    const nextMasterBarcodeRaw =
      master_barcode !== undefined ? master_barcode : barcode;
    const currentMasterBarcode = Number(qc?.master_barcode || qc?.barcode || 0);
    const resolvedMasterBarcodeRaw = resolveBarcodeWithPisDefault({
      currentValue: currentMasterBarcode,
      requestedValue: nextMasterBarcodeRaw,
      pisValue: pisMasterBarcode,
    });
    const resolvedMasterBarcode = Number(resolvedMasterBarcodeRaw);
    if (
      requiresPisBarcode &&
      (!Number.isFinite(resolvedMasterBarcode) || resolvedMasterBarcode <= 0)
    ) {
      return res.status(400).json({
        message: "PIS master barcode must be a positive number before updating this QC record.",
      });
    }
    if (requiresPisBarcode && nextMasterBarcodeRaw !== undefined) {
      const nextMasterBarcode = Number(nextMasterBarcodeRaw);
      const hasSubmittedMasterBarcode =
        Number.isFinite(nextMasterBarcode) && nextMasterBarcode > 0;
      if (!Number.isFinite(nextMasterBarcode) || nextMasterBarcode < 0) {
        return res.status(400).json({
          message: "master_barcode must be a non-negative number",
        });
      }
      if (
        isQcUser &&
        hasSubmittedMasterBarcode &&
        resolvedMasterBarcode !== currentMasterBarcode &&
        !barcodeScannedByQcUser
      ) {
        return res.status(403).json({
          message: "QC users must scan the master barcode. Manual barcode entry is not allowed.",
        });
      }
      if (!allowQcFieldEdits && !isAdmin && !isCurrentUserLabelExempt) {
        if (
          hasSubmittedMasterBarcode &&
          currentMasterBarcode > 0 &&
          resolvedMasterBarcode !== currentMasterBarcode
        ) {
          return res
            .status(400)
            .json({ message: "master barcode can only be set once" });
        }
      }
    }
    if (requiresPisBarcode) {
      qc.master_barcode = resolvedMasterBarcode;
      qc.barcode = resolvedMasterBarcode;
    }
    const isCartonModeForBarcode =
      requiresInnerBarcode(barcodeBoxMode);
    const pisInnerBarcode = normalizeText(
      itemDocForBarcodeRequirement?.pis_inner_barcode || "",
    );
    if (
      requiresPisBarcode &&
      isCartonModeForBarcode &&
      (!Number.isFinite(Number(pisInnerBarcode)) || Number(pisInnerBarcode) <= 0)
    ) {
      return res.status(400).json({
        message: "A valid PIS inner barcode is required before updating this QC record.",
      });
    }

    const currentInnerBarcode = Number(qc?.inner_barcode || 0);
    const hasInnerBarcodeInput = inner_barcode !== undefined;
    const submittedInnerBarcode = hasInnerBarcodeInput
      ? Number(inner_barcode)
      : null;
    if (
      hasInnerBarcodeInput &&
      (!Number.isFinite(submittedInnerBarcode) || submittedInnerBarcode < 0)
    ) {
      return res.status(400).json({
        message: "inner_barcode must be a non-negative number",
      });
    }
    if (!isCartonModeForBarcode && hasInnerBarcodeInput && submittedInnerBarcode <= 0) {
      return res.status(400).json({
        message: "inner barcode cannot be blank",
      });
    }

    const shouldDefaultInnerBarcode =
      isCartonModeForBarcode &&
      (hasInnerBarcodeInput
        ? submittedInnerBarcode <= 0
        : currentInnerBarcode <= 0);
    const resolvedInnerBarcode = shouldDefaultInnerBarcode
      ? Number(pisInnerBarcode)
      : hasInnerBarcodeInput
        ? submittedInnerBarcode
        : currentInnerBarcode;
    const hasSubmittedInnerBarcode =
      hasInnerBarcodeInput && submittedInnerBarcode > 0;
    if (
      isQcUser &&
      hasSubmittedInnerBarcode &&
      resolvedInnerBarcode !== currentInnerBarcode &&
      !innerBarcodeScannedByQcUser
    ) {
      return res.status(403).json({
        message: "QC users must scan the inner barcode. Manual inner barcode entry is not allowed.",
      });
    }
    if (!allowQcFieldEdits && !isAdmin && !isCurrentUserLabelExempt) {
      if (
        hasSubmittedInnerBarcode &&
        currentInnerBarcode > 0 &&
        resolvedInnerBarcode !== currentInnerBarcode
      ) {
        return res
          .status(400)
          .json({ message: "inner barcode can only be set once" });
      }
    }
    if (requiresPisBarcode && (isCartonModeForBarcode || hasInnerBarcodeInput)) {
      qc.inner_barcode = resolvedInnerBarcode;
    }

    if (isQcUser && requiresPisBarcode) {
      if (toNonNegativeNumber(resolvedMasterBarcode, 0) <= 0) {
        return res.status(400).json({
          message: "QC users must scan and save a master barcode before updating this QC record.",
        });
      }

      const selectedBarcodeValidationType =
        resolveQcBarcodeValidationType(barcode_validation_type);
      if (!selectedBarcodeValidationType) {
        return res.status(400).json({
          message: "Select and validate a barcode type before updating this QC record.",
        });
      }

      const requiresInnerBarcodeForValidation =
        requiresInnerBarcode(parsedInspectedBoxMode);
      const isIndividualMode =
        parsedInspectedBoxMode === BOX_PACKAGING_MODES.INDIVIDUAL;

      const isValidBoxModeForBarcode =
        selectedBarcodeValidationType === "inner_master"
          ? requiresInnerBarcodeForValidation
          : isIndividualMode;

      if (!isValidBoxModeForBarcode) {
        return res.status(400).json({
          message:
            selectedBarcodeValidationType === "inner_master"
              ? "Inner + Master barcode validation requires Inner + Master Carton or Individual packing + master box mode."
              : "Individual barcode validation requires Individual Boxes box mode.",
        });
      }
      const barcodeValidationConfig =
        QC_BARCODE_VALIDATION_TYPES[selectedBarcodeValidationType];
      const typeLabel = barcodeValidationConfig.label;

      if (!barcodeValidatedByQcUser) {
        return res.status(403).json({
          message: `QC users must scan and validate the ${typeLabel} barcode before updating this QC record.`,
        });
      }

      for (const requirement of getQcBarcodeValidationRequirements(
        selectedBarcodeValidationType,
        itemDocForBarcodeRequirement,
      )) {
        const pisBarcode = normalizeComparableBarcode(
          getPisBarcodeForRequirement(itemDocForBarcodeRequirement, requirement),
        );
        const scannedBarcode = normalizeComparableBarcode(
          requirement.scannedField === "inner"
            ? resolvedInnerBarcode
            : requirement.scannedField === "logistics"
              ? normalizeEan13Input(
                inspected_logistics_eans?.[requirement.logisticsIndex] ?? inspected_logistics_ean,
              )
              : resolvedMasterBarcode,
        );
        const scannedByQcUser =
          requirement.scannedField === "inner"
            ? innerBarcodeScannedByQcUser
            : requirement.scannedField === "logistics"
              ? logisticsEanScannedByQcUser[requirement.logisticsIndex] === true
              : barcodeScannedByQcUser;
        const requirementLabel = requirement.label;

        if (!scannedByQcUser) {
          return res.status(403).json({
            message: `QC users must scan and validate the ${requirementLabel} barcode before updating this QC record.`,
          });
        }

        if (!scannedBarcode) {
          return res.status(400).json({
            message: `QC users must scan the ${requirementLabel} barcode before updating this QC record.`,
          });
        }

        if (!pisBarcode) {
          return res.status(400).json({
            message: `PIS ${requirementLabel} barcode is required before QC can update this record.`,
          });
        }

        if (scannedBarcode !== pisBarcode) {
          return res.status(400).json({
            message: `Scanned ${requirementLabel} barcode does not match the PIS ${requirementLabel} barcode.`,
          });
        }
      }
    }

    /* ────────────────────────
         ✅ BOOLEAN FLAGS
      ──────────────────────── */

    const setOnceBoolean = (field, value, name) => {
      if (value === undefined) return;
      if (typeof value !== "boolean") {
        throw new Error(`${name} must be boolean`);
      }
      if (allowQcFieldEdits) {
        qc[field] = value;
        return;
      }
      if (qc[field] && value === false) {
        throw new Error(`${name} can only be set once`);
      }
      if (!qc[field] && value === true) {
        qc[field] = true;
      }
    };

    setOnceBoolean("packed_size", packed_size, "packed_size");
    setOnceBoolean("finishing", finishing, "finishing");
    setOnceBoolean("branding", branding, "branding");

    /* ────────────────────────
         🔢 QUANTITIES
      ──────────────────────── */

    const addChecked = Number(qc_checked ?? 0);
    const addPassed = Number(qc_passed ?? 0);
    const addRejected = Number(qc_rejected ?? 0);
    const addProvision = Number(vendor_provision ?? 0);
    const hasExplicitQuantityPayload =
      qc_checked !== undefined ||
      qc_passed !== undefined ||
      qc_rejected !== undefined ||
      vendor_provision !== undefined;
    const hasExplicitLabelsPayload =
      labels !== undefined ||
      label_ranges !== undefined;
    const requestType = normalizeQcRequestType(qc?.request_type);
    const quantityRequestedCap = latestRequestedQuantity;
    const clientDemandQuantity = toNonNegativeNumber(
      qc?.quantities?.client_demand,
      0,
    );
    const currentAggregateMetrics = calculateQcAggregateMetrics(
      qc,
      beforeInspectionRecords,
    );
    const currentCheckedTotal = currentAggregateMetrics.totalChecked;
    const currentSamplePassedTotal = currentAggregateMetrics.totalSamplePassed;
    const currentRejectedTotal = currentAggregateMetrics.totalRejected;
    const currentEffectivePassedTotal =
      currentAggregateMetrics.totalEffectivePassed;
    const currentVendorOfferedTotal =
      currentAggregateMetrics.totalVendorOffered;
    const currentRequestInspectionRecord = allowAdminRewrite && !latestRequestEntry
      ? resolveLatestInspectionRecordFromList(beforeInspectionRecords)
      : resolveLatestInspectionRecordForRequestEntry(
          beforeInspectionRecords,
          latestRequestEntry,
        );
    const currentRequestHistoryId = String(
      currentRequestInspectionRecord?.request_history_id || "",
    ).trim();
    const currentRequestHistoryEntry = currentRequestHistoryId
      ? (Array.isArray(qc?.request_history) ? qc.request_history : []).find(
          (entry) => String(entry?._id || "").trim() === currentRequestHistoryId,
        )
      : null;
    const currentRequestRequestedQuantity =
      [
        currentRequestInspectionRecord?.vendor_requested,
        currentRequestHistoryEntry?.quantity_requested,
        latestRequestEntry?.quantity_requested,
        quantityRequestedCap,
        clientDemandQuantity,
      ]
        .map((value) => toNonNegativeNumber(value, 0))
        .find((value) => value > 0) || 0;
    const currentRequestCheckedBefore = toNonNegativeNumber(
      currentRequestInspectionRecord?.checked,
      0,
    );
    const currentRequestSamplePassedBefore = toNonNegativeNumber(
      currentRequestInspectionRecord?.passed,
      0,
    );
    const currentRequestRejectedBefore = toNonNegativeNumber(
      currentRequestInspectionRecord?.rejected,
      0,
    );
    const currentRequestOfferedBefore = toNonNegativeNumber(
      currentRequestInspectionRecord?.vendor_offered,
      0,
    );
    const currentRequestEffectivePassedBefore =
      getEffectiveRequestPassedQuantity({
        requestType,
        samplePassed: currentRequestSamplePassedBefore,
        requestedQuantity: currentRequestRequestedQuantity,
      });

    if (
      [addChecked, addPassed, addRejected].some(
        (value) =>
          !Number.isFinite(value) || !Number.isInteger(value) || value < 0,
      )
    ) {
      return res.status(400).json({
        message: "Checked, passed, and rejected quantities must be non-negative whole numbers",
      });
    }
    if (!Number.isFinite(addProvision) || addProvision < 0) {
      return res.status(400).json({
        message: "Offered quantity must be a valid non-negative number",
      });
    }

    const hasLabelRangePayload =
      Array.isArray(label_ranges) &&
      label_ranges.some(
        (range) =>
          range &&
          (String(range.start ?? "").trim() !== "" ||
            String(range.end ?? "").trim() !== ""),
      );
    const hasLabelsPayload =
      (Array.isArray(labels) && labels.length > 0) || hasLabelRangePayload;

    const buildLabelsFromRanges = (ranges = []) => {
      const normalizedRanges = [];
      const generatedLabels = [];

      for (let i = 0; i < ranges.length; i++) {
        const range = ranges[i] || {};
        const hasStart = String(range.start ?? "").trim() !== "";
        const hasEnd = String(range.end ?? "").trim() !== "";

        if (!hasStart && !hasEnd) continue;
        if (!hasStart || !hasEnd) {
          throw new Error(
            `Both start and end are required for label range ${i + 1}`,
          );
        }

        const start = Number(range.start);
        const end = Number(range.end);
        if (!Number.isInteger(start) || !Number.isInteger(end)) {
          throw new Error(`Label range ${i + 1} must contain integer values`);
        }
        if (start < 0 || end < 0) {
          throw new Error(
            `Label range ${i + 1} must contain non-negative values`,
          );
        }
        if (start > end) {
          throw new Error(
            `Start cannot be greater than end in label range ${i + 1}`,
          );
        }

        normalizedRanges.push({ start, end });
        for (let label = start; label <= end; label++) {
          generatedLabels.push(label);
        }
      }

      return { generatedLabels, normalizedRanges };
    };

    const parseOptionalBooleanField = (value, fallback = false) => {
      if (value === undefined) return fallback;
      if (typeof value === "boolean") return value;
      const normalized = String(value ?? "").trim().toLowerCase();
      if (["true", "1", "yes", "y"].includes(normalized)) return true;
      if (["false", "0", "no", "n", ""].includes(normalized)) return false;
      throw new Error("K/D fields must be boolean");
    };

    // If user is updating passed quantity or labels, they must provide checked in same visit
    if (
      !allowAdminRewrite &&
      (
        addPassed ||
        addRejected ||
        (Array.isArray(labels) && labels.length) ||
        hasLabelRangePayload
      ) &&
      addChecked <= 0
    ) {
      return res.status(400).json({
        message:
          "qc_checked must be greater than 0 when updating quantities or labels",
      });
    }

    let nextVendorProvision = currentVendorOfferedTotal;
    let nextChecked = currentCheckedTotal;
    let nextSamplePassedTotal = currentSamplePassedTotal;
    let nextRejectedTotal = currentRejectedTotal;
    let nextCurrentRequestChecked = currentRequestCheckedBefore;
    let nextCurrentRequestSamplePassed = currentRequestSamplePassedBefore;
    let nextCurrentRequestRejected = currentRequestRejectedBefore;
    let nextCurrentRequestOffered = currentRequestOfferedBefore;

    if (allowRecordRewrite && hasExplicitQuantityPayload) {
      // Rewrite quantities replace the target inspection record and rebuild
      // the QC totals around it.
      const otherChecked = Math.max(
        0,
        currentCheckedTotal - currentRequestCheckedBefore,
      );
      const otherOffered = Math.max(
        0,
        currentVendorOfferedTotal - currentRequestOfferedBefore,
      );
      const otherSamplePassed = Math.max(
        0,
        currentSamplePassedTotal - currentRequestSamplePassedBefore,
      );
      const otherRejected = Math.max(
        0,
        currentRejectedTotal - currentRequestRejectedBefore,
      );

      nextCurrentRequestChecked =
        qc_checked !== undefined
          ? toNonNegativeNumber(qc_checked, 0)
          : currentRequestCheckedBefore;
      nextCurrentRequestOffered =
        vendor_provision !== undefined
          ? toNonNegativeNumber(vendor_provision, 0)
          : currentRequestOfferedBefore;
      nextCurrentRequestSamplePassed =
        qc_passed !== undefined
          ? toNonNegativeNumber(qc_passed, 0)
          : currentRequestSamplePassedBefore;
      nextCurrentRequestRejected =
        qc_rejected !== undefined
          ? toNonNegativeNumber(qc_rejected, 0)
          : currentRequestRejectedBefore;

      nextVendorProvision = otherOffered + nextCurrentRequestOffered;
      nextChecked = otherChecked + nextCurrentRequestChecked;
      nextSamplePassedTotal = otherSamplePassed + nextCurrentRequestSamplePassed;
      nextRejectedTotal = otherRejected + nextCurrentRequestRejected;
    } else {
      nextVendorProvision = currentVendorOfferedTotal + addProvision;
      nextChecked = currentCheckedTotal + addChecked;
      nextSamplePassedTotal = currentSamplePassedTotal + addPassed;
      nextRejectedTotal = currentRejectedTotal + addRejected;
      nextCurrentRequestChecked = currentRequestCheckedBefore + addChecked;
      nextCurrentRequestSamplePassed = currentRequestSamplePassedBefore + addPassed;
      nextCurrentRequestRejected = currentRequestRejectedBefore + addRejected;
      nextCurrentRequestOffered = currentRequestOfferedBefore + addProvision;
    }

    const nextEffectivePassed =
      Math.max(0, currentEffectivePassedTotal - currentRequestEffectivePassedBefore) +
      getEffectiveRequestPassedQuantity({
        requestType,
        samplePassed: nextCurrentRequestSamplePassed,
        requestedQuantity: currentRequestRequestedQuantity,
      });

    if (nextVendorProvision < 0) {
      return res
        .status(400)
        .json({ message: "offered quantity cannot be negative" });
    }

    const quantityError = getInspectionQuantityError({
      checked: nextCurrentRequestChecked,
      passed: nextCurrentRequestSamplePassed,
      rejected: nextCurrentRequestRejected,
      offered: nextCurrentRequestOffered,
      requested: currentRequestRequestedQuantity,
    });
    if (quantityError) return res.status(400).json({ message: quantityError });

    if (nextCurrentRequestSamplePassed > nextCurrentRequestOffered) {
      return res.status(400).json({
        message: "passed quantity cannot exceed offered quantity",
      });
    }

    const targetRequestEntryForImages = currentRequestHistoryEntry || latestRequestEntry;
    const rejectionUploadIntent = normalizeText(image_upload_intent_id)
      ? await getOpenIntent({
          intentId: image_upload_intent_id,
          user: req.user,
          qcId: String(qc._id),
          operation: "rejection",
          imageType: "rejected_images",
          inspectionId: String(currentRequestInspectionRecord?._id || ""),
          requestHistoryId: String(targetRequestEntryForImages?._id || ""),
        })
      : null;
    const rejectionEvidenceInspection = rejectionUploadIntent
      ? {
          ...(currentRequestInspectionRecord || {}),
          rejected_images: [
            ...getImageListFromQc(currentRequestInspectionRecord, "rejected_images"),
            ...(Array.isArray(rejectionUploadIntent.images) ? rejectionUploadIntent.images : []),
          ],
        }
      : currentRequestInspectionRecord;
    const rejectionEvidenceError = getRejectionEvidenceError({
      rejected: nextCurrentRequestRejected,
      inspection: rejectionEvidenceInspection,
    });
    if (rejectionEvidenceError) {
      return res.status(400).json({ message: rejectionEvidenceError });
    }

    let itemDocForLabelValidation = itemDocForInspectedSizeUpdate;
    const itemCodeForLabelValidation = normalizeText(
      qc?.item?.item_code || itemCodeForInspectedSizeUpdate || "",
    );
    if (!itemDocForLabelValidation && itemCodeForLabelValidation) {
      itemDocForLabelValidation = await Item.findOne(
        applyDataAccessMatch(
          {
            code: {
              $regex: `^${escapeRegex(itemCodeForLabelValidation)}$`,
              $options: "i",
            },
          },
          req.user,
          {
            brandFields: ["brand", "brand_name", "brands"],
            vendorFields: ["vendors"],
          },
        ),
      )
        .select("inspected_box_sizes inspected_box_mode pis_box_sizes pis_box_mode")
        .lean();
    }

    // Calculate size counts for label validation
    const boxSizesArray = parsedInspectedBoxSizeEntries.hasInput
      ? parsedInspectedBoxSizeEntries.value
      : (itemDocForLabelValidation?.inspected_box_sizes ||
         itemDocForLabelValidation?.pis_box_sizes ||
         []);
    const boxSizesCount = Array.isArray(boxSizesArray) ? boxSizesArray.length : 0;
    const labelBoxMode = parsedInspectedBoxSizeEntries.hasInput
      ? detectBoxPackagingMode(
          parsedInspectedBoxSizeEntries.mode || parsedInspectedBoxMode,
          boxSizesArray,
        )
      : hasInspectedBoxModeUpdate
        ? detectBoxPackagingMode(parsedInspectedBoxMode, boxSizesArray)
        : detectBoxPackagingMode(
            itemDocForLabelValidation?.inspected_box_mode ||
              itemDocForLabelValidation?.pis_box_mode,
            boxSizesArray,
          );
    const requiresBoxSizeCountForLabels =
      labelBoxMode !== BOX_PACKAGING_MODES.CARTON;

    const currentRequestLabelsBefore = normalizeLabels(
      currentRequestInspectionRecord?.labels_added || [],
    );
    const labelRequirement = getQcLabelRequirement({
      totalPassed: nextCurrentRequestSamplePassed,
      boxSizesCount,
      boxMode: labelBoxMode,
      boxSizes: boxSizesArray,
    });
    const existingNormalizedLabels = normalizeLabels(qc.labels || []);

    qc.quantities.vendor_provision = nextVendorProvision;
    qc.quantities.qc_checked = nextChecked;
    qc.quantities.qc_passed = nextEffectivePassed;
    qc.quantities.pending = Math.max(
      0,
      clientDemandQuantity - nextEffectivePassed,
    );
    qc.quantities.qc_rejected = nextRejectedTotal;

    /* ────────────────────────
         🏷️ LABELS (UNCHANGED LOGIC)
      ──────────────────────── */

    let labelsAddedThisVisit = [];
    let labelRangesUsedThisVisit = [];
    let nextLabels = existingNormalizedLabels;
    let labelProjectionContext = null;
    if (allowRecordRewrite && hasExplicitLabelsPayload) {
      const directLabels = Array.isArray(labels) ? labels : [];
      const parsedDirectLabels = directLabels.map(Number);
      if (
        parsedDirectLabels.some(
          (label) => !Number.isInteger(label) || label < 0,
        )
      ) {
        return res.status(400).json({
          message: "All labels must be non-negative integers",
        });
      }

      let generatedFromRanges = [];
      let normalizedReplacementRanges = [];
      if (Array.isArray(label_ranges)) {
        const rangeResult = buildLabelsFromRanges(label_ranges);
        generatedFromRanges = rangeResult.generatedLabels;
        normalizedReplacementRanges = rangeResult.normalizedRanges;
      }

      const replacementLabels =
        parsedDirectLabels.length > 0
          ? parsedDirectLabels
          : generatedFromRanges;
      const normalizedReplacementLabels = normalizeLabels(replacementLabels);
      const labelsOutsideCurrentRecord = normalizeLabels(
        beforeInspectionRecords
          .filter(
            (record) =>
              String(record?._id || "") !==
              String(currentRequestInspectionRecord?._id || ""),
          )
          .flatMap((record) =>
            Array.isArray(record?.labels_added) ? record.labels_added : [],
          ),
      );
      nextLabels = normalizeLabels([
        ...labelsOutsideCurrentRecord,
        ...normalizedReplacementLabels,
      ]);
      labelsAddedThisVisit = normalizedReplacementLabels;
      labelRangesUsedThisVisit = normalizedReplacementRanges;
    } else if (hasLabelsPayload) {
      const inspectionInspectorUserId = qc.inspector?._id
        ? qc.inspector._id
        : qc.inspector;
      labelProjectionContext = await loadLabelProjectionContext(
        inspectionInspectorUserId,
      );

      if (!labelProjectionContext) {
        return res.status(404).json({ message: "Inspector record not found" });
      }

      const directLabels = Array.isArray(labels) ? labels : [];
      const parsedDirectLabels = directLabels.map(Number);
      if (
        parsedDirectLabels.some(
          (label) => !Number.isInteger(label) || label < 0,
        )
      ) {
        return res.status(400).json({
          message: "All labels must be non-negative integers",
        });
      }

      let generatedFromRanges = [];
      if (Array.isArray(label_ranges)) {
        const rangeResult = buildLabelsFromRanges(label_ranges);
        generatedFromRanges = rangeResult.generatedLabels;
        labelRangesUsedThisVisit = rangeResult.normalizedRanges;
      }

      // If client sends explicit labels, treat them as authoritative.
      // Otherwise derive from ranges.
      const labelsForUpdate =
        parsedDirectLabels.length > 0
          ? parsedDirectLabels
          : generatedFromRanges;
      const uniqueIncoming = [...new Set(labelsForUpdate)];
      const existingSet = new Set(existingNormalizedLabels);
      const incomingNew = uniqueIncoming.filter(
        (label) => !existingSet.has(label),
      );
      let allocatedSet;
      let usedSet;
      let rejectedSet;
      if (canUseModernLabelWrites(labelProjectionContext.state)) {
        ({ allocated: allocatedSet, used: usedSet, rejected: rejectedSet } =
          await liveLabelProjection.getValidationState(
            labelProjectionContext.inspector._id,
            incomingNew,
          ));
      } else {
        const legacyInspector = await Inspector.findById(
          labelProjectionContext.inspector._id,
        )
          .select("alloted_labels used_labels rejected_labels")
          .lean();
        allocatedSet = new Set(normalizeLabels(legacyInspector?.alloted_labels || []));
        usedSet = new Set(normalizeLabels(legacyInspector?.used_labels || []));
        rejectedSet = new Set(normalizeLabels(legacyInspector?.rejected_labels || []));
      }

      const rejectedIncoming = incomingNew.filter((label) =>
        rejectedSet.has(label),
      );
      if (rejectedIncoming.length > 0) {
        const preview = rejectedIncoming.slice(0, 10).join(", ");
        return res.status(400).json({
          message: `Rejected labels cannot be used: ${preview}${rejectedIncoming.length > 10 ? "..." : ""}`,
        });
      }

      const unallocatedIncoming = incomingNew.filter(
        (label) => !allocatedSet.has(label),
      );
      if (unallocatedIncoming.length > 0) {
        const preview = unallocatedIncoming.slice(0, 10).join(", ");
        return res.status(400).json({
          message: `Only allocated labels are accepted. Unallocated labels: ${preview}${unallocatedIncoming.length > 10 ? "..." : ""}`,
        });
      }

      const alreadyUsedIncoming = incomingNew.filter((label) =>
        usedSet.has(label),
      );
      if (alreadyUsedIncoming.length > 0) {
        const preview = alreadyUsedIncoming.slice(0, 10).join(", ");
        return res.status(400).json({
          message: `Some labels are already used and cannot be reused: ${preview}${alreadyUsedIncoming.length > 10 ? "..." : ""}`,
        });
      }

      nextLabels = normalizeLabels([...existingNormalizedLabels, ...incomingNew]);
      labelsAddedThisVisit = incomingNew;
    }

    if (!isCurrentUserLabelExempt) {
      const currentRequestLabelsAfterUpdate = allowRecordRewrite && hasExplicitLabelsPayload
        ? labelsAddedThisVisit
        : normalizeLabels([
          ...currentRequestLabelsBefore,
          ...labelsAddedThisVisit,
        ]);
      const currentRequestLabelsCountAfterUpdate =
        currentRequestLabelsAfterUpdate.length;
      const requiresBoxSizeForLabels =
        nextCurrentRequestSamplePassed > 0 ||
        currentRequestLabelsCountAfterUpdate > 0;
      if (
        requiresBoxSizeForLabels &&
        requiresBoxSizeCountForLabels &&
        boxSizesCount === 0
      ) {
        return res.status(400).json({
          message: "At least 1 box size is required to validate labels",
        });
      }

      if (currentRequestLabelsCountAfterUpdate !== labelRequirement.requiredCount) {
        return res.status(400).json({
          message: buildQcLabelRequirementMessage({
            totalPassed: nextCurrentRequestSamplePassed,
            boxSizesCount,
            boxMode: labelBoxMode,
            boxSizes: boxSizesArray,
            actualCount: currentRequestLabelsCountAfterUpdate,
          }),
        });
      }
    } else if (
      !isCurrentUserLabelExempt &&
      requiresBoxSizeCountForLabels &&
      boxSizesCount === 0
    ) {
      return res.status(400).json({
        message: "At least 1 box size is required to validate labels",
      });
    }

    qc.labels = nextLabels;

    if (remarks !== undefined) {
      qc.remarks = String(remarks || "");
    }

    /* ────────────────────────
         🧾 CREATE INSPECTION RECORD
      ──────────────────────── */

    const isVisitUpdate =
      allowQcRequestRewrite ||
      addChecked > 0 ||
      addPassed > 0 ||
      addRejected > 0 ||
      addProvision > 0 ||
      (labelsAddedThisVisit && labelsAddedThisVisit.length > 0);

    if (isQcUser && !allowAdminRewrite) {
      const measurementValidationMessage = validateQcInspectionUpdateRequirements({
        checked: addChecked,
        itemSizes: effectiveInspectedItemSizeEntries,
        boxSizes: effectiveInspectedBoxSizeEntries,
      });

      if (measurementValidationMessage) {
        return res.status(400).json({ message: measurementValidationMessage });
      }
    }

    const shouldUpdateInspectionRecord =
      !allowAdminRewrite &&
      (
        isQcUser ||
        isVisitUpdate ||
        hasCbmUpdate ||
        hasInspectedSizeEntryUpdate ||
        hasInspectedBoxModeUpdate ||
        hasKdUpdate ||
        (last_inspected_date !== undefined &&
          String(last_inspected_date).trim() !== "") ||
        remarks !== undefined
      );

    if (rejectionUploadIntent && !shouldUpdateInspectionRecord) {
      return res.status(400).json({
        message: "Rejection images require an inspection record update",
      });
    }

    let followUpInspectionId = null;
    let persistedInspectionRecords = null;
    if (shouldUpdateInspectionRecord) {
      const inspectionSizeSource = await findInspectionSizeSourceForQc(
        qc,
        itemDocForInspectedSizeUpdate,
        req.user,
      );
      const inspectionInspectorId = isQcUser
        ? currentUserId
        : qc.inspector?._id
          ? qc.inspector._id
          : qc.inspector;
      if (!inspectionInspectorId) {
        return res.status(400).json({
          message:
            "Inspector is required before updating inspection quantities",
        });
      }

      const inspectionDateForRecordRaw =
        last_inspected_date !== undefined &&
        String(last_inspected_date).trim() !== ""
          ? String(last_inspected_date).trim()
          : String(
              latestRequestEntry?.request_date ||
                qc.request_date ||
                qc.last_inspected_date ||
                "",
            ).trim();
      const inspectionDateForRecord = toISODateString(
        inspectionDateForRecordRaw,
      );

      if (!inspectionDateForRecord) {
        return res.status(400).json({
          message: "last_inspected_date is required for inspection records",
        });
      }
      if (
        isManager &&
        updateDateWindow &&
        !isIsoDateWithinDaysInclusive(
          inspectionDateForRecord,
          updateDateWindow,
        )
      ) {
        return res.status(403).json({
          message: buildUpdateQcDateWindowMessage(
            normalizedRole,
            updateDateWindow,
          ),
        });
      }

      const targetRequestEntry = currentRequestHistoryEntry || latestRequestEntry;
      const requestedDateForRecordRaw = String(
        currentRequestInspectionRecord?.requested_date ||
          targetRequestEntry?.request_date ||
          qc.request_date ||
          inspectionDateForRecord,
      ).trim();
      const requestedDateForRecord = toISODateString(requestedDateForRecordRaw);
      if (!requestedDateForRecord) {
        return res.status(400).json({
          message: "request_date is invalid for inspection records",
        });
      }

      const requestedQuantityForRecord = currentRequestRequestedQuantity;
      const claimItem = itemDocForInspectedSizeUpdate || await Item.findOne(
        applyDataAccessMatch(
          {
            code: {
              $regex: `^${escapeRegex(qc?.item?.item_code || "")}$`,
              $options: "i",
            },
          },
          req.user,
          {
            brandFields: ["brand", "brand_name", "brands"],
            vendorFields: ["vendors"],
          },
        ),
      ).select("claim_percentage").lean();
      const activeTests = await Test.find({ is_active: true }).select("_id version").lean();
      const testRequirement = buildRequirementStatus({
        qc,
        activeTests,
        claimPercentage: Number(claimItem?.claim_percentage || 0) || 0,
        waiver: activeTests.length ? await findDropTestWaiver(qc?.item?.item_code, inspectionDateForRecord) : null,
      });
      const testRequirementPending =
        testRequirement.required && testRequirement.missing_test_ids.length > 0;
      qc.test_requirement_pending = testRequirementPending;

      const inspectionRecord = await upsertInspectionRecordForRequest({
        qcDoc: qc,
        inspectorId: inspectionInspectorId,
        requestDate: requestedDateForRecord,
        requestHistoryId:
          targetRequestEntry?._id ||
          currentRequestInspectionRecord?.request_history_id ||
          null,
        requestedQuantity: requestedQuantityForRecord,
        inspectionDate: inspectionDateForRecord,
        remarks: remarks || "",
        createdBy: req.user._id,
        auditUser: req.user,
        addChecked: isVisitUpdate ? addChecked : 0,
        addPassed: isVisitUpdate ? addPassed : 0,
        addRejected: isVisitUpdate ? addRejected : 0,
        addProvision: isVisitUpdate ? addProvision : 0,
        appendLabelRanges: isVisitUpdate ? labelRangesUsedThisVisit : [],
        appendLabels: isVisitUpdate ? labelsAddedThisVisit : [],
        replaceCurrentRecord: allowRecordRewrite,
        replaceCbmSnapshot: hasCbmUpdate || isVisitUpdate,
        explicitStatus: isQcUser ? INSPECTION_RECORD_STATUS.DONE : "",
        testRequirementPending,
        currentSizeSource: inspectionSizeSource,
        sizeSnapshotPayload: req.body || {},
        restrictToInspectorId:
          isQcUser && !allowAdminRewrite ? currentUserId : "",
      });

      if (rejectionUploadIntent && inspectionRecord) {
        addIntentImagesToInspection({
          intent: rejectionUploadIntent,
          inspection: inspectionRecord,
        });
        inspectionRecord.updated_by = buildAuditActor(req.user);
        await inspectionRecord.save();
        await commitImageUploadIntent({ intent: rejectionUploadIntent });
      }

      if (isQcUser && !allowAdminRewrite && inspectionRecord) {
        inspectionRecord.is_approved = false;
        const currentUpdateCount = Number(
          qcUserRequestAvailability?.currentUpdateCount || 0,
        );
        inspectionRecord.qc_update_count = currentUpdateCount + 1;
        inspectionRecord.qc_update_window_started_at =
          currentUpdateCount > 0
            ? qcUserRequestAvailability.windowStartedAt
            : new Date();
        await inspectionRecord.save();
      }

      if (targetRequestEntry && inspectionRecord && (isVisitUpdate || isQcUser)) {
        targetRequestEntry.status = testRequirementPending
          ? REQUEST_HISTORY_STATUS.OPEN
          : REQUEST_HISTORY_STATUS.INSPECTED;
        stampRequestHistoryEntry(targetRequestEntry, {
          user: req.user,
        });
      }

      if (inspectionRecord) {
        const projectedUsage = await syncInspectionLabelUsageProjection({
          context: labelProjectionContext,
          inspection: inspectionRecord,
          inspectorUserId: inspectionInspectorId,
          qcDoc: qc,
        });
        if (!projectedUsage) {
          await recalculateInspectorUsedLabels([inspectionInspectorId]);
        }
        followUpInspectionId = inspectionRecord._id;

        persistedInspectionRecords = await Inspection.find({
          qc: qc._id,
        }).lean();
        recalculateQcAggregateQuantities(qc, persistedInspectionRecords);
        qc.markModified("quantities");
        qc.labels = normalizeLabels(
          persistedInspectionRecords.flatMap((record) =>
            Array.isArray(record?.labels_added) ? record.labels_added : [],
          ),
        );
        qc.markModified("labels");
      }
    }

    if (hasItemMasterUpdate) {
      const itemDoc = itemDocForInspectedSizeUpdate;
      const itemDocSnapshot = itemDoc?.toObject ? itemDoc.toObject() : {};
      let hasItemDocChanges = false;
      const setSizeEntriesPath = (
        path,
        parsedEntries,
        { weightKey = "", mode = "" } = {},
      ) => {
        if (!parsedEntries?.hasInput) return false;
        const nextEntries =
          path === "inspected_box_sizes"
            ? normalizeStoredBoxEntries(parsedEntries.value || [], {
                weightKey,
                mode: mode || parsedEntries.mode,
              })
            : normalizeStoredSizeEntries(parsedEntries.value || [], {
                weightKey,
              });
        const existingEntries =
          path === "inspected_box_sizes"
            ? normalizeStoredBoxEntries(itemDoc?.[path] || [], {
                weightKey,
                mode: itemDoc?.inspected_box_mode,
              })
            : normalizeStoredSizeEntries(itemDoc?.[path] || [], {
                weightKey,
              });
        if (JSON.stringify(existingEntries) === JSON.stringify(nextEntries)) {
          return false;
        }
        itemDoc.set(path, nextEntries);
        itemDoc.markModified(path);
        return true;
      };
      const setBoxModePath = (nextMode) => {
        const resolvedNextMode = detectBoxPackagingMode(
          nextMode,
          parsedInspectedBoxSizeEntries.value || itemDoc?.inspected_box_sizes,
        );
        const existingMode = detectBoxPackagingMode(
          itemDoc?.inspected_box_mode,
          itemDoc?.inspected_box_sizes,
        );
        if (existingMode === resolvedNextMode) return false;
        itemDoc.set("inspected_box_mode", resolvedNextMode);
        itemDoc.markModified("inspected_box_mode");
        return true;
      };
      hasItemDocChanges =
        setSizeEntriesPath(
          "inspected_item_sizes",
          parsedInspectedItemSizeEntries,
          { weightKey: "net_weight" },
        ) || hasItemDocChanges;
      hasItemDocChanges =
        setSizeEntriesPath(
          "inspected_box_sizes",
          parsedInspectedBoxSizeEntries,
          {
            weightKey: "gross_weight",
            mode: parsedInspectedBoxSizeEntries.mode || parsedInspectedBoxMode,
          },
        ) || hasItemDocChanges;
      hasItemDocChanges =
        (
          (hasInspectedBoxModeUpdate || parsedInspectedBoxSizeEntries.hasInput) &&
          setBoxModePath(parsedInspectedBoxSizeEntries.mode || parsedInspectedBoxMode)
        ) || hasItemDocChanges;

      if (hasInspectedWeightUpdate) {
        const nextInspectedWeight = INSPECTED_WEIGHT_FIELD_KEYS.reduce(
          (accumulator, fieldKey) => {
            const parsedField = parsedInspectedWeightFields[fieldKey];
            accumulator[fieldKey] = parsedField?.hasInput
              ? parsedField.value
              : getWeightFieldValue(itemDoc?.inspected_weight, fieldKey, 0);
            return accumulator;
          },
          {},
        );
        const existingInspectedWeight = INSPECTED_WEIGHT_FIELD_KEYS.reduce(
          (accumulator, fieldKey) => {
            accumulator[fieldKey] = getWeightFieldValue(
              itemDoc?.inspected_weight,
              fieldKey,
              0,
            );
            return accumulator;
          },
          {},
        );
        const hasAnyWeightChange = INSPECTED_WEIGHT_FIELD_KEYS.some(
          (fieldKey) =>
            !hasSameNumericValue(
              existingInspectedWeight[fieldKey],
              nextInspectedWeight[fieldKey],
            ),
        );
        if (hasAnyWeightChange) {
          itemDoc.set("inspected_weight", nextInspectedWeight);
          itemDoc.markModified("inspected_weight");
          hasItemDocChanges = true;
        }
      }

      const cleanupGroups = [];
      if (parsedInspectedItemSizeEntries.hasInput) cleanupGroups.push("inspected_item");
      if (parsedInspectedBoxSizeEntries.hasInput) cleanupGroups.push("inspected_box");
      if (cleanupGroups.length > 0) {
        const cleanupResult = cleanupLegacyItemSizeFields(itemDoc, {
          groups: cleanupGroups,
        });
        hasItemDocChanges = cleanupResult.changed || hasItemDocChanges;
      }

      if (hasInspectedSizeEntryUpdate || hasInspectedBoxModeUpdate) {
        const inspectedBoxMode = detectBoxPackagingMode(
          itemDoc?.inspected_box_mode,
          itemDoc?.inspected_box_sizes,
        );
        const inspectedBoxSummary = buildBoxMeasurementCbmSummary({
          sizes: itemDoc?.inspected_box_sizes,
          mode: inspectedBoxMode,
        });
        const calculatedInspectedItemEntriesCbm = calculateSizeEntriesCbmTotal(
          itemDoc?.inspected_item_sizes,
        );
        const calculatedInspectedTopCbm = inspectedBoxSummary.first;
        const calculatedInspectedBottomCbm = inspectedBoxSummary.second;
        const calculatedInspectedCbm =
          toNonNegativeNumber(inspectedBoxSummary.total, 0) > 0
            ? inspectedBoxSummary.total
          : calculatedInspectedItemEntriesCbm > 0
            ? toNormalizedCbmString(calculatedInspectedItemEntriesCbm)
            : "0";
        const pisBoxMode = detectBoxPackagingMode(
          itemDoc?.pis_box_mode,
          itemDoc?.pis_box_sizes,
        );
        const pisBoxSummary = buildBoxMeasurementCbmSummary({
          sizes: itemDoc?.pis_box_sizes,
          mode: pisBoxMode,
        });
        const calculatedPisItemEntriesCbm = calculateSizeEntriesCbmTotal(
          itemDoc?.pis_item_sizes,
        );
        itemDoc.cbm = {
          ...(itemDoc.cbm || {}),
          inspected_top: calculatedInspectedTopCbm,
          inspected_bottom: calculatedInspectedBottomCbm,
          inspected_total: calculatedInspectedCbm,
          calculated_inspected_total: calculatedInspectedCbm,
          calculated_pis_total:
            toNonNegativeNumber(pisBoxSummary.total, 0) > 0
              ? pisBoxSummary.total
            : calculatedPisItemEntriesCbm > 0
              ? toNormalizedCbmString(calculatedPisItemEntriesCbm)
              : "0",
          calculated_total: calculatedInspectedCbm,
        };
        hasItemDocChanges = true;

        if (
          hasInspectedSizeEntryUpdate ||
          hasInspectedBoxModeUpdate
        ) {
          qc.cbm = buildItemInspectedBoxCbmSnapshot(itemDoc);
        }
      }

      if (
        hasKdUpdate &&
        Boolean(itemDoc?.kd) !== Boolean(kd)
      ) {
        itemDoc.set("kd", Boolean(kd));
        itemDoc.markModified("kd");
        hasItemDocChanges = true;
      }

      if (
        hasMountingFileNeededUpdate &&
        Boolean(itemDoc?.mounting_file_needed) !== Boolean(mounting_file_needed)
      ) {
        itemDoc.set("mounting_file_needed", Boolean(mounting_file_needed));
        itemDoc.markModified("mounting_file_needed");
        hasItemDocChanges = true;
      }

      const logisticsRequirements = getQcBarcodeValidationRequirements(
        resolveQcBarcodeValidationType(barcode_validation_type),
        itemDocForBarcodeRequirement,
      ).filter((requirement) => requirement.scannedField === "logistics");
      const inspectedLogisticsEans = logisticsRequirements.length
        ? logisticsRequirements.map((requirement) =>
          normalizeEan13Input(
            inspected_logistics_eans?.[requirement.logisticsIndex] ?? inspected_logistics_ean,
          ))
        : getPisLogisticsEans(itemDocForBarcodeRequirement);
      if (
        requiresPisBarcode &&
        JSON.stringify(itemDoc?.inspected_logistics_eans || []) !==
          JSON.stringify(inspectedLogisticsEans)
      ) {
        itemDoc.set("inspected_logistics_eans", inspectedLogisticsEans);
        itemDoc.set("inspected_logistics_ean", inspectedLogisticsEans[0] || "");
        itemDoc.markModified("inspected_logistics_eans");
        itemDoc.markModified("inspected_logistics_ean");
        hasItemDocChanges = true;
      }

      if (hasItemDocChanges) {
        appendItemUpdateHistory(itemDoc, {
          before: itemDocSnapshot,
          after: itemDoc.toObject(),
          reqUser: req.user,
          action: "qc_item_update",
          source: "qc_update_modal",
          route: "PATCH /qc/update-qc/:id",
          metadata: {
            qc_id: String(qc?._id || ""),
          },
        });
        await itemDoc.save();
      }
    }

    qc.updated_by = buildAuditActor(req.user);
    await qc.save();

    const afterInspectionRecords = persistedInspectionRecords || await Inspection.find({ qc: qc._id }).lean();
    const orderId = qc?.order?._id || qc.order;
    const orderRecord = await Order.findOne(
      applyDataAccessMatch({ _id: orderId }, req.user),
    );
    if (orderRecord && !CLOSED_ORDER_STATUSES.includes(orderRecord.status)) {
      orderRecord.status = deriveOrderStatus({
        orderEntry: orderRecord,
        qcRecord: { ...qc.toObject(), inspection_record: afterInspectionRecords },
      });
      orderRecord.updated_by = buildAuditActor(req.user);
      await orderRecord.save();
    }

    const qcEditLog = buildQcEditLogPayload({
      reqUser: req.user,
      qcDoc: qc,
      beforeSnapshot: beforeQcSnapshot,
      afterSnapshot: buildQcEditLogSnapshot(qc.toObject(), afterInspectionRecords),
      operationType: "qc_update",
      extraRemarks: ["QC updated through update-qc route."],
    });
    const orderEditLog = orderRecord
      ? buildOrderEditLogPayload({
          reqUser: req.user,
          orderDoc: orderRecord,
          beforeSnapshot: beforeOrderSnapshot,
          afterSnapshot: buildOrderAuditSnapshotForQc(orderRecord),
          extraRemarks: ["Order status evaluated from QC update flow."],
        })
      : null;
    const followUp = await QcUpdateFollowUp.create({
      qc: qc._id,
      order: orderRecord?._id || null,
      inspection: followUpInspectionId,
      idempotency_key: idempotencyKey,
      payload: {
        actor: {
          _id: req.user?._id || req.user?.id || null,
          name: req.user?.name || req.user?.username || req.user?.email || "",
        },
        order_id: qc?.order_meta?.order_id || orderRecord?.order_id || "",
        recalculate_order_cbm: Boolean(
          orderRecord && !CLOSED_ORDER_STATUSES.includes(orderRecord.status),
        ),
        qc_edit_log: qcEditLog,
        order_edit_log: orderEditLog,
      },
    });

    res.json({
      message: "QC updated successfully",
      data: qc,
      follow_up: { id: String(followUp._id), status: followUp.state },
    });
  } catch (err) {
    if (
      typeof err?.hasErrorLabel === "function" &&
      err.hasErrorLabel("TransientTransactionError")
    ) {
      throw err;
    }
    if (err?.name === "VersionError") {
      throw err;
    }
    if (isWriteConflictError(err)) {
      throw err;
    }
    if (isTransactionUnsupportedError(err)) {
      throw err;
    }
    if (Number(err?.code) === 11000) {
      throw err;
    }
    res.status(400).json({ message: err.message });
  }
};

exports.updateQC = async (req, res) =>
  runTransactionalController({
    connection: mongoose.connection,
    handler: updateQC,
    onDuplicateKey: async () => {
      const idempotencyKey = normalizeText(req.get?.("Idempotency-Key")).slice(0, 200);
      if (!idempotencyKey) return false;
      const followUp = await QcUpdateFollowUp.findOne({
        qc: req.params.id,
        idempotency_key: idempotencyKey,
      }).lean();
      if (!followUp) return false;
      const qc = await QC.findOne(
        applyDataAccessMatch({ _id: req.params.id }, req.user),
      );
      if (!qc) return false;
      res.json({
        message: "QC updated successfully",
        data: qc,
        follow_up: { id: String(followUp._id), status: followUp.state },
        idempotent: true,
      });
      return true;
    },
    req,
    res,
  });

exports.approveInspectionRecord = async (req, res) => {
  try {
    if (!isManagerLikeRole(req.user?.role)) {
      return res.status(403).json({ message: "Only managers and admins can approve inspection records" });
    }
    const qcId = String(req.params.id || "").trim();
    const recordId = String(req.params.recordId || "").trim();
    if (!mongoose.Types.ObjectId.isValid(qcId) || !mongoose.Types.ObjectId.isValid(recordId)) {
      return res.status(400).json({ message: "Invalid QC or inspection record id" });
    }
    const qc = await QC.findOne(applyDataAccessMatch({ _id: qcId }, req.user)).populate({
      path: "order",
      match: applyDataAccessMatch(ACTIVE_ORDER_MATCH, req.user),
      select: "_id",
    });
    if (!qc?.order) return res.status(404).json({ message: "QC record not found" });
    const inspection = await Inspection.findOne({ _id: recordId, qc: qc._id });
    if (!inspection) return res.status(404).json({ message: "Inspection record not found" });

    inspection.is_approved = true;
    inspection.updated_by = buildAuditActor(req.user);
    qc.updated_by = buildAuditActor(req.user);
    await Promise.all([inspection.save(), qc.save()]);
    return res.json({ message: "Inspection record approved" });
  } catch (err) {
    return res.status(400).json({ message: err.message || "Failed to approve inspection record" });
  }
};

exports.scanBarcodeUpload = async (req, res) => {
  try {
    const normalizedRole = normalizeUserRoleKey(req.user?.role);
    const currentUserId = String(req.user?._id || req.user?.id || "").trim();
    const isAdmin = isAdminLikeRole(normalizedRole);
    const canUploadBarcode = isAdmin || isLabelExemptUser(currentUserId);

    if (!canUploadBarcode) {
      return res.status(403).json({
        success: false,
        message: "Barcode upload is only available to label-exempt users.",
      });
    }

    if (!req.file) {
      return res.status(400).json({
        success: false,
        message: "Barcode file is required.",
      });
    }

    const scanResult = await scanBarcodeFromUpload(req.file);

    return res.status(200).json({
      success: true,
      message: "Barcode scanned successfully.",
      data: {
        barcode: scanResult.barcode,
        raw_text: scanResult.rawText,
        barcode_format: scanResult.barcodeFormat,
        source_type: scanResult.sourceType,
        page_number: scanResult.pageNumber || null,
      },
    });
  } catch (error) {
    console.error("Scan Barcode Upload Error:", {
      userId: String(req.user?._id || req.user?.id || "").trim(),
      message: error?.message || String(error),
      code: error?.code || "",
      details: error?.details || "",
    });

    return res.status(error?.statusCode || 500).json({
      success: false,
      message: error?.message || "Failed to scan barcode file.",
      ...(error?.details ? { details: error.details } : {}),
    });
  }
};

exports.syncQcDetailsFromItems = async (req, res) => {
  try {
    const onlyUpdatedItems =
      String(
        req.query.only_updated_items ?? req.body?.only_updated_items ?? "true",
      )
        .trim()
        .toLowerCase() !== "false";

    const [items, qcs] = await Promise.all([
      Item.find({ code: { $exists: true, $ne: "" } })
        .select("code name description cbm qc")
        .lean(),
      QC.find({ "item.item_code": { $exists: true, $ne: "" } })
        .select(
          "_id item cbm barcode packed_size finishing branding last_inspected_date",
        )
        .lean(),
    ]);

    const itemMap = new Map();
    for (const itemDoc of items) {
      const key = normalizeItemCodeKey(itemDoc?.code || "");
      if (!key || itemMap.has(key)) continue;
      itemMap.set(key, itemDoc);
    }

    const summary = {
      processed: 0,
      matched_items: 0,
      updated: 0,
      unchanged: 0,
      skipped_missing_item: 0,
      skipped_item_details_not_updated: 0,
      only_updated_items: onlyUpdatedItems,
    };

    const bulkOps = [];

    for (const qcRow of qcs) {
      summary.processed += 1;

      const itemCodeKey = normalizeItemCodeKey(qcRow?.item?.item_code || "");
      if (!itemCodeKey || !itemMap.has(itemCodeKey)) {
        summary.skipped_missing_item += 1;
        continue;
      }

      const itemDoc = itemMap.get(itemCodeKey);
      summary.matched_items += 1;

      const patchResult = buildQcItemDetailsPatch({
        qcSnapshot: qcRow,
        itemDoc,
        onlyUpdatedItems,
      });

      if (!patchResult?.set) {
        if (patchResult?.reason === "item_details_not_updated") {
          summary.skipped_item_details_not_updated += 1;
        } else {
          summary.unchanged += 1;
        }
        continue;
      }

      bulkOps.push({
        updateOne: {
          filter: { _id: qcRow._id },
          update: { $set: patchResult.set },
        },
      });
      summary.updated += 1;
    }

    if (bulkOps.length > 0) {
      await QC.bulkWrite(bulkOps, { ordered: false });
    }

    return res.status(200).json({
      success: true,
      message: "QC details synced successfully from items",
      summary,
    });
  } catch (err) {
    console.error("Sync QC Details From Items Error:", err);
    return res.status(500).json({
      success: false,
      message: "Failed to sync QC details from items",
      error: err?.message || String(err),
    });
  }
};

exports.getInspectorReports = async (req, res) => {
  try {
    const selectedInspector = normalizeOptionalReportFilter(
      req.query.inspector ?? req.query.inspector_id ?? req.query.inspectorId,
    );
    if (
      selectedInspector &&
      !mongoose.Types.ObjectId.isValid(selectedInspector)
    ) {
      return res.status(400).json({ message: "Invalid inspector filter" });
    }

    const reportRange = resolveInspectorReportRange({
      fromDate: req.query.from_date ?? req.query.fromDate,
      toDate: req.query.to_date ?? req.query.toDate,
      timeline: req.query.timeline,
      customDays: req.query.custom_days ?? req.query.customDays,
    });
    if (!reportRange) {
      return res.status(400).json({ message: "Invalid inspector report filters" });
    }

    const baseInspectionMatch = {
      $or: [
        {
          inspection_date: {
            $gte: reportRange.from_date_iso,
            $lte: reportRange.to_date_iso,
          },
        },
        {
          createdAt: {
            $gte: reportRange.from_date_utc,
            $lt: reportRange.to_date_exclusive_utc,
          },
        },
      ],
    };
    const inspectionsRaw = await Inspection.find(baseInspectionMatch)
      .select(
        "inspector inspection_date requested_date request_history_id createdAt status checked passed rejected vendor_requested cbm qc",
      )
      .populate("inspector", "name email")
      .populate({
        path: "qc",
        select: "order_meta item order request_type request_history quantities",
        populate: {
          path: "order",
          select: "order_id brand vendor status quantity shipment archived total_po_cbm",
          match: applyDataAccessMatch(ACTIVE_ORDER_MATCH, req.user),
        },
      })
      .sort({ createdAt: -1 })
      .lean();

    const inspectorOptionsMap = new Map();
    for (const optionEntry of inspectionsRaw) {
      if (!optionEntry?.qc?.order) continue;

      const optionDateIso = resolveInspectionReportDateIso(optionEntry);
      if (
        !isIsoDateWithinInclusiveRange(
          optionDateIso,
          reportRange.from_date_iso,
          reportRange.to_date_iso,
        )
      ) {
        continue;
      }

      const optionInspectorId = String(
        optionEntry?.inspector?._id || optionEntry?.inspector || "",
      ).trim();
      if (!optionInspectorId) continue;

      if (!inspectorOptionsMap.has(optionInspectorId)) {
        inspectorOptionsMap.set(optionInspectorId, {
          _id: optionInspectorId,
          name: normalizeText(optionEntry?.inspector?.name || "Unknown"),
          email: normalizeText(optionEntry?.inspector?.email || ""),
        });
      }
    }

    const reportInspections = inspectionsRaw.filter((entry) => {
      if (!entry?.qc?.order) return false;

      const reportDateIso = resolveInspectionReportDateIso(entry);
      return isIsoDateWithinInclusiveRange(
        reportDateIso,
        reportRange.from_date_iso,
        reportRange.to_date_iso,
      );
    });
    const visitsWithQc = await loadInspectionPassedHistory(reportInspections);
    const approvedQuantityByInspectionId = buildApprovedGoodsQuantityByInspectionId(visitsWithQc);
    const effectiveQuantityByInspectionId = buildEffectivePassedQuantityByInspectionId(visitsWithQc);
    const inspections = selectedInspector
      ? reportInspections.filter(
          (entry) =>
            String(entry?.inspector?._id || entry?.inspector || "").trim() ===
            selectedInspector,
        )
      : reportInspections;
    const uniqueItemCodes = [
      ...new Set(
        inspections
          .map((entry) => normalizeText(entry?.qc?.item?.item_code || ""))
          .filter(Boolean),
      ),
    ];
    const itemDocs = uniqueItemCodes.length
      ? await Item.find(
        applyDataAccessMatch(
          {
            code: {
              $in: uniqueItemCodes.map(
                (itemCode) => new RegExp(`^${escapeRegex(itemCode)}$`, "i"),
              ),
            },
          },
          req.user,
          {
            brandFields: ["brand", "brand_name", "brands"],
            vendorFields: ["vendors"],
          },
        ),
      )
          .select(
            "code cbm inspected_item_LBH inspected_item_sizes inspected_item_top_LBH inspected_item_bottom_LBH inspected_box_LBH inspected_box_sizes inspected_box_mode inspected_box_top_LBH inspected_box_bottom_LBH inspected_top_LBH inspected_bottom_LBH pis_item_LBH pis_item_sizes pis_item_top_LBH pis_item_bottom_LBH pis_box_LBH pis_box_sizes pis_box_mode pis_box_top_LBH pis_box_bottom_LBH",
          )
          .lean()
      : [];
    const itemDocByCodeKey = new Map(
      itemDocs.map((itemDoc) => [normalizeItemCodeKey(itemDoc?.code), itemDoc]),
    );
    const inspectorMap = new Map();
    const dailyTotalsMap = new Map();
    const weeklyTotalsMap = new Map();

    const upsertBucket = (bucketMap, key, seedFactory) => {
      const normalizedKey = String(key || "").trim();
      if (!normalizedKey) return null;
      if (!bucketMap.has(normalizedKey)) {
        bucketMap.set(normalizedKey, seedFactory(normalizedKey));
      }
      return bucketMap.get(normalizedKey);
    };

    let totalRequested = 0;
    let totalChecked = 0;
    let totalPassed = 0;
    let totalInspectedCbm = 0;
    let totalApprovedGoodsCbm = 0;

    for (const inspection of inspections) {
      const requestedQty = toNonNegativeNumber(inspection?.vendor_requested, 0);
      const inspectedQty = toNonNegativeNumber(inspection?.checked, 0);
      const passedQty = effectiveQuantityByInspectionId.get(String(inspection._id)) || 0;
      const itemCodeKey = normalizeItemCodeKey(inspection?.qc?.item?.item_code || "");
      const itemDoc = itemDocByCodeKey.get(itemCodeKey) || null;
      const cbmPerUnit = resolveItemReportCbmPerUnit(itemDoc, inspection);
      const inspectedCbm = cbmPerUnit * passedQty;
      const approvedGoodsQuantity = Number(
        approvedQuantityByInspectionId.get(String(inspection?._id || "")) || 0,
      );
      const approvedGoodsCbm = resolveShipmentRowCbm({
        itemDoc,
        orderQuantity: inspection?.qc?.order?.quantity,
        storedPoCbm: inspection?.qc?.order?.total_po_cbm,
        shipmentQuantity: approvedGoodsQuantity,
      });
      const inspectionDateIso = resolveInspectionReportDateIso(inspection);
      const weekStartIso = getWeekStartIsoDate(
        inspectionDateIso || inspection?.createdAt,
      );
      const inspectorId = String(
        inspection?.inspector?._id || inspection?.inspector || "unassigned",
      );
      const orderId = String(
        inspection?.qc?.order_meta?.order_id ||
          inspection?.qc?.order?.order_id ||
          "",
      ).trim();

      const inspectorEntry = upsertBucket(inspectorMap, inspectorId, () => ({
        inspector: inspection?.inspector
          ? {
              _id: inspection.inspector._id,
              name: inspection.inspector.name || "Unknown",
              email: inspection.inspector.email || "",
            }
          : {
              _id: null,
              name: "Unassigned",
              email: "",
            },
        total_inspections: 0,
        total_requested: 0,
        total_checked: 0,
        total_passed: 0,
        total_inspected_cbm: 0,
        total_approved_goods_cbm: 0,
        order_keys: new Set(),
        daily: new Map(),
        weekly: new Map(),
      }));
      if (!inspectorEntry) continue;

      inspectorEntry.total_inspections += 1;
      inspectorEntry.total_requested += requestedQty;
      inspectorEntry.total_checked += inspectedQty;
      inspectorEntry.total_passed += passedQty;
      inspectorEntry.total_inspected_cbm += inspectedCbm;
      inspectorEntry.total_approved_goods_cbm += approvedGoodsCbm;
      if (orderId) {
        inspectorEntry.order_keys.add(orderId);
      }

      totalRequested += requestedQty;
      totalChecked += inspectedQty;
      totalPassed += passedQty;
      totalInspectedCbm += inspectedCbm;
      totalApprovedGoodsCbm += approvedGoodsCbm;

      if (inspectionDateIso) {
        const dailyBucket = upsertBucket(
          inspectorEntry.daily,
          inspectionDateIso,
          (bucketKey) => ({
            date: bucketKey,
            requested_quantity: 0,
            checked_quantity: 0,
            passed_quantity: 0,
            inspections_count: 0,
            inspected_cbm: 0,
            approved_goods_cbm: 0,
          }),
        );
        if (dailyBucket) {
          dailyBucket.requested_quantity += requestedQty;
          dailyBucket.checked_quantity += inspectedQty;
          dailyBucket.passed_quantity += passedQty;
          dailyBucket.inspections_count += 1;
          dailyBucket.inspected_cbm += inspectedCbm;
          dailyBucket.approved_goods_cbm += approvedGoodsCbm;
        }

        const globalDaily = upsertBucket(
          dailyTotalsMap,
          inspectionDateIso,
          (bucketKey) => ({
            date: bucketKey,
            requested_quantity: 0,
            checked_quantity: 0,
            passed_quantity: 0,
            inspections_count: 0,
            inspected_cbm: 0,
            approved_goods_cbm: 0,
          }),
        );
        if (globalDaily) {
          globalDaily.requested_quantity += requestedQty;
          globalDaily.checked_quantity += inspectedQty;
          globalDaily.passed_quantity += passedQty;
          globalDaily.inspections_count += 1;
          globalDaily.inspected_cbm += inspectedCbm;
          globalDaily.approved_goods_cbm += approvedGoodsCbm;
        }
      }

      if (weekStartIso) {
        const weeklyBucket = upsertBucket(
          inspectorEntry.weekly,
          weekStartIso,
          (bucketKey) => ({
            week_start: bucketKey,
            week_end: getWeekEndIsoDate(bucketKey),
            requested_quantity: 0,
            checked_quantity: 0,
            passed_quantity: 0,
            inspections_count: 0,
            inspected_cbm: 0,
            approved_goods_cbm: 0,
          }),
        );
        if (weeklyBucket) {
          weeklyBucket.requested_quantity += requestedQty;
          weeklyBucket.checked_quantity += inspectedQty;
          weeklyBucket.passed_quantity += passedQty;
          weeklyBucket.inspections_count += 1;
          weeklyBucket.inspected_cbm += inspectedCbm;
          weeklyBucket.approved_goods_cbm += approvedGoodsCbm;
        }

        const globalWeekly = upsertBucket(
          weeklyTotalsMap,
          weekStartIso,
          (bucketKey) => ({
            week_start: bucketKey,
            week_end: getWeekEndIsoDate(bucketKey),
            requested_quantity: 0,
            checked_quantity: 0,
            passed_quantity: 0,
            inspections_count: 0,
            inspected_cbm: 0,
            approved_goods_cbm: 0,
          }),
        );
        if (globalWeekly) {
          globalWeekly.requested_quantity += requestedQty;
          globalWeekly.checked_quantity += inspectedQty;
          globalWeekly.passed_quantity += passedQty;
          globalWeekly.inspections_count += 1;
          globalWeekly.inspected_cbm += inspectedCbm;
          globalWeekly.approved_goods_cbm += approvedGoodsCbm;
        }
      }
    }

    const sortByDateDesc = (a, b, key) =>
      toSortableTimestamp(b?.[key]) - toSortableTimestamp(a?.[key]);

    const inspectors = Array.from(inspectorMap.values())
      .map((entry) => ({
        inspector: entry.inspector,
        total_inspections: entry.total_inspections,
        total_requested: entry.total_requested,
        total_checked: entry.total_checked,
        total_passed: entry.total_passed,
        total_inspected_cbm: toRoundedNumber(entry.total_inspected_cbm),
        total_approved_goods_cbm: toRoundedNumber(
          entry.total_approved_goods_cbm,
        ),
        orders_touched: entry.order_keys.size,
        daily: Array.from(entry.daily.values())
          .map((bucket) => ({
            ...bucket,
            inspected_cbm: toRoundedNumber(bucket.inspected_cbm),
            approved_goods_cbm: toRoundedNumber(bucket.approved_goods_cbm),
          }))
          .sort((a, b) => sortByDateDesc(a, b, "date")),
        weekly: Array.from(entry.weekly.values())
          .map((bucket) => ({
            ...bucket,
            inspected_cbm: toRoundedNumber(bucket.inspected_cbm),
            approved_goods_cbm: toRoundedNumber(bucket.approved_goods_cbm),
          }))
          .sort((a, b) => sortByDateDesc(a, b, "week_start")),
      }))
      .sort((a, b) =>
        String(a?.inspector?.name || "").localeCompare(
          String(b?.inspector?.name || ""),
        ),
      );

    const daily_totals = Array.from(dailyTotalsMap.values())
      .map((bucket) => ({
        ...bucket,
        inspected_cbm: toRoundedNumber(bucket.inspected_cbm),
        approved_goods_cbm: toRoundedNumber(bucket.approved_goods_cbm),
      }))
      .sort((a, b) => sortByDateDesc(a, b, "date"));
    const weekly_totals = Array.from(weeklyTotalsMap.values())
      .map((bucket) => ({
        ...bucket,
        inspected_cbm: toRoundedNumber(bucket.inspected_cbm),
        approved_goods_cbm: toRoundedNumber(bucket.approved_goods_cbm),
      }))
      .sort((a, b) => sortByDateDesc(a, b, "week_start"));
    const inspector_options = Array.from(inspectorOptionsMap.values()).sort(
      (a, b) =>
        String(a?.name || "").localeCompare(String(b?.name || "")) ||
        String(a?._id || "").localeCompare(String(b?._id || "")),
    );

    return res.status(200).json({
      filters: {
        timeline: reportRange.timeline,
        custom_days:
          reportRange.timeline === "custom" ? reportRange.days : null,
        from_date: reportRange.from_date_iso,
        to_date: reportRange.to_date_iso,
        inspector: selectedInspector,
        inspector_options,
      },
      summary: {
        inspectors_count: inspectors.length,
        inspections_count: inspections.length,
        total_requested: totalRequested,
        total_checked: totalChecked,
        total_passed: totalPassed,
        total_inspected_cbm: toRoundedNumber(totalInspectedCbm),
        total_approved_goods_cbm: toRoundedNumber(totalApprovedGoodsCbm),
      },
      inspectors,
      daily_totals,
      weekly_totals,
    });
  } catch (err) {
    console.error("Inspector Reports Error:", err);
    return res
      .status(500)
      .json({ message: err.message || "Failed to fetch inspector reports" });
  }
};

exports.getVendorReports = async (req, res) => {
  try {
    const selectedBrand = normalizeOptionalReportFilter(req.query.brand);
    const selectedVendor = normalizeOptionalReportFilter(req.query.vendor);
    const normalizedTimeline = String(req.query.timeline || "")
      .trim()
      .toLowerCase();
    const explicitRange = resolveExplicitDateRange({
      fromDate: req.query.from_date ?? req.query.fromDate,
      toDate: req.query.to_date ?? req.query.toDate,
    });
    const timelineRange = normalizedTimeline === "custom"
      ? explicitRange
      : explicitRange || resolveTimelineRange({
        timeline: req.query.timeline,
        customDays: req.query.custom_days ?? req.query.customDays,
      });
    if (!timelineRange) {
      return res.status(400).json({ message: "Invalid timeline filters" });
    }

    const etdRange = resolveEtdDateRange({
      fromDate: timelineRange.from_date_iso,
      toDate: timelineRange.to_date_iso,
    });
    const etdOptions = { useOriginalEtd: true };
    const orderRows = await Order.find(applyDataAccessMatch({
      $and: [ACTIVE_ORDER_MATCH, buildEffectiveEtdMatch(etdRange, etdOptions)],
    }, req.user))
      .select(
        "order_id brand vendor status order_date ETD quantity item shipment qc_record",
      )
      .populate("qc_record", "last_inspected_date quantities")
      .lean();

    const orderGroupMap = new Map();

    for (const row of orderRows) {
      const orderId = String(row?.order_id || "").trim() || "N/A";
      const vendor = normalizeText(row?.vendor) || "N/A";
      const brand = String(row?.brand || "").trim() || "N/A";
      const key = `${vendor.toLowerCase()}__${brand.toLowerCase()}__${orderId.toLowerCase()}`;

      if (!orderGroupMap.has(key)) {
        orderGroupMap.set(key, {
          order_id: orderId,
          vendor,
          brand,
          statuses: new Set(),
          item_codes: new Set(),
          quantity_total: 0,
          order_date_utc: null,
          last_inspection_utc: null,
          latest_shipment_utc: null,
          shipment_entries: [],
        });
      }

      const entry = orderGroupMap.get(key);
      const statusValue = String(row?.status || "").trim();
      if (statusValue) {
        entry.statuses.add(statusValue);
      }

      const itemCode = String(row?.item?.item_code || "").trim();
      if (itemCode) {
        entry.item_codes.add(itemCode);
      }

      entry.quantity_total += toNonNegativeNumber(row?.quantity, 0);

      const orderDateUtc = toUtcDateOnly(row?.order_date);
      if (
        orderDateUtc &&
        (!entry.order_date_utc ||
          orderDateUtc.getTime() < entry.order_date_utc.getTime())
      ) {
        entry.order_date_utc = orderDateUtc;
      }

      const inspectionDateUtc = toUtcDateOnly(row?.qc_record?.last_inspected_date);
      if (
        inspectionDateUtc &&
        (!entry.last_inspection_utc ||
          inspectionDateUtc.getTime() > entry.last_inspection_utc.getTime())
      ) {
        entry.last_inspection_utc = inspectionDateUtc;
      }

      for (const shipment of Array.isArray(row?.shipment) ? row.shipment : []) {
        const shipmentDateUtc = toUtcDateOnly(shipment?.stuffing_date);
        const shipmentQuantity = toNonNegativeNumber(shipment?.quantity, 0);
        if (shipmentDateUtc) {
          entry.shipment_entries.push({
            date_utc: shipmentDateUtc,
            quantity: shipmentQuantity,
          });
        }
        if (
          shipmentDateUtc &&
          (!entry.latest_shipment_utc ||
            shipmentDateUtc.getTime() > entry.latest_shipment_utc.getTime())
        ) {
          entry.latest_shipment_utc = shipmentDateUtc;
        }
      }
    }

    for (const entry of orderGroupMap.values()) {
      let shippedQuantity = 0;
      for (const shipment of entry.shipment_entries.sort(
        (left, right) => left.date_utc.getTime() - right.date_utc.getTime(),
      )) {
        shippedQuantity += shipment.quantity;
        if (shippedQuantity >= entry.quantity_total) {
          entry.complete_shipping_utc = shipment.date_utc;
          break;
        }
      }
    }

    const timelineOrders = buildPoSections(orderRows, etdOptions).po_delay;
    const brandOptionsBase = selectedVendor
      ? timelineOrders.filter((entry) => entry.vendor === selectedVendor)
      : timelineOrders;
    const vendorOptionsBase = selectedBrand
      ? timelineOrders.filter((entry) => entry.brand === selectedBrand)
      : timelineOrders;
    const brandOptions = normalizeDistinctValues(
      brandOptionsBase.map((entry) => entry?.brand || ""),
    );
    const vendorOptions = normalizeDistinctValues(
      vendorOptionsBase.map((entry) => entry?.vendor || ""),
    );

    const filteredOrders = timelineOrders.filter((entry) => {
      if (selectedBrand && entry?.brand !== selectedBrand) return false;
      if (selectedVendor && normalizeText(entry?.vendor).toLowerCase() !== normalizeText(selectedVendor).toLowerCase()) return false;
      return true;
    });

    const vendorShippingStatsMap = new Map();
    for (const delayRow of filteredOrders) {
      const key = `${normalizeText(delayRow.vendor).toLowerCase()}__${String(delayRow.brand || "").trim().toLowerCase()}__${String(delayRow.po || "").trim().toLowerCase()}`;
      const orderEntry = orderGroupMap.get(key);
      const latestShipmentUtc = orderEntry?.latest_shipment_utc;
      const orderDateUtc = orderEntry?.order_date_utc;

      if (!latestShipmentUtc || !orderDateUtc) {
        continue;
      }

      const shippingTimeDays = Math.max(
        0,
        Math.floor(
          (latestShipmentUtc.getTime() - orderDateUtc.getTime()) / MS_PER_DAY,
        ),
      );
      const vendorKey = normalizeText(delayRow.vendor).toLowerCase();

      if (!vendorShippingStatsMap.has(vendorKey)) {
        vendorShippingStatsMap.set(vendorKey, {
          shipped_in_range_count: 0,
          total_shipping_time_days: 0,
        });
      }

      const shippingStatsEntry = vendorShippingStatsMap.get(vendorKey);
      shippingStatsEntry.shipped_in_range_count += 1;
      shippingStatsEntry.total_shipping_time_days += shippingTimeDays;
    }

    const vendorMap = new Map();
    let delayedOrdersCount = 0;
    let ordersWithEtdCount = 0;
    let packedDelayOrderCount = 0;
    let totalPackedDelayDays = 0;

    for (const delayRow of filteredOrders) {
      const delayDays = Number(delayRow.difference_days);
      const isDelayed = delayDays > 0;
      const key = `${normalizeText(delayRow.vendor).toLowerCase()}__${String(delayRow.brand || "").trim().toLowerCase()}__${String(delayRow.po || "").trim().toLowerCase()}`;
      const orderEntry = orderGroupMap.get(key);
      const originalEtdUtc = toUtcDateOnly(delayRow.etd);

      ordersWithEtdCount += 1;
      packedDelayOrderCount += 1;
      totalPackedDelayDays += delayDays;
      if (isDelayed) delayedOrdersCount += 1;

      const vendorKey = normalizeText(delayRow.vendor).toLowerCase();
      if (!vendorMap.has(vendorKey)) {
        vendorMap.set(vendorKey, {
          vendor: delayRow.vendor,
          orders_count: 0,
          delayed_orders_count: 0,
          orders_with_etd_count: 0,
          total_delay_days: 0,
          packed_delay_order_count: 0,
          brands: new Set(),
          orders: [],
        });
      }

      const vendorEntry = vendorMap.get(vendorKey);
      vendorEntry.orders_count += 1;
      if (isDelayed) vendorEntry.delayed_orders_count += 1;
      vendorEntry.packed_delay_order_count += 1;
      vendorEntry.total_delay_days += delayDays;
      vendorEntry.orders_with_etd_count += 1;

      vendorEntry.brands.add(delayRow.brand);
      const packedDelayDays = -delayDays;
      const shippingDelayDays =
        originalEtdUtc && orderEntry?.complete_shipping_utc
          ? Math.floor(
              (originalEtdUtc.getTime() - orderEntry.complete_shipping_utc.getTime()) /
                MS_PER_DAY,
            )
          : null;
      vendorEntry.orders.push({
        order_id: delayRow.po,
        brand: delayRow.brand,
        vendor: delayRow.vendor,
        status: delayRow.po_status,
        order_date: orderEntry?.order_date_utc
          ? toISODateString(orderEntry.order_date_utc)
          : "",
        etd: delayRow.etd,
        last_inspection_date: delayRow.packed_date,
        latest_shipment_date: orderEntry?.latest_shipment_utc
          ? toISODateString(orderEntry.latest_shipment_utc)
          : "",
        complete_shipping_date: orderEntry?.complete_shipping_utc
          ? toISODateString(orderEntry.complete_shipping_utc)
          : "",
        packed_delay_days: packedDelayDays,
        shipping_delay_days: shippingDelayDays,
        delay_days: delayDays,
        delay_reference: "packed_date",
        item_count: delayRow.item_count,
        quantity_total: delayRow.total_quantity,
      });
    }

    const vendors = Array.from(vendorMap.values())
      .map((entry) => {
        const vendorShippingStats =
          vendorShippingStatsMap.get(normalizeText(entry.vendor).toLowerCase())
          || null;
        const shippedInRangeCount = Number(
          vendorShippingStats?.shipped_in_range_count || 0,
        );

        return {
          vendor: entry.vendor,
          brands: [...entry.brands].sort((a, b) =>
            String(a || "").localeCompare(String(b || "")),
          ),
          orders_count: entry.orders_count,
          delayed_orders_count: entry.delayed_orders_count,
          orders_with_etd_count: entry.orders_with_etd_count,
          total_delay_days: entry.total_delay_days,
          average_delay_days:
            entry.packed_delay_order_count > 0
              ? toRoundedNumber(
                  entry.total_delay_days / entry.packed_delay_order_count,
                  2,
                )
              : 0,
          shipped_in_range_count: shippedInRangeCount,
          average_shipping_time_days:
            shippedInRangeCount > 0
              ? toRoundedNumber(
                  vendorShippingStats.total_shipping_time_days / shippedInRangeCount,
                  2,
                )
              : null,
          orders: [...entry.orders].sort((a, b) => {
            const aDelay = Number.isFinite(a?.delay_days) ? a.delay_days : -1;
            const bDelay = Number.isFinite(b?.delay_days) ? b.delay_days : -1;
            if (aDelay !== bDelay) return bDelay - aDelay;
            return (
              toSortableTimestamp(b?.order_date) -
              toSortableTimestamp(a?.order_date)
            );
          }),
        };
      })
      .sort((a, b) => {
        const avgDiff =
          Number(b?.average_delay_days || 0) -
          Number(a?.average_delay_days || 0);
        if (avgDiff !== 0) return avgDiff;
        return normalizeText(a?.vendor).localeCompare(normalizeText(b?.vendor));
      });

    return res.status(200).json({
      filters: {
        timeline:
          normalizedTimeline === "custom"
            ? "custom"
            : timelineRange.timeline,
        custom_days: null,
        from_date: timelineRange.from_date_iso,
        to_date: timelineRange.to_date_iso,
        brand: selectedBrand,
        vendor: selectedVendor,
        brand_options: brandOptions,
        vendor_options: vendorOptions,
      },
      summary: {
        vendors_count: vendors.length,
        orders_count: filteredOrders.length,
        delayed_orders_count: delayedOrdersCount,
        orders_with_etd_count: ordersWithEtdCount,
        total_delay_days: totalPackedDelayDays,
        average_delay_days:
          packedDelayOrderCount > 0
            ? toRoundedNumber(totalPackedDelayDays / packedDelayOrderCount, 2)
            : 0,
      },
      vendors,
    });
  } catch (err) {
    console.error("Vendor Reports Error:", err);
    return res
      .status(500)
      .json({ message: err.message || "Failed to fetch vendor reports" });
  }
};

exports.getWeeklyOrderSummary = async (req, res) => {
  try {
    const selectedBrand = normalizeOptionalReportFilter(req.query.brand);
    const reportRange = resolveWeeklySummaryRange({
      fromDate: req.query.from_date ?? req.query.fromDate,
      toDate: req.query.to_date ?? req.query.toDate,
    });
    if (!reportRange) {
      return res.status(400).json({ message: "Invalid weekly summary filters" });
    }

    const inspectedQcSnapshots = await Inspection.aggregate([
      {
        $addFields: {
          inspection_date_value: {
            $ifNull: [inspectionDateToDateExpression, "$createdAt"],
          },
        },
      },
      {
        $match: {
          inspection_date_value: {
            $gte: reportRange.from_date_utc,
            $lt: reportRange.to_date_exclusive_utc,
          },
        },
      },
      {
        $sort: {
          qc: 1,
          inspection_date_value: -1,
          createdAt: -1,
        },
      },
      {
        $group: {
          _id: "$qc",
          inspection_date: { $first: "$inspection_date" },
          createdAt: { $first: "$createdAt" },
          goods_not_ready: { $first: "$goods_not_ready" },
          remarks: { $first: "$remarks" },
          inspector: { $first: "$inspector" },
        },
      },
    ]);

    const touchedQcIds = inspectedQcSnapshots
      .map((entry) => entry?._id)
      .filter((value) => mongoose.Types.ObjectId.isValid(value));

    if (touchedQcIds.length === 0) {
      return res.status(200).json({
        filters: {
          period: "selected_range",
          period_label: `${formatDateDDMMYYYY(reportRange.from_date_iso)} - ${formatDateDDMMYYYY(reportRange.to_date_iso)}`,
          from_date: reportRange.from_date_iso,
          to_date: reportRange.to_date_iso,
          brand: selectedBrand,
          brand_options: [],
        },
        summary: {
          vendors_count: 0,
          pos_count: 0,
          items_count: 0,
          inspected_items_count: 0,
        },
        vendors: [],
      });
    }

    const touchedQcDocs = await QC.find({ _id: { $in: touchedQcIds } })
      .select("order order_meta item quantities request_history")
      .populate({
        path: "order",
        match: applyDataAccessMatch(ACTIVE_ORDER_MATCH, req.user),
        select: "order_id vendor brand quantity status shipment",
      })
      .lean();

    const touchedQcDocById = new Map(
      touchedQcDocs
        .filter((entry) => entry?.order)
        .map((entry) => [String(entry._id), entry]),
    );

    const includedPoMap = new Map();
    const inspectionInRangeByQcId = new Map();

    for (const snapshot of inspectedQcSnapshots) {
      const qcId = String(snapshot?._id || "").trim();
      const qcDoc = touchedQcDocById.get(qcId);
      if (!qcDoc) continue;

      const poMeta = resolveWeeklySummaryPoMeta(qcDoc);
      if (!poMeta.order_id) continue;

      const poKey = buildWeeklySummaryPoKey({
        orderId: poMeta.order_id,
        vendor: poMeta.vendor,
        brand: poMeta.brand,
      });
      includedPoMap.set(poKey, poMeta);
      inspectionInRangeByQcId.set(qcId, {
        inspection_date: resolveInspectionReportDateIso(snapshot),
        goods_not_ready: isGoodsNotReadyMarked(snapshot?.goods_not_ready),
        goods_not_ready_reason: getGoodsNotReadyReason(
          snapshot?.goods_not_ready,
          snapshot?.remarks || "",
        ),
        inspector_id: String(snapshot?.inspector || "").trim(),
      });
    }

    const includedOrderIds = [
      ...new Set(
        Array.from(includedPoMap.values())
          .map((entry) => normalizeText(entry?.order_id || ""))
          .filter(Boolean),
      ),
    ];

    if (includedOrderIds.length === 0) {
      return res.status(200).json({
        filters: {
          period: "selected_range",
          period_label: `${formatDateDDMMYYYY(reportRange.from_date_iso)} - ${formatDateDDMMYYYY(reportRange.to_date_iso)}`,
          from_date: reportRange.from_date_iso,
          to_date: reportRange.to_date_iso,
          brand: selectedBrand,
          brand_options: [],
        },
        summary: {
          vendors_count: 0,
          pos_count: 0,
          items_count: 0,
          inspected_items_count: 0,
        },
        vendors: [],
      });
    }

    const allPoQcDocs = await QC.find({
      "order_meta.order_id": { $in: includedOrderIds },
    })
      .select("order order_meta item quantities request_history cbm")
      .populate({
        path: "order",
        match: applyDataAccessMatch(ACTIVE_ORDER_MATCH, req.user),
        select: "order_id vendor brand quantity status shipment",
      })
      .lean();

    const includedQcDocs = allPoQcDocs.filter((qcDoc) => {
      if (!qcDoc?.order) return false;
      const poMeta = resolveWeeklySummaryPoMeta(qcDoc);
      if (!poMeta.order_id) return false;
      const poKey = buildWeeklySummaryPoKey({
        orderId: poMeta.order_id,
        vendor: poMeta.vendor,
        brand: poMeta.brand,
      });
      return includedPoMap.has(poKey);
    });
    const includedOrders = await Order.find(
      applyDataAccessMatch(
        {
          ...ACTIVE_ORDER_MATCH,
          order_id: { $in: includedOrderIds },
        },
        req.user,
      ),
    )
      .select("order_id vendor brand quantity status shipment qc_record item")
      .lean();
    const qcOrderIds = new Set(
      includedQcDocs.map((qcDoc) => String(qcDoc?.order?._id || qcDoc?.order || "").trim()),
    );
    const includedOrdersWithoutQc = includedOrders.filter((order) => {
      const poMeta = resolveWeeklySummaryPoMeta({ order });
      const poKey = buildWeeklySummaryPoKey({
        orderId: poMeta.order_id,
        vendor: poMeta.vendor,
        brand: poMeta.brand,
      });
      return includedPoMap.has(poKey) && !qcOrderIds.has(String(order?._id || "").trim());
    });
    const uniqueItemCodes = [
      ...new Set(
        [...includedQcDocs, ...includedOrdersWithoutQc]
          .map((entry) => normalizeText(entry?.item?.item_code || ""))
          .filter(Boolean),
      ),
    ];
    const itemDocs = uniqueItemCodes.length > 0
      ? await Item.find(
        applyDataAccessMatch(
          {
            code: {
              $in: uniqueItemCodes.map(
                (itemCode) => new RegExp(`^${escapeRegex(itemCode)}$`, "i"),
              ),
            },
          },
          req.user,
          {
            brandFields: ["brand", "brand_name", "brands"],
            vendorFields: ["vendors"],
          },
        ),
      )
          .select(
            "code cbm inspected_item_LBH inspected_item_sizes inspected_item_top_LBH inspected_item_bottom_LBH inspected_box_LBH inspected_box_sizes inspected_box_top_LBH inspected_box_bottom_LBH inspected_top_LBH inspected_bottom_LBH box_LBH pis_item_LBH pis_item_sizes pis_item_top_LBH pis_item_bottom_LBH pis_box_LBH pis_box_sizes pis_box_top_LBH pis_box_bottom_LBH",
          )
          .lean()
      : [];
    const itemDocByCodeKey = new Map(
      itemDocs.map((itemDoc) => [normalizeItemCodeKey(itemDoc?.code), itemDoc]),
    );

    const includedQcIds = includedQcDocs
      .map((entry) => entry?._id)
      .filter((value) => mongoose.Types.ObjectId.isValid(value));

    const latestInspectionByQc = includedQcIds.length
      ? await Inspection.aggregate([
          {
            $match: {
              qc: { $in: includedQcIds },
            },
          },
          {
            $addFields: {
              inspection_date_value: {
                $ifNull: [inspectionDateToDateExpression, "$createdAt"],
              },
            },
          },
          {
            $sort: {
              qc: 1,
              inspection_date_value: -1,
              createdAt: -1,
            },
          },
          {
            $group: {
              _id: "$qc",
              inspection_date: { $first: "$inspection_date" },
              createdAt: { $first: "$createdAt" },
              inspector: { $first: "$inspector" },
            },
          },
        ])
      : [];

    const latestInspectionByQcId = new Map(
      latestInspectionByQc.map((entry) => [
        String(entry?._id || "").trim(),
        {
          inspection_date: resolveInspectionReportDateIso(entry),
          inspector_id: String(entry?.inspector || "").trim(),
        },
      ]),
    );

    const userIds = [
      ...new Set(
        [
          ...Array.from(inspectionInRangeByQcId.values()).map((entry) =>
            String(entry?.inspector_id || "").trim(),
          ),
          ...Array.from(latestInspectionByQcId.values()).map((entry) =>
            String(entry?.inspector_id || "").trim(),
          ),
        ].filter((value) => mongoose.Types.ObjectId.isValid(value)),
      ),
    ];

    const users = userIds.length
      ? await User.find({ _id: { $in: userIds } })
          .select("name email")
          .lean()
      : [];
    const userNameById = new Map(
      users.map((entry) => [
        String(entry?._id || "").trim(),
        normalizeText(entry?.name || entry?.email || ""),
      ]),
    );

    const normalizedRows = includedQcDocs.map((qcDoc) => {
      const qcId = String(qcDoc?._id || "").trim();
      const poMeta = resolveWeeklySummaryPoMeta(qcDoc);
      const weeklyInspection = inspectionInRangeByQcId.get(qcId) || null;
      const latestOverallInspection = latestInspectionByQcId.get(qcId) || null;
      const itemCode = normalizeText(qcDoc?.item?.item_code || "") || "N/A";
      const itemDoc = itemDocByCodeKey.get(normalizeItemCodeKey(itemCode)) || null;
      const quantityPassed = toNonNegativeNumber(qcDoc?.quantities?.qc_passed, 0);
      const itemCbm = resolveWeeklySummaryCbmPerUnit(itemDoc, qcDoc);
      const totalCbm = itemCbm > 0
        ? toRoundedNumber(itemCbm * quantityPassed)
        : 0;

      return {
        order_id: poMeta.order_id || "N/A",
        vendor: poMeta.vendor || "N/A",
        brand: poMeta.brand || "N/A",
        item_code: itemCode,
        total_order_quantity: toNonNegativeNumber(
          qcDoc?.quantities?.client_demand ?? qcDoc?.order?.quantity,
          0,
        ),
        order_status: resolveQcOrderStatus(qcDoc, qcDoc?.order),
        quantity_passed: quantityPassed,
        item_cbm: toRoundedNumber(itemCbm),
        total_cbm: totalCbm,
        pending: toNonNegativeNumber(qcDoc?.quantities?.pending, 0),
        goods_not_ready: Boolean(weeklyInspection?.goods_not_ready),
        goods_not_ready_reason: normalizeText(
          weeklyInspection?.goods_not_ready_reason || "",
        ),
        goods_not_ready_inspection_date: normalizeText(
          weeklyInspection?.inspection_date || "",
        ),
        inspected_in_range: Boolean(weeklyInspection),
        last_inspection_date_in_range: normalizeText(
          weeklyInspection?.inspection_date || "",
        ),
        last_inspector_name_in_range: normalizeText(
          userNameById.get(String(weeklyInspection?.inspector_id || "").trim()) || "",
        ),
        latest_overall_inspection_date: normalizeText(
          latestOverallInspection?.inspection_date || "",
        ),
        latest_overall_inspector_name: normalizeText(
          userNameById.get(String(latestOverallInspection?.inspector_id || "").trim()) || "",
        ),
      };
    }).concat(includedOrdersWithoutQc.map((order) => {
      const poMeta = resolveWeeklySummaryPoMeta({ order });
      const itemCode = normalizeText(order?.item?.item_code || "") || "N/A";
      const itemDoc = itemDocByCodeKey.get(normalizeItemCodeKey(itemCode)) || null;

      return {
        order_id: poMeta.order_id || "N/A",
        vendor: poMeta.vendor || "N/A",
        brand: poMeta.brand || "N/A",
        item_code: itemCode,
        total_order_quantity: toNonNegativeNumber(order?.quantity, 0),
        order_status: resolveQcOrderStatus(null, order),
        quantity_passed: 0,
        item_cbm: toRoundedNumber(resolveWeeklySummaryCbmPerUnit(itemDoc)),
        total_cbm: 0,
        pending: toNonNegativeNumber(order?.quantity, 0),
        goods_not_ready: false,
        goods_not_ready_reason: "",
        goods_not_ready_inspection_date: "",
        inspected_in_range: false,
        last_inspection_date_in_range: "",
        last_inspector_name_in_range: "",
        latest_overall_inspection_date: "",
        latest_overall_inspector_name: "",
      };
    }));

    const brandOptions = normalizeDistinctValues(
      normalizedRows.map((row) => row?.brand || ""),
    );

    const filteredRows = selectedBrand
      ? normalizedRows.filter((row) => row.brand === selectedBrand)
      : normalizedRows;

    const vendorMap = new Map();
    const poKeys = new Set();

    for (const row of filteredRows) {
      const poKey = buildWeeklySummaryPoKey({
        orderId: row.order_id,
        vendor: row.vendor,
        brand: row.brand,
      });
      poKeys.add(poKey);

      const vendorKey = normalizeText(row.vendor).toLowerCase();
      if (!vendorMap.has(vendorKey)) {
        vendorMap.set(vendorKey, {
          vendor: row.vendor,
          items: [],
        });
      }

      vendorMap.get(vendorKey).items.push({
        order_id: row.order_id,
        item_code: row.item_code,
        total_order_quantity: row.total_order_quantity,
        order_status: row.order_status,
        quantity_passed: row.quantity_passed,
        item_cbm: row.item_cbm,
        total_cbm: row.total_cbm,
        pending: row.pending,
        goods_not_ready: row.goods_not_ready,
        goods_not_ready_reason: row.goods_not_ready_reason,
        goods_not_ready_inspection_date: row.goods_not_ready_inspection_date,
        inspected_in_range: row.inspected_in_range,
        last_inspection_date_in_range: row.last_inspection_date_in_range,
        last_inspector_name_in_range: row.last_inspector_name_in_range,
        latest_overall_inspection_date: row.latest_overall_inspection_date,
        latest_overall_inspector_name: row.latest_overall_inspector_name,
      });
    }

    const vendors = Array.from(vendorMap.values())
      .map((entry) => ({
        vendor: entry.vendor,
        items: [...entry.items].sort((left, right) => {
          const orderCompare = String(left?.order_id || "").localeCompare(
            String(right?.order_id || ""),
          );
          if (orderCompare !== 0) return orderCompare;
          return String(left?.item_code || "").localeCompare(
            String(right?.item_code || ""),
          );
        }),
      }))
      .sort((left, right) =>
        normalizeText(left?.vendor).localeCompare(normalizeText(right?.vendor)),
      );

    return res.status(200).json({
      filters: {
        period: "selected_range",
        period_label: `${formatDateDDMMYYYY(reportRange.from_date_iso)} - ${formatDateDDMMYYYY(reportRange.to_date_iso)}`,
        from_date: reportRange.from_date_iso,
        to_date: reportRange.to_date_iso,
        brand: selectedBrand,
        brand_options: brandOptions,
      },
      summary: {
        vendors_count: vendors.length,
        pos_count: poKeys.size,
        items_count: filteredRows.length,
        inspected_items_count: filteredRows.filter((row) => row.inspected_in_range).length,
      },
      vendors,
    });
  } catch (err) {
    console.error("Weekly Order Summary Error:", err);
    return res
      .status(500)
      .json({ message: err.message || "Failed to fetch weekly order summary" });
  }
};

exports.getDailyOrderSummary = async (req, res) => {
  try {
    const reportDate = resolveReportDate(req.query.date);
    if (!reportDate) {
      return res.status(400).json({ message: "Invalid date format" });
    }

    const selectedBrand = normalizeOptionalReportFilter(req.query.brand);
    const reportDateUtc = parseIsoDateToUtcDate(reportDate);
    const nextDateUtc = addUtcDays(reportDateUtc, 1);
    if (!reportDateUtc || !nextDateUtc) {
      return res.status(400).json({ message: "Invalid date format" });
    }

    const dailyRows = await Inspection.aggregate([
      ...buildInspectionPassedStages(),
      {
        $addFields: {
          inspection_date_value: {
            $ifNull: [inspectionDateToDateExpression, "$createdAt"],
          },
        },
      },
      {
        $match: {
          inspection_date_value: {
            $gte: reportDateUtc,
            $lt: nextDateUtc,
          },
        },
      },
      {
        $sort: {
          qc: 1,
          inspection_date_value: -1,
          createdAt: -1,
        },
      },
      {
        $group: {
          _id: "$qc",
          inspection_id: { $first: "$_id" },
          inspection_date: { $first: "$inspection_date" },
          status: { $first: "$status" },
          requested_quantity: { $first: "$vendor_requested" },
          aql_passed_quantity: { $sum: { $cond: [{ $eq: ["$request_type", "AQL"] }, "$effective_passed", 0] } },
          normal_passed_quantities: { $push: { $cond: [{ $eq: ["$request_type", "AQL"] }, null, "$effective_passed"] } },
          open_quantity: { $first: "$pending_after" },
          goods_not_ready: { $first: "$goods_not_ready" },
          remarks: { $first: "$remarks" },
          inspector_id: { $first: "$inspector" },
        },
      },
      { $set: { passed_quantity: { $add: ["$aql_passed_quantity", { $ifNull: [
        { $arrayElemAt: [{ $filter: { input: "$normal_passed_quantities", as: "quantity", cond: { $ne: ["$$quantity", null] } } }, 0] }, 0,
      ] }] } } },
      {
        $lookup: {
          from: QC.collection.name,
          localField: "_id",
          foreignField: "_id",
          as: "qc_doc",
        },
      },
      { $unwind: "$qc_doc" },
      {
        $lookup: {
          from: Order.collection.name,
          let: { orderId: "$qc_doc.order" },
          pipeline: [
            {
              $match: {
                $expr: { $eq: ["$_id", "$$orderId"] },
              },
            },
            {
              $match: applyDataAccessMatch(ACTIVE_ORDER_MATCH, req.user),
            },
          ],
          as: "order_doc",
        },
      },
      { $unwind: "$order_doc" },
      {
        $lookup: {
          from: "users",
          localField: "inspector_id",
          foreignField: "_id",
          as: "inspector_user",
        },
      },
      {
        $addFields: {
          inspector_user: { $arrayElemAt: ["$inspector_user", 0] },
        },
      },
      {
        $project: {
          _id: 0,
          qc_id: "$_id",
          inspection_id: 1,
          order_id: {
            $ifNull: ["$qc_doc.order_meta.order_id", "$order_doc.order_id"],
          },
          vendor: {
            $ifNull: ["$qc_doc.order_meta.vendor", "$order_doc.vendor"],
          },
          brand: {
            $ifNull: ["$qc_doc.order_meta.brand", "$order_doc.brand"],
          },
          item_code: "$qc_doc.item.item_code",
          requested_quantity: 1,
          passed_quantity: 1,
          open_quantity: 1,
          status: 1,
          goods_not_ready: 1,
          remarks: 1,
          inspection_date: 1,
          inspector_name: "$inspector_user.name",
        },
      },
    ]);

    const normalizedRows = dailyRows.map((row) => {
      const inspectionStatus = resolveInspectionRecordStatus({
        goodsNotReady: row?.goods_not_ready,
        explicitStatus: row?.status,
      });
      const isGoodsNotReady = isInspectionStatusMatching(
        inspectionStatus,
        INSPECTION_RECORD_STATUS.GOODS_NOT_READY,
      );

      return {
        qc_id: String(row?.qc_id || "").trim(),
        inspection_id: String(row?.inspection_id || "").trim(),
        order_id: normalizeText(row?.order_id || "") || "N/A",
        vendor: normalizeText(row?.vendor || "") || "N/A",
        brand: normalizeText(row?.brand || "") || "N/A",
        item_code: normalizeText(row?.item_code || "") || "N/A",
        requested_quantity: toNonNegativeNumber(row?.requested_quantity, 0),
        passed_quantity: toNonNegativeNumber(row?.passed_quantity, 0),
        open_quantity: toNonNegativeNumber(row?.open_quantity, 0),
        goods_not_ready: isGoodsNotReady,
        goods_not_ready_reason: getGoodsNotReadyReason(
          row?.goods_not_ready,
          row?.remarks || "",
        ),
        inspector_name: normalizeText(row?.inspector_name || ""),
        inspection_date: normalizeText(row?.inspection_date || ""),
      };
    });

    const brandOptions = normalizeDistinctValues(
      normalizedRows.map((row) => row?.brand || ""),
    );

    const filteredRows = selectedBrand
      ? normalizedRows.filter((row) => row.brand === selectedBrand)
      : normalizedRows;

    const vendorMap = new Map();
    for (const row of filteredRows) {
      const vendorKey = normalizeText(row.vendor).toLowerCase();
      if (!vendorMap.has(vendorKey)) {
        vendorMap.set(vendorKey, {
          vendor: row.vendor,
          items: [],
        });
      }

      const vendorEntry = vendorMap.get(vendorKey);
      vendorEntry.items.push({
        qc_id: row.qc_id,
        inspection_id: row.inspection_id,
        order_id: row.order_id,
        item_code: row.item_code,
        requested_quantity: row.requested_quantity,
        passed_quantity: row.passed_quantity,
        open_quantity: row.open_quantity,
        goods_not_ready: row.goods_not_ready,
        goods_not_ready_reason: row.goods_not_ready_reason,
        inspector_name: row.inspector_name,
        inspection_date: row.inspection_date,
      });
    }

    const vendors = Array.from(vendorMap.values())
      .map((entry) => ({
        vendor: entry.vendor,
        items: [...entry.items].sort((left, right) => {
          const orderCompare = String(left?.order_id || "").localeCompare(
            String(right?.order_id || ""),
          );
          if (orderCompare !== 0) return orderCompare;
          return String(left?.item_code || "").localeCompare(
            String(right?.item_code || ""),
          );
        }),
      }))
      .sort((left, right) =>
        normalizeText(left?.vendor).localeCompare(normalizeText(right?.vendor)),
      );

    return res.status(200).json({
      filters: {
        date: reportDate,
        brand: selectedBrand,
        brand_options: brandOptions,
      },
      summary: {
        vendors_count: vendors.length,
        items_count: filteredRows.length,
      },
      vendors,
    });
  } catch (err) {
    console.error("Daily Order Summary Error:", err);
    return res
      .status(500)
      .json({ message: err.message || "Failed to fetch daily order summary" });
  }
};

const shiftQcRequestForLater = async (req, res) => {
  try {
    const remark = String(req.body?.remark || "").trim();
    const requestHistoryId = String(req.body?.request_history_id || "").trim();
    if (!remark) {
      return res.status(400).json({ message: "Remark is required" });
    }
    if (!mongoose.Types.ObjectId.isValid(requestHistoryId)) {
      return res.status(400).json({ message: "A valid request history id is required" });
    }

    const qc = await QC.findById(req.params.id)
      .populate("inspector")
      .populate({
        path: "order",
        match: applyDataAccessMatch(ACTIVE_ORDER_MATCH, req.user),
        select: "status quantity shipment order_id brand vendor item",
      });

    if (!qc || !qc.order) {
      return res.status(404).json({ message: "QC record not found" });
    }

    const beforeInspectionRecords = await Inspection.find({ qc: qc._id }).lean();
    const beforeQcSnapshot = buildQcEditLogSnapshot(
      qc.toObject(),
      beforeInspectionRecords,
    );
    const latestRequestEntry = resolveLatestRequestEntry(qc.request_history || []);
    if (
      !latestRequestEntry ||
      String(latestRequestEntry?._id || "").trim() !== requestHistoryId
    ) {
      return res.status(409).json({
        message: "Only the latest QC request can be shifted for later",
      });
    }
    if (
      normalizeRequestHistoryStatus(latestRequestEntry?.status) !==
      REQUEST_HISTORY_STATUS.OPEN
    ) {
      return res.status(400).json({
        message: "Only an open QC request can be shifted for later",
      });
    }

    const normalizedRole = normalizeUserRoleKey(req.user?.role);
    const isAdmin = isAdminLikeRole(normalizedRole);
    const isManager = !isAdmin && isManagerLikeRole(normalizedRole);
    const hasElevatedAccess = isAdmin || isManager;
    const currentUserId = String(req.user?._id || req.user?.id || "").trim();
    if (!hasElevatedAccess && normalizedRole !== "qc") {
      return res.status(403).json({
        message: "Only the assigned QC user or a manager can shift this request",
      });
    }
    if (!hasElevatedAccess) {
      const availability = getQcUserLatestRequestAvailability(
        qc,
        beforeInspectionRecords,
        { currentUserId },
      );
      if (!availability.isAvailable) {
        return res.status(availability.statusCode || 403).json({
          message: availability.reason,
        });
      }
    }

    const currentInspection = await Inspection.findOne({
      qc: qc._id,
      request_history_id: latestRequestEntry._id,
    }).sort({ createdAt: -1 });
    if (
      currentInspection &&
      hasInspectionRecordActivity({
        checked: currentInspection?.checked,
        passed: currentInspection?.passed,
        rejected: currentInspection?.rejected,
        vendorOffered: currentInspection?.vendor_offered,
        labelsAdded: currentInspection?.labels_added,
        labelRanges: currentInspection?.label_ranges,
        goodsNotReady: currentInspection?.goods_not_ready,
        status: currentInspection?.status,
      })
    ) {
      return res.status(409).json({
        message:
          "This request already has inspection activity and cannot be shifted for later",
      });
    }

    const requestDate = toISODateString(
      latestRequestEntry?.request_date || qc?.request_date,
    );
    const requestDeadline = latestRequestEntry?.deadline
      ? new Date(latestRequestEntry.deadline)
      : buildShiftedRequestDeadline(requestDate);
    if (
      !requestDate ||
      !requestDeadline ||
      Number.isNaN(requestDeadline.getTime())
    ) {
      return res.status(400).json({
        message: "The shifted request deadline could not be calculated",
      });
    }
    if (Date.now() >= requestDeadline.getTime()) {
      return res.status(409).json({
        message: "The shifted QC request deadline has expired",
      });
    }

    const inspectorId = String(
      latestRequestEntry?.inspector?._id ||
        latestRequestEntry?.inspector ||
        qc?.inspector?._id ||
        qc?.inspector ||
        "",
    ).trim();
    if (!mongoose.Types.ObjectId.isValid(inspectorId)) {
      return res.status(400).json({
        message: "The QC request does not have a valid inspector",
      });
    }

    const requestedQuantity = toNonNegativeNumber(
      latestRequestEntry?.quantity_requested,
      0,
    );
    if (requestedQuantity <= 0) {
      return res.status(400).json({
        message: "The QC request does not have a quantity to shift",
      });
    }

    const auditTimestamp = new Date();
    const actionDate = toISODateString(auditTimestamp);
    const inspectionSizeSource =
      currentInspection ||
      (await findInspectionSizeSourceForQc(qc, null, req.user));
    await upsertInspectionRecordForRequest({
      qcDoc: qc,
      inspectorId,
      requestDate,
      requestHistoryId: latestRequestEntry._id,
      requestedQuantity,
      inspectionDate: actionDate,
      remarks: remark,
      createdBy: req.user._id,
      auditUser: req.user,
      addRejected: 0,
      explicitStatus: INSPECTION_RECORD_STATUS.SHIFTED_FOR_LATER,
      allowRequestedDateFallback: false,
      currentSizeSource: inspectionSizeSource,
      restrictToInspectorId: normalizedRole === "qc" ? currentUserId : "",
    });

    latestRequestEntry.status = REQUEST_HISTORY_STATUS.SHIFTED_FOR_LATER;
    latestRequestEntry.remarks = remark;
    stampRequestHistoryEntry(latestRequestEntry, {
      user: req.user,
      updatedAt: auditTimestamp,
    });

    qc.request_history.push({
      request_date: requestDate,
      request_type: normalizeQcRequestType(
        latestRequestEntry?.request_type || qc?.request_type,
      ),
      quantity_requested: requestedQuantity,
      inspector: inspectorId,
      is_first_inspection: latestRequestEntry?.is_first_inspection === true,
      status: REQUEST_HISTORY_STATUS.OPEN,
      remarks: "",
      deadline: requestDeadline,
      createdBy: req.user._id,
      updatedAt: auditTimestamp,
      updated_by: buildAuditActor(req.user),
    });
    const followUpRequest = qc.request_history[qc.request_history.length - 1];
    await upsertInspectionRecordForRequest({
      qcDoc: qc,
      inspectorId,
      requestDate,
      requestHistoryId: followUpRequest?._id || null,
      requestedQuantity,
      inspectionDate: actionDate,
      remarks: "",
      createdBy: req.user._id,
      auditUser: req.user,
      addRejected: 0,
      allowRequestedDateFallback: false,
      currentSizeSource: inspectionSizeSource,
    });

    const refreshedInspectionRecords = await Inspection.find({ qc: qc._id }).lean();
    syncQcCurrentRequestFieldsFromHistory(qc, refreshedInspectionRecords);
    syncQcRequestHistoryStatuses(qc, refreshedInspectionRecords, {
      user: req.user,
      updatedAt: auditTimestamp,
    });
    qc.last_inspected_date = actionDate;
    qc.updated_by = buildAuditActor(req.user);
    await qc.save();

    const afterInspectionRecords = await Inspection.find({ qc: qc._id }).lean();
    await createQcEditLog({
      reqUser: req.user,
      qcDoc: qc,
      beforeSnapshot: beforeQcSnapshot,
      afterSnapshot: buildQcEditLogSnapshot(qc.toObject(), afterInspectionRecords),
      operationType: "qc_shift_for_later",
      extraRemarks: [
        `QC request shifted for later until ${requestDeadline.toISOString()}.`,
      ],
    });

    return res.status(200).json({
      message: "QC request shifted for later",
      data: qc,
    });
  } catch (err) {
    if (
      typeof err?.hasErrorLabel === "function" &&
      err.hasErrorLabel("TransientTransactionError")
    ) {
      throw err;
    }
    if (
      err?.name === "VersionError" ||
      isTransactionUnsupportedError(err)
    ) {
      throw err;
    }
    return res
      .status(400)
      .json({ message: err.message || "Failed to shift QC request for later" });
  }
};

exports.markShiftedForLater = async (req, res) =>
  runTransactionalController({
    connection: mongoose.connection,
    handler: shiftQcRequestForLater,
    req,
    res,
  });

const markGoodsNotReady = async (req, res) => {
  const uploadedImageKeys = [];
  const preparedUploads = [];
  try {
    const reason = String(req.body?.reason || "").trim();
    if (!reason) {
      return res.status(400).json({ message: "Reason is required" });
    }

    const qc = await QC.findById(req.params.id)
      .populate("inspector")
      .populate({
        path: "order",
        match: applyDataAccessMatch(ACTIVE_ORDER_MATCH, req.user),
        select: "status quantity shipment order_id brand vendor",
      });

    if (!qc || !qc.order) {
      return res.status(404).json({ message: "QC record not found" });
    }
    const beforeInspectionRecords = await Inspection.find({ qc: qc._id }).lean();
    const beforeQcSnapshot = buildQcEditLogSnapshot(
      qc.toObject(),
      beforeInspectionRecords,
    );

    const normalizedRole = normalizeUserRoleKey(req.user?.role);
    const isAdmin = isAdminLikeRole(normalizedRole);
    const isManager = !isAdmin && isManagerLikeRole(normalizedRole);
    const hasElevatedAccess = isAdmin || isManager;
    const currentUserId = String(req.user?._id || req.user?.id || "").trim();

    const latestRequestEntry = resolveLatestRequestEntry(
      qc?.request_history || [],
    );
    const imageUploadIntentId = normalizeText(
      req.body?.image_upload_intent_id || req.body?.imageUploadIntentId,
    );
    if (!validateCurrentRequest(req, res, latestRequestEntry)) return;
    const latestRequestedQuantity = resolveRequestedQuantityFromQc(qc);
    const hasQcRequest =
      (Array.isArray(qc?.request_history) && qc.request_history.length > 0) ||
      latestRequestedQuantity > 0;

    if (!hasQcRequest) {
      return res.status(400).json({
        message: "QC is not requested yet. Align QC request before updating.",
      });
    }

    let qcUserRequestAvailability = null;
    if (!hasElevatedAccess && normalizedRole === "qc") {
      qcUserRequestAvailability = getQcUserLatestRequestAvailability(
        qc,
        beforeInspectionRecords,
        { currentUserId },
      );
      if (!qcUserRequestAvailability.isAvailable) {
        return res
          .status(qcUserRequestAvailability.statusCode || 403)
          .json({
            message: qcUserRequestAvailability.reason,
          });
      }
    }

    const inspectionInspectorId = normalizedRole === "qc"
      ? currentUserId
      : qc?.inspector?._id
        ? qc.inspector._id
        : qc.inspector;
    if (!inspectionInspectorId) {
      return res.status(400).json({
        message: "Inspector is required before marking goods not ready",
      });
    }

    const inspectionDate = toISODateString(new Date());
    if (!inspectionDate) {
      return res
        .status(500)
        .json({ message: "Failed to resolve inspection date" });
    }

    const requestedDateForRecordRaw = String(
      latestRequestEntry?.request_date || qc.request_date || inspectionDate,
    ).trim();
    const requestedDateForRecord = toISODateString(requestedDateForRecordRaw);
    if (!requestedDateForRecord) {
      return res.status(400).json({
        message: "request_date is invalid for inspection records",
      });
    }

    const requestedQuantityForRecord = latestRequestedQuantity;
    const inspectionSizeSource = await findInspectionSizeSourceForQc(qc, null, req.user);
    const imageFiles = flattenUploadedFiles(req.files);
    const goodsNotReadyUploadIntent = imageUploadIntentId
      ? await getOpenIntent({
          intentId: imageUploadIntentId,
          user: req.user,
          qcId: String(qc._id),
          operation: "goods_not_ready",
          imageType: "goods_not_ready_images",
          requireUnboundInspection: true,
          requestHistoryId: String(latestRequestEntry?._id || ""),
        })
      : null;
    if (imageFiles.length > 0 && !isWasabiConfigured()) {
      return res.status(503).json({
        message: "Wasabi storage is not configured for goods-not-ready images",
      });
    }

    const inspectionRecord = await upsertInspectionRecordForRequest({
      qcDoc: qc,
      inspectorId: inspectionInspectorId,
      requestDate: requestedDateForRecord,
      requestHistoryId: latestRequestEntry?._id || null,
      requestedQuantity: requestedQuantityForRecord,
      inspectionDate,
      remarks: reason,
      createdBy: req.user._id,
      auditUser: req.user,
      addChecked: 0,
      addPassed: 0,
      addRejected: 0,
      addProvision: 0,
      appendLabelRanges: [],
      appendLabels: [],
      replaceCbmSnapshot: false,
      goodsNotReady: {
        ready: true,
        reason,
      },
      currentSizeSource: inspectionSizeSource,
      restrictToInspectorId:
        normalizedRole === "qc" && !hasElevatedAccess ? currentUserId : "",
    });
    if (!hasElevatedAccess && normalizedRole === "qc" && inspectionRecord) {
      const currentUpdateCount = Number(
        qcUserRequestAvailability?.currentUpdateCount || 0,
      );
      inspectionRecord.qc_update_count = currentUpdateCount + 1;
      inspectionRecord.qc_update_window_started_at =
        currentUpdateCount > 0
          ? qcUserRequestAvailability.windowStartedAt
          : new Date();
      await inspectionRecord.save();
    }
    const existingGoodsNotReadyImages = Array.isArray(
      inspectionRecord?.goods_not_ready_images,
    )
      ? inspectionRecord.goods_not_ready_images
      : [];
    const intentImageCount = Array.isArray(goodsNotReadyUploadIntent?.images)
      ? goodsNotReadyUploadIntent.images.length
      : 0;
    if (existingGoodsNotReadyImages.length + imageFiles.length + intentImageCount > 10) {
      return res.status(400).json({
        message: `Goods-not-ready images are limited to 10. This inspection already has ${existingGoodsNotReadyImages.length}.`,
      });
    }

    const uploadedAt = new Date();
    const uploadedBy = buildAuditActor(req.user);
    const goodsNotReadyImages = [];
    for (const [index, imageFile] of imageFiles.entries()) {
      const fallbackOriginalName = `${normalizeText(
        qc?.order_meta?.order_id || qc?._id || "qc",
      )}-goods-not-ready-${index + 1}${
        path.extname(String(imageFile?.originalname || "")).toLowerCase() || ".jpg"
      }`;
      const preparedUpload = await prepareSingleQcImageUpload({
        file: imageFile,
        fallbackOriginalName,
      });
      preparedUploads.push(preparedUpload);
      const uploadResult = await uploadPreparedQcImage({
        preparedUpload,
        folder: "qc-goods-not-ready-images",
      });
      if (uploadResult?.key) uploadedImageKeys.push(uploadResult.key);
      goodsNotReadyImages.push(buildStoredQcImageEntry({
        uploadResult,
        hash: preparedUpload.hash,
        comment: reason,
        uploadedAt,
        uploadedBy,
      }));
    }
    if (goodsNotReadyUploadIntent) {
      goodsNotReadyImages.push(
        ...addIntentImagesToInspection({
          intent: goodsNotReadyUploadIntent,
          inspection: { goods_not_ready_images: [] },
          replace: true,
        }),
      );
    }

    qc.last_inspected_date = inspectionDate;
    qc.remarks = reason;
    qc.updated_by = buildAuditActor(req.user);
    if (goodsNotReadyImages.length > 0) {
      inspectionRecord.goods_not_ready_images = [
        ...existingGoodsNotReadyImages,
        ...goodsNotReadyImages,
      ];
      inspectionRecord.updated_by = buildAuditActor(req.user);
      await inspectionRecord.save();
    }
    if (goodsNotReadyUploadIntent) {
      await commitImageUploadIntent({ intent: goodsNotReadyUploadIntent });
    }

    if (latestRequestEntry && inspectionRecord) {
      latestRequestEntry.status = "inspected";
      stampRequestHistoryEntry(latestRequestEntry, {
        user: req.user,
      });
    }

    await qc.save();

    const afterInspectionRecords = await Inspection.find({ qc: qc._id }).lean();
    await createQcEditLog({
      reqUser: req.user,
      qcDoc: qc,
      beforeSnapshot: beforeQcSnapshot,
      afterSnapshot: buildQcEditLogSnapshot(qc.toObject(), afterInspectionRecords),
      operationType: "qc_goods_not_ready",
      extraRemarks: ["Goods-not-ready inspection recorded."],
    });

    try {
      await upsertItemFromQc(qc);
    } catch (itemSyncError) {
      console.error("Item sync after goods-not-ready update failed:", {
        qcId: qc?._id,
        error: itemSyncError?.message || String(itemSyncError),
      });
    }

    return res.status(200).json({
      message: "Goods marked as not ready",
      data: qc,
    });
  } catch (err) {
    await Promise.allSettled(
      uploadedImageKeys.map((key) => deleteObject(key)),
    );
    console.error("Goods Not Ready Error:", err);
    return res
      .status(400)
      .json({ message: err.message || "Failed to mark goods not ready" });
  } finally {
    await cleanupLocalQcImageFiles([
      ...flattenUploadedFiles(req.files).map((file) => file?.path),
      ...preparedUploads.flatMap((upload) => upload?.cleanupPaths || []),
    ]);
  }
};

exports.markGoodsNotReady = async (req, res) =>
  runTransactionalController({
    connection: mongoose.connection,
    handler: markGoodsNotReady,
    req,
    res,
  });

const rejectAllQc = async (req, res) => {
  let uploadedImageKey = "";
  let shouldCleanupUploadedImage = false;
  let preparedUpload = null;

  try {
    const reason = String(req.body?.reason || "").trim();
    if (!reason) {
      return res.status(400).json({ message: "Reason is required" });
    }

    const imageUploadIntentId = normalizeText(
      req.body?.image_upload_intent_id || req.body?.imageUploadIntentId,
    );
    const imageFile = req.file;
    if (!imageUploadIntentId && (!imageFile || !normalizeText(imageFile.path))) {
      return res.status(400).json({ message: "One rejection image is required" });
    }

    if (!imageUploadIntentId && !isWasabiConfigured()) {
      return res.status(503).json({
        message: "Wasabi storage is not configured for rejected images",
      });
    }

    const qc = await QC.findById(req.params.id)
      .populate("inspector")
      .populate({
        path: "order",
        match: applyDataAccessMatch(ACTIVE_ORDER_MATCH, req.user),
      });

    if (!qc || !qc.order) {
      return res.status(404).json({ message: "QC record not found" });
    }

    const beforeInspectionRecords = await Inspection.find({ qc: qc._id }).lean();
    const beforeQcSnapshot = buildQcEditLogSnapshot(
      qc.toObject(),
      beforeInspectionRecords,
    );
    const beforeOrderSnapshot = buildOrderAuditSnapshotForQc(qc?.order || null);

    const normalizedRole = normalizeUserRoleKey(req.user?.role);
    const isAdmin = isAdminLikeRole(normalizedRole);
    const isManager = !isAdmin && isManagerLikeRole(normalizedRole);
    const hasElevatedAccess = isAdmin || isManager;
    const currentUserId = String(req.user?._id || req.user?.id || "").trim();

    const latestRequestEntry = resolveLatestRequestEntry(
      qc?.request_history || [],
    );
    if (!validateCurrentRequest(req, res, latestRequestEntry)) return;
    const latestRequestedQuantity = resolveRequestedQuantityFromQc(qc);
    const hasQcRequest =
      (Array.isArray(qc?.request_history) && qc.request_history.length > 0) ||
      latestRequestedQuantity > 0;

    if (!hasQcRequest || !latestRequestEntry) {
      return res.status(400).json({
        message: "QC request history is required before rejecting all",
      });
    }
    const rejectAllUploadIntent = imageUploadIntentId
      ? await getOpenIntent({
          intentId: imageUploadIntentId,
          user: req.user,
          qcId: String(qc._id),
          operation: "reject_all",
          imageType: "rejected_images",
          requireUnboundInspection: true,
          requestHistoryId: String(latestRequestEntry._id),
        })
      : null;

    let qcUserRequestAvailability = null;
    if (!hasElevatedAccess && normalizedRole === "qc") {
      qcUserRequestAvailability = getQcUserLatestRequestAvailability(
        qc,
        beforeInspectionRecords,
        { currentUserId },
      );
      if (!qcUserRequestAvailability.isAvailable) {
        return res
          .status(qcUserRequestAvailability.statusCode || 403)
          .json({
            message: qcUserRequestAvailability.reason,
          });
      }
    }

    const inspectionInspectorId = normalizedRole === "qc"
      ? currentUserId
      : qc?.inspector?._id
        ? qc.inspector._id
        : qc.inspector;
    if (!inspectionInspectorId) {
      return res.status(400).json({
        message: "Inspector is required before rejecting this QC request",
      });
    }

    const requestedQuantityForRecord = toNonNegativeNumber(
      latestRequestedQuantity,
      0,
    );
    if (requestedQuantityForRecord <= 0) {
      return res.status(400).json({
        message: "Latest request quantity must be greater than 0",
      });
    }

    const inspectionDate = toISODateString(new Date());
    if (!inspectionDate) {
      return res
        .status(500)
        .json({ message: "Failed to resolve rejection date" });
    }

    const requestedDateForRecord = toISODateString(
      latestRequestEntry?.request_date || qc?.request_date || inspectionDate,
    );
    if (!requestedDateForRecord) {
      return res.status(400).json({
        message: "request_date is invalid for inspection records",
      });
    }

    let nextRejectedImageEntry = null;
    if (rejectAllUploadIntent) {
      nextRejectedImageEntry = rejectAllUploadIntent.images[0];
    } else {
      const fallbackOriginalName = `${normalizeText(
        qc?.order_meta?.order_id || qc?._id || "qc",
      )}-rejected${path.extname(String(imageFile?.originalname || "")).toLowerCase() || ".jpg"}`;
      preparedUpload = await prepareSingleQcImageUpload({
        file: imageFile,
        fallbackOriginalName,
      });
      const uploadResult = await uploadPreparedQcImage({
        preparedUpload,
        folder: "qc-rejected-images",
      });
      uploadedImageKey = normalizeText(uploadResult?.key || "");
      shouldCleanupUploadedImage = Boolean(uploadedImageKey);
      nextRejectedImageEntry = buildStoredQcImageEntry({
        uploadResult,
        hash: preparedUpload.hash,
        comment: reason,
        uploadedAt: new Date(),
        uploadedBy: buildAuditActor(req.user),
      });
    }
    let previousRejectedImageKey = "";
    const inspectionSizeSource = await findInspectionSizeSourceForQc(qc, null, req.user);
    const inspectionSizeSnapshot = buildInspectionSizeSnapshot({
      qcDoc: qc,
      currentSource: inspectionSizeSource,
    });
    const inspectionBarcodeSnapshot = buildInspectionBarcodeSnapshotFromQc(qc);

    const requestHistoryId = latestRequestEntry?._id || null;
    let inspectionRecord = await findInspectionForRequest({
      qcId: qc._id,
      requestHistoryId,
      inspectorId: inspectionInspectorId,
      requestDate: requestedDateForRecord,
      restrictToInspectorId: normalizedRole === "qc" && !hasElevatedAccess ? currentUserId : "",
    });

    if (!inspectionRecord) {
      inspectionRecord = new Inspection({
        qc: qc._id,
        inspector: inspectionInspectorId,
        inspection_date: inspectionDate,
        status: INSPECTION_RECORD_STATUS.REJECTED,
        request_history_id: requestHistoryId || null,
        requested_date: requestedDateForRecord,
        vendor_requested: requestedQuantityForRecord,
        vendor_offered: requestedQuantityForRecord,
        checked: requestedQuantityForRecord,
        passed: 0,
        rejected: requestedQuantityForRecord,
        pending_after: 0,
        cbm: buildNormalizedCbmSnapshot(qc?.cbm),
        ...inspectionBarcodeSnapshot,
        inspected_item_sizes: inspectionSizeSnapshot.inspected_item_sizes,
        inspected_box_sizes: inspectionSizeSnapshot.inspected_box_sizes,
        inspected_box_mode: inspectionSizeSnapshot.inspected_box_mode,
        kd: Boolean(
          inspectionSizeSource?.kd ??
            inspectionSizeSource?.inspected_k_d ??
            inspectionSizeSource?.pis_k_d,
        ),
        label_ranges: [],
        labels_added: [],
        goods_not_ready: {
          ready: false,
          reason: "",
        },
        remarks: reason,
        createdBy: req.user._id,
        updated_by: buildAuditActor(req.user),
      });
    } else {
      inspectionRecord.inspector = inspectionInspectorId;
      inspectionRecord.request_history_id =
        requestHistoryId || inspectionRecord.request_history_id || null;
      inspectionRecord.requested_date = requestedDateForRecord;
      inspectionRecord.inspection_date = inspectionDate;
      inspectionRecord.vendor_requested = requestedQuantityForRecord;
      inspectionRecord.vendor_offered = requestedQuantityForRecord;
      inspectionRecord.checked = requestedQuantityForRecord;
      inspectionRecord.passed = 0;
      inspectionRecord.rejected = requestedQuantityForRecord;
      inspectionRecord.status = INSPECTION_RECORD_STATUS.REJECTED;
      inspectionRecord.barcode = inspectionBarcodeSnapshot.barcode;
      inspectionRecord.master_barcode = inspectionBarcodeSnapshot.master_barcode;
      inspectionRecord.inner_barcode = inspectionBarcodeSnapshot.inner_barcode;
      inspectionRecord.inspected_item_sizes =
        inspectionSizeSnapshot.inspected_item_sizes;
      inspectionRecord.inspected_box_sizes =
        inspectionSizeSnapshot.inspected_box_sizes;
      inspectionRecord.inspected_box_mode =
        inspectionSizeSnapshot.inspected_box_mode;
      inspectionRecord.kd = Boolean(
        inspectionSizeSource?.kd ??
          inspectionSizeSource?.inspected_k_d ??
          inspectionSizeSource?.pis_k_d,
      );
      inspectionRecord.goods_not_ready = {
        ready: false,
        reason: "",
      };
      inspectionRecord.remarks = reason;
      inspectionRecord.updated_by = buildAuditActor(req.user);
    }

    previousRejectedImageKey = normalizeText(
      inspectionRecord?.rejected_image?.key || "",
    );
    if (rejectAllUploadIntent) {
      addIntentImagesToInspection({
        intent: rejectAllUploadIntent,
        inspection: inspectionRecord,
        replace: true,
      });
      inspectionRecord.rejected_image = null;
    } else {
      inspectionRecord.rejected_image = nextRejectedImageEntry;
    }
    if (!hasElevatedAccess && normalizedRole === "qc") {
      const currentUpdateCount = Number(
        qcUserRequestAvailability?.currentUpdateCount || 0,
      );
      inspectionRecord.qc_update_count = currentUpdateCount + 1;
      inspectionRecord.qc_update_window_started_at =
        currentUpdateCount > 0
          ? qcUserRequestAvailability.windowStartedAt
          : new Date();
    }
    await inspectionRecord.save();
    if (rejectAllUploadIntent) {
      await commitImageUploadIntent({ intent: rejectAllUploadIntent });
    }

    qc.inspection_record = Array.isArray(qc.inspection_record)
      ? qc.inspection_record
      : [];
    if (
      !qc.inspection_record.some(
        (entry) => String(entry) === String(inspectionRecord._id),
      )
    ) {
      qc.inspection_record.push(inspectionRecord._id);
    }

    let afterInspectionRecords = await Inspection.find({ qc: qc._id }).lean();
    recalculateQcAggregateQuantities(qc, afterInspectionRecords);

    const nextPendingAfter = toNonNegativeNumber(qc?.quantities?.pending, 0);
    if (toNonNegativeNumber(inspectionRecord.pending_after, 0) !== nextPendingAfter) {
      inspectionRecord.pending_after = nextPendingAfter;
      inspectionRecord.updated_by = buildAuditActor(req.user);
      await inspectionRecord.save();
      afterInspectionRecords = await Inspection.find({ qc: qc._id }).lean();
    }

    latestRequestEntry.status = REQUEST_HISTORY_STATUS.REJECTED;
    latestRequestEntry.remarks = reason;
    stampRequestHistoryEntry(latestRequestEntry, {
      user: req.user,
    });

    syncQcRequestHistoryStatuses(qc, afterInspectionRecords, {
      user: req.user,
    });
    syncQcCurrentRequestFieldsFromHistory(qc, afterInspectionRecords);

    qc.last_inspected_date = inspectionDate;
    qc.remarks = reason;
    qc.updated_by = buildAuditActor(req.user);

    if (qc?.order) {
      applyQcOrderStatus(qc, qc.order);
      qc.order.updated_by = buildAuditActor(req.user);
    }

    await qc.save();
    shouldCleanupUploadedImage = false;
    if (qc?.order) {
      await applyQcOrderPoCbm(qc.order);
      await qc.order.save();
    }

    await createQcEditLog({
      reqUser: req.user,
      qcDoc: qc,
      beforeSnapshot: beforeQcSnapshot,
      afterSnapshot: buildQcEditLogSnapshot(qc.toObject(), afterInspectionRecords),
      operationType: "qc_reject_all",
      extraRemarks: ["Latest request marked as rejected with a rejection image."],
    });

    if (qc?.order) {
      await createOrderEditLogFromQc({
        reqUser: req.user,
        orderDoc: qc.order,
        beforeSnapshot: beforeOrderSnapshot,
        afterSnapshot: buildOrderAuditSnapshotForQc(qc.order),
        extraRemarks: ["Order updated from QC reject-all flow."],
      });
    }

    if (
      previousRejectedImageKey &&
      previousRejectedImageKey !== uploadedImageKey
    ) {
      await deleteObject(previousRejectedImageKey).catch(() => undefined);
    }

    try {
      await upsertItemFromQc(qc);
    } catch (itemSyncError) {
      console.error("Item sync after reject-all update failed:", {
        qcId: qc?._id,
        error: itemSyncError?.message || String(itemSyncError),
      });
    }

    return res.status(200).json({
      message: "QC request rejected successfully",
      data: {
        qc_id: qc._id,
        inspection_id: inspectionRecord._id,
      },
    });
  } catch (err) {
    if (shouldCleanupUploadedImage && uploadedImageKey) {
      await deleteObject(uploadedImageKey).catch(() => undefined);
    }

    console.error("Reject All QC Error:", err);
    return res.status(400).json({
      message: err?.message || "Failed to reject this QC request",
    });
  } finally {
    await cleanupLocalQcImageFiles(preparedUpload?.cleanupPaths || [req.file?.path]);
  }
};

exports.rejectAllQc = async (req, res) =>
  runTransactionalController({
    connection: mongoose.connection,
    handler: rejectAllQc,
    req,
    res,
  });

exports.transferQcRequest = async (req, res) => {
  try {
    const qcId = String(req.params.id || "").trim();
    const targetInspectorId = String(
      req.body?.inspector_id || req.body?.inspector || "",
    ).trim();
    const requestHistoryIds = [
      ...new Set(
        (Array.isArray(req.body?.request_history_ids)
          ? req.body.request_history_ids
          : [req.body?.request_history_id]
        )
          .map((value) => String(value || "").trim())
          .filter(Boolean),
      ),
    ];

    if (!mongoose.Types.ObjectId.isValid(qcId)) {
      return res.status(400).json({ message: "Invalid QC id" });
    }
    if (!mongoose.Types.ObjectId.isValid(targetInspectorId)) {
      return res.status(400).json({ message: "A valid target inspector is required" });
    }
    if (requestHistoryIds.length !== 1) {
      return res.status(400).json({
        message: "Select exactly one request history row to transfer",
      });
    }

    const qc = await QC.findById(qcId)
      .populate("inspector", "name email role")
      .populate("request_history.inspector", "name email role")
      .populate({
        path: "order",
        match: applyDataAccessMatch(ACTIVE_ORDER_MATCH, req.user),
        select: "status quantity shipment order_id brand vendor",
      });

    if (!qc || !qc.order) {
      return res.status(404).json({ message: "QC record not found" });
    }

    const beforeInspectionRecords = await Inspection.find({ qc: qc._id }).lean();
    const beforeQcSnapshot = buildQcEditLogSnapshot(
      qc.toObject(),
      beforeInspectionRecords,
    );
    const beforeOrderSnapshot = buildOrderAuditSnapshotForQc(qc?.order);
    const targetInspector = await User.findById(targetInspectorId).select(
      "name email role",
    );

    if (!targetInspector) {
      return res.status(404).json({ message: "Target inspector not found" });
    }

    if (String(targetInspector?.role || "").trim().toLowerCase() !== "qc") {
      return res.status(400).json({ message: "Selected user is not a QC inspector" });
    }

    const firstInspectionPolicy = await getFirstInspectionAlignmentPolicy(
      qc?.order?.item?.item_code || qc?.item?.item_code,
    );
    const assignmentError = getFirstInspectionAssignmentError(
      firstInspectionPolicy,
      targetInspectorId,
    );
    if (assignmentError) {
      return res.status(assignmentError.status).json({
        code: assignmentError.code,
        message: assignmentError.message,
      });
    }

    const selectedRequestHistoryId = requestHistoryIds[0];
    const requestEntry = Array.isArray(qc.request_history)
      ? qc.request_history.find(
          (entry) => String(entry?._id || "").trim() === selectedRequestHistoryId,
        )
      : null;

    if (!requestEntry) {
      return res.status(404).json({ message: "Selected request history row not found" });
    }

    const selectedRequestStatus = normalizeRequestHistoryStatus(
      requestEntry?.status || REQUEST_HISTORY_STATUS.OPEN,
    );
    const latestRequestEntry = resolveLatestRequestEntry(qc.request_history || []);
    const latestRequestHistoryId = String(latestRequestEntry?._id || "").trim();

    if (String(requestEntry?._id || "").trim() !== latestRequestHistoryId) {
      return res.status(400).json({
        message: "Only the latest QC request can be transferred",
      });
    }

    if (selectedRequestStatus === REQUEST_HISTORY_STATUS.TRANSFERRED) {
      return res.status(400).json({ message: "This request is already transferred" });
    }

    if (selectedRequestStatus === REQUEST_HISTORY_STATUS.REJECTED) {
      return res.status(400).json({ message: "Rejected requests cannot be transferred" });
    }

    if (selectedRequestStatus !== REQUEST_HISTORY_STATUS.OPEN) {
      return res.status(400).json({
        message: "Only open QC requests can be transferred",
      });
    }

    const currentRequestInspectorId = String(
      requestEntry?.inspector?._id || requestEntry?.inspector || "",
    ).trim();
    if (currentRequestInspectorId && currentRequestInspectorId === targetInspectorId) {
      return res.status(400).json({
        message: "Select a different inspector for transfer",
      });
    }

    const latestInspection = await Inspection.findOne({
      qc: qc._id,
      request_history_id: requestEntry._id,
    }).sort({ createdAt: -1 });

    let latestInspectionStatus = INSPECTION_RECORD_STATUS.PENDING;
    if (latestInspection) {
      latestInspectionStatus = resolveInspectionRecordStatus({
        checked: latestInspection?.checked,
        goodsNotReady: latestInspection?.goods_not_ready,
        explicitStatus: latestInspection?.status,
      });
      if (
        normalizeInspectionStatus(latestInspectionStatus) ===
        normalizeInspectionStatus(INSPECTION_RECORD_STATUS.TRANSFERRED)
      ) {
        return res.status(400).json({
          message: "The latest inspection record is already transferred",
        });
      }

      if (
        normalizeInspectionStatus(latestInspectionStatus) ===
        normalizeInspectionStatus(INSPECTION_RECORD_STATUS.REJECTED)
      ) {
        return res.status(400).json({
          message: "Rejected requests cannot be transferred",
        });
      }

      const latestInspectionHasActivity = hasInspectionRecordActivity({
        checked: latestInspection?.checked,
        passed: latestInspection?.passed,
        rejected: latestInspection?.rejected,
        vendorOffered: latestInspection?.vendor_offered,
        labelsAdded: latestInspection?.labels_added,
        labelRanges: latestInspection?.label_ranges,
        goodsNotReady: latestInspection?.goods_not_ready,
        status: latestInspectionStatus,
      });
      if (latestInspectionHasActivity) {
        return res.status(400).json({
          message: "This request has already been worked on and cannot be transferred",
        });
      }
    }

    const requestedQuantity = toNonNegativeNumber(
      requestEntry?.quantity_requested,
      0,
    );
    const pendingQuantity = Math.max(
      toNonNegativeNumber(latestInspection?.pending_after, 0),
      Math.max(
        0,
        requestedQuantity - toNonNegativeNumber(latestInspection?.passed, 0),
      ),
    );

    if (pendingQuantity <= 0) {
      return res.status(400).json({
        message: "No pending quantity is available to transfer",
      });
    }

    const auditTimestamp = new Date();
    const transferDate = toISODateString(auditTimestamp);
    if (!transferDate) {
      return res.status(500).json({ message: "Failed to resolve transfer date" });
    }

    const targetInspectorName = normalizeText(targetInspector?.name || "Selected Inspector");
    const previousInspectorName = normalizeText(
      requestEntry?.inspector?.name || qc?.inspector?.name || "",
    );
    const transferNote = `Transferred to ${targetInspectorName}`;
    const newRequestRemarks = previousInspectorName
      ? `Transferred from ${previousInspectorName}`
      : "";

    if (latestInspection) {
      latestInspection.status = INSPECTION_RECORD_STATUS.TRANSFERRED;
      latestInspection.inspection_date = transferDate;
      latestInspection.remarks = transferNote;
      const inspectionBarcodeSnapshot = buildInspectionBarcodeSnapshotFromQc(qc);
      latestInspection.barcode = inspectionBarcodeSnapshot.barcode;
      latestInspection.master_barcode = inspectionBarcodeSnapshot.master_barcode;
      latestInspection.inner_barcode = inspectionBarcodeSnapshot.inner_barcode;
      latestInspection.updated_by = buildAuditActor(req.user);
      await latestInspection.save();
    }

    requestEntry.status = REQUEST_HISTORY_STATUS.TRANSFERRED;
    requestEntry.remarks = transferNote;
    stampRequestHistoryEntry(requestEntry, {
      user: req.user,
      updatedAt: auditTimestamp,
    });

    qc.request_history = Array.isArray(qc.request_history) ? qc.request_history : [];
    qc.request_history.push({
      request_date: transferDate,
      request_type: normalizeQcRequestType(
        requestEntry?.request_type || qc?.request_type,
      ),
      quantity_requested: pendingQuantity,
      inspector: targetInspectorId,
      is_first_inspection: firstInspectionPolicy.first_inspection,
      status: REQUEST_HISTORY_STATUS.OPEN,
      remarks: newRequestRemarks,
      createdBy: req.user._id,
      updatedAt: auditTimestamp,
      updated_by: buildAuditActor(req.user),
    });

    const targetRequestEntry = qc.request_history[qc.request_history.length - 1];
    const targetInspectionRecord = await Inspection.create({
      qc: qc._id,
      inspector: targetInspectorId,
      inspection_date: transferDate,
      status: INSPECTION_RECORD_STATUS.PENDING,
      request_history_id: targetRequestEntry?._id || null,
      requested_date: transferDate,
      vendor_requested: pendingQuantity,
      vendor_offered: 0,
      checked: 0,
      passed: 0,
      rejected: 0,
      pending_after: pendingQuantity,
      cbm: buildNormalizedCbmSnapshot(qc?.cbm),
      ...buildInspectionBarcodeSnapshotFromQc(qc),
      label_ranges: [],
      labels_added: [],
      remarks: newRequestRemarks,
      createdBy: req.user._id,
      updated_by: buildAuditActor(req.user),
    });

    qc.inspection_record = Array.isArray(qc.inspection_record)
      ? qc.inspection_record
      : [];
    if (
      !qc.inspection_record.some(
        (entry) => String(entry) === String(targetInspectionRecord._id),
      )
    ) {
      qc.inspection_record.push(targetInspectionRecord._id);
    }

    const refreshedInspectionRecords = await Inspection.find({ qc: qc._id }).lean();
    recalculateQcAggregateQuantities(qc, refreshedInspectionRecords);
    qc.labels = normalizeLabels(
      refreshedInspectionRecords.flatMap((record) =>
        Array.isArray(record?.labels_added) ? record.labels_added : [],
      ),
    );
    syncQcCurrentRequestFieldsFromHistory(qc, refreshedInspectionRecords);
    syncQcRequestHistoryStatuses(qc, refreshedInspectionRecords, {
      user: req.user,
      updatedAt: auditTimestamp,
    });
    const transferredRequestEntry = qc.request_history.find(
      (entry) => String(entry?._id || "").trim() === selectedRequestHistoryId,
    );
    if (transferredRequestEntry) {
      transferredRequestEntry.status = REQUEST_HISTORY_STATUS.TRANSFERRED;
      transferredRequestEntry.remarks = transferNote;
      stampRequestHistoryEntry(transferredRequestEntry, {
        user: req.user,
        updatedAt: auditTimestamp,
      });
    }
    qc.updated_by = buildAuditActor(req.user);

    await qc.save();

    if (qc?.order && !CLOSED_ORDER_STATUSES.includes(qc.order.status)) {
      applyQcOrderStatus(qc, qc.order);
      qc.order.updated_by = buildAuditActor(req.user);
      await applyQcOrderPoCbm(qc.order);
      await qc.order.save();
    }

    await createQcEditLog({
      reqUser: req.user,
      qcDoc: qc,
      beforeSnapshot: beforeQcSnapshot,
      afterSnapshot: buildQcEditLogSnapshot(qc.toObject(), refreshedInspectionRecords),
      operationType: "qc_request_transfer",
      extraRemarks: [transferNote],
    });
    if (qc?.order) {
      await createOrderEditLogFromQc({
        reqUser: req.user,
        orderDoc: qc.order,
        beforeSnapshot: beforeOrderSnapshot,
        afterSnapshot: buildOrderAuditSnapshotForQc(qc.order),
        extraRemarks: ["Order status recalculated from QC request transfer."],
      });
    }

    return res.status(200).json({
      message: `Request transferred to ${targetInspectorName}`,
      data: {
        qc_id: qc._id,
        target_inspector: {
          _id: targetInspector._id,
          name: targetInspector.name || "Selected Inspector",
        },
        source_request_status: REQUEST_HISTORY_STATUS.TRANSFERRED,
        source_inspection_status: latestInspection
          ? INSPECTION_RECORD_STATUS.TRANSFERRED
          : INSPECTION_RECORD_STATUS.PENDING,
        target_request_status: REQUEST_HISTORY_STATUS.OPEN,
        target_inspection_status: INSPECTION_RECORD_STATUS.PENDING,
        target_inspection_id: targetInspectionRecord._id,
        transfer_quantity: pendingQuantity,
        pending_quantity: pendingQuantity,
      },
    });
  } catch (err) {
    console.error("Transfer QC Request Error:", err);
    return res.status(400).json({
      message: err?.message || "Failed to transfer QC request",
    });
  }
};

exports.lookupInspectionTransferTarget = async (req, res) => {
  try {
    const qcId = String(req.params.id || "").trim();
    const recordId = String(req.params.recordId || "").trim();
    const poNumber = normalizeText(req.query?.po || req.query?.order_id || req.query?.orderId);

    if (!mongoose.Types.ObjectId.isValid(qcId)) {
      return res.status(400).json({ message: "Invalid QC id" });
    }
    if (!mongoose.Types.ObjectId.isValid(recordId)) {
      return res.status(400).json({ message: "Invalid inspection record id" });
    }
    if (!poNumber) {
      return res.status(400).json({ message: "PO is required" });
    }

    const qc = await QC.findById(qcId)
      .select("order item order_meta quantities request_history request_type")
      .populate({
        path: "order",
        match: applyDataAccessMatch(ACTIVE_ORDER_MATCH, req.user),
        select: "order_id brand vendor item quantity status shipment qc_record",
      });
    if (!qc || !qc.order) {
      return res.status(404).json({ message: "QC record not found" });
    }

    const sourceInspection = await Inspection.findOne({
      _id: recordId,
      qc: qc._id,
    }).select(
      "qc inspection_date requested_date status checked passed rejected vendor_requested vendor_offered labels_added goods_not_ready",
    );
    if (!sourceInspection) {
      return res.status(404).json({ message: "Inspection record not found" });
    }

    const sourceStatus = resolveInspectionRecordStatus({
      checked: sourceInspection?.checked,
      passed: sourceInspection?.passed,
      vendorOffered: sourceInspection?.vendor_offered,
      labelsAdded: sourceInspection?.labels_added,
      goodsNotReady: sourceInspection?.goods_not_ready,
      explicitStatus: sourceInspection?.status,
      requestType: qc?.request_type,
    });
    if (
      normalizeInspectionStatus(sourceStatus) ===
        normalizeInspectionStatus(INSPECTION_RECORD_STATUS.REJECTED) ||
      normalizeInspectionStatus(sourceStatus) ===
        normalizeInspectionStatus(INSPECTION_RECORD_STATUS.GOODS_NOT_READY) ||
      normalizeInspectionStatus(sourceStatus) ===
        normalizeInspectionStatus(
          INSPECTION_RECORD_STATUS.SHIFTED_FOR_LATER,
        )
    ) {
      return res.status(400).json({
        message:
          "Rejected, goods-not-ready, or shifted inspection records cannot be transferred",
      });
    }

    const sourcePassed = toNonNegativeNumber(sourceInspection?.passed, 0);
    if (sourcePassed <= 0) {
      return res.status(400).json({
        message: "This inspection record has no passed quantity available to transfer",
      });
    }

    const sourceAvailability = resolveInspectionTransferAvailability({
      sourceOrder: qc.order,
      sourceQc: qc,
      sourceInspection,
    });
    if (sourceAvailability.transferableQuantity <= 0) {
      return res.status(400).json({
        message: "This inspection record has no passed quantity left that has not already shipped",
      });
    }

    const sourceLabels = normalizeLabels(sourceInspection?.labels_added);
    const {
      targetOrder,
      targetQc,
      openQuantity,
    } = await findTransferTargetOrderAndQc({
      poNumber,
      itemCode: qc?.item?.item_code || qc?.order?.item?.item_code || "",
      sourceOrderId: qc?.order?._id || qc?.order || "",
      user: req.user,
    });

    if (!targetOrder) {
      return res.status(404).json({
        message: "No active order with open quantity was found for this PO and item",
      });
    }

    if (openQuantity <= 0) {
      return res.status(400).json({
        message: "The selected PO has no open quantity available for transfer",
      });
    }

    return res.status(200).json({
      success: true,
      data: {
        source: {
          qc_id: qc._id,
          order_id: qc?.order?.order_id || qc?.order_meta?.order_id || "",
          item_code: qc?.item?.item_code || "",
          passed_quantity: sourcePassed,
          shipped_quantity: sourceAvailability.shippedQuantity,
          non_shipped_passed_quantity: sourceAvailability.nonShippedPassedQuantity,
          remaining_quantity: sourceAvailability.sourceRemainingQuantity,
          shipping_remaining_quantity: sourceAvailability.shippingRemainingQuantity,
          transferable_quantity: sourceAvailability.transferableQuantity,
          available_labels: sourceLabels,
          available_labels_count: sourceLabels.length,
        },
        target: {
          order_id: targetOrder?.order_id || "",
          brand: targetOrder?.brand || "",
          vendor: targetOrder?.vendor || "",
          item_code: targetOrder?.item?.item_code || "",
          open_quantity: openQuantity,
          qc_id: targetQc?._id || null,
        },
      },
    });
  } catch (err) {
    console.error("Lookup Inspection Transfer Target Error:", err);
    return res.status(400).json({
      message: err?.message || "Failed to lookup transfer target",
    });
  }
};

const transferInspectionRecord = async (req, res) => {
  try {
    const qcId = String(req.params.id || "").trim();
    const recordId = String(req.params.recordId || "").trim();
    const poNumber = normalizeText(req.body?.po || req.body?.order_id || req.body?.orderId);
    const transferQuantityRaw = Number(req.body?.quantity);
    const transferLabels = parseTransferLabelsInput(
      req.body?.labels ?? req.body?.labels_added,
    );

    if (!mongoose.Types.ObjectId.isValid(qcId)) {
      return res.status(400).json({ message: "Invalid QC id" });
    }
    if (!mongoose.Types.ObjectId.isValid(recordId)) {
      return res.status(400).json({ message: "Invalid inspection record id" });
    }
    if (!poNumber) {
      return res.status(400).json({ message: "PO is required" });
    }
    if (!Number.isInteger(transferQuantityRaw) || transferQuantityRaw <= 0) {
      return res.status(400).json({
        message: "quantity must be a positive integer",
      });
    }

    const sourceQc = await QC.findById(qcId)
      .populate({
        path: "order",
        match: applyDataAccessMatch(ACTIVE_ORDER_MATCH, req.user),
        select: "order_id brand vendor item quantity status shipment qc_record",
      })
      .populate("inspector", "name email role");
    if (!sourceQc || !sourceQc.order) {
      return res.status(404).json({ message: "QC record not found" });
    }

    const sourceInspection = await Inspection.findOne({
      _id: recordId,
      qc: sourceQc._id,
    });
    if (!sourceInspection) {
      return res.status(404).json({ message: "Inspection record not found" });
    }

    const sourcePassed = toNonNegativeNumber(sourceInspection?.passed, 0);
    if (sourcePassed <= 0) {
      return res.status(400).json({
        message: "This inspection record has no passed quantity available to transfer",
      });
    }

    const sourceAvailability = resolveInspectionTransferAvailability({
      sourceOrder: sourceQc.order,
      sourceQc,
      sourceInspection,
    });
    if (sourceAvailability.transferableQuantity <= 0) {
      return res.status(400).json({
        message: "This inspection record has no passed quantity left that has not already shipped",
      });
    }

    if (transferQuantityRaw > sourcePassed) {
      return res.status(400).json({
        message: "Transfer quantity cannot be greater than the passed quantity of this inspection record",
      });
    }
    if (transferQuantityRaw > sourceAvailability.transferableQuantity) {
      return res.status(400).json({
        message: "Transfer quantity cannot exceed the passed quantity that has not already shipped",
      });
    }

    const sourceLabels = normalizeLabels(sourceInspection?.labels_added);
    const sourceHasLabels = sourceLabels.length > 0;
    const invalidTransferLabels = transferLabels.filter(
      (label) => !sourceLabels.includes(label),
    );
    if (invalidTransferLabels.length > 0) {
      return res.status(400).json({
        message: `Selected labels are not available on this inspection record: ${invalidTransferLabels.join(", ")}`,
      });
    }

    const sourceStatus = resolveInspectionRecordStatus({
      checked: sourceInspection?.checked,
      passed: sourceInspection?.passed,
      vendorOffered: sourceInspection?.vendor_offered,
      labelsAdded: sourceInspection?.labels_added,
      goodsNotReady: sourceInspection?.goods_not_ready,
      explicitStatus: sourceInspection?.status,
      requestType: sourceQc?.request_type,
    });
    if (
      normalizeInspectionStatus(sourceStatus) ===
        normalizeInspectionStatus(INSPECTION_RECORD_STATUS.REJECTED) ||
      normalizeInspectionStatus(sourceStatus) ===
        normalizeInspectionStatus(INSPECTION_RECORD_STATUS.GOODS_NOT_READY) ||
      normalizeInspectionStatus(sourceStatus) ===
        normalizeInspectionStatus(
          INSPECTION_RECORD_STATUS.SHIFTED_FOR_LATER,
        ) ||
      normalizeInspectionStatus(sourceStatus) ===
        normalizeInspectionStatus(INSPECTION_RECORD_STATUS.TRANSFERRED)
    ) {
      return res.status(400).json({
        message:
          "Rejected, goods-not-ready, shifted, or already transferred inspection records cannot be transferred",
      });
    }

    const {
      targetOrder,
      targetQc: existingTargetQc,
      openQuantity,
    } = await findTransferTargetOrderAndQc({
      poNumber,
      itemCode: sourceQc?.item?.item_code || sourceQc?.order?.item?.item_code || "",
      sourceOrderId: sourceQc?.order?._id || sourceQc?.order || "",
      user: req.user,
    });

    if (!targetOrder) {
      return res.status(404).json({
        message: "No active order with open quantity was found for this PO and item",
      });
    }
    if (openQuantity <= 0) {
      return res.status(400).json({
        message: "The selected PO has no open quantity available for transfer",
      });
    }
    if (transferQuantityRaw > openQuantity) {
      return res.status(400).json({
        message: "Transfer quantity cannot exceed the open quantity on the selected PO",
      });
    }

    const itemCode = normalizeText(
      sourceQc?.item?.item_code || targetOrder?.item?.item_code || "",
    );
    const matchedItem = itemCode
      ? await Item.findOne(
        applyDataAccessMatch(
          {
            code: {
              $regex: `^${escapeRegex(itemCode)}$`,
              $options: "i",
            },
          },
          req.user,
          {
            brandFields: ["brand", "brand_name", "brands"],
            vendorFields: ["vendors"],
          },
        ),
      )
        .select("code name description cbm qc inspected_box_sizes inspected_box_mode pis_box_sizes pis_box_mode")
        .lean()
      : null;

    const transferBoxSizes =
      Array.isArray(matchedItem?.inspected_box_sizes) &&
      matchedItem.inspected_box_sizes.length > 0
        ? matchedItem.inspected_box_sizes
        : matchedItem?.pis_box_sizes || [];
    const transferBoxSizesCount = Array.isArray(transferBoxSizes)
      ? transferBoxSizes.length
      : 0;
    const transferBoxMode = detectBoxPackagingMode(
      matchedItem?.inspected_box_mode || matchedItem?.pis_box_mode,
      transferBoxSizes,
    );
    const transferLabelRequirement = getQcLabelRequirement({
      totalPassed: transferQuantityRaw,
      boxSizesCount: transferBoxSizesCount,
      boxMode: transferBoxMode,
      boxSizes: transferBoxSizes,
    });
    if (
      sourceHasLabels &&
      transferBoxMode !== BOX_PACKAGING_MODES.CARTON &&
      transferBoxSizesCount === 0
    ) {
      return res.status(400).json({
        message: "At least 1 box size is required to validate labels",
      });
    }
    if (
      sourceHasLabels &&
      transferLabels.length !== transferLabelRequirement.requiredCount
    ) {
      return res.status(400).json({
        message: buildQcLabelRequirementMessage({
          totalPassed: transferQuantityRaw,
          boxSizesCount: transferBoxSizesCount,
          boxMode: transferBoxMode,
          boxSizes: transferBoxSizes,
          actualCount: transferLabels.length,
        }),
      });
    }

    const transferDate = toISODateString(new Date()) || sourceInspection?.inspection_date || sourceQc?.request_date || "";
    const requestedDate = String(
      sourceInspection?.requested_date ||
        sourceInspection?.inspection_date ||
        sourceQc?.request_date ||
        transferDate,
    );
    const inspectionDate = String(
      sourceInspection?.inspection_date || transferDate,
    );
    const transferNoteSource = `Transferred ${transferQuantityRaw} to PO ${targetOrder.order_id}`;
    const transferNoteTarget =
      `Transferred from PO ${sourceQc?.order?.order_id || sourceQc?.order_meta?.order_id || "N/A"}`;

    const sourceBeforeInspections = await Inspection.find({ qc: sourceQc._id }).lean();
    const sourceBeforeSnapshot = buildQcEditLogSnapshot(
      sourceQc.toObject(),
      sourceBeforeInspections,
    );
    const sourceOrderBeforeSnapshot = buildOrderAuditSnapshotForQc(sourceQc?.order);

    let targetQc = existingTargetQc;
    const targetBeforeInspections = targetQc
      ? await Inspection.find({ qc: targetQc._id }).lean()
      : [];
    const targetBeforeSnapshot = targetQc
      ? buildQcEditLogSnapshot(targetQc.toObject(), targetBeforeInspections)
      : {};
    const targetOrderBeforeSnapshot = buildOrderAuditSnapshotForQc(targetOrder);

    const targetRequestHistoryEntry = {
      request_date: requestedDate,
      request_type: normalizeQcRequestType(sourceQc?.request_type),
      quantity_requested: transferQuantityRaw,
      inspector: sourceInspection?.inspector || sourceQc?.inspector?._id || sourceQc?.inspector || null,
      status: REQUEST_HISTORY_STATUS.INSPECTED,
      remarks: transferNoteTarget,
      createdBy: req.user._id,
      updatedAt: new Date(),
      updated_by: buildAuditActor(req.user),
    };

    if (!targetQc) {
      targetQc = new QC({
        order: targetOrder._id,
        item: {
          item_code: targetOrder?.item?.item_code || sourceQc?.item?.item_code || "",
          description: targetOrder?.item?.description || sourceQc?.item?.description || "",
        },
        inspector:
          sourceInspection?.inspector || sourceQc?.inspector?._id || sourceQc?.inspector || null,
        request_type: normalizeQcRequestType(sourceQc?.request_type),
        order_meta: {
          order_id: targetOrder.order_id,
          vendor: targetOrder.vendor,
          brand: targetOrder.brand,
        },
        request_date: requestedDate,
        last_inspected_date: inspectionDate,
        quantities: {
          client_demand: toNonNegativeNumber(targetOrder?.quantity, 0),
          quantity_requested: transferQuantityRaw,
          vendor_provision: transferQuantityRaw,
          qc_checked: transferQuantityRaw,
          qc_passed: transferQuantityRaw,
          pending: Math.max(
            0,
            toNonNegativeNumber(targetOrder?.quantity, 0) - transferQuantityRaw,
          ),
          qc_rejected: 0,
        },
        request_history: [targetRequestHistoryEntry],
        remarks: transferNoteTarget,
        createdBy: req.user._id,
        updated_by: buildAuditActor(req.user),
      });

      const createPatchResult = buildQcItemDetailsPatch({
        qcSnapshot: targetQc,
        itemDoc: matchedItem,
        onlyUpdatedItems: true,
      });
      if (createPatchResult?.set) {
        applyQcItemDetailsPatch(targetQc, createPatchResult.set);
      }
    } else {
      targetQc.request_history = Array.isArray(targetQc.request_history)
        ? targetQc.request_history
        : [];
      targetQc.request_history.push(targetRequestHistoryEntry);
      targetQc.updated_by = buildAuditActor(req.user);
    }

    const sourceCheckedBefore = toNonNegativeNumber(sourceInspection?.checked, 0);
    const sourceCbmBefore = getNormalizedCbmTotalNumber(sourceInspection?.cbm);
    const transferCbmTotal =
      sourceCheckedBefore > 0
        ? (sourceCbmBefore / sourceCheckedBefore) * transferQuantityRaw
        : 0;

    applyInspectionQuantityTransfer({
      sourceInspection,
      transferQuantity: transferQuantityRaw,
      transferLabels,
      transferNote: transferNoteSource,
    });
    sourceInspection.updated_by = buildAuditActor(req.user);
    await sourceInspection.save();

    if (!targetQc._id) {
      await targetQc.save();
    }

    const latestTargetRequestEntry =
      Array.isArray(targetQc.request_history) && targetQc.request_history.length > 0
        ? targetQc.request_history[targetQc.request_history.length - 1]
        : null;
    const targetInspection = await upsertInspectionRecordForRequest({
      qcDoc: targetQc,
      inspectorId:
        sourceInspection?.inspector || sourceQc?.inspector?._id || sourceQc?.inspector || "",
      requestDate: requestedDate,
      requestHistoryId: latestTargetRequestEntry?._id || null,
      requestedQuantity: transferQuantityRaw,
      inspectionDate,
      remarks: transferNoteTarget,
      createdBy: req.user._id,
      auditUser: req.user,
      addChecked: transferQuantityRaw,
      addPassed: transferQuantityRaw,
      addRejected: 0,
      addProvision: transferQuantityRaw,
      appendLabelRanges: buildLabelRangesFromLabels(transferLabels),
      appendLabels: transferLabels,
      replaceCbmSnapshot: false,
      allowRequestedDateFallback: false,
      explicitStatus: INSPECTION_RECORD_STATUS.DONE,
      currentSizeSource: sourceInspection || matchedItem || null,
    });
    if (targetInspection) {
      targetInspection.cbm = buildSingleBoxCbmSnapshot(transferCbmTotal);
      targetInspection.updated_by = buildAuditActor(req.user);
      await targetInspection.save();
    }

    await mirrorInspectionLabelUsageProjection({
      inspection: sourceInspection,
      qcDoc: sourceQc,
    });
    if (targetInspection) {
      await mirrorInspectionLabelUsageProjection({
        inspection: targetInspection,
        qcDoc: targetQc,
      });
    }

    const sourceAfterInspections = await refreshQcAggregateState(sourceQc, req.user);
    const targetAfterInspections = await refreshQcAggregateState(targetQc, req.user);

    applyQcOrderStatus(sourceQc, sourceQc.order);
    sourceQc.order.updated_by = buildAuditActor(req.user);
    await applyQcOrderPoCbm(sourceQc.order);
    await sourceQc.order.save();

    applyQcOrderStatus(targetQc, targetOrder);
    targetOrder.qc_record = targetQc._id;
    targetOrder.updated_by = buildAuditActor(req.user);
    await applyQcOrderPoCbm(targetOrder);
    await targetOrder.save();

    await recalculateInspectorUsedLabels([
      sourceInspection?.inspector,
      sourceQc?.inspector?._id || sourceQc?.inspector,
      targetQc?.inspector?._id || targetQc?.inspector,
    ]);

    await createQcEditLog({
      reqUser: req.user,
      qcDoc: sourceQc,
      beforeSnapshot: sourceBeforeSnapshot,
      afterSnapshot: buildQcEditLogSnapshot(sourceQc.toObject(), sourceAfterInspections),
      operationType: "qc_inspection_record_transfer",
      extraRemarks: [transferNoteSource],
    });
    await createOrderEditLogFromQc({
      reqUser: req.user,
      orderDoc: sourceQc.order,
      beforeSnapshot: sourceOrderBeforeSnapshot,
      afterSnapshot: buildOrderAuditSnapshotForQc(sourceQc.order),
      extraRemarks: ["Order recalculated after inspection transfer."],
    });

    await createQcEditLog({
      reqUser: req.user,
      qcDoc: targetQc,
      beforeSnapshot: targetBeforeSnapshot,
      afterSnapshot: buildQcEditLogSnapshot(targetQc.toObject(), targetAfterInspections),
      operationType: "qc_inspection_record_transfer",
      extraRemarks: [transferNoteTarget],
    });
    await createOrderEditLogFromQc({
      reqUser: req.user,
      orderDoc: targetOrder,
      beforeSnapshot: targetOrderBeforeSnapshot,
      afterSnapshot: buildOrderAuditSnapshotForQc(targetOrder),
      extraRemarks: ["Order recalculated after receiving transferred inspection quantity."],
    });

    try {
      await upsertItemFromQc(sourceQc);
      if (String(targetQc?._id || "") !== String(sourceQc?._id || "")) {
        await upsertItemFromQc(targetQc);
      }
    } catch (itemSyncError) {
      console.error("Item sync after inspection transfer failed:", {
        sourceQcId: sourceQc?._id,
        targetQcId: targetQc?._id,
        error: itemSyncError?.message || String(itemSyncError),
      });
    }

    return res.status(200).json({
      success: true,
      message: `Transferred ${transferQuantityRaw} to PO ${targetOrder.order_id}`,
      data: {
        source_qc_id: sourceQc._id,
        source_order_id: sourceQc?.order?.order_id || sourceQc?.order_meta?.order_id || "",
        target_qc_id: targetQc._id,
        target_order_id: targetOrder.order_id,
        transferred_quantity: transferQuantityRaw,
        transferred_labels: transferLabels,
      },
    });
  } catch (err) {
    if (err?.name === 'VersionError' || err?.hasErrorLabel?.('TransientTransactionError') || Number(err?.code) === 112 || Number(err?.code) === 11000 || isTransactionUnsupportedError(err)) throw err;
    console.error("Transfer Inspection Record Error:", err);
    return res.status(400).json({
      message: err?.message || "Failed to transfer inspection record",
    });
  }
};

exports.transferInspectionRecord = async (req, res) => runTransactionalController({
  connection: mongoose.connection, handler: transferInspectionRecord, req, res,
});

exports.getDailyReport = async (req, res) => {
  try {
    const reportDate = resolveReportDate(req.query.date);
    if (!reportDate) {
      return res.status(400).json({ message: "Invalid date format" });
    }
    const selectedBrand = normalizeOptionalReportFilter(req.query.brand);
    const selectedVendor = normalizeOptionalReportFilter(req.query.vendor);
    const normalizeSortKey = (value = "") =>
      String(value)
        .trim()
        .replace(/[^a-zA-Z0-9_]/g, "")
        .toLowerCase();
    const resolveSortOrder = ({
      token = "",
      explicitOrder = "",
      defaultOrder = "desc",
    }) => {
      const trimmedToken = String(token || "").trim();
      const tokenDirection = trimmedToken.startsWith("-")
        ? "desc"
        : trimmedToken.startsWith("+")
          ? "asc"
          : null;
      const normalizedExplicit = String(explicitOrder || "")
        .trim()
        .toLowerCase();
      if (normalizedExplicit === "asc" || normalizedExplicit === "desc") {
        return normalizedExplicit;
      }
      return tokenDirection || defaultOrder;
    };

    const rawAlignedSortToken = String(req.query.aligned_sort || "").trim();
    const rawAlignedSortBy = String(
      req.query.aligned_sort_by ?? req.query.alignedSortBy ?? "",
    ).trim();
    const alignedSortAliases = {
      po: "order_id",
      order: "order_id",
      orderid: "order_id",
      order_id: "order_id",
      vendor: "vendor",
      qc: "inspector_name",
      qcname: "inspector_name",
      qc_name: "inspector_name",
      inspector: "inspector_name",
      inspectorname: "inspector_name",
      inspector_name: "inspector_name",
      date: "request_date",
      requestdate: "request_date",
      request_date: "request_date",
    };
    const alignedSortBy =
      alignedSortAliases[
        normalizeSortKey(
          rawAlignedSortBy || rawAlignedSortToken.replace(/^[+-]/, ""),
        )
      ] || "request_date";
    const alignedSortOrder = resolveSortOrder({
      token: rawAlignedSortToken,
      explicitOrder: req.query.aligned_sort_order ?? req.query.alignedSortOrder,
      defaultOrder:
        alignedSortBy === "request_date"
          ? "desc"
          : "asc",
    });
    const alignedSortDirection = alignedSortOrder === "asc" ? 1 : -1;

    const rawInspectionSortToken = String(
      req.query.inspection_sort || "",
    ).trim();
    const rawInspectionSortBy = String(
      req.query.inspection_sort_by ?? req.query.inspectionSortBy ?? "",
    ).trim();
    const inspectionSortAliases = {
      po: "order_id",
      order: "order_id",
      orderid: "order_id",
      order_id: "order_id",
      date: "inspection_date",
      inspectiondate: "inspection_date",
      inspection_date: "inspection_date",
    };
    const inspectionSortBy =
      inspectionSortAliases[
        normalizeSortKey(
          rawInspectionSortBy || rawInspectionSortToken.replace(/^[+-]/, ""),
        )
      ] || "inspection_date";
    const inspectionSortOrder = resolveSortOrder({
      token: rawInspectionSortToken,
      explicitOrder:
        req.query.inspection_sort_order ?? req.query.inspectionSortOrder,
      defaultOrder: inspectionSortBy === "order_id" ? "asc" : "desc",
    });
    const inspectionSortDirection = inspectionSortOrder === "asc" ? 1 : -1;

    const compareText = (aValue, bValue) =>
      String(aValue || "").localeCompare(String(bValue || ""));
    const compareAlignedRows = (a, b) => {
      const primary = (() => {
        if (alignedSortBy === "order_id") {
          return compareText(a?.order_id, b?.order_id);
        }
        if (alignedSortBy === "vendor") {
          return compareText(a?.vendor, b?.vendor);
        }
        if (alignedSortBy === "inspector_name") {
          return compareText(a?.inspector?.name || "Unassigned", b?.inspector?.name || "Unassigned");
        }
        return toSortableTimestamp(a?.request_date) -
          toSortableTimestamp(b?.request_date);
      })();
      if (primary !== 0) return primary * alignedSortDirection;

      const secondary = (() => {
        if (alignedSortBy === "order_id") {
          return toSortableTimestamp(a?.request_date) -
            toSortableTimestamp(b?.request_date);
        }
        if (alignedSortBy === "vendor") {
          return compareText(a?.inspector?.name || "Unassigned", b?.inspector?.name || "Unassigned");
        }
        if (alignedSortBy === "inspector_name") {
          return compareText(a?.vendor, b?.vendor);
        }
        return compareText(a?.order_id, b?.order_id);
      })();
      if (secondary !== 0) {
        return alignedSortBy === "order_id" ? secondary * -1 : secondary;
      }

      const tertiary =
        toSortableTimestamp(b?.request_date) -
        toSortableTimestamp(a?.request_date);
      if (alignedSortBy !== "request_date" && tertiary !== 0) {
        return tertiary;
      }

      const quaternary = compareText(a?.order_id, b?.order_id);
      if (quaternary !== 0) return quaternary;

      return compareText(a?.item_code, b?.item_code);
    };

    const compareInspectionRows = (a, b) => {
      const primary =
        inspectionSortBy === "order_id"
          ? compareText(a?.order_id, b?.order_id)
          : toSortableTimestamp(a?.inspection_date) -
            toSortableTimestamp(b?.inspection_date);
      if (primary !== 0) return primary * inspectionSortDirection;

      const secondary =
        inspectionSortBy === "order_id"
          ? toSortableTimestamp(a?.inspection_date) -
            toSortableTimestamp(b?.inspection_date)
          : compareText(a?.order_id, b?.order_id);
      if (secondary !== 0) {
        return inspectionSortBy === "order_id" ? secondary * -1 : secondary;
      }
      return compareText(a?.item_code, b?.item_code);
    };
    const [reportYear, reportMonth, reportDay] = String(reportDate).split("-");
    const inspectionDateVariants = [
      reportDate,
      `${reportDay}/${reportMonth}/${reportYear}`,
      `${reportDay}-${reportMonth}-${reportYear}`,
    ];
    const reportDateStart = parseIsoDateToUtcDate(reportDate);
    const reportDateEnd = reportDateStart
      ? new Date(reportDateStart.getTime() + (24 * 60 * 60 * 1000))
      : null;
    const toReportDateKey = (value) => toISODateString(value) || "";
    const isOnOrBeforeReportDate = (value) => {
      const normalized = toReportDateKey(value);
      return Boolean(normalized) && normalized <= reportDate;
    };
    const isSameReportDateFromTimestamp = (value) => {
      if (!reportDateStart || !reportDateEnd || !value) return false;
      const timestamp = value instanceof Date ? value : new Date(value);
      if (Number.isNaN(timestamp.getTime())) return false;
      return timestamp >= reportDateStart && timestamp < reportDateEnd;
    };
    const resolveInspectionStatusForReport = (inspection = {}) =>
      resolveInspectionRecordStatus({
        checked: inspection?.checked,
        passed: inspection?.passed,
        vendorOffered: inspection?.vendor_offered,
        labelsAdded: inspection?.labels_added,
        labelRanges: inspection?.label_ranges,
        goodsNotReady: inspection?.goods_not_ready,
        explicitStatus: inspection?.status,
      });
    const isTransferredStatusValue = (value) =>
      normalizeInspectionStatus(value) ===
      normalizeInspectionStatus(INSPECTION_RECORD_STATUS.TRANSFERRED);
    const isRejectedStatusValue = (value) =>
      normalizeInspectionStatus(value) ===
      normalizeInspectionStatus(INSPECTION_RECORD_STATUS.REJECTED);
    const getInspectionReportDateKey = (inspection = {}) =>
      toReportDateKey(inspection?.requested_date || inspection?.inspection_date);
    const isStatusInspectionOnReportDate = (inspection = {}, statusMatcher) => {
      if (!statusMatcher(resolveInspectionStatusForReport(inspection))) {
        return false;
      }

      const inspectionDateKey = getInspectionReportDateKey(inspection);
      if (inspectionDateKey) {
        return inspectionDateKey === reportDate;
      }

      return isSameReportDateFromTimestamp(
        inspection?.updatedAt || inspection?.createdAt,
      );
    };
    const isTransferredInspectionOnReportDate = (inspection = {}) =>
      isStatusInspectionOnReportDate(inspection, isTransferredStatusValue);
    const isRejectedInspectionOnReportDate = (inspection = {}) =>
      isStatusInspectionOnReportDate(inspection, isRejectedStatusValue);
    const isInspectionVisibleForReportDate = (inspection = {}) => {
      const resolvedInspectionStatus = resolveInspectionStatusForReport(inspection);
      const inspectionDateKey = getInspectionReportDateKey(inspection);
      if (inspectionDateKey) {
        return inspectionDateKey <= reportDate;
      }

      const shouldUseMutationTimestamp =
        isTransferredStatusValue(resolvedInspectionStatus) ||
        isRejectedStatusValue(resolvedInspectionStatus);
      const effectiveDate = shouldUseMutationTimestamp
        ? inspection?.updatedAt || inspection?.createdAt
        : inspection?.createdAt;
      return isOnOrBeforeReportDate(effectiveDate);
    };
    const isInspectionActivityForReportDate = (inspection = {}) => {
      const inspectionDateKey = getInspectionReportDateKey(inspection);
      if (inspectionDateKey) {
        return inspectionDateKey === reportDate;
      }

      const resolvedInspectionStatus = resolveInspectionStatusForReport(inspection);
      if (
        !isTransferredStatusValue(resolvedInspectionStatus) &&
        !isRejectedStatusValue(resolvedInspectionStatus)
      ) {
        return false;
      }

      return isSameReportDateFromTimestamp(
        inspection?.updatedAt || inspection?.createdAt,
      );
    };
    const buildDailyRequestLookupKey = ({
      qcId = "",
      requestHistoryId = "",
      requestDate = "",
    } = {}) => {
      const normalizedQcId = String(qcId || "").trim();
      const normalizedRequestHistoryId = String(requestHistoryId || "").trim();
      if (normalizedRequestHistoryId) {
        return `history:${normalizedRequestHistoryId}`;
      }

      const normalizedRequestDate = toReportDateKey(requestDate);
      if (!normalizedQcId || !normalizedRequestDate) return "";
      return `legacy:${normalizedQcId}:${normalizedRequestDate}`;
    };

    const [alignedRequestsRaw, inspectionsRaw] = await Promise.all([
      QC.find({
        $or: [
          { request_date: { $lte: reportDate } },
          { request_history: { $elemMatch: { request_date: { $lte: reportDate } } } },
        ],
      })
        .select(
          "request_date request_type request_history order_meta item inspector quantities order cbm",
        )
        .populate("inspector", "name email role")
        .populate("request_history.inspector", "name email role")
        .populate({
          path: "order",
          select: "order_id status quantity shipment brand vendor archived",
          match: applyDataAccessMatch(ACTIVE_ORDER_MATCH, req.user),
        })
        .sort({ createdAt: -1 })
        .lean(),
      Inspection.find({
        $or: [
          { inspection_date: { $in: inspectionDateVariants } },
          {
            status: {
              $in: [
                INSPECTION_RECORD_STATUS.TRANSFERRED,
                INSPECTION_RECORD_STATUS.REJECTED,
              ],
            },
            ...(reportDateStart && reportDateEnd
              ? {
                  updatedAt: {
                    $gte: reportDateStart,
                    $lt: reportDateEnd,
                  },
                }
              : {}),
          },
        ],
      })
        .select(
          "inspection_date status inspector qc checked passed rejected vendor_requested vendor_offered pending_after cbm labels_added label_ranges goods_not_ready remarks createdAt updatedAt",
        )
        .populate("inspector", "name email role")
        .populate({
          path: "qc",
          select: "item order_meta order cbm request_date request_type",
          populate: {
            path: "order",
            select: "order_id status quantity shipment brand vendor archived",
            match: applyDataAccessMatch(ACTIVE_ORDER_MATCH, req.user),
          },
        })
        .sort({ createdAt: -1 })
        .lean(),
    ]);

    const alignedRequestQcs = alignedRequestsRaw.filter((qc) => qc?.order);
    const inspections = inspectionsRaw.filter(
      (inspection) =>
        inspection?.qc?.order && isInspectionActivityForReportDate(inspection),
    );
    const uniqueItemCodes = [
      ...new Set(
        [...alignedRequestQcs, ...inspections.map((inspection) => inspection?.qc)]
          .map((record) => normalizeText(record?.item?.item_code || ""))
          .filter(Boolean),
      ),
    ];
    const itemDocs = uniqueItemCodes.length > 0
      ? await Item.find(
        applyDataAccessMatch(
          {
            code: {
              $in: uniqueItemCodes.map(
                (itemCode) => new RegExp(`^${escapeRegex(itemCode)}$`, "i"),
              ),
            },
          },
          req.user,
          {
            brandFields: ["brand", "brand_name", "brands"],
            vendorFields: ["vendors"],
          },
        ),
      )
          .select(
            "code cbm inspected_item_LBH inspected_item_sizes inspected_item_top_LBH inspected_item_bottom_LBH inspected_box_LBH inspected_box_sizes inspected_box_top_LBH inspected_box_bottom_LBH inspected_top_LBH inspected_bottom_LBH pis_item_LBH pis_item_sizes pis_item_top_LBH pis_item_bottom_LBH pis_box_LBH pis_box_sizes pis_box_top_LBH pis_box_bottom_LBH",
          )
          .lean()
      : [];
    const itemDocByCodeKey = new Map(
      itemDocs.map((itemDoc) => [normalizeItemCodeKey(itemDoc?.code), itemDoc]),
    );
    const alignedRequestQcIds = alignedRequestQcs
      .map((qc) => String(qc?._id || "").trim())
      .filter((value) => mongoose.Types.ObjectId.isValid(value));
    const alignedRequestInspections = alignedRequestQcIds.length > 0
      ? await Inspection.find({ qc: { $in: alignedRequestQcIds } })
        .select(
          "inspection_date requested_date request_history_id status qc inspector checked passed rejected vendor_requested vendor_offered pending_after cbm labels_added label_ranges goods_not_ready remarks createdAt updatedAt",
        )
        .sort({ createdAt: -1 })
        .lean()
      : [];

    const dailyPassedHistory = await loadInspectionPassedHistory([...alignedRequestInspections, ...inspections]);
    const dailyPassedQuantities = buildEffectivePassedQuantityByInspectionId(dailyPassedHistory);
    const alignedRequestInspectionsByQcId = new Map();
    for (const inspection of alignedRequestInspections) {
      if (!isInspectionVisibleForReportDate(inspection)) {
        continue;
      }

      const inspectionQcId = String(inspection?.qc || "").trim();
      if (!inspectionQcId) continue;

      const groupedInspections =
        alignedRequestInspectionsByQcId.get(inspectionQcId) || [];
      groupedInspections.push(inspection);
      alignedRequestInspectionsByQcId.set(inspectionQcId, groupedInspections);
    }

    const toInspectorSummary = (inspector = null) => {
      if (!inspector) return null;

      const inspectorId = inspector?._id || inspector || null;
      const inspectorName = normalizeText(inspector?.name || "");
      const inspectorEmail = normalizeText(inspector?.email || "");
      const inspectorRole = normalizeText(inspector?.role || "");

      if (!inspectorId && !inspectorName) return null;

      return {
        _id: inspectorId,
        name: inspectorName || "Unassigned",
        email: inspectorEmail,
        role: inspectorRole,
      };
    };

    const aligned_requests = alignedRequestQcs.flatMap((qc) => {
      const qcId = String(qc?._id || "").trim();
      if (!qcId) return [];

      const requestEntries =
        Array.isArray(qc?.request_history) && qc.request_history.length > 0
          ? qc.request_history.map((entry) => ({
              request_history_id: entry?._id || null,
              request_date: entry?.request_date || "",
              request_type: entry?.request_type || qc?.request_type,
              quantity_requested: entry?.quantity_requested,
              inspector: entry?.inspector || qc?.inspector || null,
              status: entry?.status || REQUEST_HISTORY_STATUS.OPEN,
              remarks: entry?.remarks || "",
              updated_at: entry?.updatedAt || null,
            }))
          : [
              {
                request_history_id: null,
                request_date: qc?.request_date || "",
                request_type: qc?.request_type,
                quantity_requested: qc?.quantities?.quantity_requested,
                inspector: qc?.inspector || null,
                status: REQUEST_HISTORY_STATUS.OPEN,
                remarks: "",
                updated_at: null,
              },
            ];

      return requestEntries
        .map((requestEntry) => {
          const requestDateKey = toReportDateKey(requestEntry?.request_date);
          if (!requestDateKey || requestDateKey > reportDate) return null;
          const normalizedRequestEntryStatus = normalizeRequestHistoryStatus(
            requestEntry?.status,
          );
          const isTransferredRequestOnReportDate =
            normalizedRequestEntryStatus ===
              normalizeRequestHistoryStatus(REQUEST_HISTORY_STATUS.TRANSFERRED)
            && isSameReportDateFromTimestamp(requestEntry?.updated_at);
          const isRejectedRequestOnReportDate =
            normalizedRequestEntryStatus ===
              normalizeRequestHistoryStatus(REQUEST_HISTORY_STATUS.REJECTED)
            && isSameReportDateFromTimestamp(requestEntry?.updated_at);

          const requestLookupKey = buildDailyRequestLookupKey({
            qcId,
            requestHistoryId: requestEntry?.request_history_id,
            requestDate: requestDateKey,
          });
          const latestInspection = resolveLatestInspectionRecordForRequestEntry(
            alignedRequestInspectionsByQcId.get(qcId) || [],
            requestEntry,
          );
          if (!latestInspection) return null;
          const latestInspectionDateKey =
            getInspectionReportDateKey(latestInspection);
          const isLatestInspectionRejectedOnReportDate =
            isRejectedInspectionOnReportDate(latestInspection);

          const hasInspectionActivity = hasInspectionRecordActivity({
            checked: latestInspection?.checked,
            passed: latestInspection?.passed,
            rejected: latestInspection?.rejected,
            vendorOffered: latestInspection?.vendor_offered,
            labelsAdded: latestInspection?.labels_added,
            labelRanges: latestInspection?.label_ranges,
            goodsNotReady: latestInspection?.goods_not_ready,
            status: latestInspection?.status || requestEntry?.status,
          });
          const shouldIncludeRequest = latestInspectionDateKey
            ? latestInspectionDateKey === reportDate
            : requestDateKey === reportDate ||
              isTransferredRequestOnReportDate ||
              isRejectedRequestOnReportDate ||
              isLatestInspectionRejectedOnReportDate;

          if (!shouldIncludeRequest) return null;

          const itemCodeKey = normalizeItemCodeKey(qc?.item?.item_code || "");
          const itemDoc = itemDocByCodeKey.get(itemCodeKey) || null;
          const requestedQty = Number(requestEntry?.quantity_requested || 0);
          const inspectedQty = Number(latestInspection?.checked || 0);
          const reportCbmPerUnit = resolveItemReportCbmPerUnit(
            itemDoc,
            latestInspection,
            { allowPlainInspectionFallback: false },
          );
          const hasReportCbm = reportCbmPerUnit > 0;
          const inspectedCbmTotal = hasReportCbm
            ? toRoundedNumber(reportCbmPerUnit * inspectedQty)
            : null;
          const derivedInspectionStatus = resolveInspectionRecordStatus({
            checked: latestInspection?.checked,
            passed: latestInspection?.passed,
            vendorOffered: latestInspection?.vendor_offered,
            labelsAdded: latestInspection?.labels_added,
            labelRanges: latestInspection?.label_ranges,
            goodsNotReady: latestInspection?.goods_not_ready,
            explicitStatus: latestInspection?.status || requestEntry?.status,
            requestType: requestEntry?.request_type || qc?.request_type,
          });
          const inspectionStatus = String(
            derivedInspectionStatus || latestInspection?.status || requestEntry?.status,
          ).trim() || INSPECTION_RECORD_STATUS.PENDING;
          const normalizedInspectionStatus = normalizeInspectionStatus(
            inspectionStatus,
          );
          const goodsNotReady =
            normalizedInspectionStatus ===
            normalizeInspectionStatus(INSPECTION_RECORD_STATUS.GOODS_NOT_READY);
          const isTransferred =
            normalizedInspectionStatus ===
            normalizeInspectionStatus(INSPECTION_RECORD_STATUS.TRANSFERRED);
          const isRejected =
            normalizedInspectionStatus ===
            normalizeInspectionStatus(INSPECTION_RECORD_STATUS.REJECTED);
          const isInspectionDone =
            normalizedInspectionStatus ===
            normalizeInspectionStatus(INSPECTION_RECORD_STATUS.DONE);
          const isStatusUpdate = goodsNotReady || isRejected;
          const displayInspectionDate = toReportDateKey(
            isStatusUpdate
              ? latestInspection?.updatedAt || latestInspection?.createdAt
              : latestInspection?.inspection_date,
          );
          const requestRemarks = normalizeText(requestEntry?.remarks || "");
          const isTransferRequestRemark =
            /^transferred\s+(from|to)\b/i.test(requestRemarks);

          return {
            request_row_id: requestLookupKey || `${qcId}:${requestDateKey}`,
            qc_id: qc._id,
            request_history_id: requestEntry?.request_history_id || null,
            request_type: normalizeQcRequestType(requestEntry?.request_type),
            request_date: isTransferredRequestOnReportDate ||
              isRejectedRequestOnReportDate ||
              isLatestInspectionRejectedOnReportDate
              ? reportDate
              : requestDateKey,
            inspection_date: displayInspectionDate,
            inspection_date_label: isStatusUpdate ? "Updated" : "Inspection",
            order_id: qc?.order_meta?.order_id || qc?.order?.order_id || "N/A",
            brand: qc?.order_meta?.brand || qc?.order?.brand || "N/A",
            vendor:
              normalizeText(qc?.order_meta?.vendor || qc?.order?.vendor) ||
              "N/A",
            item_code: qc?.item?.item_code || "N/A",
            description: qc?.item?.description || "N/A",
            inspector: toInspectorSummary(requestEntry?.inspector),
            quantity_requested: requestedQty,
            quantity_inspected: inspectedQty,
            quantity_passed: dailyPassedQuantities.get(String(latestInspection?._id)) || 0,
            quantity_pending: Number(
              latestInspection?.pending_after ?? qc?.quantities?.pending ?? 0,
            ),
            report_cbm_per_unit: hasReportCbm
              ? toRoundedNumber(reportCbmPerUnit)
              : null,
            requested_cbm_total: hasReportCbm
              ? toRoundedNumber(reportCbmPerUnit * requestedQty)
              : null,
            inspected_cbm_total: inspectedCbmTotal,
            inspection_status: inspectionStatus,
            order_status: resolveQcOrderStatus(qc, qc?.order),
            is_inspection_done: isInspectionDone,
            request_pending_action: !hasInspectionActivity,
            goods_not_ready: goodsNotReady,
            is_transferred: isTransferred,
            is_rejected: isRejected,
            request_remarks: requestRemarks,
            transfer_note: isTransferred || isTransferRequestRemark
              ? normalizeText(latestInspection?.remarks || requestRemarks || "")
              : "",
            rejection_reason: isRejected
              ? normalizeText(latestInspection?.remarks || requestEntry?.remarks || "")
              : "",
            goods_not_ready_reason: goodsNotReady
              ? getGoodsNotReadyReason(
                  latestInspection?.goods_not_ready,
                  latestInspection?.remarks || "",
                )
              : "",
          };
        })
        .filter(Boolean);
    });
    const inspection_rows = inspections.map((inspection) => {
      const inspectedQty = Number(inspection?.checked || 0);
      const qcRecord = inspection?.qc || {};
      const itemCodeKey = normalizeItemCodeKey(qcRecord?.item?.item_code || "");
      const itemDoc = itemDocByCodeKey.get(itemCodeKey) || null;
      const reportCbmPerUnit = resolveItemReportCbmPerUnit(
        itemDoc,
        inspection,
        { allowPlainInspectionFallback: false },
      );
      const hasReportCbm = reportCbmPerUnit > 0;
      const inspectedCbmTotal = hasReportCbm ? reportCbmPerUnit * inspectedQty : 0;
      const cbmSnapshot = buildNormalizedCbmSnapshot(
        inspection?.cbm && typeof inspection.cbm === "object"
          ? inspection.cbm
          : qcRecord?.cbm || {},
      );
      const inspectionStatus = resolveInspectionRecordStatus({
        checked: inspection?.checked,
        goodsNotReady: inspection?.goods_not_ready,
        explicitStatus: inspection?.status,
      });
      const isTransferred = isTransferredStatusValue(inspectionStatus);
      const isRejected = isRejectedStatusValue(inspectionStatus);

      return {
        inspection_id: inspection._id,
        inspection_date:
          isTransferredInspectionOnReportDate(inspection) ||
          isRejectedInspectionOnReportDate(inspection)
          ? reportDate
          : inspection.inspection_date || null,
        order_id:
          qcRecord?.order_meta?.order_id || qcRecord?.order?.order_id || "N/A",
        vendor:
          normalizeText(qcRecord?.order_meta?.vendor || qcRecord?.order?.vendor) ||
          "N/A",
        brand: qcRecord?.order_meta?.brand || qcRecord?.order?.brand || "N/A",
        item_code: qcRecord?.item?.item_code || "N/A",
        description: qcRecord?.item?.description || "N/A",
        inspected_quantity: inspectedQty,
        passed_quantity: dailyPassedQuantities.get(String(inspection?._id)) || 0,
        vendor_requested: Number(inspection?.vendor_requested || 0),
        vendor_offered: Number(inspection?.vendor_offered || 0),
        pending_after: Number(inspection?.pending_after || 0),
        goods_not_ready: isGoodsNotReadyMarked(
          inspection?.goods_not_ready,
          inspectionStatus,
        ),
        inspection_status: inspectionStatus,
        is_transferred: isTransferred,
        is_rejected: isRejected,
        transfer_note: isTransferred
          ? normalizeText(inspection?.remarks || "")
          : "",
        rejection_reason: isRejected
          ? normalizeText(inspection?.remarks || "")
          : "",
        goods_not_ready_reason: getGoodsNotReadyReason(
          inspection?.goods_not_ready,
          inspection?.remarks || "",
        ),
        report_cbm_per_unit: hasReportCbm
          ? toRoundedNumber(reportCbmPerUnit)
          : null,
        report_cbm_total: hasReportCbm
          ? toRoundedNumber(inspectedCbmTotal)
          : null,
        inspected_cbm_total: inspectedCbmTotal,
        cbm: cbmSnapshot,
        remarks: inspection?.remarks || "",
        inspector: inspection?.inspector
          ? {
              _id: inspection.inspector._id,
              name: inspection.inspector.name,
              email: inspection.inspector.email,
              role: inspection.inspector.role,
            }
          : {
              _id: null,
              name: "Unassigned",
              email: "",
              role: "",
            },
      };
    });

    const allFilterableRows = [...aligned_requests, ...inspection_rows];
    const brandOptionsBase = selectedVendor
      ? allFilterableRows.filter((row) => normalizeText(row?.vendor) === selectedVendor)
      : allFilterableRows;
    const vendorOptionsBase = selectedBrand
      ? allFilterableRows.filter((row) => String(row?.brand || "") === selectedBrand)
      : allFilterableRows;
    const brand_options = normalizeDistinctValues(
      brandOptionsBase.map((row) => row?.brand || ""),
    );
    const vendor_options = normalizeDistinctValues(
      vendorOptionsBase.map((row) => row?.vendor || ""),
    );
    const matchesDailyReportFilters = (row = {}) => {
      if (selectedBrand && String(row?.brand || "") !== selectedBrand) return false;
      if (selectedVendor && normalizeText(row?.vendor) !== selectedVendor) return false;
      return true;
    };

    const sortedAlignedRequests = [...aligned_requests]
      .filter(matchesDailyReportFilters)
      .sort(compareAlignedRows);

    const filteredInspectionRows = inspection_rows.filter(matchesDailyReportFilters);

    const inspectorMap = new Map();
    let totalInspectedCbm = 0;
    for (const inspectionRow of filteredInspectionRows) {
      const inspectorId = String(
        inspectionRow?.inspector?._id || "unassigned",
      );

      if (!inspectorMap.has(inspectorId)) {
        inspectorMap.set(inspectorId, {
          inspector: inspectionRow?.inspector || {
            _id: null,
            name: "Unassigned",
            email: "",
            role: "",
          },
          total_inspected_quantity: 0,
          total_inspected_cbm: 0,
          inspections_count: 0,
          inspections: [],
        });
      }

      const entry = inspectorMap.get(inspectorId);
      entry.total_inspected_quantity += Number(
        inspectionRow?.inspected_quantity || 0,
      );
      entry.total_inspected_cbm += Number(
        inspectionRow?.inspected_cbm_total || 0,
      );
      totalInspectedCbm += Number(inspectionRow?.inspected_cbm_total || 0);
      entry.inspections_count += 1;
      entry.inspections.push(inspectionRow);
    }

    for (const inspectorEntry of inspectorMap.values()) {
      inspectorEntry.inspections = Array.isArray(inspectorEntry.inspections)
        ? [...inspectorEntry.inspections].sort(compareInspectionRows)
        : [];
    }

    const inspector_compiled = Array.from(inspectorMap.values()).sort((a, b) =>
      String(a?.inspector?.name || "").localeCompare(
        String(b?.inspector?.name || ""),
      ),
    );

    const totalInspectedQty = inspector_compiled.reduce(
      (sum, entry) => sum + Number(entry.total_inspected_quantity || 0),
      0,
    );

    res.json({
      date: reportDate,
      filters: {
        brand: selectedBrand,
        vendor: selectedVendor,
        brand_options,
        vendor_options,
      },
      summary: {
        aligned_requests_count: sortedAlignedRequests.length,
        inspectors_count: inspector_compiled.length,
        inspections_count: filteredInspectionRows.length,
        total_inspected_quantity: totalInspectedQty,
        total_inspected_cbm: toRoundedNumber(totalInspectedCbm),
      },
      aligned_requests: sortedAlignedRequests,
      inspector_compiled,
      sort: {
        aligned: {
          sort_by: alignedSortBy,
          sort_order: alignedSortOrder,
        },
        inspection: {
          sort_by: inspectionSortBy,
          sort_order: inspectionSortOrder,
        },
      },
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: err.message });
  }
};

exports.addQcReminders = async (req, res) => {
  const files = flattenUploadedFiles(req.files);
  const localCleanupPaths = files.map((file) => file?.path);
  const uploadedObjectKeys = [];

  try {
    const qcId = String(req.params.id || "").trim();
    if (!mongoose.Types.ObjectId.isValid(qcId)) {
      return res.status(400).json({ message: "Invalid QC id" });
    }

    let rawReminders;
    try {
      rawReminders = JSON.parse(String(req.body?.reminders || "[]"));
    } catch (_error) {
      return res.status(400).json({ message: "Reminders must be valid data" });
    }
    if (!Array.isArray(rawReminders) || rawReminders.length === 0) {
      return res.status(400).json({ message: "Add at least one reminder" });
    }

    const usedImageIndexes = new Set();
    const roleKey = normalizeUserRoleKey(req.user?.role);
    if (roleKey !== "qc" && !isManagerLikeRole(roleKey)) {
      return res.status(403).json({ message: "Only QC users, managers, and admins can create reminders" });
    }
    const reminders = rawReminders.map((entry, index) => {
      const comment = normalizeText(entry?.comment || "");
      if (!comment) {
        throw new Error(`Reminder ${index + 1} needs a comment`);
      }
      if (comment.length > 2000) {
        throw new Error(`Reminder ${index + 1} comment cannot exceed 2000 characters`);
      }

      const rawType = normalizeText(entry?.type || REMINDER_TYPES.QC).toLowerCase();
      if (![REMINDER_TYPES.QC, REMINDER_TYPES.ADMIN].includes(rawType)) {
        throw new Error(`Reminder ${index + 1} has an invalid type`);
      }
      if (roleKey === "qc" && rawType !== REMINDER_TYPES.QC) {
        throw new Error("QC users can only create QC reminders");
      }

      const rawImageIndex = entry?.image_index;
      if (rawImageIndex === undefined || rawImageIndex === null || rawImageIndex === "") {
        return { comment, type: rawType, imageIndex: null };
      }

      const imageIndex = Number(rawImageIndex);
      if (
        !Number.isInteger(imageIndex) ||
        imageIndex < 0 ||
        imageIndex >= files.length ||
        usedImageIndexes.has(imageIndex)
      ) {
        throw new Error(`Reminder ${index + 1} has an invalid image`);
      }
      usedImageIndexes.add(imageIndex);
      return { comment, type: rawType, imageIndex };
    });
    if (usedImageIndexes.size !== files.length) {
      return res.status(400).json({ message: "Each reminder image must be assigned once" });
    }

    const qc = await QC.findById(qcId)
      .populate("inspector")
      .populate({
        path: "order",
        match: applyDataAccessMatch(ACTIVE_ORDER_MATCH, req.user),
        select: "_id",
      });
    if (!qc || !qc.order) {
      return res.status(404).json({ message: "QC record not found" });
    }

    if (roleKey === "qc") {
      const currentUserId = String(req.user?._id || req.user?.id || "").trim();
      const alignedInspectorId = String(qc?.inspector?._id || qc?.inspector || "").trim();
      if (!currentUserId || currentUserId !== alignedInspectorId) {
        return res.status(403).json({ message: "QC can only add reminders to aligned records" });
      }
    }

    const uploadedBy = buildAuditActor(req.user);
    const createdAt = new Date();
    const remindersToSave = reminders.map((reminder) => ({
      _id: new mongoose.Types.ObjectId(),
      type: reminder.type,
      status: "pending",
      comment: reminder.comment,
      image: null,
      linked_qc: qc._id,
      created_by: uploadedBy,
      createdAt,
    }));

    for (let index = 0; index < reminders.length; index += 1) {
      const imageIndex = reminders[index].imageIndex;
      if (imageIndex === null) continue;

      const preparedUpload = await prepareSingleQcImageUpload({
        file: files[imageIndex],
        fallbackOriginalName: `reminder-${index + 1}.jpg`,
      });
      localCleanupPaths.push(...(preparedUpload?.cleanupPaths || []));
      const uploadResult = await uploadPreparedQcImage({
        preparedUpload,
        folder: "qc-reminders",
        qcId: String(qc._id),
        inspectionId: String(remindersToSave[index]._id),
        targetField: "reminder_image",
      });
      if (uploadResult?.key && !uploadResult?.reusedExistingObject) {
        uploadedObjectKeys.push(uploadResult.key);
      }
      remindersToSave[index].image = buildStoredQcImageEntry({
        uploadResult,
        hash: preparedUpload.hash,
        uploadedAt: createdAt,
        uploadedBy,
        thumbnail: { status: "pending" },
      });
    }

    const order = await Order.findById(qc.order._id);
    if (!order) {
      throw new Error("Linked order not found");
    }
    order.reminders.push(...remindersToSave);
    order.updated_by = uploadedBy;
    qc.updated_by = uploadedBy;
    await Promise.all([order.save(), qc.save()]);
    uploadedObjectKeys.length = 0;

    return res.status(201).json({
      message: `${remindersToSave.length} reminder${remindersToSave.length === 1 ? "" : "s"} saved successfully`,
      data: remindersToSave,
    });
  } catch (error) {
    await Promise.allSettled(
      uploadedObjectKeys.map((key) => cleanupUploadedQcImageObject(key)),
    );
    return res.status(400).json({
      message: error.message || "Failed to save reminders",
    });
  } finally {
    await cleanupLocalQcImageFiles(localCleanupPaths);
  }
};

exports.changeOrderReminder = async (req, res) => {
  if (!isManagerLikeRole(req.user?.role)) {
    return res.status(403).json({ message: "Only admins and managers can change reminders" });
  }
  const reminderId = req.params.reminderId;
  if (!mongoose.isObjectIdOrHexString(reminderId)) {
    return res.status(400).json({ message: "Invalid reminder id" });
  }
  const deleting = req.method === "DELETE";
  const comment = typeof req.body?.comment === "string" ? req.body.comment.trim() : "";
  if (!deleting && (!comment || comment.length > 2000)) {
    return res.status(400).json({ message: "Enter a reminder comment of 1 to 2000 characters" });
  }
  try {
    const result = await Order.updateOne(
      applyDataAccessMatch({ archived: { $ne: true }, "reminders._id": reminderId }, req.user),
      {
        ...(deleting ? { $pull: { reminders: { _id: reminderId } } } : {}),
        $set: {
          updated_by: buildAuditActor(req.user),
          ...(!deleting ? { "reminders.$.comment": comment } : {}),
        },
      },
    );
    if (!result.matchedCount) return res.status(404).json({ message: "Reminder not found" });
    return res.json({ message: deleting ? "Reminder deleted" : "Reminder updated" });
  } catch (error) {
    console.error("Change order reminder error:", error);
    return res.status(500).json({ message: "Failed to change reminder" });
  }
};

exports.resolveOrderReminder = async (req, res) => {
  try {
    const reminderId = String(req.params.reminderId || "").trim();
    if (!mongoose.Types.ObjectId.isValid(reminderId)) {
      return res.status(400).json({ message: "Invalid reminder id" });
    }

    const order = await Order.findOne(
      applyDataAccessMatch(
        { archived: { $ne: true }, "reminders._id": reminderId },
        req.user,
      ),
    );
    if (!order) return res.status(404).json({ message: "Reminder not found" });

    const reminder = order.reminders.id(reminderId);
    if (!reminder) return res.status(404).json({ message: "Reminder not found" });

    const roleKey = normalizeUserRoleKey(req.user?.role);
    const reminderType = normalizeReminderType(reminder.type);
    if (roleKey === "qc") {
      const contextQcId = String(req.body?.qc_id || req.body?.qcId || "").trim();
      if (reminderType !== REMINDER_TYPES.QC || !mongoose.Types.ObjectId.isValid(contextQcId)) {
        return res.status(403).json({ message: "QC can only resolve QC reminders from an aligned request" });
      }
      const contextQc = await QC.findOne(
        { _id: contextQcId },
      )
        .select("inspector item order")
        .populate({
          path: "order",
          match: applyDataAccessMatch(ACTIVE_ORDER_MATCH, req.user),
          select: "_id item",
        })
        .lean();
      const currentUserId = String(req.user?._id || req.user?.id || "").trim();
      if (
        !contextQc?.order ||
        !currentUserId ||
        String(contextQc.inspector || "") !== currentUserId ||
        normalizeText(contextQc?.item?.item_code || contextQc?.order?.item?.item_code) !==
          normalizeText(order?.item?.item_code)
      ) {
        return res.status(403).json({ message: "QC can only resolve reminders from an aligned request" });
      }
    } else if (!isManagerLikeRole(roleKey)) {
      return res.status(403).json({ message: "You are not authorized to resolve reminders" });
    }

    if (normalizeReminderStatus(reminder.status) !== "resolved") {
      reminder.status = "resolved";
      reminder.resolved_by = buildAuditActor(req.user);
      reminder.resolvedAt = new Date();
      order.updated_by = buildAuditActor(req.user);
      await order.save();
    }

    return res.json({
      message: "Reminder resolved",
      data: serializeReminder({ reminder, order }),
    });
  } catch (error) {
    return res.status(400).json({ message: error.message || "Failed to resolve reminder" });
  }
};

exports.uploadQcImages = async (req, res) => {
  const requestStartedAt = Date.now();
  try {
    const qcId = String(req.params.id || "").trim();
    if (!mongoose.Types.ObjectId.isValid(qcId)) {
      return res.status(400).json({ success: false, message: "Invalid QC id" });
    }

    const qc = await QC.findById(qcId)
      .populate("inspector")
      .populate({
        path: "order",
        match: applyDataAccessMatch(ACTIVE_ORDER_MATCH, req.user),
        select: "status quantity shipment order_id brand vendor",
      });

    if (!qc || !qc.order) {
      return res.status(404).json({ success: false, message: "QC record not found" });
    }

    const uploadMode = String(
      req.body?.upload_mode || req.body?.uploadMode || QC_IMAGE_UPLOAD_MODES.SINGLE,
    )
      .trim()
      .toLowerCase();
    if (
      uploadMode !== QC_IMAGE_UPLOAD_MODES.SINGLE &&
      uploadMode !== QC_IMAGE_UPLOAD_MODES.BULK
    ) {
      return res.status(400).json({
        success: false,
        message: "Invalid QC image upload mode",
      });
    }

    const files = flattenUploadedFiles(req.files);
    if (files.length === 0) {
      return res.status(400).json({ success: false, message: "No image uploaded" });
    }
    if (files.length > MAX_QC_IMAGE_UPLOAD_COUNT) {
      return res.status(400).json({
        success: false,
        message: `You can upload up to ${MAX_QC_IMAGE_UPLOAD_COUNT} QC images in one request`,
      });
    }
    if (uploadMode === QC_IMAGE_UPLOAD_MODES.SINGLE && files.length !== 1) {
      return res.status(400).json({
        success: false,
        message: "Single image upload accepts exactly one image",
      });
    }

    if (!isWasabiConfigured()) {
      return res.status(500).json({
        success: false,
        message: "Wasabi storage is not configured",
      });
    }

    const imageType = String(
      req.body?.image_type || req.body?.imageType || "qc_images",
    )
      .trim()
      .toLowerCase();

    if (
      imageType !== "qc_images" &&
      imageType !== "hardware_inspection" &&
      imageType !== "rejected_images"
    ) {
      return res.status(400).json({ success: false, message: "Invalid image type" });
    }
    if (
      imageType === "rejected_images" &&
      files.length > MAX_REJECTION_IMAGE_COUNT
    ) {
      return res.status(400).json({
        success: false,
        message: `You can upload up to ${MAX_REJECTION_IMAGE_COUNT} rejection images per inspection record`,
      });
    }

    const requestedInspectionId = normalizeText(
      req.body?.inspection_id || req.body?.inspectionId || "",
    );
    const targetInspection = await resolveInspectionImageUploadTarget({
      qc,
      user: req.user,
      inspectionId: requestedInspectionId,
    });
    const allInspectionRecords = await Inspection.find({ qc: qc._id })
      .select("_id qc qc_images hardware_inspection rejected_images")
      .lean();

    const singleImageComment = normalizeText(req.body?.comment || "");
    if (imageType === "rejected_images" && !singleImageComment) {
      return res.status(400).json({
        success: false,
        message: "A rejection remark is required for rejection images",
      });
    }
    const uploadedBy = buildAuditActor(req.user);

    let maxSuccessfulUploads = 0;
    let limitMessage = "";
    let totalLimit = 0;
    let currentCount = 0;
    const imageTypeLabel = imageType === "hardware_inspection"
      ? "hardware inspection image"
      : imageType === "rejected_images"
        ? "rejection image"
        : "QC image";
    const storageFolder = imageType === "hardware_inspection"
      ? "hardware-inspection"
      : imageType === "rejected_images"
        ? "qc-rejected-images"
        : "qc-images";
    const targetInspectionImages = getImageListFromQc(targetInspection, imageType);
    const duplicateSourceImages = getQcWideImageEntriesForField({
      qc,
      inspections: allInspectionRecords,
      field: imageType,
    });

    if (imageType === "hardware_inspection") {
      currentCount = targetInspectionImages.length;
      totalLimit = HARDWARE_INSPECTION_IMAGE_LIMIT;
      maxSuccessfulUploads = Math.max(0, totalLimit - currentCount);
      limitMessage =
        `Hardware inspection image limit reached (max ${HARDWARE_INSPECTION_IMAGE_LIMIT} images).`;
    } else if (imageType === "rejected_images") {
      currentCount = targetInspectionImages.length;
      totalLimit = MAX_REJECTION_IMAGE_COUNT;
      maxSuccessfulUploads = Math.max(0, totalLimit - currentCount);
      limitMessage =
        `Rejection image limit reached (max ${MAX_REJECTION_IMAGE_COUNT} images per inspection record).`;
    } else {
      currentCount = targetInspectionImages.length;
      totalLimit = QC_IMAGE_UPLOAD_LIMIT_PER_INSPECTION_RECORD;
      maxSuccessfulUploads = Math.max(0, totalLimit - currentCount);
      limitMessage =
        `QC image limit reached. ${currentCount} of ${totalLimit} images already uploaded for this inspection.`;
    }

    if (maxSuccessfulUploads <= 0) {
      return res.status(400).json({
        success: false,
        message: limitMessage,
        data: {
          image_type: imageType,
        total_limit: totalLimit,
        current_count: currentCount,
        remaining_slots: 0,
        inspection_id: targetInspection._id,
        inspection_record_count: getQcInspectionRecordCount(qc),
      },
      });
    }

    const {
      uploadedCount,
      skippedDuplicateCount,
      skippedDuplicates,
      failedCount,
      failures,
      optimizedCount,
      bytesSaved,
      processedCount,
      totalRequestedCount,
    } = await processQcImageBatch({
      qc,
      inspectionId: String(targetInspection._id),
      ownerModel: "inspection",
      files,
      idempotencyKeys: normalizeUploadIdempotencyKeys(req.body, files.length),
      existingImages: duplicateSourceImages,
      uploadMode,
      singleImageComment,
      uploadedBy,
      targetField: imageType,
      storageFolder,
      maxSuccessfulUploads,
      uploadLimitMessage: limitMessage,
      requestStartedAt,
    });

    let message = `${imageTypeLabel} upload request processed`;
    if (uploadedCount > 0) {
      message = `${uploadedCount} ${imageTypeLabel}${uploadedCount === 1 ? "" : "s"} uploaded successfully`;
    } else if (skippedDuplicateCount > 0 && failedCount === 0) {
      message = `All selected ${imageTypeLabel}s were duplicates and were skipped`;
    } else if (failedCount > 0 && uploadedCount === 0 && skippedDuplicateCount === 0) {
      message = `No ${imageTypeLabel}s were uploaded`;
    }

    if (skippedDuplicateCount > 0 && uploadedCount > 0) {
      message += `. ${skippedDuplicateCount} duplicate${skippedDuplicateCount === 1 ? "" : "s"} skipped.`;
    }
    if (failedCount > 0) {
      message += `${message.endsWith(".") ? "" : "."} ${failedCount} file${failedCount === 1 ? "" : "s"} failed.`;
    }

    return res.status(200).json({
      success: true,
      message,
      data: {
        qc_id: qc._id,
        uploaded_count: uploadedCount,
        skipped_duplicate_count: skippedDuplicateCount,
        skipped_duplicates: skippedDuplicates,
        failed_count: failedCount,
        failures,
        optimized_count: optimizedCount,
        bytes_saved: bytesSaved,
        processed_count: processedCount,
        total_requested_count: totalRequestedCount,
        image_type: imageType,
        inspection_id: targetInspection._id,
        total_limit: totalLimit,
        current_count: currentCount + uploadedCount,
        remaining_slots: Math.max(0, maxSuccessfulUploads - uploadedCount),
        inspection_record_count: getQcInspectionRecordCount(qc),
      },
    });
  } catch (error) {
    console.error("Upload QC Images Error:", error);
    return res.status(Number(error?.statusCode || 500)).json({
      success: false,
      message: error.message || "Failed to upload QC images",
    });
  } finally {
    const files = flattenUploadedFiles(req.files);
    await cleanupLocalQcImageFiles(files.map((file) => file?.path));
  }
};

exports.deleteQcImages = async (req, res) => {
  try {
    const qcId = String(req.params.id || "").trim();
    if (!mongoose.Types.ObjectId.isValid(qcId)) {
      return res.status(400).json({ success: false, message: "Invalid QC id" });
    }

    const qc = await QC.findById(qcId)
      .populate("inspector")
      .populate({
        path: "order",
        match: applyDataAccessMatch(ACTIVE_ORDER_MATCH, req.user),
        select: "status quantity shipment order_id brand vendor",
      });

    if (!qc || !qc.order) {
      return res.status(404).json({ success: false, message: "QC record not found" });
    }

    const normalizedRole = normalizeUserRoleKey(req.user?.role);
    const isAdmin = isAdminLikeRole(normalizedRole);
    const isManager = !isAdmin && isManagerLikeRole(normalizedRole);
    const hasElevatedAccess = isAdmin || isManager;
    const currentUserId = String(req.user?._id || req.user?.id || "").trim();
    const isInspectionDone = isQcOrderInspectionDone(qc, qc?.order);

    if (!hasElevatedAccess && isInspectionDone) {
      return res.status(403).json({
        success: false,
        message:
          "Only admin or manager can delete QC images after inspection is done",
      });
    }

    if (!hasElevatedAccess) {
      if (!currentUserId) {
        return res.status(401).json({ success: false, message: "Unauthorized" });
      }

      const alignedInspectorId = String(
        qc?.inspector?._id || qc?.inspector || "",
      ).trim();
      if (!alignedInspectorId || alignedInspectorId !== currentUserId) {
        return res.status(403).json({
          success: false,
          message: "QC can delete images only for records aligned to them",
        });
      }
    }

    const rawImageIds = Array.isArray(req.body?.image_ids)
      ? req.body.image_ids
      : Array.isArray(req.body?.imageIds)
        ? req.body.imageIds
        : [];
    const rawImageKeys = Array.isArray(req.body?.image_keys)
      ? req.body.image_keys
      : Array.isArray(req.body?.imageKeys)
        ? req.body.imageKeys
        : [];

    const requestedImageIds = Array.from(
      new Set(rawImageIds.map((value) => String(value || "").trim()).filter(Boolean)),
    );
    const requestedImageKeys = Array.from(
      new Set(rawImageKeys.map((value) => normalizeText(value)).filter(Boolean)),
    );

    if (requestedImageIds.length === 0 && requestedImageKeys.length === 0) {
      return res.status(400).json({
        success: false,
        message: "Select at least one QC image to delete",
      });
    }

    const inspectionImageRecords = await Inspection.find({ qc: qc._id })
      .select("_id qc qc_images hardware_inspection goods_not_ready_images rejected_images rejected_image")
      .lean();
    const matchingImageEntries = findMatchingOwnedImages({
      buckets: buildOwnedImageBuckets({
        qc,
        inspections: inspectionImageRecords,
        includeSingleImages: true,
      }),
      requestedImageIds,
      requestedImageKeys,
    });

    if (matchingImageEntries.some(
      ({ field }) => field === "rejected_images" || field === "rejected_image",
    )) {
      return res.status(400).json({
        success: false,
        message: "Rejection images cannot be deleted from the QC image gallery",
      });
    }

    const imagesToDelete = matchingImageEntries.map((entry) => entry.image);

    if (imagesToDelete.length === 0) {
      return res.status(404).json({
        success: false,
        message: "Selected QC images were not found",
      });
    }

    const objectKeysToDelete = [
      ...new Set(imagesToDelete.flatMap(buildImageObjectKeysForCleanup)),
    ];

    const buildPullCondition = (images = []) => {
      const ids = images
        .map((image) => String(image?._id || "").trim())
        .filter((value) => mongoose.Types.ObjectId.isValid(value))
        .map((value) => new mongoose.Types.ObjectId(value));
      const keys = images.map((image) => normalizeText(image?.key || "")).filter(Boolean);
      const conditions = [];

      if (ids.length > 0) {
        conditions.push({ _id: { $in: ids } });
      }
      if (keys.length > 0) {
        conditions.push({ key: { $in: keys } });
      }

      if (conditions.length === 0) return null;
      return conditions.length === 1 ? conditions[0] : { $or: conditions };
    };
    const deleteGroups = new Map();
    matchingImageEntries
      .filter((entry) => entry.isArray)
      .forEach((entry) => {
        const groupKey = [
          entry.ownerModel,
          entry.ownerId,
          entry.field,
        ].join(":");
        const group = deleteGroups.get(groupKey) || {
          ownerModel: entry.ownerModel,
          ownerId: entry.ownerId,
          qcId: entry.qcId,
          field: entry.field,
          images: [],
        };
        group.images.push(entry.image);
        deleteGroups.set(groupKey, group);
      });

    if (deleteGroups.size === 0) {
      return res.status(400).json({
        success: false,
        message: "Selected QC images are invalid",
      });
    }

    await Promise.all(
      [...deleteGroups.values()].map((group) => {
        const condition = buildPullCondition(group.images);
        if (!condition) return Promise.resolve();

        const Model = group.ownerModel === "inspection" ? Inspection : QC;
        const query =
          group.ownerModel === "inspection"
            ? { _id: group.ownerId, qc: qc._id }
            : { _id: qc._id };

        return Model.updateOne(
          query,
          {
            $pull: {
              [group.field]: condition,
            },
            $set: {
              updated_by: buildAuditActor(req.user),
            },
          },
        );
      }),
    );

    const storageDeleteResults = await Promise.allSettled(
      objectKeysToDelete.map((key) => deleteObject(key)),
    );
    const failedStorageDeletes = storageDeleteResults.filter(
      (entry) => entry.status === "rejected",
    );

    return res.status(200).json({
      success: true,
      message:
        failedStorageDeletes.length > 0
          ? `${imagesToDelete.length} QC image${imagesToDelete.length === 1 ? "" : "s"} removed. Some storage objects could not be deleted.`
          : `${imagesToDelete.length} QC image${imagesToDelete.length === 1 ? "" : "s"} deleted successfully`,
      data: {
        qc_id: qc._id,
        deleted_count: imagesToDelete.length,
        storage_delete_failure_count: failedStorageDeletes.length,
      },
    });
  } catch (error) {
    console.error("Delete QC Images Error:", error);
    return res.status(500).json({
      success: false,
      message: error.message || "Failed to delete QC images",
    });
  }
};

exports.downloadQcImageFile = async (req, res) => {
  try {
    const qcId = String(req.params.id || "").trim();
    const requestedImageId = String(
      req.query?.image_id ?? req.query?.imageId ?? "",
    ).trim();
    const requestedImageKey = normalizeText(
      req.query?.image_key ?? req.query?.imageKey ?? "",
    );

    if (!mongoose.Types.ObjectId.isValid(qcId)) {
      return res.status(400).json({
        success: false,
        message: "Invalid QC id",
      });
    }

    if (!requestedImageId && !requestedImageKey) {
      return res.status(400).json({
        success: false,
        message: "Select a QC image to download",
      });
    }

    const qc = await QC.findById(qcId)
      .select(
        "order order_id inspector inspection_record qc_images hardware_inspection goods_not_ready_images rejected_images rejected_image",
      )
      .populate({
        path: "order",
        match: applyDataAccessMatch(QC_READ_ORDER_MATCH, req.user),
        select: "_id vendor brand archived",
      });

    if (!await hasViewableQcOrder(qc)) {
      return res.status(404).json({
        success: false,
        message: "QC record not found",
      });
    }

    const normalizedRole = String(req.user?.role || "").trim().toLowerCase();
    if (normalizedRole === "qc") {
      if (!await canViewQc(req.user, qc)) {
        return res.status(403).json({
          success: false,
          message: "You do not have access to this QC record",
        });
      }
    }

    const inspectionImageRecords = await Inspection.find({ qc: qc._id })
      .select(
        "_id qc qc_images hardware_inspection goods_not_ready_images rejected_images rejected_image",
      )
      .lean();
    const matchingImages = findMatchingOwnedImages({
      buckets: buildOwnedImageBuckets({
        qc,
        inspections: inspectionImageRecords,
        includeSingleImages: true,
      }),
      requestedImageIds: requestedImageId ? [requestedImageId] : [],
      requestedImageKeys: requestedImageKey ? [requestedImageKey] : [],
    });
    const imageToDownload = matchingImages[0]?.image || null;

    if (!imageToDownload) {
      return res.status(404).json({
        success: false,
        message: "Selected QC image was not found",
      });
    }

    const storageKey = normalizeText(imageToDownload?.key || "");
    if (!storageKey) {
      return res.status(404).json({
        success: false,
        message: "Selected QC image is missing a storage key",
      });
    }

    const objectData = await getObjectBuffer(storageKey);
    const fileName =
      path.basename(
        normalizeText(imageToDownload?.originalName || storageKey),
      ) || "qc-image";

    res.setHeader(
      "Content-Type",
      normalizeText(
        objectData?.contentType || imageToDownload?.contentType || "",
      ) || "application/octet-stream",
    );
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="${fileName.replace(/"/g, "")}"`,
    );

    return res.status(200).send(objectData.buffer);
  } catch (error) {
    console.error("Download QC Image File Error:", error);
    return res.status(500).json({
      success: false,
      message: error?.message || "Failed to download QC image",
    });
  }
};

exports.downloadQcImages = async (req, res) => {
  try {
    const qcId = String(req.params.id || "").trim();
    if (!mongoose.Types.ObjectId.isValid(qcId)) {
      return res.status(400).json({
        success: false,
        message: "Invalid QC id",
      });
    }

    const qc = await QC.findById(qcId)
      .select(
        "order order_id order_meta item request_date last_inspected_date inspector inspection_record qc_images hardware_inspection goods_not_ready_images rejected_images rejected_image",
      )
      .populate({
        path: "order",
        match: applyDataAccessMatch(QC_READ_ORDER_MATCH, req.user),
        select: "_id vendor brand archived",
      });

    if (!await hasViewableQcOrder(qc)) {
      return res.status(404).json({
        success: false,
        message: "QC record not found",
      });
    }

    const normalizedRole = String(req.user?.role || "").trim().toLowerCase();
    if (normalizedRole === "qc") {
      if (!await canViewQc(req.user, qc)) {
        return res.status(403).json({
          success: false,
          message: "You do not have access to this QC record",
        });
      }
    }

    const rawImageIds = Array.isArray(req.body?.image_ids)
      ? req.body.image_ids
      : Array.isArray(req.body?.imageIds)
        ? req.body.imageIds
        : [];
    const rawImageKeys = Array.isArray(req.body?.image_keys)
      ? req.body.image_keys
      : Array.isArray(req.body?.imageKeys)
        ? req.body.imageKeys
        : [];

    const requestedImageIds = Array.from(
      new Set(rawImageIds.map((value) => String(value || "").trim()).filter(Boolean)),
    );
    const requestedImageKeys = Array.from(
      new Set(rawImageKeys.map((value) => normalizeText(value)).filter(Boolean)),
    );

    if (requestedImageIds.length === 0 && requestedImageKeys.length === 0) {
      return res.status(400).json({
        success: false,
        message: "Select at least one QC image to download",
      });
    }

    const previousImageHistory =
      await findPreviousPoImageHistoryForItem({
        qcDoc: qc,
        user: req.user,
      });
    const currentInspectionImageRecords = await Inspection.find({ qc: qc._id })
      .select(
        "_id qc qc_images hardware_inspection goods_not_ready_images rejected_images rejected_image",
      )
      .lean();
    const getImagesFromBuckets = (buckets = []) =>
      (Array.isArray(buckets) ? buckets : []).flatMap((bucket) => bucket.images);
    const eligibleImages = [
      ...getImagesFromBuckets(
        buildOwnedImageBuckets({
          qc,
          inspections: currentInspectionImageRecords,
          includeSingleImages: true,
        }),
      ),
      ...previousImageHistory.flatMap(getPreviousPoHistoryImages),
    ];
    const dedupedEligibleImages = [
      ...new Map(
        eligibleImages.map((image, index) => [
          String(image?._id || image?.key || `image-${index}`).trim(),
          image,
        ]),
      ).values(),
    ];
    const imagesToDownload = dedupedEligibleImages.filter((image) => {
      const imageId = String(image?._id || "").trim();
      const imageKey = normalizeText(image?.key || "");
      return (
        (imageId && requestedImageIds.includes(imageId)) ||
        (imageKey && requestedImageKeys.includes(imageKey))
      );
    });

    if (imagesToDownload.length === 0) {
      return res.status(404).json({
        success: false,
        message: "Selected QC images were not found",
      });
    }

    const archiveLabel = normalizeText(qc?.order_id || qc?._id || "qc-images");
    const archiveResult = await createQcImagesArchiveFile({
      images: imagesToDownload,
      archiveLabel,
    });

    res.setHeader("Content-Type", "application/zip");
    res.setHeader("Content-Length", String(archiveResult.archiveSize));
    res.setHeader("X-Accel-Buffering", "no");

    await new Promise((resolve, reject) => {
      try {
        res.download(
          archiveResult.archivePath,
          String(archiveResult.archiveFileName || "qc-images.zip").replace(/"/g, ""),
          (downloadError) => {
            fsp.rm(archiveResult.archivePath, { force: true }).catch(() => {});

            if (!downloadError) {
              resolve();
              return;
            }

            if (res.headersSent) {
              resolve();
              return;
            }

            reject(downloadError);
          },
        );
      } catch (downloadError) {
        fsp.rm(archiveResult.archivePath, { force: true }).catch(() => {});
        reject(downloadError);
      }
    });
    return undefined;
  } catch (error) {
    console.error("Download QC Images Error:", error);
    if (res.headersSent) {
      return res.end();
    }

    return res.status(500).json({
      success: false,
      message: error?.message || "Failed to download QC images",
    });
  }
};

const loadPreviousInspectedPoImages = async ({ qcData, user, itemCode }) => {
  const previousImageHistory =
    await findPreviousPoImageHistoryForItem({
      qcDoc: qcData,
      user,
    });
  return Promise.all(
    previousImageHistory.map(async (historyEntry) => {
      const record = historyEntry.qc_record;
      const inspectionRecord = historyEntry.inspection_record;
      const imageOwner = getPreviousPoHistoryOwner(historyEntry);
      const rejectedImage = getSingleImageAsList(
        imageOwner?.rejected_image,
      )[0];

      return {
        qc_id: record?._id,
        inspection_id: inspectionRecord?._id || null,
        history_source: historyEntry.history_source,
        order_id:
          normalizeText(record?.order_meta?.order_id) ||
          normalizeText(record?.order?.order_id),
        archived: record?.order?.archived === true,
        brand:
          normalizeText(record?.order_meta?.brand) ||
          normalizeText(record?.order?.brand),
        vendor:
          normalizeText(record?.order_meta?.vendor) ||
          normalizeText(record?.order?.vendor),
        item_code: normalizeText(record?.item?.item_code || itemCode),
        inspector: inspectionRecord?.inspector || record?.inspector || null,
        inspection_date:
          inspectionRecord?.inspection_date || inspectionRecord?.createdAt || "",
        last_inspected_date:
          inspectionRecord?.inspection_date ||
          inspectionRecord?.createdAt ||
          record?.last_inspected_date ||
          "",
        qc_images: await buildSignedQcImageList(
          getImageListFromQc(imageOwner, "qc_images").filter(
            hasStoredImageReference,
          ),
        ),
        hardware_inspection: await buildSignedQcImageList(
          getImageListFromQc(imageOwner, "hardware_inspection").filter(
            hasStoredImageReference,
          ),
        ),
        goods_not_ready_images: await buildSignedQcImageList(
          getImageListFromQc(imageOwner, "goods_not_ready_images").filter(
            hasStoredImageReference,
          ),
        ),
        rejected_images: await buildSignedQcImageList(
          getImageListFromQc(imageOwner, "rejected_images").filter(
            hasStoredImageReference,
          ),
        ),
        rejected_image: rejectedImage
          ? {
              ...rejectedImage,
              ...(await buildSignedQcImage(rejectedImage)),
            }
          : null,
      };
    }),
  );
};

exports.getQCById = async (req, res) => {
  try {
    const view = req.query?.view;
    const query = QC.findById(req.params.id).populate({
      path: "order",
      match: applyDataAccessMatch(QC_READ_ORDER_MATCH, req.user),
    });
    if (view === "previous_images") {
      query.select("order order_id inspector item.item_code order_meta request_date last_inspected_date inspection_record");
    } else {
      query.populate("inspector", "name email role")
        .populate("createdBy", "name email role")
        .populate("request_history.inspector", "name email role")
        .populate("request_history.createdBy", "name email role")
        .populate("request_history.updated_by.user", "name email role")
        .populate("updated_by.user", "name email role")
        .populate({
          path: "inspection_record",
          options: { sort: { inspection_date: -1, createdAt: -1 } },
          populate: [
            { path: "inspector", select: "name email role" },
            { path: "updated_by.user", select: "name email role" },
          ],
        });
    }
    const qc = await query;

    if (!await hasViewableQcOrder(qc)) {
      return res.status(404).json({ message: "QC record not found" });
    }

    const normalizedRole = String(req.user?.role || "")
      .trim()
      .toLowerCase();
    const isQcUser = normalizedRole === "qc";
    if (isQcUser) {
      if (!await canViewQc(req.user, qc)) {
        return res.status(403).json({
          message: "You do not have access to this QC record",
        });
      }
    }

    const qcData = qc.toObject();
    const itemCode = normalizeText(
      qcData?.item?.item_code || qcData?.order?.item?.item_code || "",
    );
    if (view === "previous_images") {
      const data = await loadPreviousInspectedPoImages({ qcData, user: req.user, itemCode });
      return res.json({ data });
    }
    let itemMaster = itemCode
      ? await Item.findOne(
        applyDataAccessMatch(
          {
            code: {
              $regex: `^${escapeRegex(itemCode)}$`,
              $options: "i",
            },
          },
          req.user,
          {
            brandFields: ["brand", "brand_name", "brands"],
            vendorFields: ["vendors"],
          },
        ),
      )
          .select(
            "code name description brand_name brands vendors country_of_origin finish claim_tenures claim_percentage barcode_exempted inspected_weight pis_weight weight cbm kd mounting_file_needed pis_barcode pis_master_barcode pis_inner_barcode pis_logistics_ean inspected_logistics_ean pis_logistics_eans inspected_logistics_eans qc.barcode qc.master_barcode qc.inner_barcode inspected_item_LBH inspected_item_sizes inspected_item_top_LBH inspected_item_bottom_LBH pis_item_LBH pis_item_sizes pis_item_top_LBH pis_item_bottom_LBH item_LBH inspected_box_LBH inspected_box_sizes inspected_box_mode inspected_box_top_LBH inspected_box_bottom_LBH inspected_top_LBH inspected_bottom_LBH pis_box_LBH pis_box_sizes pis_box_mode pis_box_top_LBH pis_box_bottom_LBH box_LBH image cad_file pis_file assembly_file logistics_ean mounting_file packeging_ppt shipping_marks shipping_mark_updated file_approvals",
          )
          .lean()
      : null;
    if (itemMaster?.claim_tenures?.length) {
      const tenureIds = itemMaster.claim_tenures
        .map((claim) => claim?.tenure_id)
        .filter((id) => mongoose.Types.ObjectId.isValid(id));
      const tenures = tenureIds.length
        ? await Tenure.find({ _id: { $in: tenureIds } }).select("_id from_date to_date").lean()
        : [];
      const tenureById = new Map(tenures.map((tenure) => [String(tenure._id), tenure]));
      itemMaster = {
        ...itemMaster,
        claim_tenures: itemMaster.claim_tenures.map((claim) => ({
          ...claim,
          from_date: claim.from_date || tenureById.get(String(claim.tenure_id))?.from_date,
          to_date: claim.to_date || tenureById.get(String(claim.tenure_id))?.to_date,
        })),
      };
    }
    const itemFinishEntries = Array.isArray(itemMaster?.finish)
      ? itemMaster.finish
      : [];
    const finishIds = [
      ...new Set(
        itemFinishEntries
          .map((entry) => String(entry?.finish_id || "").trim())
          .filter((value) => mongoose.Types.ObjectId.isValid(value)),
      ),
    ];
    const finishUniqueCodes = [
      ...new Set(
        itemFinishEntries
          .map((entry) => String(entry?.unique_code || "").trim().toUpperCase())
          .filter(Boolean),
      ),
    ];
    const finishDocs =
      finishIds.length > 0 || finishUniqueCodes.length > 0
        ? await Finish.find({
            $or: [
              ...(finishIds.length > 0
                ? [
                    {
                      _id: {
                        $in: finishIds.map(
                          (value) => new mongoose.Types.ObjectId(value),
                        ),
                      },
                    },
                  ]
                : []),
              ...(finishUniqueCodes.length > 0
                ? [{ unique_code: { $in: finishUniqueCodes } }]
                : []),
            ],
          })
            .select("_id unique_code front_image back_image image")
            .lean()
        : [];
    const finishDocById = new Map(
      finishDocs.map((finishDoc) => [
        String(finishDoc?._id || "").trim(),
        finishDoc,
      ]),
    );
    const finishDocByUniqueCode = new Map(
      finishDocs.map((finishDoc) => [
        String(finishDoc?.unique_code || "").trim().toUpperCase(),
        finishDoc,
      ]),
    );
    const requestBaseUrl = getRequestBaseUrl(req);
    const signedFinishEntries = await Promise.all(
      itemFinishEntries.map(async (entry) => {
        const finishId = String(entry?.finish_id || "").trim();
        const uniqueCode = String(entry?.unique_code || "").trim().toUpperCase();
        const matchedFinish =
          (finishId ? finishDocById.get(finishId) : null) ||
          (uniqueCode ? finishDocByUniqueCode.get(uniqueCode) : null) ||
          null;
        const storedFrontImage = matchedFinish?.front_image || {};
        const frontImage = String(
          storedFrontImage?.key || storedFrontImage?.public_id || storedFrontImage?.link || "",
        ).trim()
          ? storedFrontImage
          : matchedFinish?.image || {};
        const backImage = matchedFinish?.back_image || {};
        const hasFrontImage = Boolean(
          String(frontImage?.key || frontImage?.public_id || frontImage?.link || "").trim(),
        );
        const hasBackImage = Boolean(
          String(backImage?.key || backImage?.public_id || backImage?.link || "").trim(),
        );

        return {
          ...entry,
          finish_id: matchedFinish?._id || null,
          front_image: hasFrontImage
            ? buildFinishImagePublicUrl(entry, requestBaseUrl, frontImage, "front")
            : null,
          back_image: hasBackImage
            ? buildFinishImagePublicUrl(entry, requestBaseUrl, backImage, "back")
            : null,
        };
      }),
    );
    const signedItemFiles = itemMaster
      ? await Promise.all([
          buildSignedItemImage(itemMaster?.image),
          buildSignedItemFile(itemMaster?.cad_file, {
            logLabel: "CAD file",
          }),
          buildSignedItemFile(itemMaster?.pis_file, {
            logLabel: "PIS file",
          }),
          buildSignedItemFile(itemMaster?.assembly_file, {
            logLabel: "Assembly file",
          }),
          buildSignedItemFile(itemMaster?.mounting_file, {
            logLabel: "Mounting file",
          }),
          buildSignedItemFile(itemMaster?.packeging_ppt, {
            logLabel: "Packaging PPT",
          }),
          buildSignedItemFileList(itemMaster?.shipping_marks?.files, {
            logLabel: "Shipping mark",
          }),
          buildSignedItemFile(itemMaster?.shipping_marks?.ean, {
            logLabel: "EAN",
          }),
          buildSignedItemFileList(itemMaster?.shipping_marks?.flat_carton, {
            logLabel: "Flat carton",
          }),
          buildSignedItemFile(itemMaster?.shipping_marks?.three_d_carton, {
            logLabel: "3D carton",
          }),
          buildSignedItemFile(itemMaster?.shipping_marks?.shipping_marks_1, {
            logLabel: "Shipping marks 1",
          }),
          buildSignedItemFile(itemMaster?.shipping_marks?.shipping_marks_2, {
            logLabel: "Shipping marks 2",
          }),
          buildSignedItemFile(itemMaster?.shipping_marks?.flat_carton_1, {
            logLabel: "Flat carton 1",
          }),
          buildSignedItemFile(itemMaster?.shipping_marks?.flat_carton_2, {
            logLabel: "Flat carton 2",
          }),
          buildSignedItemFile(itemMaster?.logistics_ean, {
            logLabel: "Logistics EAN",
          }),
        ])
      : [];
    const itemMasterWithSignedUrls = itemMaster
      ? {
          ...itemMaster,
          finish: signedFinishEntries,
          image: signedItemFiles[0],
          cad_file: signedItemFiles[1],
          pis_file: signedItemFiles[2],
          assembly_file: signedItemFiles[3],
          logistics_ean: signedItemFiles[14],
          mounting_file: signedItemFiles[4],
          packeging_ppt: signedItemFiles[5],
          shipping_marks: {
            files: signedItemFiles[6],
            ean: signedItemFiles[7],
            flat_carton: signedItemFiles[8],
            three_d_carton: signedItemFiles[9],
            shipping_marks_1: signedItemFiles[10],
            shipping_marks_2: signedItemFiles[11],
            flat_carton_1: signedItemFiles[12],
            flat_carton_2: signedItemFiles[13],
          },
        }
      : null;
    const qcImagesWithSignedUrls = await buildSignedQcImageList(qcData?.qc_images);
    const hardwareInspectionImagesWithSignedUrls =
      await buildSignedQcImageList(qcData?.hardware_inspection);
    const goodsNotReadyImagesWithSignedUrls =
      await buildSignedQcImageList(qcData?.goods_not_ready_images);
    const sortedInspectionRecords = Array.isArray(qcData.inspection_record)
      ? [...qcData.inspection_record].sort(sortInspectionRecordsLatestFirst)
      : [];
    const signedInspectionRecords = await Promise.all(
      sortedInspectionRecords.map(async (record) => ({
        ...record,
        qc_images: await buildSignedQcImageList(record?.qc_images),
        hardware_inspection: await buildSignedQcImageList(
          record?.hardware_inspection,
        ),
        goods_not_ready_images: await buildSignedQcImageList(
          record?.goods_not_ready_images,
        ),
        rejected_images: await buildSignedQcImageList(record?.rejected_images),
        rejected_image: record?.rejected_image
          ? {
              ...record.rejected_image,
              ...(await buildSignedQcImage(record.rejected_image)),
            }
          : null,
      })),
    );
    const itemReminders = await findItemRemindersForQc({
      qcDoc: qcData,
      user: req.user,
    });
    const previousInspectedPoImages = view === "details"
      ? []
      : await loadPreviousInspectedPoImages({ qcData, user: req.user, itemCode });
    const rejectedImageWithSignedUrl = qcData?.rejected_image
      ? await buildSignedQcImage(qcData.rejected_image)
      : null;
    const latestInspectionRejectedImage =
      getLatestRejectedInspectionImage(signedInspectionRecords);
    const sortedLabels = normalizeLabels(qcData.labels);
    const sortedRequestHistory = Array.isArray(qcData.request_history)
      ? [...qcData.request_history].sort((a, b) => {
          const aTime = Math.max(
            toSortableTimestamp(a?.request_date),
            toSortableTimestamp(a?.createdAt),
          );
          const bTime = Math.max(
            toSortableTimestamp(b?.request_date),
            toSortableTimestamp(b?.createdAt),
          );
          return bTime - aTime;
        })
      : [];
    if (qcData?.order) {
      qcData.order = {
        ...qcData.order,
        status: resolveQcOrderStatus(qcData, qcData.order),
      };
    }

    const currentRequest = resolveLatestRequestEntry(qcData.request_history);
    const userId = String(req.user?._id || req.user?.id || "");
    const isArchivedOrder = qc.order.archived === true;
    const readOnly = isArchivedOrder || (isQcUser && !ownsQc(req.user, qc));
    const availability = isQcUser
      ? getQcUserLatestRequestAvailability(qcData, sortedInspectionRecords, { currentUserId: userId })
      : null;
    const hasRequest = Boolean(currentRequest) || toNonNegativeNumber(qcData.quantities?.quantity_requested, 0) > 0;
    const isManager = isManagerLikeRole(req.user?.role);
    const hasEditPermission = !isArchivedOrder && (isQcUser || isManager) && await userHasPermission(req.user, "qc", "edit");
    const canUpdate = hasEditPermission && !readOnly && hasRequest && (isManager || Boolean(availability?.isAvailable));
    const currentInspectorId = String(currentRequest?.inspector?._id || currentRequest?.inspector || qc.inspector?._id || qc.inspector || "");
    const canRunTests = hasEditPermission && !readOnly && isQcUser && Boolean(userId) && currentInspectorId === userId;
    const editPermissionMessage = "Your role does not have permission to update QC records.";
    const updateDisabledReason = isArchivedOrder
      ? "Archived PO details are read-only."
      : !hasRequest
        ? "QC is not requested yet. Align QC request before updating."
        : (isQcUser || isManager) && !hasEditPermission
          ? editPermissionMessage
          : availability?.reason || "Only admin, manager, or aligned QC can update this record.";
    res.json({
      data: {
        ...qcData,
        read_only: readOnly,
        shipping_mark_updated: Boolean(itemMaster?.shipping_mark_updated),
        item_master: itemMasterWithSignedUrls,
        qc_images: qcImagesWithSignedUrls,
        hardware_inspection: hardwareInspectionImagesWithSignedUrls,
        previous_inspected_po_images: previousInspectedPoImages,
        goods_not_ready_images: goodsNotReadyImagesWithSignedUrls,
        item_reminders: itemReminders,
        rejected_image: latestInspectionRejectedImage
          ? latestInspectionRejectedImage
          : rejectedImageWithSignedUrl
          ? {
              ...qcData.rejected_image,
              ...rejectedImageWithSignedUrl,
            }
          : qcData?.rejected_image || null,
        labels: sortedLabels,
        latest_request_history_id: currentRequest?._id || null,
        current_request_actions: {
          can_update: canUpdate,
          update_disabled_reason: canUpdate ? "" : updateDisabledReason,
          can_run_tests: canRunTests,
          run_tests_disabled_reason: canRunTests ? "" : isArchivedOrder
            ? "Archived PO details are read-only."
            : isQcUser && !hasEditPermission
              ? editPermissionMessage
              : "Only the assigned QC inspector can run tests.",
        },
        request_history: sortedRequestHistory,
        inspection_record: signedInspectionRecords.map((record) => ({ ...record, ...getInspectionPassedFields(record, qcData) })),
      },
    });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

const editInspectionRecords = async (req, res) => {
  try {
    const qcId = String(req.params.id || "").trim();
    const idempotencyKey = normalizeText(req.get?.("Idempotency-Key")).slice(0, 200);
    const payloadRecords = Array.isArray(req.body?.records)
      ? req.body.records
      : [];

    if (!mongoose.Types.ObjectId.isValid(qcId)) {
      return res.status(400).json({ message: "Invalid QC id" });
    }

    if (idempotencyKey) {
      const existingFollowUp = await QcUpdateFollowUp.findOne({
        qc: qcId,
        idempotency_key: idempotencyKey,
      }).lean();
      if (existingFollowUp) {
        const existingQc = await QC.findOne(
          applyDataAccessMatch({ _id: qcId }, req.user),
        );
        if (existingQc) {
          return res.status(200).json({
            message: "Inspection records updated successfully",
            data: existingQc,
            follow_up: { id: String(existingFollowUp._id), status: existingFollowUp.state },
            idempotent: true,
          });
        }
      }
    }

    if (payloadRecords.length === 0) {
      return res
        .status(400)
        .json({ message: "At least one inspection row is required" });
    }

    const qc = await QC.findById(qcId).populate({
      path: "order",
      match: applyDataAccessMatch(ACTIVE_ORDER_MATCH, req.user),
      select: "_id status quantity shipment order_id brand vendor item qc_record",
    });
    if (!qc || !qc.order) {
      return res.status(404).json({ message: "QC record not found" });
    }

    const qcItemCode = normalizeText(qc?.item?.item_code);
    const itemDocForBarcodeRequirement = qcItemCode
      ? await Item.findOne(
          applyDataAccessMatch(
            {
              code: {
                $regex: `^${escapeRegex(qcItemCode)}$`,
                $options: "i",
              },
            },
            req.user,
            {
              brandFields: ["brand", "brand_name", "brands"],
              vendorFields: ["vendors"],
            },
          ),
        )
      : null;
    const pisMasterBarcode = getPisLogisticsEan(itemDocForBarcodeRequirement);
    const requiresPisBarcode = requiresLogisticsEanScanValidation(
      itemDocForBarcodeRequirement,
    );
    if (
      !itemDocForBarcodeRequirement ||
      (requiresPisBarcode &&
        (!Number.isFinite(Number(pisMasterBarcode)) ||
          Number(pisMasterBarcode) <= 0))
    ) {
      return res.status(400).json({
        message: "A valid PIS barcode is required before updating inspection records.",
      });
    }

    const inspectionDocs = await Inspection.find({ qc: qc._id });
    if (inspectionDocs.length === 0) {
      return res
        .status(404)
        .json({ message: "No inspection records found for this QC record" });
    }
    const beforeQcSnapshot = buildQcEditLogSnapshot(
      qc.toObject(),
      inspectionDocs.map((doc) => doc.toObject()),
    );
    const linkedOrderBefore =
      qc?.order && mongoose.Types.ObjectId.isValid(qc.order)
        ? await Order.findOne(applyDataAccessMatch({ _id: qc.order }, req.user))
        : null;
    const beforeOrderSnapshot = buildOrderAuditSnapshotForQc(linkedOrderBefore);

    const inspectionMap = new Map(
      inspectionDocs.map((doc) => [String(doc._id), doc]),
    );
    const requestHistoryEntries = Array.isArray(qc?.request_history)
      ? qc.request_history
      : [];
    const requestHistoryEntryById = new Map(
      requestHistoryEntries.map((entry) => [String(entry?._id || "").trim(), entry]),
    );
    const inspectorChangedRequestHistoryEntries = new Set();
    const requestHistoryDateUpdates = new Map();
    const imageUploadIntents = [];
    const usedImageUploadIntentIds = new Set();
    const submittedInspectionRecordIds = new Set();
    const labelProjectionChangedRecordIds = new Set();
    const qcRequestedQuantityCap = resolveRequestedQuantityFromQc(qc);
    const normalizedRole = normalizeUserRoleKey(req.user?.role);
    const isQcUser = normalizedRole === "qc";
    const canEditAllInspectionRecords = isManagerLikeRole(normalizedRole);
    const canChangeInspectionInspector = isStrictAdminRoleKey(normalizedRole);
    const currentUserId = String(req.user?._id || req.user?.id || "").trim();
    const isCurrentUserLabelExempt = isLabelExemptUser(currentUserId);
    const latestRequestEntryForPermission = resolveLatestRequestEntry(
      requestHistoryEntries,
    );
    const alignedInspectorId = String(
      latestRequestEntryForPermission?.inspector?._id ||
        latestRequestEntryForPermission?.inspector ||
        qc?.inspector?._id ||
        qc?.inspector ||
        "",
    ).trim();
    const isCurrentUserAlignedToQc =
      Boolean(currentUserId) &&
      Boolean(alignedInspectorId) &&
      alignedInspectorId === currentUserId;
    const canLabelExemptUserEditInspectionRecord = (record = {}) => {
      if (!isCurrentUserLabelExempt || !currentUserId) return false;

      const recordInspectorId = String(
        record?.inspector?._id || record?.inspector || "",
      ).trim();
      if (isQcUser) {
        return Boolean(recordInspectorId) && recordInspectorId === currentUserId;
      }
      if (isCurrentUserAlignedToQc) return true;
      return Boolean(recordInspectorId) && recordInspectorId === currentUserId;
    };
    const parseRequiredDate = (value, fieldName) => {
      const rawValue = String(value || "").trim();
      if (!rawValue) {
        throw new Error(`${fieldName} is required`);
      }
      const normalizedIso = toISODateString(rawValue);
      if (!normalizedIso) {
        throw new Error(`${fieldName} must be a valid date`);
      }
      return normalizedIso;
    };

    const parseRequiredInspector = (value) => {
      const inspectorId = String(value || "").trim();
      if (!inspectorId) {
        throw new Error("Inspector is required");
      }
      if (!mongoose.Types.ObjectId.isValid(inspectorId)) {
        throw new Error("Inspector id is invalid");
      }
      return inspectorId;
    };

	    const parseNonNegativeField = (value, fieldName) => {
	      const parsed = Number(value);
	      if (!Number.isFinite(parsed) || parsed < 0) {
	        throw new Error(`${fieldName} must be a valid non-negative number`);
	      }
	      return parsed;
	    };

    const parseWholePieceField = (value, fieldName) => {
      const parsed = Number(value);
      if (!Number.isFinite(parsed) || !Number.isInteger(parsed) || parsed < 0) {
        throw new Error(`${fieldName} must be a non-negative whole number`);
      }
      return parsed;
    };

	    const parseOptionalNonNegativeField = (value, fieldName) => {
	      if (value === undefined) return { hasInput: false, value: null };
	      const parsed = Number(value);
	      if (!Number.isFinite(parsed) || parsed < 0) {
	        throw new Error(`${fieldName} must be a valid non-negative number`);
	      }
	      return { hasInput: true, value: parsed };
	    };

      const parseOptionalBarcodeField = (
        value,
        fieldName,
        { allowBlankDefault = false } = {},
      ) => {
        if (value === undefined) return { hasInput: false, value: null };
        const normalized = String(value ?? "").trim();
        if (!normalized || /^0+$/.test(normalized)) {
          if (!allowBlankDefault) {
            throw new Error(`${fieldName} cannot be blank`);
          }
          return { hasInput: true, value: "" };
        }
        if (!/^\d+$/.test(normalized)) {
          throw new Error(`${fieldName} must contain digits only`);
        }
        return { hasInput: true, value: normalized };
      };

	    const parseInspectionSizeEntries = (
	      value,
	      fieldName,
	      { weightKey = "", mode = BOX_PACKAGING_MODES.INDIVIDUAL } = {},
	    ) => {
	      if (value === undefined) return { hasInput: false, value: null };
	      if (value === null) return { hasInput: true, value: [] };
	      if (!Array.isArray(value)) {
	        throw new Error(`${fieldName} must be an array`);
	      }
	      const sizeEntryLimit = getSizeEntryLimitForField(fieldName);
	      if (value.length > sizeEntryLimit) {
	        throw new Error(`${fieldName} cannot exceed ${sizeEntryLimit} entries`);
	      }

	      const isBoxSizeField = fieldName === "inspected_box_sizes";
	      const resolvedBoxMode = isBoxSizeField
	        ? detectBoxPackagingMode(mode, value)
	        : BOX_PACKAGING_MODES.INDIVIDUAL;
	      if (
	        isBoxSizeField &&
	        resolvedBoxMode === BOX_PACKAGING_MODES.INDIVIDUAL_MASTER &&
	        value.length > 1
	      ) {
	        throw new Error(`${fieldName} must contain exactly 1 entry in individual packing + master mode`);
	      }
	      const seenRemarks = new Set();

	      const parsedEntries = value.map((entry = {}, entryIndex) => {
	        const entryLabel = `${fieldName}[${entryIndex}]`;
	        const L = parseNonNegativeField(entry?.L, `${entryLabel}.L`);
	        const B = parseNonNegativeField(entry?.B, `${entryLabel}.B`);
	        const H = parseNonNegativeField(entry?.H, `${entryLabel}.H`);
	        const isCartonEntry =
	          isBoxSizeField && resolvedBoxMode === BOX_PACKAGING_MODES.CARTON;
	        const isIndividualMasterEntry =
	          isBoxSizeField && resolvedBoxMode === BOX_PACKAGING_MODES.INDIVIDUAL_MASTER;
	        const cartonRemark = isCartonEntry
	          ? entryIndex === 0 ? "inner" : "master"
	          : "";
	        const normalizedRemark = isCartonEntry || isIndividualMasterEntry
	          ? isIndividualMasterEntry ? "master" : cartonRemark
	          : normalizeText(entry?.remark || entry?.type || "").toLowerCase();
	        const defaultSingleRemark = isBoxSizeField ? "box" : "item";

	        if (value.length > 1 && !isCartonEntry && !isIndividualMasterEntry) {
	          if (!normalizedRemark) {
	            throw new Error(`${entryLabel}.remark is required`);
	          }
	          if (seenRemarks.has(normalizedRemark)) {
	            throw new Error(`${fieldName} remarks must be unique`);
	          }
	          seenRemarks.add(normalizedRemark);
	        }

	        const parsedEntry = {
	          L,
	          B,
	          H,
	          remark: value.length > 1 ? normalizedRemark : normalizedRemark || defaultSingleRemark,
	        };

	        if (weightKey) {
	          parsedEntry[weightKey] = parseNonNegativeField(
	            entry?.[weightKey],
	            `${entryLabel}.${weightKey}`,
	          );
	        }

	        if (isBoxSizeField) {
	          if (resolvedBoxMode === BOX_PACKAGING_MODES.CARTON) {
	            parsedEntry.remark = cartonRemark;
	            parsedEntry.box_type = cartonRemark;
	            parsedEntry.item_count_in_inner =
	              cartonRemark === "inner"
	                ? parseNonNegativeField(
	                    entry?.item_count_in_inner,
	                    `${entryLabel}.item_count_in_inner`,
	                  )
	                : 0;
	            parsedEntry.box_count_in_master =
	              cartonRemark === "master"
	                ? parseNonNegativeField(
	                    entry?.box_count_in_master,
	                    `${entryLabel}.box_count_in_master`,
	                  )
	                : 0;
	          } else if (resolvedBoxMode === BOX_PACKAGING_MODES.INDIVIDUAL_MASTER) {
	            parsedEntry.remark = "master";
	            parsedEntry.box_type = "master";
	            parsedEntry.item_count_in_inner = 0;
	            parsedEntry.box_count_in_master = parseNonNegativeField(
	              entry?.box_count_in_master,
	              `${entryLabel}.box_count_in_master`,
	            );
	            if (parsedEntry.box_count_in_master <= 0) {
	              throw new Error(
	                `${entryLabel}.box_count_in_master must be greater than 0`,
	              );
	            }
	          } else {
	            parsedEntry.box_type = "individual";
	            parsedEntry.item_count_in_inner = 0;
	            parsedEntry.box_count_in_master = 0;
	          }
	        }

	        return parsedEntry;
	      });

	      return { hasInput: true, value: parsedEntries, mode: resolvedBoxMode };
	    };

    const buildLabelsFromRanges = (ranges = []) => {
      const normalizedRanges = [];
      const generatedLabels = [];

      for (let i = 0; i < ranges.length; i++) {
        const range = ranges[i] || {};
        const hasStart = String(range.start ?? "").trim() !== "";
        const hasEnd = String(range.end ?? "").trim() !== "";

        if (!hasStart && !hasEnd) continue;
        if (!hasStart || !hasEnd) {
          throw new Error(
            `Both start and end are required for label range ${i + 1}`,
          );
        }

        const start = Number(range.start);
        const end = Number(range.end);
        if (!Number.isInteger(start) || !Number.isInteger(end)) {
          throw new Error(`Label range ${i + 1} must contain integer values`);
        }
        if (start < 0 || end < 0) {
          throw new Error(
            `Label range ${i + 1} must contain non-negative values`,
          );
        }
        if (start > end) {
          throw new Error(
            `Start cannot be greater than end in label range ${i + 1}`,
          );
        }

        normalizedRanges.push({ start, end });
        for (let label = start; label <= end; label++) {
          generatedLabels.push(label);
        }
      }

      return { generatedLabels, normalizedRanges };
    };

    const resolveLinkedRequestHistoryEntry = (record) => {
      const requestHistoryId = String(record?.request_history_id || "").trim();
      if (requestHistoryId && requestHistoryEntryById.has(requestHistoryId)) {
        return requestHistoryEntryById.get(requestHistoryId) || null;
      }

      const recordRequestedDate = toISODateString(
        record?.requested_date || record?.inspection_date || record?.createdAt,
      );
      const recordInspectorId = String(
        record?.inspector?._id || record?.inspector || "",
      ).trim();

      if (!recordRequestedDate) return null;

      const exactMatch = requestHistoryEntries.find((entry) => {
        const entryRequestDate = toISODateString(entry?.request_date);
        const entryInspectorId = String(
          entry?.inspector?._id || entry?.inspector || "",
        ).trim();
        return (
          entryRequestDate === recordRequestedDate &&
          (!recordInspectorId || entryInspectorId === recordInspectorId)
        );
      });
      if (exactMatch) return exactMatch;

      return (
        requestHistoryEntries.find(
          (entry) => toISODateString(entry?.request_date) === recordRequestedDate,
        ) || null
      );
    };

    for (const row of payloadRecords) {
      const recordId = String(row?._id || row?.id || "").trim();
      if (!recordId || !mongoose.Types.ObjectId.isValid(recordId)) {
        throw new Error("Invalid inspection record id in payload");
      }

      const record = inspectionMap.get(recordId);
      if (!record) {
        throw new Error(
          `Inspection record ${recordId} does not belong to this QC`,
        );
      }

      const imageUploadIntentId = normalizeText(
        row?.image_upload_intent_id || row?.imageUploadIntentId,
      );
      let newRejectionImages = [];
      if (imageUploadIntentId) {
        if (usedImageUploadIntentIds.has(imageUploadIntentId)) {
          throw new Error("Each rejection image upload intent can be used once");
        }
        const imageUploadIntent = await getOpenIntent({
          intentId: imageUploadIntentId,
          user: req.user,
          qcId: String(qc._id),
          operation: "rejection",
          imageType: "rejected_images",
          inspectionId: recordId,
          requestHistoryId: String(record.request_history_id || ""),
        });
        newRejectionImages = addIntentImagesToInspection({
          intent: imageUploadIntent,
          inspection: record,
        });
        usedImageUploadIntentIds.add(imageUploadIntentId);
        imageUploadIntents.push(imageUploadIntent);
      }

      const canEditRecord =
        canEditAllInspectionRecords ||
        canLabelExemptUserEditInspectionRecord(record);
      if (!canEditRecord) {
        return res.status(403).json({
          message: "You are not allowed to update this inspection record",
        });
      }

      let qcUpdateAllowance = null;
      if (isQcUser) {
        qcUpdateAllowance = getQcUserInspectionUpdateAllowance({
          inspectionRecord: record,
          userId: currentUserId,
          hasExistingUpdate: hasInspectionRecordActivity({
            checked: record?.checked,
            passed: record?.passed,
            rejected: record?.rejected,
            vendorOffered: record?.vendor_offered,
            labelsAdded: record?.labels_added,
            labelRanges: record?.label_ranges,
            goodsNotReady: record?.goods_not_ready,
            status: record?.status,
          }),
        });
        if (!qcUpdateAllowance.isAvailable) {
          return res.status(403).json({ message: qcUpdateAllowance.reason });
        }
      }

      const requestedDate = parseRequiredDate(
        row?.requested_date ?? row?.request_date ?? record.requested_date,
        "Requested date",
      );
      const inspectionDate = parseRequiredDate(
        row?.inspection_date ?? record.inspection_date,
        "Inspection date",
      );
      const inspectorId = parseRequiredInspector(
        row?.inspector ?? row?.inspector_id ?? record.inspector,
      );
      const existingInspectorId = String(
        record?.inspector?._id || record?.inspector || "",
      ).trim();
      const labelProjectionBefore = {
        inspector: record.inspector,
        request_history_id: record.request_history_id,
        inspection_date: record.inspection_date,
        labels_added: record.labels_added,
      };
      if (inspectorId !== existingInspectorId && !canChangeInspectionInspector) {
        return res.status(403).json({
          message: "Only admins can change inspection record inspectors",
        });
      }
      if (
        !canEditAllInspectionRecords &&
        isCurrentUserLabelExempt &&
        inspectorId !== existingInspectorId
      ) {
        return res.status(403).json({
          message: "Label-exempt users cannot reassign inspection records",
        });
      }

      const rawVendorRequested =
        row?.vendor_requested ??
        record.vendor_requested ??
        qcRequestedQuantityCap;
      const vendorRequested = parseNonNegativeField(
        (
          Number(rawVendorRequested) > 0
            ? rawVendorRequested
            : qcRequestedQuantityCap
        ),
        "Vendor requested",
      );
      const requestEntry = (qc.request_history || []).find(
        (entry) => String(entry._id) === String(record.request_history_id),
      );
      const requestedLimit = Number(
        requestEntry?.quantity_requested ?? record.vendor_requested ?? qcRequestedQuantityCap,
      );
      if (vendorRequested > requestedLimit) {
        throw new Error(`Requested quantity cannot exceed the original request (${requestedLimit})`);
      }
      const vendorOffered = parseNonNegativeField(
        row?.vendor_offered ?? record.vendor_offered,
        "Vendor offered",
      );
      const checked = parseWholePieceField(
        row?.checked ?? record.checked,
        "Checked quantity",
      );
      const submittedPassed = parseWholePieceField(
        row?.passed ?? record.passed,
        "Passed quantity",
      );
      const submittedRejected = parseWholePieceField(
        row?.rejected ?? record.rejected ?? 0,
        "Rejected quantity",
      );
      const recordIsGoodsNotReady = isGoodsNotReadyInspectionRecord(record);
      const passed = recordIsGoodsNotReady
        ? toNonNegativeNumber(record?.passed, 0)
        : submittedPassed;
      const rejected = recordIsGoodsNotReady
        ? toNonNegativeNumber(record?.rejected, 0)
        : submittedRejected;
      const quantityError = getInspectionQuantityError({
        checked,
        passed,
        rejected,
        offered: vendorOffered,
        requested: vendorRequested,
      });
      if (quantityError) throw new Error(quantityError);

	      const parsedInspectedBoxMode = detectBoxPackagingMode(
	        row?.inspected_box_mode ?? record?.inspected_box_mode,
	        row?.inspected_box_sizes ?? record?.inspected_box_sizes,
	      );
	      const parsedBarcode = parseOptionalBarcodeField(
	        row?.barcode,
	        "Barcode",
	        { allowBlankDefault: true },
	      );
	      const parsedMasterBarcode = parseOptionalBarcodeField(
	        row?.master_barcode,
	        "Master barcode",
	        { allowBlankDefault: true },
	      );
	      const parsedInnerBarcode = parseOptionalBarcodeField(
	        row?.inner_barcode,
	        "Inner barcode",
	        {
          allowBlankDefault: requiresInnerBarcode(parsedInspectedBoxMode),
	        },
	      );
	      const parsedInspectedItemSizes = parseInspectionSizeEntries(
	        row?.inspected_item_sizes,
	        "inspected_item_sizes",
	        { weightKey: "net_weight" },
	      );
	      const parsedInspectedBoxSizes = parseInspectionSizeEntries(
	        row?.inspected_box_sizes,
	        "inspected_box_sizes",
	        {
	          weightKey: "gross_weight",
	          mode: parsedInspectedBoxMode,
	        },
	      );
      const effectiveInspectedItemSizes = parsedInspectedItemSizes.hasInput
        ? parsedInspectedItemSizes.value
        : record?.inspected_item_sizes || [];
      const effectiveInspectedBoxSizes = parsedInspectedBoxSizes.hasInput
        ? parsedInspectedBoxSizes.value
        : record?.inspected_box_sizes || [];

      if (isQcUser) {
        const measurementValidationMessage = validateQcInspectionUpdateRequirements({
          checked,
          itemSizes: effectiveInspectedItemSizes,
          boxSizes: effectiveInspectedBoxSizes,
        });

        if (measurementValidationMessage) {
          throw new Error(measurementValidationMessage);
        }
      }

	      const cbmInput = row?.cbm && typeof row.cbm === "object" ? row.cbm : null;
      const existingCbmSnapshot = buildNormalizedCbmSnapshot(record?.cbm);
      const hasExplicitBoxUpdate = hasExplicitCbmBoxInput(cbmInput);
      const hasExplicitTotalUpdate = cbmInput?.total !== undefined;
      let nextCbmSnapshot = existingCbmSnapshot;

      if (cbmInput) {
        if (hasExplicitBoxUpdate) {
          nextCbmSnapshot = buildNormalizedCbmSnapshot({
            box1:
              cbmInput?.box1 !== undefined
                ? cbmInput.box1
                : cbmInput?.top !== undefined
                  ? cbmInput.top
                  : existingCbmSnapshot.box1,
            box2:
              cbmInput?.box2 !== undefined
                ? cbmInput.box2
                : cbmInput?.bottom !== undefined
                  ? cbmInput.bottom
                  : existingCbmSnapshot.box2,
            box3:
              cbmInput?.box3 !== undefined
                ? cbmInput.box3
                : existingCbmSnapshot.box3,
            total:
              hasExplicitTotalUpdate
                ? cbmInput.total
                : existingCbmSnapshot.total,
          });
        } else if (hasExplicitTotalUpdate) {
          nextCbmSnapshot =
            toNonNegativeNumber(existingCbmSnapshot.total, 0) ===
            toNonNegativeNumber(cbmInput.total, 0)
              ? existingCbmSnapshot
              : buildSingleBoxCbmSnapshot(cbmInput.total);
        }
      }

      if (
        (!cbmInput || (!hasExplicitBoxUpdate && !hasExplicitTotalUpdate)) &&
        (parsedInspectedBoxSizes.hasInput || parsedInspectedItemSizes.hasInput || hasOwn(row, "inspected_box_mode"))
      ) {
        const itemSizes = effectiveInspectedItemSizes;
        const boxSizes = effectiveInspectedBoxSizes;
        const boxMode = parsedInspectedBoxMode;

        const boxSummary = buildBoxMeasurementCbmSummary({
          sizes: boxSizes,
          mode: boxMode,
        });

        const calculatedItemCbm = calculateSizeEntriesCbmTotal(itemSizes);
        const calculatedCbm =
          toNonNegativeNumber(boxSummary.total, 0) > 0
            ? boxSummary.total
            : calculatedItemCbm > 0
            ? toNormalizedCbmString(calculatedItemCbm)
            : "0";

        nextCbmSnapshot = buildNormalizedCbmSnapshot({
          box1: boxSummary.first,
          box2: boxSummary.second,
          box3: boxSummary.third,
          total: calculatedCbm,
        });
      }

      const hasLabelRangesField = Array.isArray(row?.label_ranges);
      const labelsFieldInput = Array.isArray(row?.labels_added)
        ? row.labels_added
        : Array.isArray(row?.labels)
          ? row.labels
          : null;
      const hasLabelsField = Array.isArray(labelsFieldInput);
      let nextLabelRanges = Array.isArray(record?.label_ranges)
        ? record.label_ranges
        : [];
      let nextLabelsAdded = normalizeLabels(
        Array.isArray(record?.labels_added) ? record.labels_added : [],
      );

      if (hasLabelRangesField || hasLabelsField) {
        let generatedFromRanges = [];
        let normalizedRanges = [];
        if (hasLabelRangesField) {
          const rangeResult = buildLabelsFromRanges(row?.label_ranges || []);
          generatedFromRanges = rangeResult.generatedLabels;
          normalizedRanges = rangeResult.normalizedRanges;
        }

        if (hasLabelsField) {
          const parsedLabels = labelsFieldInput.map(Number);
          if (
            parsedLabels.some(
              (label) => !Number.isInteger(label) || label < 0,
            )
          ) {
            throw new Error("Labels added must be non-negative integers");
          }
          nextLabelsAdded = normalizeLabels(parsedLabels);
        } else {
          nextLabelsAdded = normalizeLabels(generatedFromRanges);
        }

        nextLabelRanges = hasLabelRangesField ? normalizedRanges : [];
      }
      if (nextLabelsAdded.length > 0 && (
        passed !== Number(record.passed)
        || nextLabelsAdded.join(',') !== normalizeLabels(record.labels_added).join(',')
        || effectiveInspectedBoxSizes.length !== (record.inspected_box_sizes || []).length
        || parsedInspectedBoxMode !== detectBoxPackagingMode(record.inspected_box_mode, record.inspected_box_sizes)
      )) {
        const requirement = {
          totalPassed: passed,
          boxSizesCount: effectiveInspectedBoxSizes.length,
          boxMode: parsedInspectedBoxMode,
          boxSizes: effectiveInspectedBoxSizes,
          actualCount: nextLabelsAdded.length,
        };
        if (nextLabelsAdded.length !== getQcLabelRequirement(requirement).requiredCount) {
          throw new Error(buildQcLabelRequirementMessage(requirement));
        }
      }
      const parseOptionalBooleanField = (value, fallback = false) => {
        if (value === undefined) return fallback;
        if (typeof value === "boolean") return value;
        const normalized = String(value ?? "").trim().toLowerCase();
        if (["true", "1", "yes", "y"].includes(normalized)) return true;
        if (["false", "0", "no", "n", ""].includes(normalized)) return false;
        throw new Error("K/D fields must be boolean");
      };
      const remarks = recordIsGoodsNotReady
        ? String(record?.remarks || "")
        : (row?.remarks !== undefined
            ? String(row.remarks || "")
            : String(record?.remarks || ""));
      const rejectionEvidenceError = getRejectionEvidenceError({
        rejected,
        inspection: record,
        previousRejected: toNonNegativeNumber(record.rejected, 0),
        newImages: newRejectionImages,
      });
      if (rejectionEvidenceError) {
        throw new Error(rejectionEvidenceError);
      }
      const linkedRequestHistoryEntry = resolveLinkedRequestHistoryEntry(record);
      const linkedRequestHistoryId = String(
        linkedRequestHistoryEntry?._id || record?.request_history_id || "",
      ).trim();

      if (linkedRequestHistoryId) {
        const previousRequestedDate = requestHistoryDateUpdates.get(
          linkedRequestHistoryId,
        );
        if (
          previousRequestedDate &&
          previousRequestedDate !== requestedDate
        ) {
          throw new Error(
            "Rows linked to the same request history must use the same request date",
          );
        }
        requestHistoryDateUpdates.set(linkedRequestHistoryId, requestedDate);
      }
      if (
        inspectorId !== existingInspectorId &&
        linkedRequestHistoryEntry
      ) {
        inspectorChangedRequestHistoryEntries.add(linkedRequestHistoryEntry);
      }

      record.request_history_id = linkedRequestHistoryId || record.request_history_id || null;
      record.requested_date = requestedDate;
      record.inspection_date = inspectionDate;
      record.inspector = inspectorId;
      record.vendor_requested = vendorRequested;
      record.vendor_offered = vendorOffered;
      record.checked = checked;
      record.passed = passed;
      record.rejected = rejected;
      record.cbm = nextCbmSnapshot;
	      record.status = recordIsGoodsNotReady
        ? INSPECTION_RECORD_STATUS.GOODS_NOT_READY
        : resolveInspectionRecordStatus({
        checked,
        passed,
        vendorOffered,
        labelsAdded: nextLabelsAdded,
        labelRanges: nextLabelRanges,
        goodsNotReady: record?.goods_not_ready,
        explicitStatus:
          passed <= 0 &&
          (
            isInspectionStatusMatching(
              record?.status,
              INSPECTION_RECORD_STATUS.REJECTED,
            ) ||
            isInspectionStatusMatching(
              record?.status,
              INSPECTION_RECORD_STATUS.SHIFTED_FOR_LATER,
            )
          )
            ? record.status
            : "",
        requestType: qc?.request_type,
      });
	      record.label_ranges = nextLabelRanges;
	      record.labels_added = nextLabelsAdded;
	      record.kd = parseOptionalBooleanField(
	        row?.kd,
	        Boolean(record?.kd ?? record?.inspected_k_d ?? record?.pis_k_d),
	      );
	      const requestedMasterBarcode = parsedMasterBarcode.hasInput
	        ? parsedMasterBarcode.value
	        : parsedBarcode.hasInput
	          ? parsedBarcode.value
	          : undefined;
	      if (requiresPisBarcode) {
	        const resolvedMasterBarcode = resolveBarcodeWithPisDefault({
	          currentValue: record?.master_barcode || record?.barcode,
	          requestedValue: requestedMasterBarcode,
	          pisValue: pisMasterBarcode,
	        });
	        if (
	          !Number.isFinite(Number(resolvedMasterBarcode)) ||
	          Number(resolvedMasterBarcode) <= 0
	        ) {
	          throw new Error("PIS master barcode must be a positive number before updating inspection records.");
	        }
	        record.master_barcode = resolvedMasterBarcode;
	        record.barcode = resolvedMasterBarcode;
	        if (requiresInnerBarcode(parsedInspectedBoxMode)) {
	          const pisInnerBarcode = normalizeText(
	            itemDocForBarcodeRequirement?.pis_inner_barcode || "",
	          );
	          const resolvedInnerBarcode = resolveBarcodeWithPisDefault({
	            currentValue: record?.inner_barcode,
	            requestedValue: parsedInnerBarcode.hasInput
	              ? parsedInnerBarcode.value
	              : undefined,
	            pisValue: pisInnerBarcode,
	          });
	          if (
	            !Number.isFinite(Number(resolvedInnerBarcode)) ||
	            Number(resolvedInnerBarcode) <= 0
	          ) {
	            throw new Error("PIS inner barcode must be a positive number before updating inspection records.");
	          }
	          record.inner_barcode = resolvedInnerBarcode;
	        } else if (parsedInnerBarcode.hasInput) {
	          record.inner_barcode = parsedInnerBarcode.value;
	        }
	      }
	      if (hasOwn(row, "packed_size")) {
	        record.packed_size = Boolean(row.packed_size);
	      }
	      if (hasOwn(row, "finishing")) {
	        record.finishing = Boolean(row.finishing);
	      }
	      if (hasOwn(row, "branding")) {
	        record.branding = Boolean(row.branding);
	      }
	      if (parsedInspectedItemSizes.hasInput) {
	        record.inspected_item_sizes = parsedInspectedItemSizes.value;
	      }
	      if (parsedInspectedBoxSizes.hasInput) {
	        record.inspected_box_mode =
	          parsedInspectedBoxSizes.mode || parsedInspectedBoxMode;
	        record.inspected_box_sizes = parsedInspectedBoxSizes.value;
	      } else if (hasOwn(row, "inspected_box_mode")) {
	        record.inspected_box_mode = parsedInspectedBoxMode;
	      }
	      record.remarks = remarks;
	      record.updated_by = buildAuditActor(req.user);
      if (qcUpdateAllowance) {
        record.qc_update_count = qcUpdateAllowance.currentUpdateCount + 1;
        record.qc_update_window_started_at =
          qcUpdateAllowance.currentUpdateCount > 0
            ? qcUpdateAllowance.windowStartedAt
            : new Date();
      }

      submittedInspectionRecordIds.add(recordId);
      if (hasInspectionLabelProjectionChange(labelProjectionBefore, record)) {
        labelProjectionChangedRecordIds.add(recordId);
      }
	    }

    const requestHistoryUpdatedAt = new Date();
    for (const [requestHistoryId, nextRequestedDate] of requestHistoryDateUpdates) {
      const requestHistoryEntry = requestHistoryEntryById.get(requestHistoryId);
      if (!requestHistoryEntry) continue;

      if (String(requestHistoryEntry?.request_date || "") !== nextRequestedDate) {
        requestHistoryEntry.request_date = nextRequestedDate;
        stampRequestHistoryEntry(requestHistoryEntry, {
          user: req.user,
          updatedAt: requestHistoryUpdatedAt,
        });
      }
    }

    const pendingBefore = new Map(
      inspectionDocs.map((doc) => [String(doc._id), doc.pending_after]),
    );
    applyInspectionRecordPendingAfter(qc, inspectionDocs);

    const inspectionDocsToSave = inspectionDocs.filter(
      (doc) =>
        submittedInspectionRecordIds.has(String(doc._id)) ||
        doc.isModified() ||
        pendingBefore.get(String(doc._id)) !== doc.pending_after,
    );
    for (const inspectionDoc of inspectionDocsToSave) {
      await inspectionDoc.save();
    }
    await Promise.all(
      imageUploadIntents.map((intent) => commitImageUploadIntent({ intent })),
    );
    for (const inspectionDoc of inspectionDocs) {
      if (!labelProjectionChangedRecordIds.has(String(inspectionDoc._id))) continue;
      await mirrorInspectionLabelUsageProjection({
        inspection: inspectionDoc,
        qcDoc: qc,
      });
    }

	    const refreshedInspections = await Inspection.find({ qc: qc._id })
	      .select(
	        "inspection_date requested_date request_history_id inspector checked passed rejected vendor_requested vendor_offered pending_after labels_added label_ranges goods_not_ready rejected_images rejected_image status createdAt barcode master_barcode inner_barcode packed_size finishing branding kd inspected_item_sizes inspected_box_sizes inspected_box_mode cbm",
	      )
	      .lean();

    const mergedLabels = normalizeLabels(
      refreshedInspections.flatMap((record) =>
        Array.isArray(record?.labels_added) ? record.labels_added : [],
      ),
    );

    recalculateQcAggregateQuantities(qc, refreshedInspections);
    qc.labels = mergedLabels;

    const inspectorSyncTimestamp = new Date();
    syncRequestHistoryInspectorsFromInspections(
      [...inspectorChangedRequestHistoryEntries],
      refreshedInspections,
    ).forEach((requestHistoryEntry) => {
      stampRequestHistoryEntry(requestHistoryEntry, {
        user: req.user,
        updatedAt: inspectorSyncTimestamp,
      });
    });

    syncQcRequestHistoryStatuses(qc, refreshedInspections, {
      user: req.user,
    });
    syncQcCurrentRequestFieldsFromHistory(qc, refreshedInspections);

    let latestRecord = null;
    if (refreshedInspections.length > 0) {
      latestRecord = [...refreshedInspections].sort((a, b) => {
        const aTime = Math.max(
          toSortableTimestamp(a?.inspection_date),
          toSortableTimestamp(a?.createdAt),
        );
        const bTime = Math.max(
          toSortableTimestamp(b?.inspection_date),
          toSortableTimestamp(b?.createdAt),
        );
        return bTime - aTime;
      })[0];

      qc.last_inspected_date = String(
        latestRecord?.inspection_date ||
          toDateInputValue(latestRecord?.createdAt) ||
          qc.request_date ||
          qc.last_inspected_date ||
          "",
      );
    } else {
      qc.last_inspected_date = String(
        qc.request_date || qc.last_inspected_date || "",
      );
    }

    if (latestRecord) {
      if (latestRecord.barcode !== undefined) {
        qc.barcode = latestRecord.barcode;
      }
      if (latestRecord.master_barcode !== undefined) {
        qc.master_barcode = latestRecord.master_barcode || latestRecord.barcode;
      }
      if (latestRecord.inner_barcode !== undefined) {
        qc.inner_barcode = latestRecord.inner_barcode;
      }
      if (latestRecord.packed_size !== undefined) {
        qc.packed_size = latestRecord.packed_size;
      }
      if (latestRecord.finishing !== undefined) {
        qc.finishing = latestRecord.finishing;
      }
      if (latestRecord.branding !== undefined) {
        qc.branding = latestRecord.branding;
      }
      if (latestRecord.remarks !== undefined) {
        qc.remarks = latestRecord.remarks;
      }
      if (latestRecord.cbm) {
        qc.cbm = latestRecord.cbm;
      }
    }

    qc.updated_by = buildAuditActor(req.user);
    await qc.save();

    const orderId = qc?.order?._id || qc.order;
    const orderRecord = await Order.findOne(
      applyDataAccessMatch({ _id: orderId }, req.user),
    );
    if (orderRecord && !CLOSED_ORDER_STATUSES.includes(orderRecord.status)) {
      applyQcOrderStatus(qc, orderRecord);
      orderRecord.updated_by = buildAuditActor(req.user);
      await orderRecord.save();
    }

    const qcEditLog = buildQcEditLogPayload({
      reqUser: req.user,
      qcDoc: qc,
      beforeSnapshot: beforeQcSnapshot,
      afterSnapshot: buildQcEditLogSnapshot(qc.toObject(), refreshedInspections),
      operationType: "qc_inspection_record_edit",
      extraRemarks: ["Inspection records edited through admin route."],
    });
    const orderEditLog = orderRecord
      ? buildOrderEditLogPayload({
          reqUser: req.user,
          orderDoc: orderRecord,
          beforeSnapshot: beforeOrderSnapshot,
          afterSnapshot: buildOrderAuditSnapshotForQc(orderRecord),
          extraRemarks: ["Order status recalculated from inspection record edit."],
        })
      : null;
    const followUp = await QcUpdateFollowUp.create({
      qc: qc._id,
      order: orderRecord?._id || null,
      inspection: latestRecord?._id || null,
      idempotency_key: idempotencyKey,
      payload: {
        actor: {
          _id: req.user?._id || req.user?.id || null,
          name: req.user?.name || req.user?.username || req.user?.email || "",
        },
        order_id: qc?.order_meta?.order_id || orderRecord?.order_id || "",
        recalculate_order_cbm: Boolean(
          orderRecord && !CLOSED_ORDER_STATUSES.includes(orderRecord.status),
        ),
        qc_edit_log: qcEditLog,
        order_edit_log: orderEditLog,
      },
    });

    return res.status(200).json({
      message: "Inspection records updated successfully",
      data: qc,
      follow_up: { id: String(followUp._id), status: followUp.state },
    });
  } catch (err) {
    if (
      typeof err?.hasErrorLabel === "function" &&
      err.hasErrorLabel("TransientTransactionError")
    ) {
      throw err;
    }
    if (err?.name === "VersionError") {
      throw err;
    }
    if (isWriteConflictError(err)) {
      throw err;
    }
    if (isTransactionUnsupportedError(err)) {
      throw err;
    }
    if (Number(err?.code) === 11000) {
      throw err;
    }
    console.error("Edit Inspection Records Error:", err);
    return res
      .status(400)
      .json({ message: err.message || "Failed to edit inspection records" });
  }
};

exports.editInspectionRecords = async (req, res) =>
  runTransactionalController({
    connection: mongoose.connection,
    handler: editInspectionRecords,
    onDuplicateKey: async () => {
      const idempotencyKey = normalizeText(req.get?.("Idempotency-Key")).slice(0, 200);
      if (!idempotencyKey) return false;
      const followUp = await QcUpdateFollowUp.findOne({
        qc: req.params.id,
        idempotency_key: idempotencyKey,
      }).lean();
      if (!followUp) return false;
      const qc = await QC.findOne(
        applyDataAccessMatch({ _id: req.params.id }, req.user),
      );
      if (!qc) return false;
      res.status(200).json({
        message: "Inspection records updated successfully",
        data: qc,
        follow_up: { id: String(followUp._id), status: followUp.state },
        idempotent: true,
      });
      return true;
    },
    req,
    res,
  });

const deleteInspectionRecord = async (req, res) => {
  try {
    const normalizedRole = normalizeUserRoleKey(req.user?.role);
    const canDeleteInspectionRecord = isStrictAdminRoleKey(normalizedRole);

    if (!canDeleteInspectionRecord) {
      return res.status(403).json({
        message: "Only admins can delete inspection records",
      });
    }

    const qcId = String(req.params.id || "").trim();
    const recordId = String(req.params.recordId || "").trim().toLowerCase();

    if (!mongoose.Types.ObjectId.isValid(qcId)) {
      return res.status(400).json({ message: "Invalid QC id" });
    }

    if (!mongoose.Types.ObjectId.isValid(recordId)) {
      return res.status(400).json({ message: "Invalid inspection record id" });
    }

    const qc = await QC.findById(qcId).populate({
      path: "order",
      match: applyDataAccessMatch(ACTIVE_ORDER_MATCH, req.user),
      select: "_id status quantity shipment order_id brand vendor item qc_record total_po_cbm",
    });
    if (!qc || !qc.order) {
      return res.status(404).json({ message: "QC record not found" });
    }

    const existingInspectionDocs = await Inspection.find({ qc: qc._id })
      .select(
        "inspection_date requested_date createdAt inspector labels_added request_history_id checked passed rejected vendor_requested vendor_offered label_ranges goods_not_ready status barcode master_barcode inner_barcode packed_size finishing branding remarks cbm test_requirement_pending aql_passed request_type pending_after kd",
      )
      .lean();
    const inspection = existingInspectionDocs.find((entry) => String(entry._id) === recordId);
    if (!inspection) {
      return res.status(404).json({ message: "Inspection record not found" });
    }
    const beforeQcSnapshot = buildQcEditLogSnapshot(qc.toObject(), existingInspectionDocs);
    const orderRecord = qc.order;
    const beforeOrderSnapshot = buildOrderAuditSnapshotForQc(orderRecord);

    const remainingInspections = existingInspectionDocs.filter((entry) => entry !== inspection);
    qc.inspection_record = remainingInspections.map((entry) => entry._id);
    let requestHistoryId = String(inspection.request_history_id || "");
    if (!requestHistoryId) {
      // Match legacy rows the same way the timeline does, only when the association is unique.
      const matches = (qc.request_history || []).filter((entry) =>
        getInspectionRecordsForRequestEntry(existingInspectionDocs, entry).includes(inspection),
      );
      if (matches.length === 1) requestHistoryId = String(matches[0]._id);
    }
    const removeRequest = requestHistoryId && !remainingInspections.some((entry) => String(entry.request_history_id || "") === requestHistoryId);
    const deletedRequestHistoryId = removeRequest ? requestHistoryId : null;
    if (deletedRequestHistoryId && Array.isArray(qc.request_history)) {
      qc.request_history = qc.request_history.filter(
        (entry) => String(entry?._id || "").trim() !== deletedRequestHistoryId,
      );
    }

    const recalculatedLabels = normalizeLabels(
      remainingInspections.flatMap((entry) =>
        Array.isArray(entry?.labels_added) ? entry.labels_added : [],
      ),
    );
    const hasRemainingRequest = qc.request_history?.some((entry) =>
      [REQUEST_HISTORY_STATUS.OPEN, REQUEST_HISTORY_STATUS.INSPECTED].includes(normalizeRequestHistoryStatus(entry.status)),
    );
    const shouldDeleteQcRecord = remainingInspections.length === 0 && !hasRemainingRequest;

    if (!shouldDeleteQcRecord) {
      recalculateQcAggregateQuantities(qc, remainingInspections);
      qc.labels = recalculatedLabels;
      qc.test_requirement_pending = remainingInspections.some((entry) => entry.test_requirement_pending);

      syncQcRequestHistoryStatuses(qc, remainingInspections, {
        user: req.user,
      });
      syncQcCurrentRequestFieldsFromHistory(qc, remainingInspections);

      const latestRecord = [...remainingInspections].sort((a, b) => {
        const aTime = Math.max(
          toSortableTimestamp(a?.inspection_date),
          toSortableTimestamp(a?.createdAt),
        );
        const bTime = Math.max(
          toSortableTimestamp(b?.inspection_date),
          toSortableTimestamp(b?.createdAt),
        );
        return bTime - aTime;
      })[0];

      qc.last_inspected_date = String(
        latestRecord?.inspection_date ||
          toDateInputValue(latestRecord?.createdAt) ||
          qc.request_date ||
          qc.last_inspected_date ||
          "",
      );

      if (latestRecord) {
        if (latestRecord.barcode !== undefined) {
          qc.barcode = latestRecord.barcode;
        }
        if (latestRecord.master_barcode !== undefined) {
          qc.master_barcode = latestRecord.master_barcode || latestRecord.barcode;
        }
        if (latestRecord.inner_barcode !== undefined) {
          qc.inner_barcode = latestRecord.inner_barcode;
        }
        if (latestRecord.packed_size !== undefined) {
          qc.packed_size = latestRecord.packed_size;
        }
        if (latestRecord.finishing !== undefined) {
          qc.finishing = latestRecord.finishing;
        }
        if (latestRecord.branding !== undefined) {
          qc.branding = latestRecord.branding;
        }
        if (latestRecord.remarks !== undefined) {
          qc.remarks = latestRecord.remarks;
        }
        if (latestRecord.cbm) {
          qc.cbm = latestRecord.cbm;
        }
      } else {
        qc.cbm = buildNormalizedCbmSnapshot();
      }

      qc.updated_by = buildAuditActor(req.user);
      await qc.save();
    }

    const deletion = await Inspection.deleteOne({ _id: inspection._id, qc: qc._id });
    if (!deletion.deletedCount) return res.status(409).json({ message: "The inspection changed. Refresh and try again." });
    await mirrorInspectionLabelUsageProjection({
      inspection: {
        _id: inspection._id,
        inspector: inspection.inspector,
        labels_added: [],
      },
      qcDoc: qc,
    });

    if (inspection.inspector && (inspection.labels_added?.length || await Inspector.exists({
      user: inspection.inspector,
      "label_used_history.inspection_record": inspection._id,
    }))) {
      await recalculateInspectorUsedLabels([inspection.inspector]);
    }

    const deleted = {
      deleted_inspection_record_id: String(inspection._id),
      deleted_request_history_id: deletedRequestHistoryId,
    };

    if (shouldDeleteQcRecord || !CLOSED_ORDER_STATUSES.includes(orderRecord.status)) {
      if (shouldDeleteQcRecord) orderRecord.qc_record = null;
      if (!CLOSED_ORDER_STATUSES.includes(orderRecord.status)) {
        applyQcOrderStatus(shouldDeleteQcRecord ? null : qc, orderRecord);
      }
      const storedCbm = orderRecord.total_po_cbm;
      await applyTotalPoCbmToOrder(orderRecord);
      if (!orderRecord.total_po_cbm && (orderRecord.status === "Shipped" || getShipmentQuantityTotal(orderRecord.shipment) > 0)) {
        orderRecord.total_po_cbm = storedCbm;
      }
      orderRecord.updated_by = buildAuditActor(req.user);
      await orderRecord.save();
    }

    if (shouldDeleteQcRecord) {
      await QC.deleteOne({ _id: qc._id });

      await createQcEditLog({
        reqUser: req.user,
        qcDoc: qc,
        beforeSnapshot: beforeQcSnapshot,
        afterSnapshot: {},
        operationType: "qc_inspection_record_delete",
        extraRemarks: [
          "Last inspection record deleted. QC record removed.",
        ],
      });
      if (orderRecord) {
        await createOrderEditLogFromQc({
          reqUser: req.user,
          orderDoc: orderRecord,
          beforeSnapshot: beforeOrderSnapshot,
          afterSnapshot: buildOrderAuditSnapshotForQc(orderRecord),
          extraRemarks: ["Order progress recalculated after QC record deletion."],
        });
      }

      return res.status(200).json({
        ...deleted,
        message: "Last inspection record deleted. QC record removed and order progress recalculated.",
        qc_deleted: true,
        data: null,
      });
    }

    await createQcEditLog({
      reqUser: req.user,
      qcDoc: qc,
      beforeSnapshot: beforeQcSnapshot,
      afterSnapshot: buildQcEditLogSnapshot(qc.toObject(), remainingInspections),
      operationType: "qc_inspection_record_delete",
      extraRemarks: ["Inspection record deleted through admin route."],
    });
    if (orderRecord) {
      await createOrderEditLogFromQc({
        reqUser: req.user,
        orderDoc: orderRecord,
        beforeSnapshot: beforeOrderSnapshot,
        afterSnapshot: buildOrderAuditSnapshotForQc(orderRecord),
        extraRemarks: ["Order status recalculated after inspection deletion."],
      });
    }

    try {
      await upsertItemFromQc(qc);
    } catch (itemSyncError) {
      console.error("Item sync after inspection deletion failed:", {
        qcId: qc?._id,
        error: itemSyncError?.message || String(itemSyncError),
      });
    }

    return res.status(200).json({
      ...deleted,
      latest_request_history_id: resolveLatestRequestEntry(qc.request_history)?._id || null,
      message: "Inspection record deleted successfully",
      data: qc,
    });
  } catch (err) {
    console.error("Delete Inspection Record Error:", err);
    throw err;
  }
};

exports.deleteInspectionRecord = (req, res) => runTransactionalController({
  connection: mongoose.connection,
  handler: deleteInspectionRecord,
  req,
  res,
});

exports.syncInspectionStatuses = async (req, res) => {
  try {
    const syncScope = normalizeText(req.body?.scope || req.query?.scope);
    if (syncScope === "daily_report") {
      const reportDate = resolveReportDate(req.body?.date || req.query?.date);
      if (!reportDate) {
        return res.status(400).json({
          success: false,
          message: "Invalid date format",
        });
      }

      const selectedBrand = normalizeOptionalReportFilter(
        req.body?.brand ?? req.query?.brand,
      );
      const selectedVendor = normalizeOptionalReportFilter(
        req.body?.vendor ?? req.query?.vendor,
      );
      const [reportYear, reportMonth, reportDay] = String(reportDate).split("-");
      const reportDateVariants = [
        reportDate,
        `${reportDay}/${reportMonth}/${reportYear}`,
        `${reportDay}-${reportMonth}-${reportYear}`,
      ];
      const reportDateStart = parseIsoDateToUtcDate(reportDate);
      const reportDateEnd = reportDateStart
        ? new Date(reportDateStart.getTime() + (24 * 60 * 60 * 1000))
        : null;

      const scopedInspectionsRaw = await Inspection.find({
        $or: [
          { inspection_date: { $in: reportDateVariants } },
          { requested_date: { $in: reportDateVariants } },
          {
            status: INSPECTION_RECORD_STATUS.TRANSFERRED,
            ...(reportDateStart && reportDateEnd
              ? {
                  updatedAt: {
                    $gte: reportDateStart,
                    $lt: reportDateEnd,
                  },
                }
              : {}),
          },
        ],
      })
        .select(
          "qc status inspector checked passed rejected aql_passed vendor_offered vendor_requested labels_added label_ranges goods_not_ready requested_date inspection_date request_history_id remarks createdAt updatedAt",
        )
        .populate({
          path: "qc",
          select: "request_type request_history order order_meta item quantities labels cbm",
          populate: {
            path: "order",
            select: "order_id status quantity shipment brand vendor archived item qc_record",
            match: applyDataAccessMatch(ACTIVE_ORDER_MATCH, req.user),
          },
        })
        .lean();

      const scopedInspections = scopedInspectionsRaw.filter((inspection) => {
        const qcDoc = inspection?.qc;
        if (!qcDoc?.order) return false;
        const brand = qcDoc?.order_meta?.brand || qcDoc?.order?.brand || "";
        const vendor = normalizeText(qcDoc?.order_meta?.vendor || qcDoc?.order?.vendor);
        if (selectedBrand && String(brand || "") !== selectedBrand) return false;
        if (selectedVendor && vendor !== selectedVendor) return false;
        return true;
      });

      const bulkOps = [];
      const scopedInspectionsByQcId = new Map();
      for (const inspection of scopedInspections) {
        const nextStatus = resolveInspectionRecordStatus({
          checked: inspection?.checked,
          goodsNotReady: inspection?.goods_not_ready,
          explicitStatus: inspection?.status,
        });

        const { aql_passed } = getInspectionPassedFields(inspection);
        if (String(inspection?.status || "") !== nextStatus || inspection.aql_passed !== aql_passed) {
          bulkOps.push({
            updateOne: {
              filter: { _id: inspection._id },
              update: {
                $set: {
                  status: nextStatus,
                  aql_passed,
                  updated_by: buildAuditActor(req.user, "Daily Report Sync"),
                },
              },
            },
          });
        }

        const qcId = String(inspection?.qc?._id || inspection?.qc || "").trim();
        if (!qcId) continue;
        if (!scopedInspectionsByQcId.has(qcId)) {
          scopedInspectionsByQcId.set(qcId, []);
        }
        scopedInspectionsByQcId.get(qcId).push({
          ...inspection,
          qc: inspection?.qc?._id || inspection?.qc || null,
          status: nextStatus,
        });
      }

      if (bulkOps.length > 0) {
        await Inspection.bulkWrite(bulkOps, { ordered: false });
      }

      const qcIds = [...scopedInspectionsByQcId.keys()].filter((value) =>
        mongoose.Types.ObjectId.isValid(value),
      );
      const qcDocs = qcIds.length > 0
        ? await QC.find({ _id: { $in: qcIds } })
          .populate({
            path: "order",
            match: applyDataAccessMatch(ACTIVE_ORDER_MATCH, req.user),
            select: "status quantity shipment order_id brand vendor item qc_record",
          })
        : [];

      const syncTimestamp = new Date();
      const getLatestRecord = (records = []) =>
        [...records].sort((left, right) => {
          const leftTime = Math.max(
            toSortableTimestamp(left?.updatedAt),
            toSortableTimestamp(left?.createdAt),
            toSortableTimestamp(left?.inspection_date),
          );
          const rightTime = Math.max(
            toSortableTimestamp(right?.updatedAt),
            toSortableTimestamp(right?.createdAt),
            toSortableTimestamp(right?.inspection_date),
          );
          return rightTime - leftTime;
        })[0] || null;
      const resolveRequestStatusFromInspection = (inspection = {}) => {
        const inspectionStatus = resolveInspectionRecordStatus({
          checked: inspection?.checked,
          goodsNotReady: inspection?.goods_not_ready,
          explicitStatus: inspection?.status,
        });
        if (
          normalizeInspectionStatus(inspectionStatus) ===
          normalizeInspectionStatus(INSPECTION_RECORD_STATUS.TRANSFERRED)
        ) {
          return REQUEST_HISTORY_STATUS.TRANSFERRED;
        }
        if (
          normalizeInspectionStatus(inspectionStatus) ===
          normalizeInspectionStatus(INSPECTION_RECORD_STATUS.REJECTED)
        ) {
          return REQUEST_HISTORY_STATUS.REJECTED;
        }
        if (
          normalizeInspectionStatus(inspectionStatus) ===
          normalizeInspectionStatus(
            INSPECTION_RECORD_STATUS.SHIFTED_FOR_LATER,
          )
        ) {
          return REQUEST_HISTORY_STATUS.SHIFTED_FOR_LATER;
        }
        const hasActivity = hasInspectionRecordActivity({
          checked: inspection?.checked,
          passed: inspection?.passed,
          rejected: inspection?.rejected,
          vendorOffered: inspection?.vendor_offered,
          labelsAdded: inspection?.labels_added,
          labelRanges: inspection?.label_ranges,
          goodsNotReady: inspection?.goods_not_ready,
          status: inspectionStatus,
        });
        return hasActivity ? REQUEST_HISTORY_STATUS.INSPECTED : REQUEST_HISTORY_STATUS.OPEN;
      };

      let updatedQcCount = 0;
      let updatedRequestHistoryCount = 0;
      let updatedOrderCount = 0;
      for (const qcDoc of qcDocs) {
        const qcId = String(qcDoc?._id || "").trim();
        const scopedRecords = scopedInspectionsByQcId.get(qcId) || [];
        const allInspectionRecords = await Inspection.find({ qc: qcDoc._id })
          .select(
            "inspection_date requested_date request_history_id inspector checked passed rejected vendor_requested vendor_offered labels_added label_ranges goods_not_ready status remarks createdAt updatedAt",
          )
          .lean();
        const beforeSnapshot = buildQcEditLogSnapshot(
          qcDoc.toObject(),
          allInspectionRecords,
        );
        const beforeOrderSnapshot = buildOrderAuditSnapshotForQc(qcDoc?.order);

        const recordsByRequestHistoryId = new Map();
        for (const record of scopedRecords) {
          const requestHistoryId = String(record?.request_history_id || "").trim();
          if (!requestHistoryId) continue;
          const groupedRecords = recordsByRequestHistoryId.get(requestHistoryId) || [];
          groupedRecords.push(record);
          recordsByRequestHistoryId.set(requestHistoryId, groupedRecords);
        }

        let qcChanged = false;
        for (const [requestHistoryId, linkedRecords] of recordsByRequestHistoryId) {
          const requestEntry = Array.isArray(qcDoc.request_history)
            ? qcDoc.request_history.find(
                (entry) => String(entry?._id || "").trim() === requestHistoryId,
              )
            : null;
          const sourceInspection = getLatestRecord(linkedRecords);
          if (!requestEntry || !sourceInspection) continue;

          let requestChanged = false;
          const nextInspectorId = String(
            sourceInspection?.inspector?._id || sourceInspection?.inspector || "",
          ).trim();
          const currentInspectorId = String(
            requestEntry?.inspector?._id || requestEntry?.inspector || "",
          ).trim();
          if (nextInspectorId && nextInspectorId !== currentInspectorId) {
            requestEntry.inspector = nextInspectorId;
            requestChanged = true;
          }

          const nextRequestDate = toISODateString(
            sourceInspection?.requested_date ||
              sourceInspection?.inspection_date ||
              requestEntry?.request_date,
          );
          if (nextRequestDate && String(requestEntry?.request_date || "") !== nextRequestDate) {
            requestEntry.request_date = nextRequestDate;
            requestChanged = true;
          }

          const nextQuantityRequested = toNonNegativeNumber(
            sourceInspection?.vendor_requested,
            toNonNegativeNumber(requestEntry?.quantity_requested, 0),
          );
          if (
            toNonNegativeNumber(requestEntry?.quantity_requested, 0) !==
            nextQuantityRequested
          ) {
            requestEntry.quantity_requested = nextQuantityRequested;
            requestChanged = true;
          }

          const nextStatus = resolveRequestStatusFromInspection(sourceInspection);
          if (
            normalizeRequestHistoryStatus(requestEntry?.status || "") !==
            normalizeRequestHistoryStatus(nextStatus)
          ) {
            requestEntry.status = nextStatus;
            requestChanged = true;
          }

          const nextRemarks = normalizeText(sourceInspection?.remarks || "");
          if (nextRemarks && normalizeText(requestEntry?.remarks || "") !== nextRemarks) {
            requestEntry.remarks = nextRemarks;
            requestChanged = true;
          }

          if (requestChanged) {
            stampRequestHistoryEntry(requestEntry, {
              user: req.user,
              updatedAt: syncTimestamp,
              fallbackName: "Daily Report Sync",
            });
            updatedRequestHistoryCount += 1;
            qcChanged = true;
          }
        }

        const requestStatusChanged = syncQcRequestHistoryStatuses(
          qcDoc,
          allInspectionRecords,
          {
            user: req.user,
            updatedAt: syncTimestamp,
            fallbackName: "Daily Report Sync",
          },
        );
        const currentFieldsChanged = syncQcCurrentRequestFieldsFromHistory(
          qcDoc,
          allInspectionRecords,
        );
        const beforeQuantitySnapshot = JSON.stringify(qcDoc.quantities || {});
        const beforeLabelsSnapshot = JSON.stringify(qcDoc.labels || []);
        recalculateQcAggregateQuantities(qcDoc, allInspectionRecords);
        qcDoc.labels = normalizeLabels(
          allInspectionRecords.flatMap((record) =>
            Array.isArray(record?.labels_added) ? record.labels_added : [],
          ),
        );
        const aggregateChanged =
          beforeQuantitySnapshot !== JSON.stringify(qcDoc.quantities || {}) ||
          beforeLabelsSnapshot !== JSON.stringify(qcDoc.labels || []);

        qcChanged =
          qcChanged || requestStatusChanged || currentFieldsChanged || aggregateChanged;

        if (qcChanged) {
          qcDoc.updated_by = buildAuditActor(req.user, "Daily Report Sync");
          await qcDoc.save();
          updatedQcCount += 1;

          let orderChanged = false;
          if (qcDoc?.order && !CLOSED_ORDER_STATUSES.includes(qcDoc.order.status)) {
            const beforeOrderStatus = normalizeText(qcDoc.order.status);
            applyQcOrderStatus(qcDoc, qcDoc.order);
            qcDoc.order.updated_by = buildAuditActor(req.user, "Daily Report Sync");
            await applyQcOrderPoCbm(qcDoc.order);
            await qcDoc.order.save();
            orderChanged = beforeOrderStatus !== normalizeText(qcDoc.order.status);
            if (orderChanged) updatedOrderCount += 1;
          }

          const afterInspectionRecords = await Inspection.find({ qc: qcDoc._id })
            .select(
              "inspection_date requested_date request_history_id inspector checked passed rejected vendor_requested vendor_offered labels_added label_ranges goods_not_ready status remarks createdAt updatedAt",
            )
            .lean();
          await createQcEditLog({
            reqUser: req.user,
            qcDoc,
            beforeSnapshot,
            afterSnapshot: buildQcEditLogSnapshot(qcDoc.toObject(), afterInspectionRecords),
            operationType: "qc_inspection_status_sync",
            extraRemarks: ["Daily report request/inspection sync."],
          });
          if (qcDoc?.order) {
            await createOrderEditLogFromQc({
              reqUser: req.user,
              orderDoc: qcDoc.order,
              beforeSnapshot: beforeOrderSnapshot,
              afterSnapshot: buildOrderAuditSnapshotForQc(qcDoc.order),
              extraRemarks: ["Order recalculated from daily report sync."],
            });
          }
        }
      }

      return res.status(200).json({
        success: true,
        message: "Daily report request and inspection data synced successfully",
        summary: {
          scope: "daily_report",
          date: reportDate,
          brand: selectedBrand,
          vendor: selectedVendor,
          processed: scopedInspections.length,
          updated_inspections: bulkOps.length,
          updated_qcs: updatedQcCount,
          updated_request_history: updatedRequestHistoryCount,
          updated_orders: updatedOrderCount,
        },
      });
    }

    const inspections = await Inspection.find({})
      .select(
        "qc status checked passed rejected vendor_requested vendor_offered requested_date request_history_id inspector aql_passed labels_added label_ranges goods_not_ready",
      )
      .populate("qc", "request_type request_history")
      .lean();

    const bulkOps = [];
    const inspectionRecordsByQcId = new Map();

    for (const inspection of inspections) {
      const nextStatus = resolveInspectionRecordStatus({
        checked: inspection?.checked,
        passed: inspection?.passed,
        vendorOffered: inspection?.vendor_offered,
        labelsAdded: inspection?.labels_added,
        labelRanges: inspection?.label_ranges,
        goodsNotReady: inspection?.goods_not_ready,
        requestType: inspection?.qc?.request_type,
      });

      const { aql_passed } = getInspectionPassedFields(inspection);
      if (String(inspection?.status || "") !== nextStatus || inspection.aql_passed !== aql_passed) {
        bulkOps.push({
          updateOne: {
            filter: { _id: inspection._id },
            update: {
              $set: {
                status: nextStatus,
                aql_passed,
                updated_by: buildAuditActor(req.user, "System Sync"),
              },
            },
          },
        });
      }

      const qcId = String(inspection?.qc?._id || inspection?.qc || "").trim();
      if (!qcId) continue;
      if (!inspectionRecordsByQcId.has(qcId)) {
        inspectionRecordsByQcId.set(qcId, []);
      }
      inspectionRecordsByQcId.get(qcId).push({
        ...inspection,
        status: nextStatus,
      });
    }

    if (bulkOps.length > 0) {
      await Inspection.bulkWrite(bulkOps, { ordered: false });
    }

    const qcIds = [...inspectionRecordsByQcId.keys()].filter((value) =>
      mongoose.Types.ObjectId.isValid(value),
    );
    const qcDocs = qcIds.length > 0
      ? await QC.find({ _id: { $in: qcIds } })
      : [];

    let updatedQcCount = 0;
    for (const qcDoc of qcDocs) {
      const hasChanges = syncQcRequestHistoryStatuses(
        qcDoc,
        inspectionRecordsByQcId.get(String(qcDoc?._id || "").trim()) || [],
        {
          user: req.user,
          fallbackName: "System Sync",
        },
      );
      if (!hasChanges) continue;
      qcDoc.updated_by = buildAuditActor(req.user, "System Sync");
      await qcDoc.save();
      updatedQcCount += 1;
    }

    return res.status(200).json({
      success: true,
      message: "Inspection statuses synced successfully",
      summary: {
        processed: inspections.length,
        updated_inspections: bulkOps.length,
        updated_qcs: updatedQcCount,
      },
    });
  } catch (err) {
    console.error("Sync Inspection Statuses Error:", err);
    return res.status(500).json({
      success: false,
      message: "Failed to sync inspection statuses",
      error: err.message,
    });
  }
};

