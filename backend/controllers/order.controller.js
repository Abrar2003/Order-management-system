const XLSX = require("xlsx");
const ExcelJS = require("exceljs");
const path = require("path");
const { createHash } = require("node:crypto");
const Order = require("../models/order.model");
const Vendor = require("../models/vendor.model");
const referenceDocuments = require("../services/orderReferenceDocuments.service");
const containerDocuments = require("../services/containerDocuments.service");
const QC = require("../models/qc.model");
const Inspection = require("../models/inspection.model");
const Item = require("../models/item.model");
const Sample = require("../models/sample.model");
const ContainerDocument = require("../models/containerDocument.model");
const { shipmentMilliCft } = require("../helpers/timberCft");
const { applyItemDataAccess } = require("../helpers/itemQuery");
const { buildMeasurementExport, ORDER_ITEM_LEGACY_MEASUREMENT_FIELDS } = require("../helpers/measurementExport");
const { eudrNeeded, applyShipmentWoodMetadata } = require("../helpers/shipmentEudr");
const {
  appendItemUpdateHistory,
  getItemDescriptionCorrections,
  getInspectedBoxSourceQcId,
  ITEM_DESCRIPTION_HISTORY_FIELDS,
} = require("../helpers/itemUpdateHistory");
const UploadLog = require("../models/uploadLog.model");
const {
  buildManualOrderRows,
  formatManualOrderValidationMessage,
  getMissingManualOrderFields,
} = require("../helpers/manualOrderValidation");
const OrderEditLog = require("../models/orderEditLog.model");
const { getOrderItemHistory, ORDER_ITEM_AUDIT_FIELDS } = require("../services/orderItemHistory.service");
const mongoose = require("mongoose");
const dateParser = require("../helpers/dateparsser");
const {
  isAdminLikeRole,
  isManagerLikeRole,
  normalizeUserRoleKey,
} = require("../helpers/userRole");
const {
  formatDateOnlyDDMMYYYY,
  parseDateOnly,
  parseDateTime,
  toDateOnlyIso,
} = require("../helpers/dateOnly");
const {
  ORDER_STATUS_SEQUENCE,
  deriveGroupedOrderStatus,
  deriveOrderProgress,
  deriveOrderStatus,
  getShippableQuantity,
  normalizeOrderStatus,
} = require("../helpers/orderStatus");
const {
  getLatestQualifyingInspectionDate,
} = require("../helpers/inspectionPassedQuantity");
const {
  syncOrderGroup,
  purgeOmsEventsForConfiguredBrandCalendars,
} = require("../services/gcalSync");
const {
  upsertItemsFromOrders,
  upsertItemFromOrder,
} = require("../services/itemSync");
const {
  applyTotalPoCbmToOrder,
  backfillTotalPoCbmForOrders,
  calculateTotalPoCbm,
} = require("../services/orderCbm.service");
const {
  getItemSizeCbm,
  resolveOrderRowCbmSummary,
  resolveOrderRowCbmSummaryWithStoredFallback,
  resolveShipmentRowCbm,
  toPositiveCbmNumber,
  toRoundedCbmValue,
} = require("../services/shipmentCbmAllocation.service");
const {
  buildPackedGoodsPeriodDataset,
} = require("../services/packedGoodsPeriod.service");
const {
  buildPackedGoodsDataset,
} = require("../services/packedGoods.service");
const { getShippingItemCode, getShippingReadiness } = require("../services/shippingReadiness.service");
const { buildDailyShipmentReport } = require("../services/dailyShipmentReport.service");
const { getContainerEtaWeek, buildWeeklyContainerReport, buildFilteredContainerReport } = require("../services/weeklyContainerReport");
const { classifyHsn, getContainerEudrStatuses } = require("../services/containerEudr.service");
const { getContainerChainLinks } = require("../integrations/eudrV2.chains");
const { key: eudrContainerKey } = require("../integrations/eudrV2.source");
const { buildOrdersByBrandReport, buildOrdersByBrandWorkbook } = require("../services/ordersByBrandReport");
const { renderPdf } = require("../services/pdfRenderer");
const {
  applyDataAccessMatch,
  assertBrandVendorAssociations,
  assertUserDataAccess,
  combineMongoMatches,
  getUserBrandScope,
  getVendorAccessOptions,
  hasDataAccessFilter,
  isUserAllowedData,
} = require("../services/userDataAccess.service");
const {
  QUEUE_NAMES,
  enqueueAllOrderCbmRecalc,
  enqueueBrandCalendarResync,
} = require("../queues");
const {
  extractTableRowsFromPdfBuffer,
} = require("../services/pdfRectifyParser.service");
const {
  isConfigured: isWasabiConfigured,
  createStorageKey,
  uploadBuffer,
} = require("../services/wasabiStorage.service");
const {
  buildVendorCountryMatch,
  buildVendorFilter,
  buildVendorNameMap,
  buildVendorsArrayFilter,
  getVendorCountry,
  getVendorId,
  getVendorName,
  normalizeVendorDisplayList,
  normalizeVendorName,
} = require("../helpers/vendorRef");
const {
  findPendingAdminReminderWarnings,
  getUnacknowledgedReminderWarnings,
  parseAcknowledgedReminderIds,
} = require("../services/orderReminder.service");

const DEFAULT_PO_STATUS_REPORT_STATUS = "Inspection Done";
const PO_STATUS_REPORT_STATUS_OPTIONS = [
  "Partially Inspected",
  "Inspection Done",
];
const SHIPPED_BY_VENDOR_ID = "shipped_by_vendor";
const SHIPPED_BY_VENDOR_NAME = "Shipped By Vendor";

const SHIPMENT_VISIBLE_STATUSES = [
  "Inspection Done",
  "Partial Shipped",
  "Shipped",
];
const DELAY_ELIGIBLE_STATUSES = new Set(["Pending", "Under Inspection"]);
const MS_PER_DAY = 24 * 60 * 60 * 1000;
const RECTIFY_DEFAULT_ETD_OFFSET_DAYS = 90;
const INVALID_DATE_RANGE = Symbol("invalid-date-range");
const SPREADSHEET_UPLOAD_EXTENSIONS = new Set([".xlsx", ".xls"]);
const SPREADSHEET_UPLOAD_MIME_TYPES = new Set([
  "application/octet-stream",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/excel",
  "application/x-excel",
  "application/x-msexcel",
  "application/xls",
  "application/x-xls",
]);

const escapeRegex = (value = "") =>
  String(value)
    .trim()
    .replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const INVALID_TEXT_VALUES = new Set(["[object Object]", "undefined", "null"]);

const normalizePrimitiveString = (value) => {
  const text = String(value ?? "").trim();
  return INVALID_TEXT_VALUES.has(text) ? "" : text;
};

const normalizeFilterValue = (value) => {
  if (value === undefined || value === null) return null;
  const cleaned = normalizePrimitiveString(value);
  if (!cleaned) return null;
  const lowered = cleaned.toLowerCase();
  if (lowered === "all" || lowered === "undefined" || lowered === "null") {
    return null;
  }
  return cleaned;
};

const parsePositiveInt = (value, fallback) => {
  const parsedValue = Number.parseInt(value, 10);
  if (Number.isNaN(parsedValue) || parsedValue < 1) {
    return fallback;
  }
  return parsedValue;
};

const withTimeout = (promise, timeoutMs, label = "operation") =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`${label} timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    promise
      .then((result) => {
        clearTimeout(timer);
        resolve(result);
      })
      .catch((error) => {
        clearTimeout(timer);
        reject(error);
      });
  });

const normalizeDistinctValues = (values = []) =>
  [
    ...new Set(
      (Array.isArray(values) ? values : [values])
        .flatMap((value) => (Array.isArray(value) ? value : [value]))
        .map((value) => getVendorName(value) || normalizePrimitiveString(value))
        .filter(Boolean),
    ),
  ].sort((a, b) => a.localeCompare(b));

const normalizeLooseString = (value) =>
  getVendorName(value) || normalizePrimitiveString(value);
const normalizeFilterValues = (value) => {
  const rawValues = Array.isArray(value)
    ? value
    : value === undefined || value === null
      ? []
      : [value];

  return normalizeDistinctValues(
    rawValues
      .flatMap((entry) => (Array.isArray(entry) ? entry : [entry]))
      .flatMap((entry) => String(entry ?? "").split(","))
      .map((entry) => String(entry ?? "").trim())
      .filter((entry) => {
        const lowered = entry.toLowerCase();
        return (
          entry.length > 0 &&
          lowered !== "all" &&
          lowered !== "undefined" &&
          lowered !== "null"
        );
      }),
  );
};
const validateSpreadsheetUpload = (file) => {
  if (!file?.buffer || !Buffer.isBuffer(file.buffer)) {
    throw new Error("Uploaded spreadsheet file is invalid");
  }
  if (file.buffer.length <= 0) {
    throw new Error("Uploaded spreadsheet file is empty");
  }

  const extension = path
    .extname(String(file?.originalname || ""))
    .toLowerCase();
  const mimeType = String(file?.mimetype || "")
    .trim()
    .toLowerCase();
  if (!SPREADSHEET_UPLOAD_EXTENSIONS.has(extension)) {
    throw new Error("Only .xlsx and .xls files are allowed for order uploads");
  }
  if (mimeType && !SPREADSHEET_UPLOAD_MIME_TYPES.has(mimeType)) {
    throw new Error("Only .xlsx and .xls files are allowed for order uploads");
  }
};
const normalizeShipmentInvoiceNumber = (value, fallback = "N/A") => {
  const normalized = String(value ?? "").trim();
  if (normalized) return normalized;
  return String(fallback ?? "").trim();
};

const normalizeObjectIdValue = (value = null) => {
  if (value === null || value === undefined) return "";
  if (typeof value === "object") {
    return String(value?._id || value?.id || value?.$oid || "").trim();
  }
  return String(value).trim();
};

const normalizeShipmentStuffedBy = (value = null) => {
  const idValue =
    value?.id ?? value?._id ?? value?.inspector_id ?? value?.inspectorId;
  const normalizedId = String(idValue ?? "").trim();
  const normalizedName = String(value?.name ?? value?.label ?? "").trim();

  if (
    normalizedId.toLowerCase() === SHIPPED_BY_VENDOR_ID ||
    normalizedName.toLowerCase() === SHIPPED_BY_VENDOR_NAME.toLowerCase()
  ) {
    return {
      id: null,
      name: SHIPPED_BY_VENDOR_NAME,
    };
  }

  if (!normalizedId || !mongoose.Types.ObjectId.isValid(normalizedId)) {
    throw new Error("stuffed_by.id must be a valid inspector id");
  }
  if (!normalizedName) {
    throw new Error("stuffed_by.name is required");
  }

  return {
    id: new mongoose.Types.ObjectId(normalizedId),
    name: normalizedName,
  };
};

const normalizeShipmentChecked = (value = null) => {
  const isChecked = Boolean(value?.checked);
  const checkedBy = normalizeObjectIdValue(
    value?.checked_by ?? value?.checkedBy,
  );

  return {
    checked: isChecked,
    checked_by:
      isChecked && mongoose.Types.ObjectId.isValid(checkedBy)
        ? new mongoose.Types.ObjectId(checkedBy)
        : null,
  };
};

const normalizeShipmentEntryId = (entry = {}) => {
  const normalizedId = normalizeObjectIdValue(entry?._id ?? entry?.id);
  return mongoose.Types.ObjectId.isValid(normalizedId)
    ? new mongoose.Types.ObjectId(normalizedId)
    : null;
};

const normalizeBrandKey = (value) => normalizeLooseString(value).toLowerCase();

const normalizeVendorKey = (value) => normalizeLooseString(value).toLowerCase();

const normalizeBrandVendorKey = (brand, vendor) =>
  `${normalizeBrandKey(brand)}__${normalizeVendorKey(vendor)}`;

const normalizeOrderKey = (value) => {
  const normalized = normalizeLooseString(value);
  if (!normalized) return "";

  if (/^\d+\.0+$/.test(normalized)) {
    return normalized.replace(/\.0+$/, "");
  }

  return normalized.toUpperCase();
};

const normalizeStatusList = (values = []) => {
  const normalized = normalizeDistinctValues(values);
  return normalized.sort((a, b) => {
    const aIndex = ORDER_STATUS_SEQUENCE.indexOf(a);
    const bIndex = ORDER_STATUS_SEQUENCE.indexOf(b);

    if (aIndex === -1 && bIndex === -1) return a.localeCompare(b);
    if (aIndex === -1) return 1;
    if (bIndex === -1) return -1;
    return aIndex - bIndex;
  });
};

const normalizePoStatusReportStatus = (value) => {
  const normalized = normalizeFilterValue(value);
  if (!normalized) return DEFAULT_PO_STATUS_REPORT_STATUS;

  const matchedStatus = PO_STATUS_REPORT_STATUS_OPTIONS.find(
    (status) => status.toLowerCase() === normalized.toLowerCase(),
  );
  return matchedStatus || DEFAULT_PO_STATUS_REPORT_STATUS;
};

const createPoStatusCounts = () => ({
  pending: 0,
  under_inspection: 0,
  inspection_done: 0,
  partially_shipped: 0,
  shipped: 0,
});

const incrementPoStatusCounts = (counts, statusValue = "") => {
  const target =
    counts && typeof counts === "object" ? counts : createPoStatusCounts();
  const normalizedStatus = normalizeLooseString(statusValue).toLowerCase();

  if (normalizedStatus === "pending") {
    target.pending += 1;
  } else if (normalizedStatus === "under inspection") {
    target.under_inspection += 1;
  } else if (normalizedStatus === "inspection done") {
    target.inspection_done += 1;
  } else if (normalizedStatus === "partial shipped") {
    target.partially_shipped += 1;
  } else if (normalizedStatus === "shipped") {
    target.shipped += 1;
  }

  return target;
};

const sumPoStatusCounts = (baseCounts, nextCounts) => {
  const source = nextCounts && typeof nextCounts === "object" ? nextCounts : {};
  const target =
    baseCounts && typeof baseCounts === "object"
      ? baseCounts
      : createPoStatusCounts();

  target.pending += Number(source.pending || 0);
  target.under_inspection += Number(source.under_inspection || 0);
  target.inspection_done += Number(source.inspection_done || 0);
  target.partially_shipped += Number(source.partially_shipped || 0);
  target.shipped += Number(source.shipped || 0);

  return target;
};

const getPoOpenItemsCount = (counts = {}) =>
  Number(counts.pending || 0) + Number(counts.under_inspection || 0);

const getPoProgressedItemsCount = (counts = {}) =>
  Number(counts.inspection_done || 0) +
  Number(counts.partially_shipped || 0) +
  Number(counts.shipped || 0);

const getPoStatusTooltipShippedQuantity = (shipmentEntries = []) =>
  Math.max(0, Number(getShipmentQuantityTotal(shipmentEntries) || 0));

const getPoStatusTooltipOpenQuantity = (orderEntry = {}) => {
  return deriveOrderProgress({ orderEntry }).pending_inspection_quantity;
};

const buildPoStatusTooltipItem = (orderEntry = {}) => {
  const progress = deriveOrderProgress({ orderEntry });

  return {
    _id: String(orderEntry?._id || ""),
    order_id: normalizeOrderKey(orderEntry?.order_id || "") || "N/A",
    qc_id:
      String(
        orderEntry?.qc_record?._id || orderEntry?.qc_record || "",
      ).trim() || null,
    item_code: normalizeLooseString(orderEntry?.item?.item_code || "") || "N/A",
    status: progress.status,
    order_quantity: progress.order_quantity,
    total_quantity: progress.order_quantity,
    open_quantity: getPoStatusTooltipOpenQuantity(orderEntry),
    shipped_quantity: getPoStatusTooltipShippedQuantity(orderEntry?.shipment),
  };
};

const ACTIVE_ORDER_MATCH = {
  $and: [{ archived: { $ne: true } }, { status: { $ne: "Cancelled" } }],
};

const buildArchivedByName = (user) =>
  String(user?.name || user?.username || user?.email || "").trim();

const buildAuditActor = (user = null) => ({
  user:
    user?._id && mongoose.Types.ObjectId.isValid(user._id) ? user._id : null,
  name: buildArchivedByName(user),
});

const normalizeRestorableArchivedStatus = (value) => {
  const normalized = normalizeLooseString(value);
  return ORDER_STATUS_SEQUENCE.includes(normalized) ? normalized : "";
};

const buildArchivedOrderLookupKey = (orderEntry = {}) =>
  [
    normalizeLooseString(orderEntry?.order_id),
    normalizeLooseString(orderEntry?.brand),
    normalizeLooseString(orderEntry?.vendor),
    normalizeLooseString(orderEntry?.item_code ?? orderEntry?.item?.item_code),
  ]
    .join("__")
    .toLowerCase();

const resolveArchivedStatusFromLogEntry = (logEntry = {}) => {
  const statusChange = (
    Array.isArray(logEntry?.changes) ? logEntry.changes : []
  ).find(
    (entry) => normalizeLooseString(entry?.field).toLowerCase() === "status",
  );

  return normalizeRestorableArchivedStatus(statusChange?.before);
};

const attachArchivedRestoreStatus = async (orderEntries = []) => {
  const rows = Array.isArray(orderEntries) ? orderEntries : [];
  if (rows.length === 0) return [];

  const restoreStatusByKey = new Map();
  const missingLogMatches = [];
  const queuedKeys = new Set();

  rows.forEach((row) => {
    const lookupKey = buildArchivedOrderLookupKey(row);
    if (!lookupKey) return;

    const directStatus = normalizeRestorableArchivedStatus(
      row?.archived_previous_status,
    );
    if (directStatus) {
      restoreStatusByKey.set(lookupKey, directStatus);
      return;
    }

    if (queuedKeys.has(lookupKey)) return;
    queuedKeys.add(lookupKey);
    missingLogMatches.push({
      order_id: normalizeLooseString(row?.order_id),
      brand: normalizeLooseString(row?.brand),
      vendor: normalizeLooseString(row?.vendor),
      item_code: normalizeLooseString(row?.item?.item_code),
    });
  });

  if (missingLogMatches.length > 0) {
    const archiveLogs = await OrderEditLog.find({
      operation_type: "order_edit_archive",
      $or: missingLogMatches,
    })
      .sort({ createdAt: -1 })
      .lean();

    archiveLogs.forEach((logEntry) => {
      const lookupKey = buildArchivedOrderLookupKey(logEntry);
      if (!lookupKey || restoreStatusByKey.has(lookupKey)) return;

      const restoredStatus = resolveArchivedStatusFromLogEntry(logEntry);
      if (restoredStatus) {
        restoreStatusByKey.set(lookupKey, restoredStatus);
      }
    });
  }

  return rows.map((row) => ({
    ...row,
    restore_status:
      restoreStatusByKey.get(buildArchivedOrderLookupKey(row)) || "",
  }));
};

const PREVIOUS_ORDER_ACTION_STRATEGY = Object.freeze({
  KEEP_BOTH: "keep_both",
  REPLACE_PREVIOUS: "replace_previous",
});

const normalizeActionBoolean = (value, fallback = false) => {
  if (value === undefined || value === null || value === "") return fallback;
  return ["1", "true", "yes", "y", "on"].includes(
    String(value).trim().toLowerCase(),
  );
};

const normalizePreviousOrderActionStrategy = (value) =>
  String(value || "")
    .trim()
    .toLowerCase() === PREVIOUS_ORDER_ACTION_STRATEGY.REPLACE_PREVIOUS
    ? PREVIOUS_ORDER_ACTION_STRATEGY.REPLACE_PREVIOUS
    : PREVIOUS_ORDER_ACTION_STRATEGY.KEEP_BOTH;

const normalizePreviousOrderActionInput = (value = {}) => {
  const source = value && typeof value === "object" ? value : {};
  const previousOrderDbId = String(
    source?.previous_order_db_id ||
      source?.previousOrderDbId ||
      source?.previous_order_id ||
      source?.previousOrderId ||
      "",
  ).trim();
  const previousOrderOrderId = normalizeOrderKey(
    source?.previous_order_order_id ||
      source?.previousOrderOrderId ||
      source?.previous_order_po ||
      source?.previousOrderPo ||
      "",
  );

  return {
    previous_order_db_id:
      previousOrderDbId && mongoose.Types.ObjectId.isValid(previousOrderDbId)
        ? previousOrderDbId
        : null,
    previous_order_order_id: previousOrderOrderId || null,
    strategy: normalizePreviousOrderActionStrategy(
      source?.strategy || source?.action || source?.mode,
    ),
    transfer_inspection_records: normalizeActionBoolean(
      source?.transfer_inspection_records ?? source?.transferInspectionRecords,
      false,
    ),
  };
};

const normalizeHistoryActor = (value = {}) => {
  const actorId =
    value?.user && mongoose.Types.ObjectId.isValid(value.user)
      ? value.user
      : null;

  return {
    user: actorId,
    name: String(value?.name || "").trim(),
  };
};

const buildOrderListMatch = ({
  brand,
  vendor,
  status,
  order,
  itemCode,
  isDelayed = false,
  includeBrand = true,
  includeVendor = true,
  includeStatus = true,
  includeOrder = true,
  includeItemCode = true,
  user = null,
} = {}) => {
  const match = { ...ACTIVE_ORDER_MATCH };
  const normalizedBrand = normalizeFilterValue(brand);
  const normalizedVendor = normalizeFilterValue(vendor);
  const normalizedStatus = normalizeFilterValue(status);
  const normalizedOrder = normalizeFilterValue(order);
  const normalizedItemCode = normalizeFilterValue(itemCode);

  if (includeBrand && normalizedBrand) {
    match.brand = normalizedBrand;
  }

  if (includeVendor && normalizedVendor) {
    Object.assign(
      match,
      buildVendorFilter({
        field: "vendor",
        vendorId: normalizedVendor,
        vendorName: normalizedVendor,
      }),
    );
  }

  if (includeStatus && normalizedStatus) {
    const loweredStatus = normalizedStatus.toLowerCase();

    if (loweredStatus === "pending") {
      match.status = { $nin: ["Partial Shipped", "Shipped"] };
    } else if (loweredStatus !== "delayed") {
      match.status = normalizedStatus;
    }
  }

  if (includeOrder && normalizedOrder) {
    const escaped = escapeRegex(normalizedOrder);
    match.order_id = { $regex: escaped, $options: "i" };
  }

  if (includeItemCode && normalizedItemCode) {
    const escaped = escapeRegex(normalizedItemCode);
    match["item.item_code"] = { $regex: escaped, $options: "i" };
  }

  if (isDelayed) {
    const now = new Date();
    match.$expr = {
      $and: [
        { $ne: [buildEffectiveEtdExpression(), null] },
        { $lt: [buildEffectiveEtdExpression(), now] },
      ],
    };
    match.status = { $nin: ["Shipped"] };
  }

  return applyDataAccessMatch(match, user);
};

const buildShipmentMatch = ({
  brand,
  vendor,
  orderId,
  itemCode,
  container,
  status,
  includeBrand = true,
  includeVendor = true,
  includeOrderId = true,
  includeItemCode = true,
  includeContainer = true,
  includeStatus = true,
  user = null,
} = {}) => {
  const match = {
    ...ACTIVE_ORDER_MATCH,
  };

  const normalizedBrand = normalizeFilterValue(brand);
  const normalizedVendor = normalizeFilterValue(vendor);
  const normalizedOrderId = normalizeFilterValue(orderId);
  const normalizedItemCode = normalizeFilterValue(itemCode);
  const normalizedContainer = normalizeFilterValue(container);
  const normalizedStatus = normalizeFilterValue(status);

  if (includeBrand && normalizedBrand) {
    match.brand = normalizedBrand;
  }

  if (includeVendor && normalizedVendor) {
    Object.assign(
      match,
      buildVendorFilter({
        field: "vendor",
        vendorId: normalizedVendor,
        vendorName: normalizedVendor,
      }),
    );
  }

  if (includeOrderId && normalizedOrderId) {
    const escaped = escapeRegex(normalizedOrderId);
    match.order_id = { $regex: escaped, $options: "i" };
  }

  if (includeItemCode && normalizedItemCode) {
    const escaped = escapeRegex(normalizedItemCode);
    match["item.item_code"] = { $regex: escaped, $options: "i" };
  }

  if (includeContainer && normalizedContainer) {
    const escaped = escapeRegex(normalizedContainer);
    match["shipment.container"] = { $regex: escaped, $options: "i" };
  }

  void includeStatus;
  void normalizedStatus;

  return applyDataAccessMatch(match, user);
};

const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

const parseDateLike = (value) => parseDateOnly(value);

const toUtcDayStart = (value = new Date()) => {
  const parsed = parseDateLike(value);

  if (!(parsed instanceof Date) || Number.isNaN(parsed.getTime())) {
    return null;
  }

  return new Date(
    Date.UTC(
      parsed.getUTCFullYear(),
      parsed.getUTCMonth(),
      parsed.getUTCDate(),
    ),
  );
};

const toISODateString = (value) => toDateOnlyIso(value);

const diffUtcDays = (laterValue, earlierValue) => {
  const later = toUtcDayStart(laterValue);
  const earlier = toUtcDayStart(earlierValue);
  if (!later || !earlier) return 0;
  return Math.floor((later.getTime() - earlier.getTime()) / MS_PER_DAY);
};

const createReportDateError = (message) => {
  const error = new Error(message);
  error.statusCode = 400;
  return error;
};

const resolveReportReferenceDate = (value, label = "From date") => {
  if (value === undefined || value === null || String(value).trim() === "") {
    return toUtcDayStart(new Date());
  }

  const parsed = toUtcDayStart(value);
  if (!parsed) throw createReportDateError(`${label} is invalid.`);
  return parsed;
};

const resolveLaterDate = (currentValue, nextValue) => {
  const currentDate =
    currentValue instanceof Date ? currentValue : parseDateLike(currentValue);
  const nextDate =
    nextValue instanceof Date ? nextValue : parseDateLike(nextValue);

  if (!(currentDate instanceof Date) || Number.isNaN(currentDate.getTime())) {
    return nextDate instanceof Date && !Number.isNaN(nextDate.getTime())
      ? nextDate
      : null;
  }

  if (!(nextDate instanceof Date) || Number.isNaN(nextDate.getTime())) {
    return currentDate;
  }

  return nextDate.getTime() > currentDate.getTime() ? nextDate : currentDate;
};

const resolveEarlierDate = (currentValue, nextValue) => {
  const currentDate =
    currentValue instanceof Date ? currentValue : parseDateLike(currentValue);
  const nextDate =
    nextValue instanceof Date ? nextValue : parseDateLike(nextValue);

  if (!(currentDate instanceof Date) || Number.isNaN(currentDate.getTime())) {
    return nextDate instanceof Date && !Number.isNaN(nextDate.getTime())
      ? nextDate
      : null;
  }

  if (!(nextDate instanceof Date) || Number.isNaN(nextDate.getTime())) {
    return currentDate;
  }

  return nextDate.getTime() < currentDate.getTime() ? nextDate : currentDate;
};

const resolveEffectiveOrderEtdDate = (order = {}) =>
  parseDateLike(order?.revised_ETD) || parseDateLike(order?.ETD) || null;

const resolveLatestShipmentDate = (shipmentEntries = []) =>
  (Array.isArray(shipmentEntries) ? shipmentEntries : []).reduce(
    (latestDate, shipmentEntry) =>
      resolveLaterDate(latestDate, shipmentEntry?.stuffing_date),
    null,
  );

const resolveLatestInspectionDate = (qcRecord = {}) => {
  let latestDate = resolveLaterDate(null, qcRecord?.last_inspected_date);
  const inspectionDates = Array.isArray(qcRecord?.inspection_dates)
    ? qcRecord.inspection_dates
    : [];

  for (const inspectionDate of inspectionDates) {
    latestDate = resolveLaterDate(latestDate, inspectionDate);
  }

  return latestDate;
};

const isPendingOrderStatus = (statusValue = "") => {
  const normalized = normalizeLooseString(statusValue).toLowerCase();
  return normalized === "pending" || normalized === "under inspection";
};

const isInspectionDoneOrderStatus = (statusValue = "") =>
  normalizeLooseString(statusValue).toLowerCase() === "inspection done";

const isShippedLikeOrderStatus = (statusValue = "") => {
  const normalized = normalizeLooseString(statusValue).toLowerCase();
  return normalized === "partial shipped" || normalized === "shipped";
};

const buildDelayedPoGroupKey = ({
  orderId = "",
  brand = "",
  vendor = "",
} = {}) =>
  [
    normalizeOrderKey(orderId).toLowerCase(),
    normalizeBrandKey(brand),
    normalizeVendorKey(vendor),
  ].join("__");

const resolveDelayedPoLastProgress = (row = {}) => {
  const isFullyShipped =
    Number(row?.pending_count || 0) === 0 &&
    Number(row?.inspection_done_count || 0) === 0 &&
    Number(row?.shipped_count || 0) > 0;

  if (Number(row?.shipped_count || 0) > 0 && row?.last_shipment_date) {
    const shipmentDateDisplay = formatDateDDMMYYYY(row.last_shipment_date, "");
    return {
      type: isFullyShipped ? "shipment_complete" : "shipment",
      value: toISODateString(row.last_shipment_date),
      display: isFullyShipped
        ? `${shipmentDateDisplay} / Complete`
        : shipmentDateDisplay,
    };
  }

  if (Number(row?.inspection_done_count || 0) > 0 && row?.last_inspected_date) {
    return {
      type: "inspection_done",
      value: toISODateString(row.last_inspected_date),
      display: formatDateDDMMYYYY(row.last_inspected_date, ""),
    };
  }

  if (Number(row?.pending_count || 0) > 0) {
    return {
      type: "pending",
      value: "",
      display: "Pending",
    };
  }

  return {
    type: "",
    value: "",
    display: "",
  };
};

const buildEffectiveEtdExpression = (
  revisedEtdField = "$revised_ETD",
  etdField = "$ETD",
) => ({
  $ifNull: [revisedEtdField, etdField],
});

const uploadSourceFileToWasabi = async (file, folder) => {
  if (!file || !file.buffer || !isWasabiConfigured()) return null;

  const storageKey = createStorageKey({
    folder,
    originalName: file.originalname || "upload.bin",
  });

  return uploadBuffer({
    buffer: file.buffer,
    key: storageKey,
    originalName: file.originalname || "upload.bin",
    contentType: file.mimetype || "application/octet-stream",
  });
};

const formatDateDDMMYYYY = (value, fallback = "") =>
  formatDateOnlyDDMMYYYY(value, fallback);

const parseQuantityLike = (value) => {
  if (value === undefined || value === null) return null;
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }

  const normalized = String(value).replace(/,/g, "").trim();
  if (!normalized) return null;
  const parsedNumeric = Number(normalized);
  if (Number.isFinite(parsedNumeric)) return parsedNumeric;

  const match = normalized.match(/-?\d+(?:\.\d+)?/);
  if (!match) return null;
  const parsedFromMatch = Number(match[0]);
  return Number.isFinite(parsedFromMatch) ? parsedFromMatch : null;
};

const toDelayedReportNumber = (value) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
};

const normalizeDelayedReportText = (value) => String(value ?? "").trim();

const formatDelayedReportDate = (value) => formatDateDDMMYYYY(value, "");

const stringifyDelayedReportList = (
  values = [],
  formatter = normalizeDelayedReportText,
) =>
  (Array.isArray(values) ? values : [])
    .map((value) => formatter(value))
    .filter(Boolean)
    .join(" | ");

const resolveDelayedReportUserLabel = (value) => {
  if (!value) return "";
  if (typeof value === "string") return value.trim();
  return normalizeDelayedReportText(value?.name || value?.email || value?._id);
};

const stringifyDelayedRequestHistory = (history = []) =>
  (Array.isArray(history) ? history : [])
    .map((entry) => {
      const parts = [
        formatDelayedReportDate(entry?.request_date || entry?.requested_date),
        normalizeDelayedReportText(entry?.request_type),
        entry?.quantity_requested !== undefined
          ? `qty ${toDelayedReportNumber(entry.quantity_requested)}`
          : "",
        normalizeDelayedReportText(entry?.status),
        resolveDelayedReportUserLabel(entry?.inspector),
        normalizeDelayedReportText(entry?.remarks),
      ].filter(Boolean);

      return parts.join(" / ");
    })
    .filter(Boolean)
    .join(" | ");

const stringifyDelayedLabels = (labels = []) =>
  (Array.isArray(labels) ? labels : [])
    .map((label) => Number(label))
    .filter((label) => Number.isFinite(label))
    .join(", ");

const stringifyDelayedShipmentEntries = (shipmentEntries = []) =>
  (Array.isArray(shipmentEntries) ? shipmentEntries : [])
    .map((shipmentEntry, index) => {
      const stuffedBy = normalizeDelayedReportText(
        shipmentEntry?.stuffed_by?.name || shipmentEntry?.updated_by?.name,
      );
      const checked = shipmentEntry?.checked?.checked ? "checked" : "unchecked";
      return [
        `${index + 1}) ${formatDelayedReportDate(shipmentEntry?.stuffing_date) || "No date"}`,
        normalizeDelayedReportText(shipmentEntry?.container),
        `invoice ${normalizeShipmentInvoiceNumber(shipmentEntry?.invoice_number)}`,
        `qty ${toDelayedReportNumber(shipmentEntry?.quantity)}`,
        shipmentEntry?.pending !== undefined
          ? `pending ${toDelayedReportNumber(shipmentEntry.pending)}`
          : "",
        stuffedBy ? `stuffed by ${stuffedBy}` : "",
        checked,
        normalizeDelayedReportText(shipmentEntry?.remaining_remarks),
      ]
        .filter(Boolean)
        .join(" / ");
    })
    .filter(Boolean)
    .join(" | ");

const buildDelayedPoItemDetail = ({
  orderEntry = {},
  progress = {},
  status = "",
} = {}) => {
  const qcRecord = orderEntry?.qc_record || null;
  const hasQcRecord = Boolean(
    qcRecord && typeof qcRecord === "object" && !qcRecord?._bsontype,
  );
  const qcQuantities = hasQcRecord ? qcRecord?.quantities || {} : {};
  const shipmentEntries = Array.isArray(orderEntry?.shipment)
    ? orderEntry.shipment
    : [];
  const latestShipmentDate = resolveLatestShipmentDate(shipmentEntries);
  const latestInspectionDate = resolveLatestInspectionDate(qcRecord);

  return {
    order_id:
      normalizeOrderKey(orderEntry?.order_id) ||
      normalizeDelayedReportText(orderEntry?.order_id),
    brand: normalizeDelayedReportText(orderEntry?.brand),
    vendor: normalizeDelayedReportText(orderEntry?.vendor),
    order_date: toISODateString(orderEntry?.order_date),
    etd: toISODateString(orderEntry?.ETD),
    revised_etd: toISODateString(orderEntry?.revised_ETD),
    item_code: normalizeDelayedReportText(orderEntry?.item?.item_code),
    item_description: normalizeDelayedReportText(orderEntry?.item?.description),
    order_status: status || progress.status || "",
    order_quantity: toDelayedReportNumber(progress?.order_quantity),
    shipped_quantity: toDelayedReportNumber(progress?.shipped_quantity),
    inspection_pending_quantity: toDelayedReportNumber(
      progress?.pending_inspection_quantity,
    ),
    shipping_pending_quantity: toDelayedReportNumber(
      progress?.inspected_unshipped_quantity,
    ),
    qc_available: hasQcRecord ? "Yes" : "No",
    qc_request_date: hasQcRecord
      ? normalizeDelayedReportText(qcRecord?.request_date)
      : "",
    qc_request_type: hasQcRecord
      ? normalizeDelayedReportText(qcRecord?.request_type)
      : "",
    qc_last_inspected_date: hasQcRecord
      ? toISODateString(latestInspectionDate || qcRecord?.last_inspected_date)
      : "",
    qc_inspector: hasQcRecord
      ? resolveDelayedReportUserLabel(qcRecord?.inspector)
      : "",
    qc_client_demand: hasQcRecord
      ? toDelayedReportNumber(qcQuantities?.client_demand)
      : "",
    qc_quantity_requested: hasQcRecord
      ? toDelayedReportNumber(qcQuantities?.quantity_requested)
      : "",
    qc_vendor_provision: hasQcRecord
      ? toDelayedReportNumber(qcQuantities?.vendor_provision)
      : "",
    qc_checked: hasQcRecord
      ? toDelayedReportNumber(qcQuantities?.qc_checked)
      : "",
    qc_passed: hasQcRecord
      ? toDelayedReportNumber(qcQuantities?.qc_passed)
      : "",
    qc_pending: hasQcRecord ? toDelayedReportNumber(qcQuantities?.pending) : "",
    qc_rejected: hasQcRecord
      ? toDelayedReportNumber(qcQuantities?.qc_rejected)
      : "",
    qc_labels: hasQcRecord ? stringifyDelayedLabels(qcRecord?.labels) : "",
    qc_inspection_dates: hasQcRecord
      ? stringifyDelayedReportList(
          qcRecord?.inspection_dates,
          formatDelayedReportDate,
        )
      : "",
    qc_request_history: hasQcRecord
      ? stringifyDelayedRequestHistory(qcRecord?.request_history)
      : "",
    qc_inspection_records_count:
      hasQcRecord && Array.isArray(qcRecord?.inspection_record)
        ? qcRecord.inspection_record.length
        : hasQcRecord
          ? 0
          : "",
    qc_cbm_box1: hasQcRecord
      ? normalizeDelayedReportText(qcRecord?.cbm?.box1)
      : "",
    qc_cbm_box2: hasQcRecord
      ? normalizeDelayedReportText(qcRecord?.cbm?.box2)
      : "",
    qc_cbm_box3: hasQcRecord
      ? normalizeDelayedReportText(qcRecord?.cbm?.box3)
      : "",
    qc_cbm_total: hasQcRecord
      ? normalizeDelayedReportText(qcRecord?.cbm?.total)
      : "",
    qc_remarks: hasQcRecord
      ? normalizeDelayedReportText(qcRecord?.remarks)
      : "",
    shipment_count: shipmentEntries.length,
    latest_shipment_date: toISODateString(latestShipmentDate),
    shipment_details: stringifyDelayedShipmentEntries(shipmentEntries),
  };
};

const normalizeRectifyText = (value) => normalizeLooseString(value);

const addDaysToUtcDate = (value, daysToAdd = 0) => {
  const parsed = value instanceof Date ? value : parseDateLike(value);
  if (!(parsed instanceof Date) || Number.isNaN(parsed.getTime())) return null;

  const nextDate = new Date(
    Date.UTC(
      parsed.getUTCFullYear(),
      parsed.getUTCMonth(),
      parsed.getUTCDate(),
    ),
  );
  nextDate.setUTCDate(nextDate.getUTCDate() + Number(daysToAdd || 0));
  return nextDate;
};

const deriveRectifyDefaultEtd = (orderDateValue) =>
  addDaysToUtcDate(orderDateValue, RECTIFY_DEFAULT_ETD_OFFSET_DAYS);

const pickRectifyOrderId = (row = {}) =>
  normalizeRectifyText(row?.orderNumber || row?.order_id || row?.PO || "");

const pickRectifyItemCode = (row = {}) =>
  normalizeRectifyText(
    row?.item_code ||
      row?.itemCode ||
      row?.ourItemCode ||
      row?.yourItemCode ||
      "",
  );

const toDateDayKey = (value) => {
  const formatted = formatDateDDMMYYYY(value, "");
  return formatted || "";
};

const parseTimestampLike = (value) => parseDateTime(value);

const toTimestamp = (value) => {
  const parsed = value instanceof Date ? value : parseTimestampLike(value);
  if (!parsed) return 0;
  return parsed.getTime();
};

const normalizeRevisedEtdHistoryEntries = (entries = []) =>
  (Array.isArray(entries) ? entries : [])
    .map((entry) => {
      const revisedEtd =
        entry?.revised_etd instanceof Date
          ? entry.revised_etd
          : parseDateLike(entry?.revised_etd);
      if (!revisedEtd) return null;

      const updatedAt =
        entry?.updated_at instanceof Date
          ? entry.updated_at
          : parseTimestampLike(entry?.updated_at) || revisedEtd;

      return {
        revised_etd: revisedEtd,
        updated_at: updatedAt,
        updated_by: normalizeHistoryActor(entry?.updated_by),
      };
    })
    .filter(Boolean)
    .sort(
      (left, right) =>
        toTimestamp(right?.updated_at) - toTimestamp(left?.updated_at),
    );

const buildRevisedEtdHistoryEntry = ({
  revisedEtd = null,
  updatedAt = new Date(),
  user = null,
} = {}) => {
  const parsedRevisedEtd =
    revisedEtd instanceof Date ? revisedEtd : parseDateLike(revisedEtd);
  if (!parsedRevisedEtd) return null;

  const parsedUpdatedAt =
    updatedAt instanceof Date
      ? updatedAt
      : parseTimestampLike(updatedAt) || new Date();
  return {
    revised_etd: parsedRevisedEtd,
    updated_at: parsedUpdatedAt,
    updated_by: buildAuditActor(user),
  };
};

const getOrderRevisedEtdHistoryEntries = (orderEntry = {}) => {
  const normalizedHistory = normalizeRevisedEtdHistoryEntries(
    orderEntry?.revised_etd_history,
  );
  const currentRevisedEtdKey = toDateDayKey(orderEntry?.revised_ETD);

  if (
    currentRevisedEtdKey &&
    !normalizedHistory.some(
      (entry) => toDateDayKey(entry?.revised_etd) === currentRevisedEtdKey,
    )
  ) {
    const fallbackEntry = buildRevisedEtdHistoryEntry({
      revisedEtd: orderEntry?.revised_ETD,
      updatedAt:
        orderEntry?.updatedAt ||
        orderEntry?.createdAt ||
        orderEntry?.revised_ETD,
      user: {
        _id: orderEntry?.updated_by?.user || null,
        name: orderEntry?.updated_by?.name || "",
      },
    });
    if (fallbackEntry) {
      normalizedHistory.unshift(fallbackEntry);
    }
  }

  return normalizedHistory
    .sort(
      (left, right) =>
        toTimestamp(right?.updated_at) - toTimestamp(left?.updated_at),
    )
    .map((entry) => ({
      revised_etd: entry?.revised_etd || null,
      updated_at: entry?.updated_at || null,
      updated_by: {
        user: entry?.updated_by?.user || null,
        name: String(entry?.updated_by?.name || "").trim(),
      },
    }));
};

const applyRevisedEtdUpdateToOrder = ({
  orderDoc,
  nextRevisedEtd = null,
  user = null,
  updatedAt = new Date(),
} = {}) => {
  if (!orderDoc) return;

  const normalizedHistory = normalizeRevisedEtdHistoryEntries(
    orderDoc?.revised_etd_history,
  );
  const currentRevisedEtdKey = toDateDayKey(orderDoc?.revised_ETD);
  const nextRevisedEtdKey = toDateDayKey(nextRevisedEtd);

  if (nextRevisedEtdKey && nextRevisedEtdKey !== currentRevisedEtdKey) {
    const historyEntry = buildRevisedEtdHistoryEntry({
      revisedEtd: nextRevisedEtd,
      updatedAt,
      user,
    });
    if (historyEntry) {
      normalizedHistory.unshift(historyEntry);
    }
  }

  orderDoc.revised_ETD = nextRevisedEtd || null;
  orderDoc.revised_etd_history = normalizedHistory;
  if (user) {
    orderDoc.updated_by = buildAuditActor(user);
  }
};

const normalizeRectifiedPdfRow = (row = {}, { brand, vendor } = {}) => {
  const orderId = pickRectifyOrderId(row);
  const itemCode = pickRectifyItemCode(row);
  const description = normalizeRectifyText(row?.description || "");
  const quantity = parseQuantityLike(row?.quantity);
  const etd = parseDateLike(row?.etd || row?.ETD || "");
  const orderDate = parseDateLike(row?.orderDate || row?.order_date || "");
  const normalizedOrderDate = orderDate || null;
  const normalizedEtd = etd || deriveRectifyDefaultEtd(normalizedOrderDate);

  return {
    order_id: orderId,
    item_code: itemCode,
    description,
    brand: normalizeRectifyText(brand || row?.brand || ""),
    vendor: normalizeRectifyText(vendor || row?.vendor || ""),
    quantity: Number.isFinite(quantity) ? quantity : null,
    ETD: normalizedEtd || null,
    order_date: normalizedOrderDate,
    source: {
      refer: normalizeRectifyText(row?.refer || ""),
      raw_quantity: normalizeRectifyText(row?.quantity || ""),
    },
  };
};

const computeRectifyOpenQuantity = (orderEntry = {}) => {
  const orderQuantity = Math.max(
    0,
    Number(parseQuantityLike(orderEntry?.quantity) || 0),
  );
  const shippedQuantity = Math.max(
    0,
    (Array.isArray(orderEntry?.shipment) ? orderEntry.shipment : []).reduce(
      (sum, shipmentEntry) =>
        sum +
        Math.max(0, Number(parseQuantityLike(shipmentEntry?.quantity) || 0)),
      0,
    ),
  );
  const unshippedQuantity = Math.max(0, orderQuantity - shippedQuantity);

  const inspectionPendingQuantity = Math.max(
    0,
    Number(parseQuantityLike(orderEntry?.qc_record?.quantities?.pending) || 0),
  );
  const boundedInspectionPending = Math.min(
    unshippedQuantity,
    inspectionPendingQuantity,
  );
  const pendingShipmentQuantity = Math.max(
    0,
    unshippedQuantity - boundedInspectionPending,
  );

  return pendingShipmentQuantity + boundedInspectionPending;
};

const buildExactTextQuery = (value) => ({
  $regex: `^${escapeRegex(String(value || "").trim())}$`,
  $options: "i",
});

const loadLinkedQcForOrder = async (orderDoc, { session = null } = {}) => {
  if (!orderDoc?._id) return null;

  if (
    orderDoc.qc_record &&
    mongoose.Types.ObjectId.isValid(orderDoc.qc_record)
  ) {
    return QC.findById(orderDoc.qc_record).session(session);
  }

  return QC.findOne({ order: orderDoc._id }).session(session);
};

const buildPreviousOrderMetrics = ({ orderDoc = null, qcDoc = null } = {}) => {
  const progress = deriveOrderProgress({
    orderEntry: orderDoc,
    qcRecord: qcDoc,
  });

  return {
    order_quantity: progress.order_quantity,
    shipped_quantity: progress.shipped_quantity,
    passed_quantity: progress.passed_quantity,
    pending_quantity: progress.pending_inspection_quantity,
    has_qc_record: Boolean(qcDoc?._id),
  };
};

const isPartialShippedStatus = (statusValue = "") => {
  return normalizeOrderStatus(statusValue) === "Partial Shipped";
};

const buildPreviousOrderResponse = ({ orderDoc = null, qcDoc = null } = {}) => {
  const metrics = buildPreviousOrderMetrics({ orderDoc, qcDoc });
  const derivedStatus = deriveOrderStatus({
    orderEntry: orderDoc,
    qcRecord: qcDoc,
  });
  const isPartialShipped = isPartialShippedStatus(derivedStatus);

  return {
    order: {
      _id: String(orderDoc?._id || "").trim() || null,
      order_id: normalizeOrderKey(orderDoc?.order_id),
      item_code: normalizeRectifyText(orderDoc?.item?.item_code),
      description: normalizeRectifyText(orderDoc?.item?.description),
      brand: normalizeLooseString(orderDoc?.brand),
      vendor: normalizeLooseString(orderDoc?.vendor),
      status: derivedStatus,
      quantity: metrics.order_quantity,
      ETD: orderDoc?.ETD || null,
      order_date: orderDoc?.order_date || null,
    },
    metrics,
    capabilities: {
      can_keep_both: true,
      can_replace_previous: isPartialShipped,
      can_transfer_inspections:
        isPartialShipped && metrics.passed_quantity > 0 && Boolean(qcDoc?._id),
    },
    requirements: {
      requires_partial_shipped: true,
      is_partial_shipped: isPartialShipped,
    },
  };
};

const resolvePreviousOrderReplacementPlan = async ({
  row = {},
  session = null,
  user = null,
} = {}) => {
  const previousOrderAction = normalizePreviousOrderActionInput(
    row?.previous_order_action || row?.previousOrderAction,
  );

  if (
    previousOrderAction.strategy !==
    PREVIOUS_ORDER_ACTION_STRATEGY.REPLACE_PREVIOUS
  ) {
    return {
      action: previousOrderAction,
      mode: PREVIOUS_ORDER_ACTION_STRATEGY.KEEP_BOTH,
      warnings: [],
      previousOrder: null,
      previousQc: null,
    };
  }

  const warnings = [];
  const previousOrderDbId = previousOrderAction.previous_order_db_id;
  const previousOrderOrderId = previousOrderAction.previous_order_order_id;
  const itemCode = normalizeRectifyText(row?.item_code);

  if (!itemCode) {
    warnings.push(
      `Previous-order replacement skipped for ${normalizeOrderKey(row?.order_id) || "UNKNOWN"}/${normalizeRectifyText(row?.item_code) || "UNKNOWN"} because item code is missing.`,
    );
    return {
      action: previousOrderAction,
      mode: PREVIOUS_ORDER_ACTION_STRATEGY.KEEP_BOTH,
      warnings,
      previousOrder: null,
      previousQc: null,
    };
  }

  let previousOrder = null;
  if (previousOrderDbId) {
    previousOrder = await Order.findOne(
      applyDataAccessMatch(
        {
          _id: previousOrderDbId,
          ...ACTIVE_ORDER_MATCH,
        },
        user,
      ),
    ).session(session);
  }

  if (!previousOrder && previousOrderOrderId) {
    previousOrder = await Order.findOne(
      applyDataAccessMatch(
        {
          ...ACTIVE_ORDER_MATCH,
          order_id: buildExactTextQuery(previousOrderOrderId),
          "item.item_code": buildExactTextQuery(itemCode),
        },
        user,
      ),
    )
      .sort({ updatedAt: -1, createdAt: -1 })
      .session(session);
  }

  if (!previousOrder) {
    warnings.push(
      `Previous order ${previousOrderOrderId || "UNKNOWN"} was not found for item ${itemCode}. Row will be added without replacing the old order.`,
    );
    return {
      action: previousOrderAction,
      mode: PREVIOUS_ORDER_ACTION_STRATEGY.KEEP_BOTH,
      warnings,
      previousOrder: null,
      previousQc: null,
    };
  }

  const previousOrderItemCode = normalizeRectifyText(
    previousOrder?.item?.item_code,
  );
  if (
    previousOrderItemCode &&
    itemCode &&
    previousOrderItemCode.toLowerCase() !== itemCode.toLowerCase()
  ) {
    warnings.push(
      `Previous order ${normalizeOrderKey(previousOrder?.order_id) || "UNKNOWN"} does not match item ${itemCode}. Row will be added without replacing the old order.`,
    );
    return {
      action: previousOrderAction,
      mode: PREVIOUS_ORDER_ACTION_STRATEGY.KEEP_BOTH,
      warnings,
      previousOrder: null,
      previousQc: null,
    };
  }

  const previousQc = await loadLinkedQcForOrder(previousOrder, { session });
  const previousOrderResponse = buildPreviousOrderResponse({
    orderDoc: previousOrder,
    qcDoc: previousQc,
  });

  if (!previousOrderResponse.capabilities.can_replace_previous) {
    warnings.push(
      `Previous order ${normalizeOrderKey(previousOrder?.order_id) || "UNKNOWN"} is not Partial Shipped, so it was kept instead of being replaced.`,
    );
    return {
      action: previousOrderAction,
      mode: PREVIOUS_ORDER_ACTION_STRATEGY.KEEP_BOTH,
      warnings,
      previousOrder: null,
      previousQc: null,
    };
  }

  if (
    previousOrderAction.transfer_inspection_records &&
    previousOrderResponse.metrics.passed_quantity > Number(row?.quantity || 0)
  ) {
    warnings.push(
      `Transfer skipped for ${normalizeOrderKey(row?.order_id) || "UNKNOWN"}/${itemCode} because new quantity is less than previous passed quantity.`,
    );
    return {
      action: previousOrderAction,
      mode: PREVIOUS_ORDER_ACTION_STRATEGY.KEEP_BOTH,
      warnings,
      previousOrder: null,
      previousQc: null,
    };
  }

  return {
    action: previousOrderAction,
    mode: PREVIOUS_ORDER_ACTION_STRATEGY.REPLACE_PREVIOUS,
    warnings,
    previousOrder,
    previousQc,
    previousOrderResponse,
  };
};

const normalizeOrderComparisonValue = (value) =>
  normalizeRectifyText(value).toLowerCase();

const getRectifiedChangedFields = (incomingRow, existingOrder) => {
  const changedFields = [];

  if (
    normalizeOrderComparisonValue(incomingRow?.brand) !==
    normalizeOrderComparisonValue(existingOrder?.brand)
  ) {
    changedFields.push("brand");
  }

  if (
    normalizeOrderComparisonValue(incomingRow?.vendor) !==
    normalizeOrderComparisonValue(existingOrder?.vendor)
  ) {
    changedFields.push("vendor");
  }

  if (
    normalizeOrderComparisonValue(incomingRow?.description) !==
    normalizeOrderComparisonValue(existingOrder?.item?.description)
  ) {
    changedFields.push("description");
  }

  const incomingQuantity = Number(incomingRow?.quantity);
  const existingQuantity = Number(existingOrder?.quantity);
  if (
    Number.isFinite(incomingQuantity) &&
    Number.isFinite(existingQuantity) &&
    incomingQuantity !== existingQuantity
  ) {
    changedFields.push("quantity");
  }

  if (toDateDayKey(incomingRow?.ETD) !== toDateDayKey(existingOrder?.ETD)) {
    changedFields.push("ETD");
  }

  if (
    toDateDayKey(incomingRow?.order_date) !==
    toDateDayKey(existingOrder?.order_date)
  ) {
    changedFields.push("order_date");
  }

  return changedFields;
};

const getExistingOrderPreviewMeta = (existingOrder = null) => ({
  existing_order_id: String(existingOrder?._id || "").trim() || null,
  existing_order_status: existingOrder
    ? deriveOrderStatus({ orderEntry: existingOrder })
    : null,
});

const buildBrandVendorPairsFromRows = (rows = []) => {
  const pairsByKey = new Map();

  for (const row of Array.isArray(rows) ? rows : []) {
    const brand = normalizeLooseString(row?.brand);
    const vendor = normalizeLooseString(row?.vendor);
    if (!brand || !vendor) continue;
    const brandVendorKey = normalizeBrandVendorKey(brand, vendor);

    if (!pairsByKey.has(brandVendorKey)) {
      pairsByKey.set(brandVendorKey, { brand, vendor });
    }
  }

  return [...pairsByKey.values()];
};

const loadExistingOrdersForBrandVendorPairs = async (
  pairs = [],
  user = null,
) => {
  const normalizedPairs = buildBrandVendorPairsFromRows(pairs);
  if (normalizedPairs.length === 0) {
    return {
      existingOrders: [],
      existingByKey: new Map(),
      openOrdersByKey: new Map(),
    };
  }

  const mergedVendors = await Vendor.find({ deleted_at: null, "merge_aliases.0": { $exists: true } })
    .select("_id name merge_aliases").lean();
  const { map: mergedByName } = buildVendorNameMap(mergedVendors);
  const mergedByFormerId = new Map(mergedVendors.flatMap((vendor) =>
    vendor.merge_aliases.map((alias) => [String(alias.vendor_id), vendor]),
  ));

  const existingOrders = await Order.find(
    applyDataAccessMatch(
      {
        ...ACTIVE_ORDER_MATCH,
        $or: normalizedPairs.map((entry) => {
          const vendor = mergedByFormerId.get(entry.vendor) || mergedByName.get(normalizeVendorName(entry.vendor));
          return {
            $and: [
              { brand: entry.brand },
              buildVendorFilter({
                field: "vendor",
                vendorId: vendor ? String(vendor._id) : entry.vendor,
                vendorName: vendor?.name || entry.vendor,
              }),
            ],
          };
        }),
      },
      user,
    ),
  )
    .select(
      "_id order_id item brand vendor quantity ETD order_date status shipment qc_record",
    )
    .populate({
      path: "qc_record",
      select: "quantities request_history",
    })
    .sort({ updatedAt: -1, createdAt: -1 })
    .lean();

  const existingByKey = new Map();
  const openOrdersByKey = new Map();

  for (const existingOrder of existingOrders) {
    const key = makeRectifyKey(
      existingOrder?.order_id,
      existingOrder?.item?.item_code,
    );
    if (!key) continue;

    if (!existingByKey.has(key)) {
      existingByKey.set(key, existingOrder);
    }

    if (
      String(existingOrder?.status || "").trim() !== "Shipped" &&
      !openOrdersByKey.has(key)
    ) {
      openOrdersByKey.set(key, existingOrder);
    }
  }

  return {
    existingOrders,
    existingByKey,
    openOrdersByKey,
  };
};

const formatDateForUploadSheet = (value) => formatDateDDMMYYYY(value, "");

const buildRectifyWorkbookBuffer = (rows = []) => {
  const workbookRows = (Array.isArray(rows) ? rows : []).map((entry) => ({
    PO: entry?.order_id || "",
    item_code: entry?.item_code || "",
    description: entry?.description || "",
    brand: entry?.brand || "",
    vendor: entry?.vendor || "",
    quantity: Number(entry?.quantity || 0),
    ETD: formatDateForUploadSheet(entry?.ETD),
    order_date: formatDateForUploadSheet(entry?.order_date),
    change_type: entry?.change_type || "",
    changedType: entry?.change_type || "",
    merged_tag: entry?.merged
      ? `Merged (${Number(entry?.merged_row_count || 1)} rows)`
      : "",
    existing_status: entry?.existing_order_status || "",
    changed_fields: Array.isArray(entry?.changed_fields)
      ? entry.changed_fields.join(", ")
      : "",
    source_refer: entry?.source?.refer || "",
    source_quantity_text: entry?.source?.raw_quantity || "",
  }));

  const sheet = XLSX.utils.json_to_sheet(workbookRows, {
    header: [
      "PO",
      "item_code",
      "description",
      "brand",
      "vendor",
      "quantity",
      "ETD",
      "order_date",
      "change_type",
      "changedType",
      "merged_tag",
      "existing_status",
      "changed_fields",
      "source_refer",
      "source_quantity_text",
    ],
  });
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, sheet, "Rectified Orders");

  return XLSX.write(workbook, { bookType: "xlsx", type: "buffer" });
};

const parseBooleanInput = (value, fallback = false) => {
  if (value === undefined || value === null || value === "") return fallback;
  return ["1", "true", "yes", "y", "on"].includes(
    String(value).trim().toLowerCase(),
  );
};

const makeRectifyKey = (orderId, itemCode) =>
  `${normalizeOrderKey(orderId)}__${normalizeRectifyText(itemCode).toUpperCase()}`;

const normalizeRectifyChangeType = (value) => {
  const normalized = String(value || "")
    .trim()
    .toLowerCase();
  if (
    normalized === "unchanged" ||
    normalized === "new" ||
    normalized === "modified" ||
    normalized === "closed"
  ) {
    return normalized;
  }
  return "";
};

const normalizeRectifyChangedFields = (value) => {
  if (Array.isArray(value)) {
    return value.map((entry) => String(entry || "").trim()).filter(Boolean);
  }

  const asString = String(value || "").trim();
  if (!asString) return [];
  return asString
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
};

const normalizeRectifiedSelectionRow = (row = {}, defaults = {}) => {
  const normalizedRow = normalizeRectifiedPdfRow(row, defaults);
  const rawChangeType = normalizeRectifyChangeType(
    row?.change_type ?? row?.changedType,
  );
  const fallbackChangeType = row?.existing_order_id ? "modified" : "new";
  const changeType = rawChangeType || fallbackChangeType;
  const changedFields = normalizeRectifyChangedFields(row?.changed_fields);
  const existingOrderId = String(row?.existing_order_id || "").trim();
  const existingOrderStatus = normalizeLooseString(row?.existing_order_status);

  return {
    ...normalizedRow,
    change_type: changeType,
    changed_fields: changedFields,
    merged: Boolean(row?.merged),
    merged_row_count: Math.max(1, Number(row?.merged_row_count || 1)),
    existing_order_id: existingOrderId || null,
    existing_order_status: existingOrderStatus || null,
    previous_order_action: normalizePreviousOrderActionInput(
      row?.previous_order_action || row?.previousOrderAction,
    ),
  };
};

const buildRectifyRowsForResponse = (rows = []) =>
  (Array.isArray(rows) ? rows : []).map((row) => ({
    row_id: String(row?.row_id || makeRectifyKey(row?.order_id, row?.item_code)),
    order_id: normalizeOrderKey(row?.order_id),
    item_code: normalizeRectifyText(row?.item_code),
    description: normalizeRectifyText(row?.description),
    brand: normalizeRectifyText(row?.brand),
    vendor: normalizeRectifyText(row?.vendor),
    quantity: Number(parseQuantityLike(row?.quantity) || 0),
    ETD: row?.ETD || null,
    order_date: row?.order_date || null,
    change_type: row?.change_type === "review" ? "review" : normalizeRectifyChangeType(row?.change_type),
    changed_fields: normalizeRectifyChangedFields(row?.changed_fields),
    merged: Boolean(row?.merged),
    merged_row_count: Math.max(1, Number(row?.merged_row_count || 1)),
    existing_order_id: String(row?.existing_order_id || "").trim() || null,
    existing_order_status:
      normalizeLooseString(row?.existing_order_status) || null,
    previous_order_action: normalizePreviousOrderActionInput(
      row?.previous_order_action || row?.previousOrderAction,
    ),
  }));

const buildRectifyReviewRows = (entries = [], defaults = {}) =>
  (Array.isArray(entries) ? entries : []).map((entry, index) => ({
    ...normalizeRectifiedPdfRow(entry?.source, defaults),
    row_id: `review_${index + 1}`,
    change_type: "review",
    changed_fields: [String(entry?.reason || "requires_review")],
  }));
const pickPreferredRectifyText = (...values) => {
  const normalizedValues = values
    .map((value) => normalizeRectifyText(value))
    .filter(Boolean);
  if (normalizedValues.length === 0) return "";

  return normalizedValues.sort((left, right) => {
    const lengthCompare = right.length - left.length;
    if (lengthCompare !== 0) return lengthCompare;
    return left.localeCompare(right);
  })[0];
};

const mergeRectifySourceField = (
  leftValue = "",
  rightValue = "",
  separator = " | ",
) => {
  const values = [leftValue, rightValue]
    .map((value) => normalizeRectifyText(value))
    .filter(Boolean);
  if (values.length === 0) return "";
  return [...new Set(values)].join(separator);
};

const mergeRectifyDuplicateRows = (rows = []) => {
  const grouped = new Map();
  let mergedInputRowCount = 0;
  let mergedGroupCount = 0;

  for (const row of Array.isArray(rows) ? rows : []) {
    const key = makeRectifyKey(row?.order_id, row?.item_code);
    if (!key) continue;

    if (!grouped.has(key)) {
      grouped.set(key, {
        ...row,
        merged: false,
        merged_row_count: 1,
      });
      continue;
    }

    mergedInputRowCount += 1;
    const existing = grouped.get(key);
    const nextMergedRowCount = Number(existing?.merged_row_count || 1) + 1;

    grouped.set(key, {
      ...existing,
      description: pickPreferredRectifyText(
        existing?.description,
        row?.description,
      ),
      brand: pickPreferredRectifyText(existing?.brand, row?.brand),
      vendor: pickPreferredRectifyText(existing?.vendor, row?.vendor),
      quantity:
        Number(parseQuantityLike(existing?.quantity) || 0) +
        Number(parseQuantityLike(row?.quantity) || 0),
      ETD: existing?.ETD || row?.ETD || null,
      order_date: existing?.order_date || row?.order_date || null,
      source: {
        refer: mergeRectifySourceField(
          existing?.source?.refer,
          row?.source?.refer,
        ),
        raw_quantity: mergeRectifySourceField(
          existing?.source?.raw_quantity,
          row?.source?.raw_quantity,
          " + ",
        ),
      },
      merged: true,
      merged_row_count: nextMergedRowCount,
    });
  }

  for (const row of grouped.values()) {
    if (Boolean(row?.merged)) {
      mergedGroupCount += 1;
    }
  }

  return {
    rows: Array.from(grouped.values()),
    merged_input_rows: mergedInputRowCount,
    merged_row_groups: mergedGroupCount,
  };
};

const hydrateRectifyRowsWithFallbackDescriptions = async ({
  rows = [],
  existingByKey = new Map(),
  user = null,
} = {}) => {
  const safeRows = Array.isArray(rows) ? rows : [];
  const missingDescriptionCodes = [
    ...new Set(
      safeRows
        .filter((row) => !normalizeRectifyText(row?.description))
        .map((row) => normalizeRectifyText(row?.item_code).toLowerCase())
        .filter(Boolean),
    ),
  ];

  const itemDescriptionByCode = new Map();
  if (missingDescriptionCodes.length > 0) {
    const itemDocs = await Item.find(
      applyDataAccessMatch({ code: { $in: missingDescriptionCodes } }, user, {
        brandFields: ["brand", "brand_name", "brands"],
        vendorFields: ["vendors"],
      }),
    )
      .select("code description name")
      .lean();

    itemDocs.forEach((itemDoc) => {
      const codeKey = normalizeRectifyText(itemDoc?.code).toLowerCase();
      const description = normalizeRectifyText(
        itemDoc?.description || itemDoc?.name || "",
      );
      if (!codeKey || !description || itemDescriptionByCode.has(codeKey))
        return;
      itemDescriptionByCode.set(codeKey, description);
    });
  }

  return safeRows.map((row) => {
    const currentDescription = normalizeRectifyText(row?.description);
    if (currentDescription) return row;

    const rectifyKey = makeRectifyKey(row?.order_id, row?.item_code);
    const existingDescription = normalizeRectifyText(
      existingByKey.get(rectifyKey)?.item?.description,
    );
    const itemMasterDescription =
      itemDescriptionByCode.get(
        normalizeRectifyText(row?.item_code).toLowerCase(),
      ) || "";

    return {
      ...row,
      description: existingDescription || itemMasterDescription || "",
    };
  });
};

const createRectifyUploadLog = async ({
  reqUser = null,
  brand = "",
  vendor = "",
  sourceFilename = "rectify_pdf",
  sourceSizeBytes = 0,
  totalRowsReceived = 0,
  totalRowsUnique = 0,
  invalidEntries = [],
  duplicateInPdfCount = 0,
  rowsEligibleForApply = [],
  changedRows = [],
  applySummary = {},
} = {}) => {
  const appliedDbChangeCount =
    Number(applySummary?.inserted_count || 0) +
    Number(applySummary?.updated_count || 0);
  if (appliedDbChangeCount <= 0) {
    return null;
  }

  const rowsByOrder = new Map();
  for (const row of Array.isArray(rowsEligibleForApply)
    ? rowsEligibleForApply
    : []) {
    const orderId = normalizeOrderKey(row?.order_id);
    if (!orderId) continue;
    rowsByOrder.set(orderId, Number(rowsByOrder.get(orderId) || 0) + 1);
  }

  const uploadedOrderIds = [...rowsByOrder.keys()].sort((a, b) =>
    a.localeCompare(b),
  );
  const missingOpenOrderIds = normalizeDistinctValues(
    (Array.isArray(changedRows) ? changedRows : [])
      .filter(
        (row) => normalizeRectifyChangeType(row?.change_type) === "closed",
      )
      .map((row) => normalizeOrderKey(row?.order_id))
      .filter(Boolean),
  );

  const itemsPerOrder = uploadedOrderIds.map((orderId) => ({
    order_id: orderId,
    items_count: Number(rowsByOrder.get(orderId) || 0),
  }));

  const remarks = [
    `Rectify PDF DB apply: inserted ${Number(applySummary?.inserted_count || 0)}, updated ${Number(applySummary?.updated_count || 0)}.`,
  ];
  if (Number(applySummary?.quantity_skipped_count || 0) > 0) {
    remarks.push(
      `Quantity updates skipped: ${Number(applySummary.quantity_skipped_count || 0)}.`,
    );
  }

  const closedCount = (Array.isArray(changedRows) ? changedRows : []).filter(
    (row) => normalizeRectifyChangeType(row?.change_type) === "closed",
  ).length;
  if (closedCount > 0) {
    remarks.push(
      `Missing open rows in PDF exported as closed (not applied): ${closedCount}.`,
    );
  }

  if (
    Array.isArray(applySummary?.warnings) &&
    applySummary.warnings.length > 0
  ) {
    remarks.push(
      ...applySummary.warnings
        .map((warning) => String(warning || "").trim())
        .filter(Boolean),
    );
  }

  const conflicts = missingOpenOrderIds.map((orderId) => ({
    type: "OPEN_ORDER_MISSING_IN_UPLOAD",
    brand,
    vendor,
    order_id: orderId,
    message: `Brand ${brand} / Vendor ${vendor} has open order ${orderId} in system but it was not present in the rectify PDF.`,
  }));

  const uploadedById =
    reqUser?._id && mongoose.Types.ObjectId.isValid(reqUser._id)
      ? reqUser._id
      : null;

  try {
    const uploadLog = await UploadLog.create({
      uploaded_by: uploadedById,
      uploaded_by_name: String(
        reqUser?.name || reqUser?.username || reqUser?.email || "",
      ).trim(),
      source_filename: String(sourceFilename || "rectify_pdf").trim(),
      source_size_bytes: Number(sourceSizeBytes || 0),
      total_rows_received: Number(totalRowsReceived || 0),
      total_rows_unique: Number(totalRowsUnique || 0),
      inserted_item_rows: appliedDbChangeCount,
      duplicate_count:
        Number(duplicateInPdfCount || 0) +
        (Array.isArray(invalidEntries) ? invalidEntries.length : 0),
      duplicate_entries: (Array.isArray(invalidEntries)
        ? invalidEntries
        : []
      ).map((entry) => ({
        order_id: normalizeOrderKey(
          entry?.source?.orderNumber || entry?.source?.order_id || "",
        ),
        item_code: pickRectifyItemCode(entry?.source || {}),
        reason: String(entry?.reason || "invalid_row").trim(),
      })),
      uploaded_brands: brand ? [brand] : [],
      uploaded_vendors: vendor ? [vendor] : [],
      total_distinct_orders_uploaded: uploadedOrderIds.length,
      vendor_summaries:
        brand && vendor
          ? [
              {
                brand,
                vendor,
                uploaded_order_ids: uploadedOrderIds,
                uploaded_orders_count: uploadedOrderIds.length,
                uploaded_items_count: rowsEligibleForApply.length,
                items_per_order: itemsPerOrder,
                missing_open_order_ids: missingOpenOrderIds,
                missing_open_orders_count: missingOpenOrderIds.length,
                remark:
                  missingOpenOrderIds.length > 0
                    ? "Open orders missing in PDF were exported as closed rows."
                    : "",
              },
            ]
          : [],
      conflicts,
      remarks,
      status: conflicts.length > 0 ? "success_with_conflicts" : "success",
    });

    return uploadLog?._id || null;
  } catch (uploadLogError) {
    console.error("Rectify upload log save failed:", {
      error: uploadLogError?.message || String(uploadLogError),
    });
    return null;
  }
};

const formatShipmentEntriesForUploadLog = (shipmentEntries = []) => {
  const rows = Array.isArray(shipmentEntries) ? shipmentEntries : [];
  if (rows.length === 0) return "None";

  return rows
    .map((entry, index) => {
      const stuffingDate = formatDateDDMMYYYY(entry?.stuffing_date, "Not Set");
      const shippingEtd = formatDateDDMMYYYY(entry?.shipping_ETD, "Not Set");
      const shippingEta = formatDateDDMMYYYY(entry?.shipping_ETA, "Not Set");
      const container = String(entry?.container || "").trim() || "N/A";
      const invoiceNumber = normalizeShipmentInvoiceNumber(
        entry?.invoice_number,
      );
      const quantity = Number(entry?.quantity || 0);
      const pending = Number(entry?.pending || 0);
      const remarks = String(entry?.remaining_remarks || "").trim() || "None";
      const stuffedBy =
        String(entry?.stuffed_by?.name || "").trim() || "Unknown";
      const checked = entry?.checked?.checked ? "Yes" : "No";
      return `${index + 1}) ${stuffingDate} | ETD ${shippingEtd} | ETA ${shippingEta} | ${container} | invoice ${invoiceNumber} | stuffed by ${stuffedBy} | checked ${checked} | qty ${Number.isFinite(quantity) ? quantity : 0} | pending ${Number.isFinite(pending) ? pending : 0} | remarks: ${remarks}`;
    })
    .join(" || ");
};

const buildOrderEditLogSnapshot = (orderEntry = {}) => ({
  order_row: orderEntry?._id,
  order_id: normalizeLooseString(orderEntry?.order_id),
  brand: normalizeLooseString(orderEntry?.brand),
  vendor: normalizeLooseString(orderEntry?.vendor),
  item_code: normalizeLooseString(orderEntry?.item?.item_code),
  description: normalizeLooseString(orderEntry?.item?.description),
  order_date: formatDateDDMMYYYY(orderEntry?.order_date, "Not Set"),
  etd: formatDateDDMMYYYY(orderEntry?.ETD, "Not Set"),
  quantity: String(Number(orderEntry?.quantity || 0)),
  revised_ETD: formatDateDDMMYYYY(orderEntry?.revised_ETD, "Not Set"),
  status: normalizeLooseString(orderEntry?.status) || "Not Set",
  archived: Boolean(orderEntry?.archived) ? "Yes" : "No",
  archived_remark:
    normalizeLooseString(orderEntry?.archived_remark) || "Not Set",
  shipment: formatShipmentEntriesForUploadLog(orderEntry?.shipment),
});

const buildOrderEditChanges = (beforeSnapshot = {}, afterSnapshot = {}) => {
  const fields = [
    { key: "order_id", label: "Order ID" },
    { key: "brand", label: "Brand" },
    { key: "vendor", label: "Vendor" },
    { key: "item_code", label: "Item Code" },
    { key: "description", label: "Description" },
    { key: "order_date", label: "Order Date" },
    { key: "etd", label: "ETD" },
    { key: "quantity", label: "Quantity" },
    { key: "revised_ETD", label: "Revised ETD" },
    { key: "shipment", label: "Shipment" },
    { key: "status", label: "Status" },
    { key: "archived", label: "Archived" },
    { key: "archived_remark", label: "Archived Remark" },
  ];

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

const createOrderEditLog = async ({
  reqUser = null,
  operationType = "order_edit",
  beforeSnapshot = {},
  afterSnapshot = {},
  calendarSyncResults = [],
  extraRemarks = [],
  itemHistoryOnly = false,
  session = null,
} = {}) => {
  const orderId = normalizeLooseString(
    afterSnapshot?.order_id || beforeSnapshot?.order_id,
  );
  const brand = normalizeLooseString(
    afterSnapshot?.brand || beforeSnapshot?.brand,
  );
  const vendor = normalizeLooseString(
    afterSnapshot?.vendor || beforeSnapshot?.vendor,
  );
  const itemCode = normalizeLooseString(
    afterSnapshot?.item_code || beforeSnapshot?.item_code,
  );
  const changes = buildOrderEditChanges(beforeSnapshot, afterSnapshot);
  const editDetails = itemHistoryOnly
    ? changes.filter((entry) => ORDER_ITEM_AUDIT_FIELDS.includes(entry.field))
    : changes;
  if (itemHistoryOnly && editDetails.length === 0) return;

  const calendarFailures = (
    Array.isArray(calendarSyncResults) ? calendarSyncResults : []
  ).filter((entry) => entry && entry.ok === false);

  const remarks = [
    editDetails.length > 0
      ? `Edited fields: ${editDetails.map((entry) => entry.field).join(", ")}.`
      : "No net changes detected in editable fields.",
    ...(Array.isArray(extraRemarks) ? extraRemarks : [])
      .map((entry) => String(entry || "").trim())
      .filter(Boolean),
  ];

  if (calendarFailures.length > 0) {
    remarks.push(
      `Calendar sync failed for ${calendarFailures.length} group(s).`,
    );
  }

  const uploadedById =
    reqUser?._id && mongoose.Types.ObjectId.isValid(reqUser._id)
      ? reqUser._id
      : null;

  try {
    const entry = {
      edited_by: uploadedById,
      edited_by_name: String(
        reqUser?.name || reqUser?.username || reqUser?.email || "",
      ).trim(),
      order_row: afterSnapshot?.order_row || beforeSnapshot?.order_row,
      order_id: orderId || "UNKNOWN",
      brand,
      vendor,
      item_code: itemCode,
      operation_type:
        String(operationType || "")
          .trim()
          .toLowerCase() === "order_edit_archive"
          ? "order_edit_archive"
          : "order_edit",
      changed_fields_count: editDetails.length,
      changed_fields: editDetails.map((entry) => entry.field),
      changes: editDetails,
      remarks,
    };
    if (session) await OrderEditLog.create([entry], { session });
    else await OrderEditLog.create(entry);
  } catch (orderEditLogError) {
    if (session) throw orderEditLogError;
    console.error("Order edit log save failed:", {
      order_id: orderId,
      error: orderEditLogError?.message || String(orderEditLogError),
    });
  }
};

const applyNewOrderRows = async ({
  rows = [],
  reqUser = null,
  actionLabel = "upload",
} = {}) => {
  const safeRows = Array.isArray(rows) ? rows : [];
  if (safeRows.length === 0) {
    return {
      inserted_count: 0,
      warnings: [],
    };
  }

  const insertedDocs = [];
  const warnings = [];
  const groupsToSync = new Map();
  const orderLogs = [];

  for (const row of safeRows) {
    let postCommitNewOrder = null;
    let rowWarnings = [];
    const rowGroupsToSync = new Map();
    const rowOrderLogs = [];

    try {
      assertUserDataAccess(reqUser, {
        brands: [row?.brand],
        vendors: [row?.vendor],
      });
      const replacementPlan = await resolvePreviousOrderReplacementPlan({
        row,
        user: reqUser,
      });

      rowWarnings = [...replacementPlan.warnings];
      const newOrder = new Order({
        order_id: row.order_id,
        item: {
          item_code: row.item_code,
          description: row.description,
        },
        brand: row.brand,
        vendor: row.vendor,
        ETD: row.ETD || undefined,
        order_date: row.order_date || undefined,
        status: "Pending",
        quantity: Number(row.quantity),
        updated_by: buildAuditActor(reqUser),
      });

      const newOrderBeforeSnapshot = {};
      const newOrderGroup = {
        order_id: newOrder.order_id,
        brand: newOrder.brand,
        vendor: newOrder.vendor,
      };
      await newOrder.validate();

      if (
        replacementPlan.mode ===
          PREVIOUS_ORDER_ACTION_STRATEGY.REPLACE_PREVIOUS &&
        replacementPlan.previousOrder
      ) {
        const previousOrder = replacementPlan.previousOrder;
        const previousQc = replacementPlan.previousQc;
        const previousOrderBeforeSnapshot =
          buildOrderEditLogSnapshot(previousOrder);
        const archiveRemark = `Replaced by PO ${normalizeOrderKey(newOrder.order_id) || "UNKNOWN"} during ${actionLabel}.`;

        if (
          replacementPlan.action.transfer_inspection_records &&
          previousQc &&
          Number(previousQc?.quantities?.qc_passed || 0) > 0
        ) {
          const nextQuantity = Math.max(0, Number(newOrder.quantity || 0));
          const clampToDemand = (value) => {
            const parsed = Number(value || 0);
            if (!Number.isFinite(parsed) || parsed < 0) return 0;
            return Math.min(parsed, nextQuantity);
          };
          const toNonNegativeQuantity = (value) => {
            const parsed = Number(value || 0);
            return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
          };

          previousQc.order = newOrder._id;
          previousQc.order_meta = previousQc.order_meta || {};
          previousQc.order_meta.order_id = newOrder.order_id;
          previousQc.order_meta.brand = newOrder.brand;
          previousQc.order_meta.vendor = newOrder.vendor;
          previousQc.item = previousQc.item || {};
          previousQc.item.item_code = newOrder.item.item_code;
          previousQc.item.description = newOrder.item.description;
          previousQc.quantities = previousQc.quantities || {};

          const nextPassed = clampToDemand(previousQc.quantities.qc_passed);
          const nextChecked = clampToDemand(previousQc.quantities.qc_checked);
          const nextRequested = clampToDemand(
            previousQc.quantities.quantity_requested,
          );
          const nextProvision = toNonNegativeQuantity(
            previousQc.quantities.vendor_provision,
          );
          const nextRejected = Math.min(
            toNonNegativeQuantity(previousQc.quantities.qc_rejected),
            Math.max(0, nextChecked - nextPassed),
          );

          previousQc.quantities.client_demand = nextQuantity;
          previousQc.quantities.qc_passed = nextPassed;
          previousQc.quantities.qc_checked = nextChecked;
          previousQc.quantities.quantity_requested = nextRequested;
          previousQc.quantities.vendor_provision = nextProvision;
          previousQc.quantities.pending = Math.max(
            0,
            nextQuantity - nextPassed,
          );
          previousQc.quantities.qc_rejected = nextRejected;
          previousQc.updated_by = buildAuditActor(reqUser);

          newOrder.qc_record = previousQc._id;
          newOrder.status = computeOrderStatus({
            orderQuantity: nextQuantity,
            shippedQuantity: 0,
            qcRecord: previousQc,
          });

          previousOrder.qc_record = null;
          await previousQc.save();
        }

        previousOrder.archived = true;
        previousOrder.archived_previous_status =
          normalizeRestorableArchivedStatus(previousOrder.status) || null;
        previousOrder.status = "Cancelled";
        previousOrder.total_po_cbm = 0;
        previousOrder.archived_remark = archiveRemark;
        previousOrder.archived_at = new Date();
        previousOrder.archived_by = {
          user:
            reqUser?._id && mongoose.Types.ObjectId.isValid(reqUser._id)
              ? reqUser._id
              : null,
          name: buildArchivedByName(reqUser),
        };
        previousOrder.updated_by = buildAuditActor(reqUser);

        await previousOrder.save();

        const postCommitPreviousOrder = previousOrder.toObject();
        rowOrderLogs.push({
          reqUser,
          operationType: "order_edit_archive",
          beforeSnapshot: previousOrderBeforeSnapshot,
          afterSnapshot: buildOrderEditLogSnapshot(postCommitPreviousOrder),
          extraRemarks: [
            archiveRemark,
            replacementPlan.action.transfer_inspection_records
              ? "Existing QC history was transferred to the new PO."
              : "Previous order was archived and the new PO was kept separate.",
          ],
        });

        const previousGroup = {
          order_id: previousOrder.order_id,
          brand: previousOrder.brand,
          vendor: previousOrder.vendor,
        };
        rowGroupsToSync.set(
          `${previousGroup.order_id}__${previousGroup.brand}__${normalizeLooseString(previousGroup.vendor)}`,
          previousGroup,
        );
      }

      await applyTotalPoCbmToOrder(newOrder);
      await newOrder.save();

      postCommitNewOrder = newOrder.toObject();
      rowGroupsToSync.set(
        `${newOrderGroup.order_id}__${newOrderGroup.brand}__${normalizeLooseString(newOrderGroup.vendor)}`,
        newOrderGroup,
      );
      rowOrderLogs.push({
        reqUser,
        operationType: "order_edit",
        beforeSnapshot: newOrderBeforeSnapshot,
        afterSnapshot: buildOrderEditLogSnapshot(postCommitNewOrder),
        extraRemarks: [
          `Order created from ${actionLabel}.`,
          replacementPlan.mode ===
          PREVIOUS_ORDER_ACTION_STRATEGY.REPLACE_PREVIOUS
            ? `Previous order ${normalizeOrderKey(replacementPlan.previousOrder?.order_id) || "UNKNOWN"} was replaced.`
            : "No previous order replacement action was applied.",
        ],
      });
    } catch (error) {
      rowWarnings.push(
        `Failed to create ${normalizeOrderKey(row?.order_id) || "UNKNOWN"}/${normalizeRectifyText(row?.item_code) || "UNKNOWN"} during ${actionLabel}: ${error?.message || String(error)}`,
      );
    }

    if (postCommitNewOrder) {
      insertedDocs.push(postCommitNewOrder);
      for (const [groupKey, groupValue] of rowGroupsToSync.entries()) {
        groupsToSync.set(groupKey, groupValue);
      }
      orderLogs.push(...rowOrderLogs);
    }

    warnings.push(...rowWarnings);
  }

  for (const doc of insertedDocs) {
    try {
      await upsertItemFromOrder(doc);
    } catch (itemSyncError) {
      warnings.push(
        `Item sync failed for ${normalizeOrderKey(doc?.order_id) || "UNKNOWN"}/${normalizeRectifyText(doc?.item?.item_code) || "UNKNOWN"}.`,
      );
      console.error("Item sync after order creation failed:", {
        orderId: doc?.order_id,
        itemCode: doc?.item?.item_code,
        error: itemSyncError?.message || String(itemSyncError),
      });
    }
  }

  const uniqueGroupsToSync = [...groupsToSync.values()];
  const syncBatchSize = 5;
  for (let i = 0; i < uniqueGroupsToSync.length; i += syncBatchSize) {
    const batch = uniqueGroupsToSync.slice(i, i + syncBatchSize);
    await Promise.all(
      batch.map(async (group) => {
        try {
          await syncOrderGroup(group);
        } catch (syncErr) {
          warnings.push(
            `Calendar sync failed for ${normalizeOrderKey(group?.order_id) || "UNKNOWN"} (${group?.brand || "N/A"} / ${normalizeLooseString(group?.vendor) || "N/A"}).`,
          );
          console.error("Google Calendar sync failed for order create group:", {
            group,
            error: syncErr?.message || String(syncErr),
          });
        }
      }),
    );
  }

  for (const logEntry of orderLogs) {
    await createOrderEditLog(logEntry);
  }

  return {
    inserted_count: insertedDocs.length,
    warnings,
  };
};

const applyRectifiedOrderRows = async ({
  rows = [],
  existingByKey = new Map(),
  reqUser = null,
} = {}) => {
  const safeRows = Array.isArray(rows) ? rows : [];
  if (safeRows.length === 0) {
    return {
      inserted_count: 0,
      updated_count: 0,
      quantity_skipped_count: 0,
      warnings: [],
    };
  }

  const rowsToInsert = [];
  const rowsToUpdate = [];
  const warnings = [];

  safeRows.forEach((row) =>
    assertUserDataAccess(reqUser, {
      brands: [row?.brand],
      vendors: [row?.vendor],
    }),
  );

  for (const row of safeRows) {
    const key = `${normalizeOrderKey(row?.order_id)}__${normalizeRectifyText(
      row?.item_code,
    ).toUpperCase()}`;
    const existing = existingByKey.get(key);
    if (!existing) {
      rowsToInsert.push(row);
    } else {
      rowsToUpdate.push({
        row,
        existingId: existing?._id || null,
      });
    }
  }

  let insertedCount = 0;
  let updatedCount = 0;
  let quantitySkippedCount = 0;
  const groupsToSync = new Map();

  if (rowsToInsert.length > 0) {
    const insertSummary = await applyNewOrderRows({
      rows: rowsToInsert,
      reqUser,
      actionLabel: "rectify",
    });
    insertedCount = insertSummary.inserted_count;
    warnings.push(
      ...(Array.isArray(insertSummary?.warnings) ? insertSummary.warnings : []),
    );
  }

  for (const entry of rowsToUpdate) {
    if (
      !entry?.existingId ||
      !mongoose.Types.ObjectId.isValid(entry.existingId)
    ) {
      continue;
    }

    const orderDoc = await Order.findOne(
      applyDataAccessMatch({ _id: entry.existingId }, reqUser),
    );
    if (!orderDoc) continue;

    const beforeSnapshot = buildOrderEditLogSnapshot(orderDoc);
    const oldGroup = {
      order_id: orderDoc.order_id,
      brand: orderDoc.brand,
      vendor: orderDoc.vendor,
    };

    orderDoc.item = orderDoc.item || {};
    orderDoc.brand = entry.row.brand;
    orderDoc.vendor = entry.row.vendor;
    orderDoc.item.item_code = entry.row.item_code;
    orderDoc.item.description = entry.row.description;
    orderDoc.ETD = entry.row.ETD || null;
    if (entry.row.order_date) {
      orderDoc.order_date = entry.row.order_date;
    }

    const nextQuantity = Number(entry.row.quantity);
    const currentQuantity = Number(orderDoc.quantity);
    if (
      Number.isFinite(nextQuantity) &&
      Number.isFinite(currentQuantity) &&
      nextQuantity !== currentQuantity
    ) {
      const hasShipment =
        Array.isArray(orderDoc.shipment) && orderDoc.shipment.length > 0;
      const hasQcRecord = Boolean(orderDoc.qc_record);
      if (hasShipment || hasQcRecord) {
        quantitySkippedCount += 1;
        warnings.push(
          `Quantity update skipped for ${orderDoc.order_id}/${orderDoc.item.item_code} because shipment or QC exists.`,
        );
      } else {
        orderDoc.quantity = nextQuantity;
      }
    }

    await applyTotalPoCbmToOrder(orderDoc);
    await orderDoc.save();
    updatedCount += 1;
    await createOrderEditLog({
      reqUser,
      beforeSnapshot,
      afterSnapshot: buildOrderEditLogSnapshot(orderDoc),
      itemHistoryOnly: true,
      extraRemarks: ["Order updated from Rectify."],
    });

    try {
      await upsertItemFromOrder(orderDoc);
    } catch (itemSyncError) {
      console.error("Item sync after rectify update failed:", {
        orderId: orderDoc.order_id,
        itemCode: orderDoc?.item?.item_code,
        error: itemSyncError?.message || String(itemSyncError),
      });
    }

    const newGroup = {
      order_id: orderDoc.order_id,
      brand: orderDoc.brand,
      vendor: orderDoc.vendor,
    };

    groupsToSync.set(
      `${oldGroup.order_id}__${oldGroup.brand}__${normalizeLooseString(oldGroup.vendor)}`,
      oldGroup,
    );
    groupsToSync.set(
      `${newGroup.order_id}__${newGroup.brand}__${normalizeLooseString(newGroup.vendor)}`,
      newGroup,
    );
  }

  const uniqueGroupsToSync = [...groupsToSync.values()];
  const syncBatchSize = 5;
  for (let i = 0; i < uniqueGroupsToSync.length; i += syncBatchSize) {
    const batch = uniqueGroupsToSync.slice(i, i + syncBatchSize);
    await Promise.all(
      batch.map(async (group) => {
        try {
          await syncOrderGroup(group);
        } catch (syncErr) {
          console.error("Google Calendar sync failed for rectify group:", {
            group,
            error: syncErr?.message || String(syncErr),
          });
        }
      }),
    );
  }

  return {
    inserted_count: insertedCount,
    updated_count: updatedCount,
    quantity_skipped_count: quantitySkippedCount,
    warnings,
  };
};

const resolveClientDayRange = (dateValue, tzOffsetValue) => {
  const dateText = String(dateValue ?? "").trim();
  if (!dateText) return null;

  const match = dateText.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);

  const utcMidnightMs = Date.UTC(year, month - 1, day);
  const validationDate = new Date(utcMidnightMs);
  if (
    validationDate.getUTCFullYear() !== year ||
    validationDate.getUTCMonth() + 1 !== month ||
    validationDate.getUTCDate() !== day
  ) {
    return null;
  }

  const parsedOffset = Number.parseInt(String(tzOffsetValue ?? ""), 10);
  const fallbackOffset = new Date().getTimezoneOffset();
  const safeOffsetMinutes = Number.isFinite(parsedOffset)
    ? Math.max(-840, Math.min(840, parsedOffset))
    : fallbackOffset;

  const dayStartMs = utcMidnightMs + safeOffsetMinutes * 60 * 1000;
  const dayEndMs = dayStartMs + 24 * 60 * 60 * 1000;

  return {
    dayStart: new Date(dayStartMs),
    dayEnd: new Date(dayEndMs),
  };
};

const resolveDateFilterBounds = (dateValue, tzOffsetValue) => {
  const normalizedDate = normalizeFilterValue(dateValue);
  if (!normalizedDate) return null;

  const clientDayRange = resolveClientDayRange(normalizedDate, tzOffsetValue);
  if (clientDayRange) return clientDayRange;

  const parsedDate = parseDateLike(normalizedDate);
  if (!(parsedDate instanceof Date) || Number.isNaN(parsedDate.getTime())) {
    return INVALID_DATE_RANGE;
  }

  const dayStart = new Date(
    Date.UTC(
      parsedDate.getUTCFullYear(),
      parsedDate.getUTCMonth(),
      parsedDate.getUTCDate(),
    ),
  );
  const dayEnd = new Date(dayStart);
  dayEnd.setUTCDate(dayEnd.getUTCDate() + 1);

  return { dayStart, dayEnd };
};

const buildDateRangeQuery = ({
  fromValue,
  toValue,
  tzOffsetValue,
  label,
} = {}) => {
  const hasFrom = normalizeFilterValue(fromValue) !== null;
  const hasTo = normalizeFilterValue(toValue) !== null;

  const fromBounds = hasFrom
    ? resolveDateFilterBounds(fromValue, tzOffsetValue)
    : null;
  if (fromBounds === INVALID_DATE_RANGE) {
    return { error: `${label} from date is invalid` };
  }

  const toBounds = hasTo
    ? resolveDateFilterBounds(toValue, tzOffsetValue)
    : null;
  if (toBounds === INVALID_DATE_RANGE) {
    return { error: `${label} to date is invalid` };
  }

  if (fromBounds && toBounds && fromBounds.dayStart >= toBounds.dayEnd) {
    return { error: `${label} from date must be before or equal to to date` };
  }

  const range = {};
  if (fromBounds) {
    range.$gte = fromBounds.dayStart;
  }
  if (toBounds) {
    range.$lt = toBounds.dayEnd;
  }

  return Object.keys(range).length > 0 ? { range } : { range: null };
};

const getShipmentQuantityTotal = (shipmentEntries = []) =>
  (Array.isArray(shipmentEntries) ? shipmentEntries : []).reduce(
    (sum, entry) => sum + Number(entry?.quantity || 0),
    0,
  );

const parseOptionalShipmentDate = (value, label) => {
  if (value === undefined || value === null || String(value).trim() === "") {
    return null;
  }
  const parsedDate = parseDateLike(value);
  if (!parsedDate) throw new Error(`${label} is invalid`);
  return parsedDate;
};

const normalizeShipmentEntries = (shipmentPayload) => {
  if (!Array.isArray(shipmentPayload)) {
    throw new Error("shipment must be an array");
  }

  return shipmentPayload.map((entry, index) => {
    const container = String(entry?.container ?? "").trim();
    if (!container) {
      throw new Error(`shipment[${index + 1}] container is required`);
    }

    const invoiceNumber = normalizeShipmentInvoiceNumber(
      entry?.invoice_number ?? entry?.invoiceNumber ?? entry?.invoice,
      "",
    );

    const stuffingDate = parseDateLike(entry?.stuffing_date);
    if (!stuffingDate) {
      throw new Error(`shipment[${index + 1}] stuffing_date is invalid`);
    }
    const shippingEtd = parseOptionalShipmentDate(
      entry?.shipping_ETD,
      `shipment[${index + 1}] shipping_ETD`,
    );
    const shippingEta = parseOptionalShipmentDate(
      entry?.shipping_ETA,
      `shipment[${index + 1}] shipping_ETA`,
    );

    const quantity = Number(entry?.quantity);
    if (!Number.isFinite(quantity) || quantity <= 0) {
      throw new Error(
        `shipment[${index + 1}] quantity must be a positive number`,
      );
    }

    const remarks = String(entry?.remaining_remarks ?? "").trim();
    const stuffedBy = normalizeShipmentStuffedBy(
      entry?.stuffed_by ?? entry?.stuffedBy,
    );
    const shipmentEntryId = normalizeShipmentEntryId(entry);

    const normalizedEntry = {
      eudr_needed: eudrNeeded(entry?.eudr_needed),
      container,
      invoice_number: invoiceNumber,
      stuffing_date: stuffingDate,
      shipping_ETD: shippingEtd,
      shipping_ETA: shippingEta,
      quantity,
      remaining_remarks: remarks,
      stuffed_by: stuffedBy,
      checked: normalizeShipmentChecked(entry?.checked),
      updated_at: entry?.updated_at
        ? parseTimestampLike(entry.updated_at)
        : null,
      updated_by: normalizeHistoryActor(entry?.updated_by),
    };
    if (shipmentEntryId) normalizedEntry._id = shipmentEntryId;
    return normalizedEntry;
  });
};

const fitShipmentEntriesToOrderQuantity = (
  shipmentEntries = [],
  orderQuantity = 0,
  { user = null, updatedAt = new Date() } = {},
) => {
  const normalizedQuantity = Number(orderQuantity);
  if (!Number.isFinite(normalizedQuantity) || normalizedQuantity <= 0)
    return [];

  let cumulativeShipped = 0;
  const nextEntries = [];

  for (const entry of Array.isArray(shipmentEntries) ? shipmentEntries : []) {
    if (cumulativeShipped >= normalizedQuantity) break;

    const rawQuantity = Number(entry?.quantity);
    if (!Number.isFinite(rawQuantity) || rawQuantity <= 0) continue;

    const remaining = Math.max(0, normalizedQuantity - cumulativeShipped);
    const adjustedQuantity = Math.min(rawQuantity, remaining);
    if (adjustedQuantity <= 0) continue;

    cumulativeShipped += adjustedQuantity;
    const nextEntry = {
      eudr_needed: eudrNeeded(entry?.eudr_needed),
      container: String(entry?.container ?? "").trim(),
      invoice_number: normalizeShipmentInvoiceNumber(entry?.invoice_number, ""),
      stuffing_date: parseDateLike(entry?.stuffing_date),
      shipping_ETD: parseOptionalShipmentDate(
        entry?.shipping_ETD,
        "shipping_ETD",
      ),
      shipping_ETA: parseOptionalShipmentDate(
        entry?.shipping_ETA,
        "shipping_ETA",
      ),
      quantity: adjustedQuantity,
      pending: Math.max(0, normalizedQuantity - cumulativeShipped),
      remaining_remarks: String(entry?.remaining_remarks ?? "").trim(),
      stuffed_by: normalizeShipmentStuffedBy(
        entry?.stuffed_by ?? entry?.stuffedBy,
      ),
      checked: normalizeShipmentChecked(entry?.checked),
      updated_at: user
        ? updatedAt
        : (entry?.updated_at ? parseTimestampLike(entry.updated_at) : null) ||
          updatedAt,
      updated_by: user
        ? buildAuditActor(user)
        : normalizeHistoryActor(entry?.updated_by),
    };
    const shipmentEntryId = normalizeShipmentEntryId(entry);
    if (shipmentEntryId) nextEntry._id = shipmentEntryId;
    nextEntries.push(nextEntry);
  }

  return nextEntries;
};

const computeOrderStatus = ({ orderQuantity, shippedQuantity, qcRecord }) => {
  return deriveOrderStatus({
    orderQuantity,
    shippedQuantity,
    qcRecord,
    allowCancelledOnZero: true,
  });
};

const updateQcOrderDemand = (qcRecord, quantity) => {
  qcRecord.quantities = qcRecord.quantities || {};
  const quantities = qcRecord.quantities;
  const nonNegative = (value) => {
    const parsed = Number(value || 0);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
  };
  const clampToDemand = (value) => Math.min(nonNegative(value), quantity);
  const passed = clampToDemand(quantities.qc_passed);
  const checked = clampToDemand(quantities.qc_checked);
  quantities.client_demand = quantity;
  quantities.qc_passed = passed;
  quantities.qc_checked = checked;
  quantities.quantity_requested = clampToDemand(quantities.quantity_requested);
  quantities.vendor_provision = nonNegative(quantities.vendor_provision);
  quantities.pending = Math.max(0, quantity - passed);
  quantities.qc_rejected = Math.min(nonNegative(quantities.qc_rejected), Math.max(0, checked - passed));
};

const normalizePoBucket = (value = "") => {
  const normalized = String(value || "")
    .trim()
    .toLowerCase();
  if (
    normalized === "all" ||
    normalized === "all-orders" ||
    normalized === "all_orders"
  ) {
    return "all";
  }

  if (
    normalized === "inspected" ||
    normalized === "inspected-orders" ||
    normalized === "inspected_orders"
  ) {
    return "inspected";
  }

  if (
    normalized === "shipped" ||
    normalized === "shipped-orders" ||
    normalized === "shipped_orders"
  ) {
    return "shipped";
  }

  return "open";
};

const derivePoLineProgress = ({ orderEntry = {}, qcRecord = null } = {}) => {
  return deriveOrderProgress({ orderEntry, qcRecord });
};

const computeGroupedPoStatus = (statuses = []) =>
  deriveGroupedOrderStatus(statuses);

const APP_TIMEZONE_OFFSET_MINUTES = -330;

const resolveEtdCalendarRange = (startValue, endValue) => {
  const startRange = resolveClientDayRange(
    startValue,
    APP_TIMEZONE_OFFSET_MINUTES,
  );
  const endRange = resolveClientDayRange(
    endValue,
    APP_TIMEZONE_OFFSET_MINUTES,
  );

  if (!startRange || !endRange || startRange.dayStart >= endRange.dayStart) {
    return null;
  }

  return { start: startRange.dayStart, end: endRange.dayStart };
};

const buildEffectiveEtdCalendarMatch = (range = null) => {
  if (!range?.start || !range?.end) return {};

  const dateMatch = { $gte: range.start, $lt: range.end };
  return {
    $or: [
      { revised_ETD: dateMatch },
      { revised_ETD: null, ETD: dateMatch },
    ],
  };
};

const buildEtdCalendarGroupKey = (orderEntry = {}) =>
  [
    normalizeOrderKey(orderEntry?.order_id),
    normalizeBrandKey(orderEntry?.brand),
    normalizeVendorKey(orderEntry?.vendor),
  ].join("__");

const buildEtdCalendarRows = (
  orderEntries = [],
  { candidateGroupKeys = new Set(), range = null, itemMap = new Map(), referenceDate = new Date() } = {},
) => {
  const groupedOrders = new Map();
  const cbmByGroup = new Map();
  const shipmentByGroup = new Map();
  const today = toISODateString(referenceDate);

  for (const orderEntry of orderEntries) {
    const groupKey = buildEtdCalendarGroupKey(orderEntry);
    if (!candidateGroupKeys.has(groupKey)) continue;

    const itemCode = normalizeLooseString(orderEntry?.item?.item_code).toLowerCase();
    const cbmSummary = resolveOrderRowCbmSummaryWithStoredFallback({
      itemDoc: itemMap.get(itemCode),
      quantity: orderEntry?.quantity,
      storedTotalCbm: orderEntry?.total_po_cbm,
      preferInspected: true,
    });
    cbmByGroup.set(groupKey, (cbmByGroup.get(groupKey) || 0) + (cbmSummary.total || 0));
    const shipmentSummary = shipmentByGroup.get(groupKey) || { statuses: [], latestDate: null };
    shipmentSummary.statuses.push(orderEntry?.status);
    shipmentSummary.latestDate = resolveLaterDate(
      shipmentSummary.latestDate,
      resolveLatestShipmentDate(orderEntry?.shipment),
    );
    shipmentByGroup.set(groupKey, shipmentSummary);

    const effectiveEtd = resolveEffectiveOrderEtdDate(orderEntry);
    if (!effectiveEtd) continue;

    if (!groupedOrders.has(groupKey)) {
      groupedOrders.set(groupKey, {
        id: String(orderEntry?._id || ""),
        order_id: normalizeOrderKey(orderEntry?.order_id),
        vendor: getVendorName(orderEntry?.vendor) || "N/A",
        brand: normalizeLooseString(orderEntry?.brand) || "N/A",
        country: String(orderEntry?.vendor?.country || "").trim(),
        etd: effectiveEtd,
      });
    }

    const groupedEntry = groupedOrders.get(groupKey);
    groupedEntry.etd = resolveEarlierDate(groupedEntry.etd, effectiveEtd);
  }

  return [...groupedOrders]
    .filter(
      ([, entry]) =>
        !range ||
        (entry.etd >= range.start && entry.etd < range.end),
    )
    .map(([groupKey, entry]) => {
      const etd = toISODateString(entry.etd);
      const shipmentSummary = shipmentByGroup.get(groupKey);
      const status = computeGroupedPoStatus(shipmentSummary.statuses);
      const latestShipmentDate = toISODateString(shipmentSummary.latestDate);
      const shipmentDelayDays = status === "Shipped"
        ? Math.max(0, diffUtcDays(latestShipmentDate, etd))
        : 0;
      const shipmentOverdueDays = status !== "Shipped"
        ? Math.max(0, diffUtcDays(today, etd))
        : 0;
      return {
        id: entry.id,
        order_id: entry.order_id,
        vendor: entry.vendor,
        etd,
        status,
        latest_shipment_date: latestShipmentDate,
        shipped_late: shipmentDelayDays > 0,
        shipment_delay_days: shipmentDelayDays,
        shipment_overdue_days: shipmentOverdueDays,
        brand: entry.brand,
        country: entry.country,
        total_po_cbm: toRoundedCbmValue(cbmByGroup.get(groupKey)),
      };
    })
    .sort((left, right) =>
      left.etd.localeCompare(right.etd) ||
      left.order_id.localeCompare(right.order_id, undefined, { numeric: true }),
    );
};

const computePoBucketFromTotals = (groupedEntry = {}) => {
  const totalQuantity = Math.max(0, Number(groupedEntry?.total_quantity || 0));
  const totalShippedQuantity = Math.max(
    0,
    Number(groupedEntry?.total_shipped_quantity || 0),
  );
  const totalPendingInspectionQuantity = Math.max(
    0,
    Number(groupedEntry?.total_pending_inspection_quantity || 0),
  );

  if (totalQuantity > 0 && totalShippedQuantity >= totalQuantity) {
    return "shipped";
  }

  if (totalPendingInspectionQuantity > 0) {
    return "open";
  }

  return "inspected";
};

const comparePoBucketRows = (
  leftRow,
  rightRow,
  sortBy = "order_date",
  sortOrder = "desc",
) => {
  const direction = sortOrder === "asc" ? 1 : -1;

  const resolveSortValue = (row, key) => {
    if (key === "order_id") {
      return normalizeOrderKey(row?.order_id || "") || "";
    }

    if (key === "ETD") {
      const parsedDate = parseDateLike(row?.ETD);
      return parsedDate ? parsedDate.getTime() : 0;
    }

    if (key === "order_date") {
      const parsedDate = parseDateLike(row?.order_date);
      return parsedDate ? parsedDate.getTime() : 0;
    }

    if (key === "total_cbm") {
      return Number(row?.total_cbm || 0);
    }

    return normalizeLooseString(row?.[key]);
  };

  const compareValues = (leftValue, rightValue) => {
    if (typeof leftValue === "number" || typeof rightValue === "number") {
      return Number(leftValue || 0) - Number(rightValue || 0);
    }

    return String(leftValue || "").localeCompare(
      String(rightValue || ""),
      undefined,
      {
        numeric: true,
        sensitivity: "base",
      },
    );
  };

  const primaryComparison = compareValues(
    resolveSortValue(leftRow, sortBy),
    resolveSortValue(rightRow, sortBy),
  );
  if (primaryComparison !== 0) {
    return primaryComparison * direction;
  }

  const orderDateComparison = compareValues(
    resolveSortValue(leftRow, "order_date"),
    resolveSortValue(rightRow, "order_date"),
  );
  if (orderDateComparison !== 0) {
    return orderDateComparison * -1;
  }

  return compareValues(
    resolveSortValue(leftRow, "order_id"),
    resolveSortValue(rightRow, "order_id"),
  );
};

const getPoGroupKey = (order) =>
  normalizeOrderKey(order?.order_id) || String(order?._id || "").trim();

const calculateBrandOrderLineCbm = (item, quantity, summary) => {
  if (summary.source === "inspected_box") return summary.total || 0;

  const cbm = item?.cbm;
  const inspected = [
    cbm?.calculated_inspected_total,
    cbm?.inspected_total,
    cbm?.calculated_total,
    cbm?.qc_total,
  ].map(toPositiveCbmNumber).find(Boolean) || getItemSizeCbm(item?.inspected_item_sizes);
  if (inspected > 0) return toRoundedCbmValue(inspected * quantity);
  if (summary.source === "pis_box") return summary.total || 0;

  const pis = toPositiveCbmNumber(cbm?.calculated_pis_total) ||
    toPositiveCbmNumber(cbm?.total);
  return pis > 0 ? toRoundedCbmValue(pis * quantity) : summary.total || 0;
};

const findOrderItems = async (orders, user, includeShippingReadiness = false) => {
  const itemCodes = [...new Set(
    orders.map((entry) => normalizeLooseString(entry?.item?.item_code)).filter(Boolean),
  )];
  if (!itemCodes.length) return [];

  return Item.find(applyItemDataAccess({ code: { $in: itemCodes } }, user))
    .select([
      "code",
      ...(includeShippingReadiness ? ["hs_code"] : []),
      "cbm",
      "inspected_item_sizes",
      "inspected_box_sizes",
      "inspected_box_mode",
      "pis_item_sizes",
      "pis_box_sizes",
      "pis_box_mode",
      ...ORDER_ITEM_LEGACY_MEASUREMENT_FIELDS,
    ].join(" "))
    .lean();
};

const mapItemsByCode = (items) => new Map(items.map((item) => [
  normalizeLooseString(item?.code).toLowerCase(),
  item,
]));

const buildPoBucketDataset = async ({
  brand = "",
  vendor = "",
  country = "",
  order = "",
  itemCode = "",
  status = "",
  poBucket = "open",
  sortBy = "order_date",
  sortOrder = "desc",
  orderDateRange = null,
  etdRange = null,
  user = null,
  includeItemDetails = false,
  includeShippingReadiness = false,
  exportOrderIds = null,
} = {}) => {
  const selectedBucket = normalizePoBucket(poBucket);
  const countryMatch = await buildVendorCountryMatch(country);
  const matchStage = buildOrderListMatch({
    brand,
    vendor,
    order,
    itemCode,
    includeStatus: false,
    user,
  });

  if (orderDateRange) {
    matchStage.order_date = orderDateRange;
  }

  if (etdRange) {
    matchStage.ETD = etdRange;
  }

  const readinessField = includeShippingReadiness ? " shipping_readiness" : "";
  const sourceOrders = await Order.find(combineMongoMatches(matchStage, countryMatch))
    .select(
      `_id order_id brand vendor ETD revised_ETD order_date quantity item shipment qc_record total_po_cbm${readinessField}`,
    )
    .populate({
      path: "qc_record",
      select:
        "order quantities request_history last_inspected_date inspection_dates inspection_record",
      populate: {
        path: "inspection_record",
        select: "inspection_date requested_date status checked passed createdAt",
      },
    })
    .sort({ order_date: -1, order_id: 1 })
    .lean();

  const normalizedItemFilter = normalizeFilterValue(itemCode);
  let groupingOrders = exportOrderIds
    ? sourceOrders.filter((orderEntry) => exportOrderIds.has(getPoGroupKey(orderEntry)))
    : sourceOrders;

  if (normalizedItemFilter && sourceOrders.length > 0) {
    const visibleOrderIds = normalizeDistinctValues(
      sourceOrders.map((orderEntry) => orderEntry?.order_id),
    );

    if (visibleOrderIds.length > 0) {
      const fullOrderMatch = buildOrderListMatch({
        brand,
        vendor,
        order,
        includeStatus: false,
        includeOrder: false,
        includeItemCode: false,
        user,
      });
      fullOrderMatch.order_id = { $in: visibleOrderIds };

      if (orderDateRange) {
        fullOrderMatch.order_date = orderDateRange;
      }

      if (etdRange) {
        fullOrderMatch.ETD = etdRange;
      }

      groupingOrders = await Order.find(combineMongoMatches(fullOrderMatch, countryMatch))
        .select(
          `_id order_id brand vendor status ETD revised_ETD order_date quantity item shipment qc_record total_po_cbm${readinessField}`,
        )
        .populate({
          path: "qc_record",
          select:
            "order quantities request_history last_inspected_date inspection_dates inspection_record",
          populate: {
            path: "inspection_record",
            select: "inspection_date requested_date status checked passed createdAt",
          },
        })
        .sort({ order_date: -1, order_id: 1 })
        .lean();
    }
  }

  const orderObjectIds = [
    ...new Set(
      groupingOrders
        .map((orderEntry) => String(orderEntry?._id || "").trim())
        .filter((value) => mongoose.Types.ObjectId.isValid(value)),
    ),
  ].map((value) => new mongoose.Types.ObjectId(value));

  const fallbackQcRecords =
    orderObjectIds.length > 0
      ? await QC.find({ order: { $in: orderObjectIds } })
          .select(
            "order quantities request_history last_inspected_date inspection_dates inspection_record",
          )
          .populate({
            path: "inspection_record",
            select: "inspection_date requested_date status checked passed createdAt",
          })
          .lean()
      : [];

  const itemDocs = await findOrderItems(groupingOrders, user, includeShippingReadiness);
  const itemMap = mapItemsByCode(itemDocs);
  const hsCodesByItemCode = new Map(includeShippingReadiness
    ? itemDocs.map(({ code, hs_code }) => [code, hs_code])
    : []);

  const qcByOrderId = fallbackQcRecords.reduce((accumulator, qcRecord) => {
    const orderKey = String(qcRecord?.order || "").trim();
    if (orderKey && !accumulator.has(orderKey)) {
      accumulator.set(orderKey, qcRecord);
    }
    return accumulator;
  }, new Map());

  const groupedOrders = new Map();

  for (const orderEntry of groupingOrders) {
    const orderKey = getPoGroupKey(orderEntry);
    if (!orderKey) continue;

    const populatedQcRecord =
      orderEntry?.qc_record &&
      typeof orderEntry.qc_record === "object" &&
      !Array.isArray(orderEntry.qc_record)
        ? orderEntry.qc_record
        : null;
    const qcRecord =
      populatedQcRecord ||
      qcByOrderId.get(String(orderEntry?._id || "").trim()) ||
      null;
    const lineProgress = derivePoLineProgress({ orderEntry, qcRecord });

    if (!groupedOrders.has(orderKey)) {
      groupedOrders.set(orderKey, {
        order_id: normalizeLooseString(orderEntry?.order_id) || orderKey,
        brand: normalizeLooseString(orderEntry?.brand) || "N/A",
        vendor: normalizeLooseString(orderEntry?.vendor) || "N/A",
        ETD: null,
        revised_ETD: null,
        effective_ETD: null,
        order_date: null,
        last_inspected_date: null,
        latest_shipment_date: null,
        items: 0,
        statuses: [],
        total_quantity: 0,
        total_shipped_quantity: 0,
        total_inspected_unshipped_quantity: 0,
        total_pending_inspection_quantity: 0,
        total_cbm: 0,
        total_pending_cbm: 0,
        total_shipping_pending_cbm: 0,
        total_packing_pending_cbm: 0,
        item_codes: new Set(),
        ...(includeItemDetails ? { item_details: [] } : {}),
        ...(includeShippingReadiness ? { all_unshipped_lines_ready: true } : {}),
      });
    }

    const groupedEntry = groupedOrders.get(orderKey);
    groupedEntry.items += 1;
    groupedEntry.statuses.push(lineProgress.status);
    groupedEntry.total_quantity += lineProgress.order_quantity;
    groupedEntry.total_shipped_quantity += lineProgress.shipped_quantity;
    groupedEntry.total_inspected_unshipped_quantity +=
      lineProgress.inspected_unshipped_quantity;
    groupedEntry.total_pending_inspection_quantity +=
      lineProgress.pending_inspection_quantity;
    const itemCodeValue = normalizeLooseString(orderEntry?.item?.item_code);
    const itemDoc = itemMap.get(itemCodeValue.toLowerCase()) || null;
    if (includeShippingReadiness && groupedEntry.all_unshipped_lines_ready) {
      // Goods Ready to Ship uses the linked QC record, without the order summary's fallback.
      const linkedPassedQuantity = populatedQcRecord ? lineProgress.passed_quantity : 0;
      const fullyPacked = linkedPassedQuantity >= lineProgress.order_quantity;
      const fullyShipped = lineProgress.shipped_quantity >= lineProgress.order_quantity;
      groupedEntry.all_unshipped_lines_ready = fullyPacked && (fullyShipped || getShippingReadiness(
        orderEntry, lineProgress, hsCodesByItemCode.get(getShippingItemCode(orderEntry)),
      ).readyToShip);
    }
    const calculateLineCbm = (quantity) => {
      if (!(quantity > 0)) return 0;
      const summary = resolveOrderRowCbmSummary(itemDoc, quantity, null, { preferInspected: true });
      return includeItemDetails ? calculateBrandOrderLineCbm(itemDoc, quantity, summary) : summary.total || 0;
    };
    const totalLineCbm = calculateLineCbm(lineProgress.order_quantity);
    const shippedCbm = (
      Array.isArray(orderEntry?.shipment) ? orderEntry.shipment : []
    ).reduce(
      (sum, shipmentEntry) => sum + calculateLineCbm(shipmentEntry?.quantity),
      0,
    );
    const pendingCbm = Math.max(0, totalLineCbm - shippedCbm);
    groupedEntry.item_details?.push({
      item_code: itemCodeValue,
      description: normalizeLooseString(orderEntry?.item?.description),
      quantity: lineProgress.order_quantity,
      pending_quantity: Math.max(0, lineProgress.order_quantity - lineProgress.shipped_quantity),
      status: lineProgress.status,
      item_cbm: calculateLineCbm(1),
      cbm: totalLineCbm,
      pending_cbm: toRoundedCbmValue(pendingCbm),
    });
    groupedEntry.total_cbm += totalLineCbm;
    groupedEntry.total_pending_cbm += pendingCbm;
    groupedEntry.total_shipping_pending_cbm += calculateLineCbm(
      lineProgress.inspected_unshipped_quantity,
    );
    groupedEntry.total_packing_pending_cbm += calculateLineCbm(
      lineProgress.pending_inspection_quantity,
    );
    groupedEntry.order_date = resolveEarlierDate(
      groupedEntry.order_date,
      orderEntry?.order_date,
    );
    groupedEntry.ETD = resolveEarlierDate(groupedEntry.ETD, orderEntry?.ETD);
    groupedEntry.revised_ETD = resolveEarlierDate(
      groupedEntry.revised_ETD,
      orderEntry?.revised_ETD,
    );
    groupedEntry.effective_ETD = resolveEarlierDate(
      groupedEntry.effective_ETD,
      resolveEffectiveOrderEtdDate(orderEntry),
    );
    groupedEntry.last_inspected_date = resolveLaterDate(
      groupedEntry.last_inspected_date,
      resolveLatestInspectionDate(qcRecord),
    );
    groupedEntry.latest_shipment_date = resolveLaterDate(
      groupedEntry.latest_shipment_date,
      resolveLatestShipmentDate(orderEntry?.shipment),
    );

    if (itemCodeValue) {
      groupedEntry.item_codes.add(itemCodeValue);
    }
  }

  const groupedRows = [...groupedOrders.values()].map((groupedEntry) => {
    const statuses = normalizeStatusList(groupedEntry.statuses);
    const totalStatus = computeGroupedPoStatus(statuses);
    const statusCounts = createPoStatusCounts();
    groupedEntry.statuses.forEach((statusValue) =>
      incrementPoStatusCounts(statusCounts, statusValue),
    );
    const resolvedTotalCbm = toRoundedCbmValue(groupedEntry.total_cbm);
    return {
      order_id: groupedEntry.order_id,
      items: groupedEntry.items,
      ...(includeItemDetails ? { item_details: groupedEntry.item_details } : {}),
      ...(includeShippingReadiness ? {
        ready_to_ship: groupedEntry.all_unshipped_lines_ready
          && groupedEntry.total_quantity > groupedEntry.total_shipped_quantity,
      } : {}),
      brand: groupedEntry.brand,
      vendor: groupedEntry.vendor,
      ETD: groupedEntry.ETD,
      revised_ETD: groupedEntry.revised_ETD,
      effective_ETD: groupedEntry.effective_ETD,
      order_date: groupedEntry.order_date,
      last_inspected_date: groupedEntry.last_inspected_date,
      latest_shipment_date: groupedEntry.latest_shipment_date,
      statuses,
      status_counts: statusCounts,
      totalStatus,
      po_bucket: computePoBucketFromTotals(groupedEntry),
      total_quantity: groupedEntry.total_quantity,
      total_shipped_quantity: groupedEntry.total_shipped_quantity,
      total_inspected_unshipped_quantity:
        groupedEntry.total_inspected_unshipped_quantity,
      total_pending_inspection_quantity:
        groupedEntry.total_pending_inspection_quantity,
      total_cbm: resolvedTotalCbm,
      total_po_cbm: resolvedTotalCbm,
      total_pending_cbm: toRoundedCbmValue(groupedEntry.total_pending_cbm),
      total_shipping_pending_cbm: toRoundedCbmValue(
        groupedEntry.total_shipping_pending_cbm,
      ),
      total_packing_pending_cbm: toRoundedCbmValue(
        groupedEntry.total_packing_pending_cbm,
      ),
      item_codes: [...groupedEntry.item_codes].sort((left, right) =>
        left.localeCompare(right, undefined, {
          numeric: true,
          sensitivity: "base",
        }),
      ),
    };
  });

  const bucketRows =
    selectedBucket === "all"
      ? groupedRows
      : groupedRows.filter((row) => row.po_bucket === selectedBucket);
  const normalizedStatus = normalizeFilterValue(status);
  const exactStatus =
    ORDER_STATUS_SEQUENCE.find(
      (statusValue) =>
        statusValue.toLowerCase() ===
        String(normalizedStatus || "").toLowerCase(),
    ) || null;
  const filteredRows = exactStatus
    ? bucketRows.filter((row) => row.totalStatus === exactStatus)
    : bucketRows;

  filteredRows.sort((leftRow, rightRow) =>
    comparePoBucketRows(leftRow, rightRow, sortBy, sortOrder),
  );

  return {
    rows: filteredRows,
    sourceOrders,
    itemMap,
    sort: {
      sort_by: sortBy,
      sort_order: sortOrder,
    },
    filters: {
      vendors: normalizeVendorDisplayList(bucketRows.map((row) => row.vendor)),
      brands: normalizeDistinctValues(bucketRows.map((row) => row.brand)),
      statuses: normalizeStatusList(bucketRows.map((row) => row.totalStatus)),
      order_ids: normalizeDistinctValues(bucketRows.map((row) => row.order_id)),
      item_codes: normalizeDistinctValues(
        bucketRows.flatMap((row) => row.item_codes),
      ),
    },
  };
};

const resolveShipmentSortConfig = ({
  sortToken = "",
  sortByInput = "",
  sortOrderInput = "",
} = {}) => {
  const sortAliases = {
    po: "order_id",
    order: "order_id",
    orderid: "order_id",
    order_id: "order_id",
    item: "item_code",
    itemcode: "item_code",
    item_code: "item_code",
    vendor: "vendor",
    brand: "brand",
    status: "status",
    stuffingdate: "stuffing_date",
    stuffing_date: "stuffing_date",
    container: "container",
    containernumber: "container",
    container_number: "container",
    invoice: "invoice_number",
    invoicenumber: "invoice_number",
    invoice_number: "invoice_number",
    stuffedcbm: "shipment_cbm",
    stuffed_cbm: "shipment_cbm",
    shipmentcbm: "shipment_cbm",
    shipment_cbm: "shipment_cbm",
    stuffedcft: "shipment_cft",
    stuffed_cft: "shipment_cft",
    shipmentcft: "shipment_cft",
    shipment_cft: "shipment_cft",
    quantity: "quantity",
    pending: "pending",
    orderquantity: "order_quantity",
    order_quantity: "order_quantity",
  };

  const allowedSortFields = new Set([
    "order_id",
    "item_code",
    "vendor",
    "brand",
    "status",
    "order_quantity",
    "stuffing_date",
    "container",
    "invoice_number",
    "shipment_cbm",
    "shipment_cft",
    "quantity",
    "pending",
  ]);

  const normalizedSortToken = normalizeFilterValue(sortToken);
  const rawSortBy = normalizeFilterValue(sortByInput);
  const sortTokenDirection = String(normalizedSortToken || "").startsWith("-")
    ? "desc"
    : String(normalizedSortToken || "").startsWith("+")
      ? "asc"
      : null;

  const normalizedSortKey = String(
    rawSortBy ||
      String(normalizedSortToken || "").replace(/^[+-]/, "") ||
      "stuffing_date",
  )
    .trim()
    .replace(/[^a-zA-Z0-9_]/g, "")
    .toLowerCase();

  const sortBy = allowedSortFields.has(sortAliases[normalizedSortKey])
    ? sortAliases[normalizedSortKey]
    : "stuffing_date";

  const explicitSortOrder = String(sortOrderInput || "")
    .trim()
    .toLowerCase();

  let sortOrder = "asc";
  if (sortBy === "stuffing_date") {
    sortOrder = "desc";
  }
  if (sortTokenDirection) {
    sortOrder = sortTokenDirection;
  }
  if (explicitSortOrder === "asc" || explicitSortOrder === "desc") {
    sortOrder = explicitSortOrder;
  }

  const sortDirection = sortOrder === "asc" ? 1 : -1;

  return {
    sortBy,
    sortOrder,
    sortDirection,
  };
};

const resolveSampleShipmentCbmSummary = (sample = {}, quantity = 0) => {
  const shipmentQuantity = Math.max(0, Number(quantity || 0));
  if (shipmentQuantity <= 0) {
    return {
      per_item_cbm: 0,
      shipment_cbm: 0,
      source: null,
    };
  }

  const measuredShipmentCbm = calculateTotalPoCbm({
    orderQuantity: shipmentQuantity,
    inspectedBoxSizes: sample?.box_sizes,
    inspectedBoxMode: sample?.box_mode,
  });
  if (measuredShipmentCbm > 0) {
    return {
      per_item_cbm: toRoundedCbmValue(measuredShipmentCbm / shipmentQuantity),
      shipment_cbm: measuredShipmentCbm,
      source: "sample_box",
    };
  }

  const perItemCbm = toRoundedCbmValue(Math.max(0, Number(sample?.cbm || 0)));
  return {
    per_item_cbm: perItemCbm,
    shipment_cbm: toRoundedCbmValue(perItemCbm * shipmentQuantity),
    source: "sample",
  };
};

const resolveShipmentCft = (perUnitCft, quantity) =>
  perUnitCft == null ? null : shipmentMilliCft(perUnitCft, quantity) / 1000;

const inspectionHasBoxMeasurements = (inspection = {}) =>
  (Array.isArray(inspection?.inspected_box_sizes)
    ? inspection.inspected_box_sizes
    : []
  ).some((entry) =>
    [entry?.L, entry?.B, entry?.H].every(
      (value) => Number.isFinite(Number(value)) && Number(value) > 0,
    ),
  );

const getInspectionMeasurementTime = (inspection = {}) => {
  const inspectionDate = parseDateOnly(inspection?.inspection_date);
  if (inspectionDate) return inspectionDate.getTime();
  const createdAt = parseDateTime(inspection?.createdAt);
  return createdAt ? createdAt.getTime() : 0;
};

const buildLatestShipmentInspectionByQcId = (inspections = []) =>
  (Array.isArray(inspections) ? inspections : []).reduce((byQcId, inspection) => {
    if (!inspectionHasBoxMeasurements(inspection)) return byQcId;
    const qcId = String(inspection?.qc || "").trim();
    if (!qcId) return byQcId;

    const existing = byQcId.get(qcId);
    if (
      !existing ||
      getInspectionMeasurementTime(inspection) >=
        getInspectionMeasurementTime(existing)
    ) {
      byQcId.set(qcId, inspection);
    }
    return byQcId;
  }, new Map());

const mapOrdersToShipmentRows = (orders = [], includeItemHsn = false) =>
  orders.flatMap((order) => {
    const shipmentEntries = Array.isArray(order?.shipment)
      ? order.shipment
      : [];
    const parsedOrderQuantity = Number(order?.quantity);
    const normalizedOrderQuantity = Number.isFinite(parsedOrderQuantity)
      ? parsedOrderQuantity
      : 0;
    const storedPoCbm = toPositiveCbmNumber(order?.total_po_cbm);
    const cbmSummary = resolveOrderRowCbmSummaryWithStoredFallback({
      itemDoc: order?.itemDoc,
      quantity: normalizedOrderQuantity,
      storedTotalCbm: storedPoCbm,
      orderEntry: order,
    });
    const perItemCbm = Number(cbmSummary?.per_item || 0);

    const baseRow = {
      _id: order?._id || null,
      order_id: order?.order_id || "",
      brand: order?.brand || "",
      vendor: order?.vendor || "",
      ETD: order?.ETD || null,
      order_date: order?.order_date || null,
      updatedAt: order?.updatedAt || null,
      item: {
        item_code: order?.item?.item_code || "",
        description: order?.item?.description || "",
      },
      item_code: order?.item?.item_code || "",
      description: order?.item?.description || "",
      ...(includeItemHsn ? { hs_code: order?.itemDoc?.hs_code } : {}),
      order_quantity: normalizedOrderQuantity,
      shipment: shipmentEntries,
      status: order?.status || "",
      passed_quantity: Number(order?.passed_quantity || 0),
      shippable_quantity: Number(order?.shippable_quantity || 0),
      qc_id: String(order?.qc_record?._id || order?.qc_record || ""),
      per_item_cbm: Number.isFinite(perItemCbm) ? perItemCbm : 0,
      cbm_source: cbmSummary?.source || null,
      shipment_inspection: order?.shipmentInspection || null,
    };

    if (shipmentEntries.length === 0) {
      return [
        {
          ...baseRow,
          shipment_id: null,
          stuffing_date: null,
          container: "",
          invoice_number: "N/A",
          quantity: normalizedOrderQuantity,
          pending: normalizedOrderQuantity,
          remaining_remarks: "",
        },
      ];
    }

    return shipmentEntries.map((entry, index) => {
      const parsedShipmentQuantity = Number(entry?.quantity);
      const parsedPending = Number(entry?.pending);

      return {
        ...baseRow,
        shipment_id: entry?._id || `${order?._id || "order"}-${index}`,
        stuffing_date: entry?.stuffing_date || null,
        shipping_ETD: entry?.shipping_ETD || null,
        shipping_ETA: entry?.shipping_ETA || null,
        container: entry?.container || "",
        invoice_number: normalizeShipmentInvoiceNumber(entry?.invoice_number),
        quantity: Number.isFinite(parsedShipmentQuantity)
          ? parsedShipmentQuantity
          : 0,
        pending: Number.isFinite(parsedPending) ? parsedPending : 0,
        remaining_remarks: entry?.remaining_remarks || "",
        shipment_checked: Boolean(entry?.checked?.checked),
        shipment_checked_by: entry?.checked?.checked_by || null,
        shipment_cbm: resolveShipmentRowCbm({
          itemDoc: order?.itemDoc,
          orderQuantity: normalizedOrderQuantity,
          storedPoCbm,
          shipmentQuantity: Number.isFinite(parsedShipmentQuantity)
            ? parsedShipmentQuantity
            : 0,
          inspectedBoxSizes: order?.shipmentInspection?.inspected_box_sizes,
          inspectedBoxMode: order?.shipmentInspection?.inspected_box_mode,
          orderEntry: order,
        }),
        shipment_cft: resolveShipmentCft(
          order?.itemDoc?.timber_cft,
          Number.isFinite(parsedShipmentQuantity) ? parsedShipmentQuantity : 0,
        ),
      };
    });
  });

const buildSampleShipmentMatch = ({
  brand,
  vendor,
  orderId,
  itemCode,
} = {}) => {
  const match = {
    "shipment.0": { $exists: true },
  };
  const normalizedBrand = normalizeFilterValue(brand);
  const normalizedVendor = normalizeFilterValue(vendor);
  const normalizedOrderId = normalizeFilterValue(orderId);
  const normalizedItemCode = normalizeFilterValue(itemCode);

  if (normalizedBrand) {
    match.brand = { $regex: escapeRegex(normalizedBrand), $options: "i" };
  }
  if (normalizedVendor) {
    Object.assign(
      match,
      buildVendorsArrayFilter({
        field: "vendor",
        vendorId: normalizedVendor,
        vendorName: normalizedVendor,
      }),
    );
  }
  if (normalizedItemCode) {
    match.$or = [
      { code: { $regex: escapeRegex(normalizedItemCode), $options: "i" } },
      { name: { $regex: escapeRegex(normalizedItemCode), $options: "i" } },
      {
        description: { $regex: escapeRegex(normalizedItemCode), $options: "i" },
      },
    ];
  }
  if (normalizedOrderId) {
    const lowered = normalizedOrderId.toLowerCase();
    if (lowered !== "sample") {
      match.$and = [
        ...(Array.isArray(match.$and) ? match.$and : []),
        {
          $or: [
            { code: { $regex: escapeRegex(normalizedOrderId), $options: "i" } },
            { name: { $regex: escapeRegex(normalizedOrderId), $options: "i" } },
          ],
        },
      ];
    }
  }

  return match;
};

const mapSamplesToShipmentRows = (samples = [], includeVendorRefs = false) =>
  samples.flatMap((sample) => {
    const shipmentEntries = Array.isArray(sample?.shipment)
      ? sample.shipment
      : [];
    const vendorLabel = normalizeVendorDisplayList(sample?.vendor).join(", ");

    return shipmentEntries.map((entry, index) => {
      const parsedShipmentQuantity = Number(entry?.quantity);
      const quantity = Number.isFinite(parsedShipmentQuantity)
        ? Math.max(0, parsedShipmentQuantity)
        : 0;
      const cbmSummary = resolveSampleShipmentCbmSummary(sample, quantity);

      return {
        _id: sample?._id || null,
        order_id: "Sample",
        brand: sample?.brand || "",
        vendor: vendorLabel,
        ...(includeVendorRefs ? { vendor_refs: [sample?.vendor].flat() } : {}),
        ETD: null,
        order_date: sample?.createdAt || null,
        updatedAt: sample?.updatedAt || null,
        item: {
          item_code: sample?.code || "",
          description: sample?.description || "",
        },
        item_code: sample?.code || "",
        description: sample?.description || "",
        order_quantity: quantity,
        shipment: shipmentEntries,
        status: "Shipped",
        passed_quantity: quantity,
        shippable_quantity: 0,
        per_item_cbm: cbmSummary.per_item_cbm,
        cbm_source: cbmSummary.source,
        line_type: "sample",
        sample_name: sample?.name || "",
        timber_cft: sample?.timber_cft ?? null,
        timber_volume_input: sample?.timber_volume_input,
        hs_code: sample?.hs_code,
        species_composition: sample?.species_composition,
        shipment_id: entry?._id || `${sample?._id || "sample"}-${index}`,
        stuffing_date: entry?.stuffing_date || null,
        shipping_ETD: entry?.shipping_ETD || null,
        shipping_ETA: entry?.shipping_ETA || null,
        container: entry?.container || "",
        invoice_number: normalizeShipmentInvoiceNumber(entry?.invoice_number),
        quantity,
        pending: Number.isFinite(Number(entry?.pending))
          ? Math.max(0, Number(entry.pending))
          : 0,
        remaining_remarks: entry?.remaining_remarks || "",
        shipment_checked: Boolean(entry?.checked?.checked),
        shipment_checked_by: entry?.checked?.checked_by || null,
        shipment_cbm: cbmSummary.shipment_cbm,
        shipment_cft: resolveShipmentCft(sample?.timber_cft, quantity),
      };
    });
  });

const toShipmentTimestamp = (value) => {
  if (!value) return 0;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? 0 : parsed.getTime();
};

const toShipmentNumber = (value) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
};

const compareShipmentValues = (aValue, bValue) => {
  const aIsNumber = typeof aValue === "number";
  const bIsNumber = typeof bValue === "number";
  if (aIsNumber && bIsNumber) return aValue - bValue;
  return String(aValue).localeCompare(String(bValue));
};

const getShipmentSortValue = (row, sortBy) => {
  switch (sortBy) {
    case "order_id":
      return String(row?.order_id || "");
    case "item_code":
      return String(row?.item_code || "");
    case "vendor":
      return normalizeLooseString(row?.vendor);
    case "brand":
      return String(row?.brand || "");
    case "status": {
      const statusIndex = ORDER_STATUS_SEQUENCE.indexOf(
        String(row?.status || ""),
      );
      return statusIndex === -1 ? ORDER_STATUS_SEQUENCE.length : statusIndex;
    }
    case "order_quantity":
      return toShipmentNumber(row?.order_quantity);
    case "stuffing_date":
      return toShipmentTimestamp(row?.stuffing_date);
    case "container":
      return String(row?.container || "");
    case "invoice_number":
      return normalizeShipmentInvoiceNumber(row?.invoice_number);
    case "shipment_cbm":
      return toShipmentNumber(row?.shipment_cbm);
    case "shipment_cft":
      return toShipmentNumber(row?.shipment_cft);
    case "quantity":
      return toShipmentNumber(row?.quantity);
    case "pending":
      return toShipmentNumber(row?.pending);
    default:
      return toShipmentTimestamp(row?.stuffing_date);
  }
};

const getShipmentDataset = async ({
  brand,
  includeItemHsn = false,
  includeVendorRefs = false,
  vendor,
  orderId,
  itemCode,
  container,
  fromDate,
  toDate,
  statusFilter,
  sortToken,
  sortByInput,
  sortOrderInput,
  user = null,
} = {}) => {
  const { sortBy, sortOrder, sortDirection } = resolveShipmentSortConfig({
    sortToken,
    sortByInput,
    sortOrderInput,
  });

  const filterInput = {
    brand,
    vendor,
    orderId,
    itemCode,
    container,
  };

  const orders = await Order.find(buildShipmentMatch({ ...filterInput, user }))
    .select(
      "order_id item brand vendor ETD status quantity shipment order_date updatedAt qc_record total_po_cbm",
    )
    .populate({
      path: "qc_record",
      select: "quantities request_history inspection_record",
    })
    .sort({ order_date: -1, updatedAt: -1, order_id: -1 })
    .lean();

  const samples = await Sample.find(
    applyDataAccessMatch(
      buildSampleShipmentMatch({
        brand,
        vendor,
        orderId,
        itemCode,
      }),
      user,
      { vendorFields: ["vendor"] },
    ),
  )
    .select(
      "code name description brand vendor cbm timber_cft timber_volume_input hs_code species_composition box_sizes box_mode shipment createdAt updatedAt",
    )
    .sort({ updatedAt: -1, code: 1 })
    .lean();

  const itemCodes = [
    ...new Set(
      orders
        .map((orderEntry) => normalizeLooseString(orderEntry?.item?.item_code))
        .filter(Boolean),
    ),
  ];

  const itemDocs =
    itemCodes.length > 0
      ? await Item.find(
          applyDataAccessMatch({ code: { $in: itemCodes } }, user, {
            brandFields: ["brand", "brand_name", "brands"],
            vendorFields: ["vendors"],
          }),
        )
          .select(
            [
              "code",
              ...(includeItemHsn ? ["hs_code"] : []),
              "timber_cft",
              "cbm",
              "inspected_item_sizes",
              "inspected_item_LBH",
              "inspected_item_top_LBH",
              "inspected_item_bottom_LBH",
              "inspected_box_sizes",
              "inspected_box_mode",
              "inspected_box_LBH",
              "inspected_box_top_LBH",
              "inspected_box_bottom_LBH",
              "inspected_top_LBH",
              "inspected_bottom_LBH",
              "pis_item_sizes",
              "pis_item_LBH",
              "pis_item_top_LBH",
              "pis_item_bottom_LBH",
              "pis_box_sizes",
              "pis_box_mode",
              "pis_box_LBH",
              "pis_box_top_LBH",
              "pis_box_bottom_LBH",
            ].join(" "),
          )
          .lean()
      : [];

  const itemMap = new Map(
    itemDocs.map((itemDoc) => [
      normalizeLooseString(itemDoc?.code).toLowerCase(),
      itemDoc,
    ]),
  );

  const qcRecordIds = orders
    .map((order) => order?.qc_record?._id || order?.qc_record)
    .filter(Boolean);
  const shipmentInspectionByQcId = buildLatestShipmentInspectionByQcId(
    qcRecordIds.length > 0
      ? await Inspection.find({ qc: { $in: qcRecordIds } })
          .select(
            "qc inspection_date createdAt inspected_box_sizes inspected_box_mode",
          )
          .lean()
      : [],
  );

  // Remove duplicate orders by order_id
  const uniqueOrders = orders;

  const derivedOrders = uniqueOrders
    .map((orderEntry) => {
      const progress = deriveOrderProgress({ orderEntry });
      return {
        ...orderEntry,
        status: progress.status,
        passed_quantity: progress.passed_quantity,
        shippable_quantity: Math.max(
          0,
          progress.passed_quantity - progress.shipped_quantity,
        ),
        itemDoc:
          itemMap.get(
            normalizeLooseString(orderEntry?.item?.item_code).toLowerCase(),
          ) || null,
        shipmentInspection:
          shipmentInspectionByQcId.get(
            String(orderEntry?.qc_record?._id || orderEntry?.qc_record || ""),
          ) || null,
      };
    })
    .filter((orderEntry) => {
      const shipmentEntries = Array.isArray(orderEntry?.shipment)
        ? orderEntry.shipment
        : [];
      return (
        shipmentEntries.length > 0 ||
        SHIPMENT_VISIBLE_STATUSES.includes(orderEntry?.status)
      );
    });

  const rows = [
    ...mapOrdersToShipmentRows(derivedOrders, includeItemHsn),
    ...mapSamplesToShipmentRows(samples, includeVendorRefs),
  ];

  const normalizedContainer = normalizeFilterValue(container);
  const containerNeedle = normalizedContainer
    ? normalizedContainer.toLowerCase()
    : null;
  const stuffingDateRangeResult = buildDateRangeQuery({
    fromValue: fromDate,
    toValue: toDate,
    label: "Shipping",
  });
  if (stuffingDateRangeResult.error) {
    throw new Error(stuffingDateRangeResult.error);
  }
  const stuffingDateRange = stuffingDateRangeResult.range;

  const containerFilteredRows = containerNeedle
    ? rows.filter((row) =>
        String(row?.container || "")
          .toLowerCase()
          .includes(containerNeedle),
      )
    : rows;
  const dateFilteredRows = stuffingDateRange
    ? containerFilteredRows.filter((row) => {
        const stuffingDate = parseDateLike(row?.stuffing_date);
        if (
          !(stuffingDate instanceof Date) ||
          Number.isNaN(stuffingDate.getTime())
        ) {
          return false;
        }
        if (
          stuffingDateRange.$gte instanceof Date &&
          stuffingDate < stuffingDateRange.$gte
        ) {
          return false;
        }
        if (
          stuffingDateRange.$lt instanceof Date &&
          stuffingDate >= stuffingDateRange.$lt
        ) {
          return false;
        }
        return true;
      })
    : containerFilteredRows;

  const summary = dateFilteredRows.reduce(
    (acc, row) => {
      acc.total += 1;
      if (row?.status === "Pending") acc.pending += 1;
      if (row?.status === "Under Inspection") acc.underInspection += 1;
      if (row?.status === "Inspection Done") acc.inspectionDone += 1;
      if (row?.status === "Partial Shipped") acc.partialShipped += 1;
      if (row?.status === "Shipped") acc.shipped += 1;
      acc.totalStuffedCbm += Number(row?.shipment_cbm || 0);
      if (row?.shipment_cft != null) acc.totalStuffedMilliCft += Math.round(row.shipment_cft * 1000);
      return acc;
    },
    {
      total: 0,
      pending: 0,
      underInspection: 0,
      inspectionDone: 0,
      partialShipped: 0,
      shipped: 0,
      totalStuffedCbm: 0,
      totalStuffedMilliCft: 0,
    },
  );
  summary.totalStuffedCbm = toRoundedCbmValue(summary.totalStuffedCbm);
  summary.totalStuffedCft = summary.totalStuffedMilliCft / 1000;
  delete summary.totalStuffedMilliCft;

  const statusScopedRows =
    statusFilter && ORDER_STATUS_SEQUENCE.includes(statusFilter)
      ? dateFilteredRows.filter((row) => row?.status === statusFilter)
      : dateFilteredRows;
  summary.filteredStuffedCbm = toRoundedCbmValue(
    statusScopedRows.reduce(
      (sum, row) => sum + Number(row?.shipment_cbm || 0),
      0,
    ),
  );
  summary.filteredStuffedCft = statusScopedRows.reduce(
    (sum, row) => sum + (row?.shipment_cft == null ? 0 : Math.round(row.shipment_cft * 1000)),
    0,
  ) / 1000;
  summary.missingTimberCftLines = statusScopedRows.filter(
    (row) => row?.shipment_id && Number(row?.quantity) > 0 && row?.shipment_cft == null,
  ).length;

  const sortedRows = [...statusScopedRows].sort((a, b) => {
    const primaryComparison = compareShipmentValues(
      getShipmentSortValue(a, sortBy),
      getShipmentSortValue(b, sortBy),
    );
    if (primaryComparison !== 0) {
      return primaryComparison * sortDirection;
    }

    const orderCompare = String(a?.order_id || "").localeCompare(
      String(b?.order_id || ""),
    );
    if (orderCompare !== 0) return orderCompare;

    return String(a?.item_code || "").localeCompare(String(b?.item_code || ""));
  });

  return {
    rows: sortedRows,
    summary,
    sort: {
      sort_by: sortBy,
      sort_order: sortOrder,
    },
    filters: {
      brands: normalizeDistinctValues([
        ...derivedOrders.map((row) => row?.brand),
        ...samples.map((row) => row?.brand),
      ]),
      vendors: normalizeVendorDisplayList([
        ...derivedOrders.map((row) => row?.vendor),
        ...samples.map((row) => row?.vendor),
      ]),
      order_ids: normalizeDistinctValues([
        ...derivedOrders.map((row) => row?.order_id),
        ...(samples.length > 0 ? ["Sample"] : []),
      ]),
      containers: normalizeDistinctValues(rows.map((row) => row?.container)),
      item_codes: normalizeDistinctValues([
        ...derivedOrders.map((row) => row?.item?.item_code),
        ...samples.map((row) => row?.code),
      ]),
      from_date: fromDate ? toISODateString(fromDate) : "",
      to_date: toDate ? toISODateString(toDate) : "",
    },
  };
};

const getShipmentVendorRefs = (row) => row.vendor_refs ?? [row.vendor];

const buildShipmentVendorCountryLookup = async (rows) => {
  const needsVendorLookup = rows.some((row) =>
    getShipmentVendorRefs(row).some((vendor) =>
      !getVendorCountry(vendor) && (getVendorId(vendor) || getVendorName(vendor)),
    ),
  );
  const vendors = needsVendorLookup
    ? await Vendor.find({ deleted_at: null }).select("_id name country").lean()
    : [];
  const vendorById = new Map(vendors.map((vendor) => [getVendorId(vendor), vendor]));
  const { map: vendorByName } = buildVendorNameMap(vendors);
  return (vendor) => {
    const snapshotCountry = getVendorCountry(vendor);
    if (snapshotCountry) return snapshotCountry;
    const vendorId = getVendorId(vendor);
    const vendorEntry = vendorId
      ? vendorById.get(vendorId)
      : vendorByName.get(normalizeVendorName(getVendorName(vendor)));
    return getVendorCountry(vendorEntry);
  };
};

const getContainerDataset = async ({
  brand,
  reportBrands = [],
  includeItemDetails = false,
  vendor,
  country,
  container,
  checked_status,
  dateType,
  fromDate,
  toDate,
  user = null,
} = {}) => {
  const dateFields = { shipping_date: "shipping_date", etd: "shipping_ETD", eta: "shipping_ETA" };
  const normalizedDateType = String(dateType || "").trim().toLowerCase();
  const selectedDateType = Object.hasOwn(dateFields, normalizedDateType)
    ? normalizedDateType
    : "shipping_date";
  const { range: dateRange, error: dateRangeError } = buildDateRangeQuery({
    fromValue: fromDate,
    toValue: toDate,
    label: "Container",
  });
  if (dateRangeError) throw new Error(dateRangeError);

  const shipmentData = await getShipmentDataset({
    brand,
    vendor,
    includeItemHsn: includeItemDetails,
    includeVendorRefs: true,
    container,
    sortByInput: "stuffing_date",
    sortOrderInput: "desc",
    user,
  });

  const shipmentRows = shipmentData.rows.filter((row) => String(row?.container || "").trim());
  const getShipmentVendorCountry = await buildShipmentVendorCountryLookup(shipmentRows);
  const groupedByContainer = new Map();
  const countriesByKey = new Map();

  for (const row of shipmentRows) {
    const containerNumber = String(row?.container || "").trim();
    const containerKey = containerNumber.toLowerCase();

    const existingGroup = groupedByContainer.get(containerKey) || {
      container: containerNumber,
      brandSet: new Set(),
      vendorSet: new Set(),
      countryKeys: new Set(),
      shipping_date: null,
      stuffingDateSet: new Set(),
      invoiceSet: new Set(),
      shippingEtdSet: new Set(),
      shippingEtaSet: new Set(),
      itemKeySet: new Set(),
      ...(includeItemDetails ? { item_details: [] } : {}),
      total_quantity: 0,
      total_cbm: 0,
      shipment_count: 0,
      checked_count: 0,
    };

    const brandValue = String(row?.brand || "").trim();
    const vendorValue = normalizeLooseString(row?.vendor);
    const shippingDate = row?.stuffing_date || null;
    const stuffingDateValue = toISODateString(row?.stuffing_date) || "";
    const shippingEtdValue = toISODateString(row?.shipping_ETD) || "";
    const shippingEtaValue = toISODateString(row?.shipping_ETA) || "";
    const itemKey = String(
      row?._id || `${row?.order_id || ""}::${row?.item_code || ""}`,
    ).trim();

    existingGroup.total_quantity += Number(row?.quantity || 0);
    existingGroup.total_cbm += Number(row?.shipment_cbm || 0);
    existingGroup.shipment_count += 1;
    if (row?.shipment_checked) {
      existingGroup.checked_count += 1;
    }

    if (brandValue) existingGroup.brandSet.add(brandValue);
    if (vendorValue) existingGroup.vendorSet.add(vendorValue);
    for (const vendorRef of getShipmentVendorRefs(row)) {
      const vendorCountry = getShipmentVendorCountry(vendorRef);
      if (!vendorCountry) continue;
      const countryKey = vendorCountry.toLowerCase();
      if (!countriesByKey.has(countryKey)) countriesByKey.set(countryKey, vendorCountry);
      existingGroup.countryKeys.add(countryKey);
    }
    existingGroup.stuffingDateSet.add(stuffingDateValue);
    existingGroup.invoiceSet.add(
      normalizeShipmentInvoiceNumber(row?.invoice_number),
    );
    existingGroup.shippingEtdSet.add(shippingEtdValue);
    existingGroup.shippingEtaSet.add(shippingEtaValue);
    if (
      shippingDate &&
      (!existingGroup.shipping_date ||
        toShipmentTimestamp(shippingDate) >
          toShipmentTimestamp(existingGroup.shipping_date))
    ) {
      existingGroup.shipping_date = shippingDate;
    }
    if (itemKey) existingGroup.itemKeySet.add(itemKey);
    existingGroup.item_details?.push({
      shipment_id: row.shipment_id,
      shipment_key: mongoose.isObjectIdOrHexString(row.shipment_id)
        ? containerDocuments.shipmentKey(row.line_type === "sample" ? "sample" : "order", row._id, row.shipment_id)
        : null,
      order_id: row.line_type === "sample" ? null : row.order_id,
      item_code: row.item_code,
      hs_code: row.hs_code ?? null,
      eudr_match: classifyHsn(row.hs_code) === "required",
      description: row.description,
      quantity: row.quantity,
      status: row.status,
    });

    groupedByContainer.set(containerKey, existingGroup);
  }

  const countryKey = normalizeFilterValue(country)?.toLowerCase();
  let rows = Array.from(groupedByContainer.values())
    .filter((group) => !countryKey || group.countryKeys.has(countryKey))
    .filter((group) => !reportBrands.length || reportBrands.some((brand) => group.brandSet.has(brand)))
    .map((group) => {
      const commonValue = (values) =>
        values.size === 1 ? [...values][0] || null : null;
      const shipmentCount = Number(group.shipment_count || 0);
      const checkedCount = Number(group.checked_count || 0);
      const brands = normalizeDistinctValues(Array.from(group.brandSet));
      const countries = normalizeDistinctValues(
        Array.from(group.countryKeys, (key) => countriesByKey.get(key)),
      );
      const checkedStatus =
        shipmentCount > 0 && checkedCount >= shipmentCount
          ? "Checked"
          : checkedCount > 0
            ? "Partially Checked"
            : "Checking Pending";

      return {
        container: group.container,
        brand: brands.join(", ") || "N/A",
        brands,
        vendor:
          normalizeDistinctValues(Array.from(group.vendorSet)).join(", ") ||
          "N/A",
        country: countries.join(", "),
        shipping_date: group.shipping_date || null,
        common_shipping_date: commonValue(group.stuffingDateSet),
        invoice_number: commonValue(group.invoiceSet),
        shipping_ETD: commonValue(group.shippingEtdSet),
        shipping_ETA: commonValue(group.shippingEtaSet),
        item_count: group.itemKeySet.size,
        ...(includeItemDetails ? { item_details: group.item_details } : {}),
        shipment_count: shipmentCount,
        checked_count: checkedCount,
        checked_status: checkedStatus,
        total_quantity: group.total_quantity,
        total_cbm: toRoundedCbmValue(group.total_cbm),
      };
    })
    .sort((left, right) => {
      const dateCompare =
        toShipmentTimestamp(right?.shipping_date) -
        toShipmentTimestamp(left?.shipping_date);
      if (dateCompare !== 0) return dateCompare;
      return String(left?.container || "").localeCompare(
        String(right?.container || ""),
      );
    });

  if (dateRange) {
    rows = rows.filter((row) => {
      const date = parseDateLike(row[dateFields[selectedDateType]]);
      return date &&
        (!dateRange.$gte || date >= dateRange.$gte) &&
        (!dateRange.$lt || date < dateRange.$lt);
    });
  }

  const normalizedCheckedStatus = String(checked_status || "")
    .trim()
    .toLowerCase();
  if (normalizedCheckedStatus && normalizedCheckedStatus !== "all") {
    rows = rows.filter(
      (row) =>
        String(row.checked_status).toLowerCase() === normalizedCheckedStatus,
    );
  }

  return {
    rows,
    summary: {
      total: rows.length,
      checked: rows.filter((row) => row?.checked_status === "Checked").length,
      partially_checked: rows.filter(
        (row) => row?.checked_status === "Partially Checked",
      ).length,
      checking_pending: rows.filter(
        (row) => row?.checked_status === "Checking Pending",
      ).length,
      total_cbm: toRoundedCbmValue(
        rows.reduce((sum, row) => sum + Number(row?.total_cbm || 0), 0),
      ),
    },
    filters: {
      brands: shipmentData.filters.brands,
      vendors: shipmentData.filters.vendors,
      countries: normalizeDistinctValues(Array.from(countriesByKey.values())),
      containers: shipmentData.filters.containers,
      date_type: selectedDateType,
      from_date: fromDate ? toISODateString(fromDate) : "",
      to_date: toDate ? toISODateString(toDate) : "",
    },
  };
};

const makeUploadOrderKey = (orderId, itemCode) =>
  `${normalizeOrderKey(orderId)}__${normalizeLooseString(itemCode).toUpperCase()}`;

const buildUploadOrderRowId = (row = {}, index = 0) => {
  const baseKey = makeUploadOrderKey(
    row?.PO ?? row?.order_id ?? row?.orderId,
    row?.item_code ?? row?.itemCode,
  );
  return baseKey ? `${baseKey}__${index}` : `upload_row__${index}`;
};

const normalizeUploadedSelectionRow = (row = {}, index = 0) => {
  const quantityRaw = row?.quantity;
  const parsedQuantity = Number(quantityRaw);
  const orderDate = dateParser(row?.order_date ?? row?.orderDate);
  const parsedEtd = dateParser(row?.ETD ?? row?.etd);
  const normalizedEtd = parsedEtd || deriveRectifyDefaultEtd(orderDate);
  const previousOrderAction = normalizePreviousOrderActionInput(
    row?.previous_order_action || row?.previousOrderAction,
  );

  return {
    row_id: String(row?.row_id || buildUploadOrderRowId(row, index)),
    order_id: normalizeLooseString(row?.PO ?? row?.order_id ?? row?.orderId),
    item_code: normalizeLooseString(row?.item_code ?? row?.itemCode),
    description: normalizeLooseString(row?.description),
    brand: normalizeLooseString(row?.brand),
    vendor: normalizeLooseString(row?.vendor),
    quantity: Number.isFinite(parsedQuantity)
      ? parsedQuantity
      : (quantityRaw ?? ""),
    ETD: normalizedEtd,
    order_date: orderDate,
    change_type: "",
    reason: "",
    changed_fields: [],
    existing_order_id: String(row?.existing_order_id || "").trim() || null,
    existing_order_status:
      normalizeLooseString(row?.existing_order_status) || null,
    previous_order_action: previousOrderAction,
  };
};

const buildUploadedOrderDocument = (row = {}) => ({
  order_id: row.order_id,
  item: {
    item_code: row.item_code,
    description: row.description,
  },
  brand: row.brand,
  vendor: row.vendor,
  ETD: row.ETD || deriveRectifyDefaultEtd(row.order_date) || undefined,
  order_date: row.order_date || undefined,
  status: "Pending",
  quantity: Number(row.quantity),
});

const buildUploadPreviewSummary = ({
  previewRows = [],
  totalRowsReceived = 0,
  totalRowsUnique = 0,
} = {}) => {
  const rows = Array.isArray(previewRows) ? previewRows : [];
  const countByType = (type) =>
    rows.filter(
      (row) =>
        String(row?.change_type || "")
          .trim()
          .toLowerCase() === type,
    ).length;

  return {
    extracted_rows: totalRowsReceived,
    valid_unique_rows: totalRowsUnique,
    selectable_rows: countByType("new"),
    changed_rows:
      countByType("new") + countByType("modified") + countByType("closed"),
    new_rows: countByType("new"),
    modified_rows: countByType("modified"),
    closed_rows: countByType("closed"),
    invalid_rows:
      countByType("missing_required_fields") + countByType("invalid_quantity"),
    duplicate_in_file_rows: countByType("duplicate_in_file"),
    already_exists_rows: countByType("already_exists"),
  };
};

const prepareUploadOrdersFromRows = async (rowsInput = [], user = null) => {
  const sourceRows = Array.isArray(rowsInput) ? rowsInput : [];
  const totalRowsReceived = sourceRows.length;
  const duplicateEntries = [];
  const seenKeys = new Set();
  const presentUploadKeys = new Set();

  const previewRows = sourceRows.map((row, index) =>
    normalizeUploadedSelectionRow(row, index),
  );

  const candidateRows = [];

  for (const previewRow of previewRows) {
    const orderId = previewRow.order_id;
    const itemCode = previewRow.item_code;
    const brand = previewRow.brand;
    const vendor = previewRow.vendor;
    const quantity = Number(previewRow.quantity);
    const key = makeUploadOrderKey(orderId, itemCode);

    if (orderId && itemCode && key) {
      presentUploadKeys.add(key);
    }

    if (!orderId || !itemCode || !brand || !vendor) {
      previewRow.change_type = "missing_required_fields";
      previewRow.reason = "missing_required_fields";
      duplicateEntries.push({
        order_id: orderId,
        item_code: itemCode,
        reason: "missing_required_fields",
      });
      continue;
    }

    if (!Number.isFinite(quantity) || quantity <= 0) {
      previewRow.change_type = "invalid_quantity";
      previewRow.reason = "invalid_quantity";
      duplicateEntries.push({
        order_id: orderId,
        item_code: itemCode,
        reason: "invalid_quantity",
      });
      continue;
    }

    assertUserDataAccess(user, { brands: [brand], vendors: [vendor] });

    if (seenKeys.has(key)) {
      previewRow.change_type = "duplicate_in_file";
      previewRow.reason = "duplicate_in_file";
      duplicateEntries.push({
        order_id: orderId,
        item_code: itemCode,
        reason: "duplicate_in_file",
      });
      continue;
    }

    seenKeys.add(key);
    previewRow.change_type = "new";
    previewRow.reason = "";
    candidateRows.push(previewRow);
  }

  const totalRowsUnique = candidateRows.length;
  const totalDistinctOrdersUploaded = new Set(
    candidateRows.map((row) => normalizeOrderKey(row.order_id)).filter(Boolean),
  ).size;

  await assertBrandVendorAssociations(
    candidateRows.map((row) => ({ brand: row.brand, vendor: row.vendor })),
  );

  const comparisonPairs = buildBrandVendorPairsFromRows(candidateRows);
  const { existingByKey, openOrdersByKey } =
    await loadExistingOrdersForBrandVendorPairs(comparisonPairs, user);

  const orders = candidateRows.map((row) => buildUploadedOrderDocument(row));
  const newOrders = [];

  for (const previewRow of candidateRows) {
    const key = makeUploadOrderKey(previewRow.order_id, previewRow.item_code);
    const existingOrder = existingByKey.get(key);

    if (!existingOrder) {
      previewRow.change_type = "new";
      previewRow.reason = "";
      previewRow.changed_fields = ["new_order"];
      newOrders.push(buildUploadedOrderDocument(previewRow));
      continue;
    }

    Object.assign(previewRow, getExistingOrderPreviewMeta(existingOrder));

    const changedFields = getRectifiedChangedFields(previewRow, existingOrder);
    if (changedFields.length === 0) {
      previewRow.change_type = "already_exists";
      previewRow.reason = "already_exists";
      duplicateEntries.push({
        order_id: previewRow.order_id,
        item_code: previewRow.item_code,
        reason: "already_exists",
      });
      continue;
    }

    previewRow.change_type = "modified";
    previewRow.reason = "";
    previewRow.changed_fields = changedFields;
  }

  for (const [openKey, openOrder] of openOrdersByKey.entries()) {
    if (presentUploadKeys.has(openKey)) continue;

    const openQuantity = computeRectifyOpenQuantity(openOrder);
    if (!Number.isFinite(openQuantity) || openQuantity <= 0) continue;

    previewRows.push({
      row_id: `${openKey}__closed`,
      order_id: normalizeOrderKey(openOrder?.order_id),
      item_code: normalizeLooseString(openOrder?.item?.item_code),
      description: normalizeLooseString(openOrder?.item?.description),
      brand: normalizeLooseString(openOrder?.brand),
      vendor: normalizeLooseString(openOrder?.vendor),
      quantity: openQuantity,
      ETD:
        openOrder?.ETD ||
        deriveRectifyDefaultEtd(openOrder?.order_date) ||
        null,
      order_date: openOrder?.order_date || null,
      change_type: "closed",
      reason: "",
      changed_fields: ["missing_in_upload"],
      ...getExistingOrderPreviewMeta(openOrder),
    });
  }

  return {
    previewRows,
    orders,
    newOrders,
    duplicateEntries,
    totalRowsReceived,
    totalRowsUnique,
    totalDistinctOrdersUploaded,
    summary: buildUploadPreviewSummary({
      previewRows,
      totalRowsReceived,
      totalRowsUnique,
    }),
  };
};

exports.lookupPreviousOrder = async (req, res) => {
  try {
    const orderId = normalizeOrderKey(
      req.query?.order_id ??
        req.query?.previous_order_id ??
        req.body?.order_id ??
        req.body?.previous_order_id ??
        "",
    );
    const itemCode = normalizeRectifyText(
      req.query?.item_code ?? req.body?.item_code ?? "",
    );

    if (!orderId) {
      return res.status(400).json({ message: "order_id is required" });
    }

    if (!itemCode) {
      return res.status(400).json({ message: "item_code is required" });
    }

    const orderDoc = await Order.findOne(
      applyDataAccessMatch(
        {
          ...ACTIVE_ORDER_MATCH,
          order_id: buildExactTextQuery(orderId),
          "item.item_code": buildExactTextQuery(itemCode),
        },
        req.user,
      ),
    ).sort({ updatedAt: -1, createdAt: -1 });

    if (!orderDoc) {
      return res.status(404).json({
        message: `No active order found for PO ${orderId} and item ${itemCode}`,
      });
    }

    const qcDoc = await loadLinkedQcForOrder(orderDoc);
    return res.status(200).json({
      success: true,
      ...buildPreviousOrderResponse({
        orderDoc,
        qcDoc,
      }),
    });
  } catch (error) {
    console.error("Lookup Previous Order Error:", error);
    return res.status(500).json({
      message: "Failed to check previous order",
      error: error?.message || String(error),
    });
  }
};

// Upload Orders Controller
exports.uploadOrders = async (req, res) => {
  const uploadedById =
    req.user?._id && mongoose.Types.ObjectId.isValid(req.user._id)
      ? req.user._id
      : null;
  const uploadMeta = {
    uploaded_by: uploadedById,
    uploaded_by_name: String(
      req.user?.name || req.user?.username || req.user?.email || "",
    ).trim(),
    source_filename: String(
      req.file?.originalname || req.body?.source_filename || "",
    ).trim(),
    source_size_bytes: Number(
      req.file?.size || req.body?.source_size_bytes || 0,
    ),
    source_file_storage: null,
  };

  let totalRowsReceived = 0;
  let totalRowsUnique = 0;
  let totalDistinctOrdersUploaded = 0;
  let insertedCount = 0;
  let duplicateEntries = [];
  let uploadedBrands = [];
  let uploadedVendors = [];
  let vendorSummaries = [];
  let conflicts = [];

  try {
    const shouldPreviewOnly = parseBooleanInput(req.body?.preview_only, false);

    let selectedRowsPayload = null;
    if (Array.isArray(req.body?.selected_rows)) {
      selectedRowsPayload = req.body.selected_rows;
    } else {
      const selectedRowsRaw = String(req.body?.selected_rows || "").trim();
      if (selectedRowsRaw) {
        try {
          const parsed = JSON.parse(selectedRowsRaw);
          if (Array.isArray(parsed)) {
            selectedRowsPayload = parsed;
          } else {
            return res
              .status(400)
              .json({ message: "selected_rows must be an array" });
          }
        } catch {
          return res
            .status(400)
            .json({ message: "selected_rows must be valid JSON array" });
        }
      }
    }

    let sourceRows = [];
    if (Array.isArray(selectedRowsPayload) && selectedRowsPayload.length > 0) {
      sourceRows = selectedRowsPayload;
    } else {
      if (!req.file) {
        return res.status(400).json({ message: "No file uploaded" });
      }

      try {
        validateSpreadsheetUpload(req.file);
      } catch (validationError) {
        return res.status(400).json({ message: validationError.message });
      }

      uploadMeta.source_file_storage = await uploadSourceFileToWasabi(
        req.file,
        "orders/uploads",
      );
      const workbook = XLSX.read(req.file.buffer, { type: "buffer" });
      const sheetName = workbook.SheetNames[0];
      sourceRows = XLSX.utils.sheet_to_json(workbook.Sheets[sheetName]);
    }

    const preparedUpload = await prepareUploadOrdersFromRows(
      sourceRows,
      req.user,
    );
    const orders = preparedUpload.orders;
    const newRowsToInsert = preparedUpload.previewRows.filter(
      (row) =>
        String(row?.change_type || "")
          .trim()
          .toLowerCase() === "new",
    );
    const applyWarnings = [];

    totalRowsReceived = preparedUpload.totalRowsReceived;
    totalRowsUnique = preparedUpload.totalRowsUnique;
    totalDistinctOrdersUploaded = preparedUpload.totalDistinctOrdersUploaded;
    duplicateEntries = preparedUpload.duplicateEntries;

    const pendingAdminReminders = await findPendingAdminReminderWarnings({
      targets: newRowsToInsert.map((row) => ({
        itemCode: row?.item_code,
        targetOrderId: row?.order_id,
      })),
      user: req.user,
    });

    if (shouldPreviewOnly) {
      return res.status(200).json({
        message: "Upload preview ready",
        summary: preparedUpload.summary,
        preview_rows: preparedUpload.previewRows,
        admin_reminder_warnings: pendingAdminReminders,
      });
    }

    const unacknowledgedAdminReminders = getUnacknowledgedReminderWarnings({
      warnings: pendingAdminReminders,
      acknowledgedReminderIds: parseAcknowledgedReminderIds(
        req.body?.acknowledged_admin_reminder_ids ?? req.body?.acknowledgedAdminReminderIds,
      ),
    });
    if (unacknowledgedAdminReminders.length > 0) {
      return res.status(409).json({
        code: "PENDING_ADMIN_REMINDERS",
        message: "Resolve or acknowledge the pending Admin reminders before adding these orders.",
        reminders: unacknowledgedAdminReminders,
      });
    }

    const normalizeValue = (value) => normalizeLooseString(value);

    const brandVendorUploadMap = new Map();

    for (const order of orders) {
      const brand = normalizeValue(order.brand);
      const brandKey = normalizeBrandKey(brand);
      const vendor = normalizeValue(order.vendor);
      const vendorKey = normalizeVendorKey(vendor);
      const brandVendorKey = normalizeBrandVendorKey(brand, vendor);
      const orderId = normalizeValue(order.order_id);
      const orderKey = normalizeOrderKey(orderId);

      if (!brandKey || !vendorKey || !orderKey) continue;

      if (!brandVendorUploadMap.has(brandVendorKey)) {
        brandVendorUploadMap.set(brandVendorKey, {
          brand_vendor_key: brandVendorKey,
          brand_key: brandKey,
          brand,
          vendor_key: vendorKey,
          vendor,
          uploaded_order_ids: new Set(),
          uploaded_order_keys: new Set(),
          items_per_order_count: new Map(),
        });
      }

      const brandVendorBucket = brandVendorUploadMap.get(brandVendorKey);
      brandVendorBucket.uploaded_order_ids.add(orderId);
      brandVendorBucket.uploaded_order_keys.add(orderKey);
      brandVendorBucket.items_per_order_count.set(
        orderId,
        Number(brandVendorBucket.items_per_order_count.get(orderId) || 0) + 1,
      );
    }

    uploadedBrands = [...brandVendorUploadMap.values()]
      .map((entry) => entry.brand)
      .filter(Boolean)
      .sort((a, b) => a.localeCompare(b));
    uploadedBrands = normalizeDistinctValues(uploadedBrands);

    uploadedVendors = [...brandVendorUploadMap.values()]
      .map((entry) => entry.vendor)
      .filter(Boolean)
      .sort((a, b) => a.localeCompare(b));
    uploadedVendors = normalizeDistinctValues(uploadedVendors);

    const uploadedBrandVendorPairs = [...brandVendorUploadMap.values()].map(
      (entry) => ({
        brand: entry.brand,
        vendor: entry.vendor,
      }),
    );

    const openOrders =
      uploadedBrandVendorPairs.length > 0
        ? await Order.find(
            applyDataAccessMatch(
              {
                ...ACTIVE_ORDER_MATCH,
                status: { $nin: ["Shipped"] },
                $or: uploadedBrandVendorPairs.map((entry) => ({
                  brand: entry.brand,
                  vendor: entry.vendor,
                })),
              },
              req.user,
            ),
          )
            .select("brand vendor order_id")
            .lean()
        : [];

    const openBrandVendorOrderMap = new Map();
    for (const openOrder of openOrders) {
      const brand = normalizeValue(openOrder?.brand);
      const brandKey = normalizeBrandKey(brand);
      const vendor = normalizeValue(openOrder?.vendor);
      const vendorKey = normalizeVendorKey(vendor);
      const brandVendorKey = normalizeBrandVendorKey(brand, vendor);
      const orderId = normalizeValue(openOrder?.order_id);
      const orderKey = normalizeOrderKey(orderId);

      if (
        !brandKey ||
        !vendorKey ||
        !orderKey ||
        !brandVendorUploadMap.has(brandVendorKey)
      ) {
        continue;
      }

      if (!openBrandVendorOrderMap.has(brandVendorKey)) {
        openBrandVendorOrderMap.set(brandVendorKey, new Map());
      }

      const orderMap = openBrandVendorOrderMap.get(brandVendorKey);
      if (!orderMap.has(orderKey)) {
        orderMap.set(orderKey, orderId);
      }
    }

    conflicts = [];
    vendorSummaries = [...brandVendorUploadMap.values()]
      .sort((a, b) => {
        const brandCompare = a.brand.localeCompare(b.brand);
        if (brandCompare !== 0) return brandCompare;
        return a.vendor.localeCompare(b.vendor);
      })
      .map((vendorEntry) => {
        const uploadedOrderIds = [...vendorEntry.uploaded_order_ids].sort(
          (a, b) => a.localeCompare(b),
        );
        const perOrderCounts = vendorEntry.items_per_order_count;

        const itemsPerOrder = uploadedOrderIds.map((orderId) => ({
          order_id: orderId,
          items_count: Number(perOrderCounts.get(orderId) || 0),
        }));

        const uploadedItemsCount = itemsPerOrder.reduce(
          (sum, entry) => sum + Number(entry?.items_count || 0),
          0,
        );

        const openOrderMap =
          openBrandVendorOrderMap.get(vendorEntry.brand_vendor_key) ||
          new Map();
        const missingOpenOrderIds = [...openOrderMap.entries()]
          .filter(
            ([orderKey]) => !vendorEntry.uploaded_order_keys.has(orderKey),
          )
          .map(([, orderId]) => orderId)
          .sort((a, b) => a.localeCompare(b));

        const remark =
          missingOpenOrderIds.length > 0
            ? `You were uploading orders for brand ${vendorEntry.brand} and vendor ${vendorEntry.vendor}; these open orders are missing in this upload: ${missingOpenOrderIds.join(", ")}.`
            : "";

        missingOpenOrderIds.forEach((orderId) => {
          conflicts.push({
            type: "OPEN_ORDER_MISSING_IN_UPLOAD",
            brand: vendorEntry.brand,
            vendor: vendorEntry.vendor,
            order_id: orderId,
            message: `Brand ${vendorEntry.brand} / Vendor ${vendorEntry.vendor} has open order ${orderId} in system but it was not present in the current upload.`,
          });
        });

        return {
          brand: vendorEntry.brand,
          vendor: vendorEntry.vendor,
          uploaded_order_ids: uploadedOrderIds,
          uploaded_orders_count: uploadedOrderIds.length,
          uploaded_items_count: uploadedItemsCount,
          items_per_order: itemsPerOrder,
          missing_open_order_ids: missingOpenOrderIds,
          missing_open_orders_count: missingOpenOrderIds.length,
          remark,
        };
      });

    insertedCount = 0;

    if (newRowsToInsert.length > 0) {
      const insertSummary = await applyNewOrderRows({
        rows: newRowsToInsert,
        reqUser: req.user,
        actionLabel: "upload",
      });
      insertedCount = insertSummary.inserted_count;
      applyWarnings.push(
        ...(Array.isArray(insertSummary?.warnings)
          ? insertSummary.warnings
          : []),
      );
    }

    const remarks = [
      ...vendorSummaries
        .map((entry) => String(entry?.remark || "").trim())
        .filter(Boolean),
    ];
    const missingOpenOrderIds = normalizeDistinctValues(
      conflicts.map((entry) => String(entry?.order_id || "").trim()),
    );

    if (duplicateEntries.length > 0) {
      remarks.push(
        `${duplicateEntries.length} row(s) were skipped due to duplicates, missing fields, or invalid quantity.`,
      );
    }

    if (missingOpenOrderIds.length > 0) {
      remarks.push(
        `Open orders missing in this upload: ${missingOpenOrderIds.join(", ")}.`,
      );
    }
    if (applyWarnings.length > 0) {
      remarks.push(...applyWarnings);
    }

    const uploadLog = await UploadLog.create({
      ...uploadMeta,
      total_rows_received: totalRowsReceived,
      total_rows_unique: totalRowsUnique,
      inserted_item_rows: insertedCount,
      duplicate_count: duplicateEntries.length,
      duplicate_entries: duplicateEntries,
      uploaded_brands: uploadedBrands,
      uploaded_vendors: uploadedVendors,
      total_distinct_orders_uploaded: totalDistinctOrdersUploaded,
      vendor_summaries: vendorSummaries,
      conflicts,
      remarks,
      status: conflicts.length > 0 ? "success_with_conflicts" : "success",
    });

    const hasConflicts = conflicts.length > 0;
    const hasDuplicates = duplicateEntries.length > 0;
    const hasInsertions = insertedCount > 0;

    let responseMessage = "No new orders to upload";
    if (hasInsertions) {
      responseMessage = hasDuplicates
        ? "Orders uploaded with duplicates skipped"
        : "Orders uploaded successfully";
    }
    if (hasConflicts) {
      responseMessage = `${responseMessage}. Open-order conflicts were detected for this upload.`;
    }

    res.status(201).json({
      message: responseMessage,
      inserted_count: insertedCount,
      duplicate_count: duplicateEntries.length,
      duplicate_entries: duplicateEntries,
      total_distinct_orders_uploaded: totalDistinctOrdersUploaded,
      vendor_summaries: vendorSummaries,
      conflict_count: conflicts.length,
      missing_open_orders_count: missingOpenOrderIds.length,
      missing_open_order_ids: missingOpenOrderIds,
      conflicts,
      warnings: applyWarnings,
      upload_log_id: uploadLog?._id || null,
    });
  } catch (error) {
    console.error(error);

    try {
      await UploadLog.create({
        ...uploadMeta,
        total_rows_received: totalRowsReceived,
        total_rows_unique: totalRowsUnique,
        inserted_item_rows: insertedCount,
        duplicate_count: duplicateEntries.length,
        duplicate_entries: duplicateEntries,
        uploaded_brands: uploadedBrands,
        uploaded_vendors: uploadedVendors,
        total_distinct_orders_uploaded: totalDistinctOrdersUploaded,
        vendor_summaries: vendorSummaries,
        conflicts,
        status: "failed",
        error_message: error?.message || String(error),
      });
    } catch (uploadLogError) {
      console.error("Upload log save failed:", {
        error: uploadLogError?.message || String(uploadLogError),
      });
    }

    res.status(error?.statusCode || 500).json({
      message: "Upload failed",
      error: error.message,
    });
  }
};

exports.getManualOrderOptions = async (req, res) => {
  try {
    const vendors = await getVendorAccessOptions({ user: req.user });
    return res.status(200).json({
      brands: normalizeDistinctValues(
        vendors.flatMap((vendor) => vendor?.brands || []),
      ),
      vendors: vendors.map((vendor) => ({
        _id: vendor._id,
        name: vendor.name,
        brand_ids: vendor.brand_ids,
        brands: vendor.brands,
      })),
    });
  } catch (error) {
    console.error("Get Manual Order Options Error:", error);
    return res.status(500).json({
      message: "Failed to load manual order options",
    });
  }
};

const findManualPoGroups = async (orderId, user, session = null) => {
  const key = normalizeOrderKey(orderId);
  if (!key) return [];
  const suffix = /^\d+$/.test(key) ? "(?:\\.0+)?" : "";
  const query = Order.find(applyDataAccessMatch({
    ...ACTIVE_ORDER_MATCH,
    order_id: { $regex: `^${escapeRegex(key)}${suffix}$`, $options: "i" },
  }, user)).sort({ _id: 1 });
  if (session) query.session(session);
  else query.select("order_id brand vendor item quantity order_date ETD").lean();
  const rows = await query;
  const groups = new Map();
  const legacyVendors = new Map();
  for (const row of rows) {
    const groupKey = await referenceDocuments.groupKey(row, legacyVendors);
    if (!groups.has(groupKey)) groups.set(groupKey, { key: groupKey, rows: [] });
    groups.get(groupKey).rows.push(row);
  }
  return [...groups.values()];
};

const commonManualDate = (rows, field) => {
  const dates = new Set(rows.map((row) => toDateOnlyIso(row[field]) || ""));
  return dates.size === 1 ? [...dates][0] : "";
};

exports.getManualOrderPo = async (req, res) => {
  try {
    const groups = await findManualPoGroups(req.query.order_id, req.user);
    const result = await Promise.all(groups.map(async ({ key, rows }) => {
      const anchor = rows[0];
      return {
        id: String(anchor._id),
        order_id: anchor.order_id,
        brand: anchor.brand,
        vendor: getVendorName(anchor.vendor),
        order_date: commonManualDate(rows, "order_date"),
        ETD: commonManualDate(rows, "ETD"),
        has_reference_documents: await referenceDocuments.hasReferenceDocuments(key),
        items: rows.map((row) => ({
          id: String(row._id),
          item_code: row.item?.item_code || "",
          description: row.item?.description || "",
          quantity: row.quantity,
          order_date: toDateOnlyIso(row.order_date) || "",
          ETD: toDateOnlyIso(row.ETD) || "",
        })),
      };
    }));
    res.set("Cache-Control", "no-store");
    return res.status(200).json({ groups: result });
  } catch (error) {
    console.error("Manual PO lookup failed:", error);
    return res.status(500).json({ message: "Failed to load the PO. Try again." });
  }
};

const manualPoError = (message, statusCode = 409) => Object.assign(
  new Error(message), { statusCode, code: "MANUAL_PO_CHANGED" },
);

const getManualQuantityAdditions = (values) => {
  if (!Array.isArray(values)) throw manualPoError("Invalid quantity additions.", 400);
  const seen = new Set();
  return values.map((value) => {
    const id = String(value?.id || "");
    const quantity = Number(value?.quantity);
    const expected = Number(value?.expected_quantity);
    if (!mongoose.isObjectIdOrHexString(id) || seen.has(id) ||
        value?.expected_quantity == null || !Number.isFinite(expected) || expected < 0 ||
        !Number.isFinite(quantity) || quantity <= 0 ||
        !Number.isFinite(expected + quantity) || expected + quantity <= expected) {
      throw manualPoError("Invalid confirmed quantity addition.", 400);
    }
    seen.add(id);
    return { id, quantity, expected };
  });
};

const readManualRequestReceipt = async ({ id, hash, user }, session = null) => {
  const query = UploadLog.findById(id).select("+manual_request_hash");
  if (session) query.session(session);
  const receipt = await query;
  if (receipt && (receipt.manual_request_hash !== hash || String(receipt.uploaded_by) !== String(user._id))) {
    throw manualPoError("This save request was already used. Review the PO before saving again.");
  }
  return receipt;
};

const manualReceiptResponse = (receipt) => ({
  message: "Orders saved successfully",
  inserted_count: receipt.inserted_item_rows,
  updated_count: receipt.updated_item_rows,
  duplicate_count: 0,
  duplicate_entries: [],
  total_distinct_orders_uploaded: receipt.total_distinct_orders_uploaded,
  vendor_summaries: receipt.vendor_summaries,
  upload_log_id: receipt._id,
});

const increaseManualOrderQuantity = async (order, addition, user, session) => {
  const before = buildOrderEditLogSnapshot(order);
  const nextQuantity = addition.expected + addition.quantity;
  let qcRecord = order.qc_record ? await QC.findById(order.qc_record).session(session) : null;
  if (!qcRecord) qcRecord = await QC.findOne({ order: order._id }).session(session);
  if (qcRecord) {
    updateQcOrderDemand(qcRecord, nextQuantity);
    if (!order.qc_record) order.qc_record = qcRecord._id;
  }

  order.quantity = nextQuantity;
  let shippedQuantity = 0;
  for (const shipment of order.shipment || []) {
    shippedQuantity += Number(shipment.quantity || 0);
    shipment.pending = Math.max(0, nextQuantity - shippedQuantity);
  }
  order.status = computeOrderStatus({ orderQuantity: nextQuantity, shippedQuantity, qcRecord });
  order.updated_by = buildAuditActor(user);
  await applyTotalPoCbmToOrder(order, { session });
  await order.save({ session });
  if (qcRecord) await qcRecord.save({ session });
  await createOrderEditLog({
    reqUser: user,
    beforeSnapshot: before,
    afterSnapshot: buildOrderEditLogSnapshot(order),
    extraRemarks: ["Quantity increased through manual order upload."],
    session,
  });
};

const saveExistingManualPo = async ({ po, groupId, additions, orders, request, uploadId, log }) => {
  const preparedUpload = await referenceDocuments.prepareManualAdditionUpload(po, uploadId, request.user);
  return referenceDocuments.inTransaction(async (session) => {
    const previousReceipt = await readManualRequestReceipt(request, session);
    if (previousReceipt) return { receipt: previousReceipt, inserted: [], group: null };
    const groups = await findManualPoGroups(po.order_id, request.user, session);
    const group = groups.find(({ rows }) => String(rows[0]._id) === groupId);
    if (!group) throw manualPoError("The PO or its brand/vendor changed. Reload the PO before saving.");
    const anchor = group.rows[0];
    if (group.key !== await referenceDocuments.groupKey(po)) {
      throw manualPoError("The selected brand or vendor no longer matches the PO.");
    }

    // Write the same existing row for every submission in this group so concurrent
    // transactions cannot both insert a previously absent item into the group.
    await Order.updateOne({ _id: anchor._id }, { $inc: { manual_order_revision: 1 } }, { session, timestamps: false });
    const rowsById = new Map(group.rows.map((row) => [String(row._id), row]));
    const itemCodes = new Set(group.rows.map((row) => normalizeLooseString(row.item?.item_code).toUpperCase()));
    for (const order of orders) {
      const code = normalizeLooseString(order.item.item_code).toUpperCase();
      if (itemCodes.has(code)) throw manualPoError(`${order.item.item_code} is already in this PO. Reload and confirm the addition.`);
      itemCodes.add(code);
    }
    for (const addition of additions) {
      const order = rowsById.get(addition.id);
      if (!order || Number(order.quantity) !== addition.expected) {
        throw manualPoError("An existing quantity changed. Reload the PO and confirm the addition again.");
      }
    }

    await referenceDocuments.saveManualAdditionDocument(anchor, preparedUpload, request.user, session);
    for (const addition of additions) {
      await increaseManualOrderQuantity(rowsById.get(addition.id), addition, request.user, session);
    }
    const inserted = orders.length ? await Order.insertMany(orders.map((order) => ({
      ...order, order_id: anchor.order_id, brand: anchor.brand, vendor: anchor.vendor,
    })), { session, ordered: true, limit: 1 }) : [];
    for (const row of inserted) {
      await createOrderEditLog({
        reqUser: request.user,
        afterSnapshot: buildOrderEditLogSnapshot(row),
        itemHistoryOnly: true,
        extraRemarks: ["Order created manually."],
        session,
      });
    }
    const [receipt] = await UploadLog.create([{
      ...log,
      _id: request.id,
      manual_request_hash: request.hash,
      inserted_item_rows: inserted.length,
      updated_item_rows: additions.length,
      status: "success",
    }], { session });
    return { receipt, inserted, group: { order_id: anchor.order_id, brand: anchor.brand, vendor: getVendorName(anchor.vendor) } };
  });
};

exports.createOrdersManually = async (req, res) => {
  const uploadedById =
    req.user?._id && mongoose.Types.ObjectId.isValid(req.user._id)
      ? req.user._id
      : null;
  const uploadMeta = {
    uploaded_by: uploadedById,
    uploaded_by_name: String(
      req.user?.name || req.user?.username || req.user?.email || "",
    ).trim(),
    source_filename: "manual_entry",
    source_size_bytes: 0,
  };

  let totalRowsReceived = 0;
  let totalRowsUnique = 0;
  let totalDistinctOrdersUploaded = 0;
  let insertedCount = 0;
  let duplicateEntries = [];
  let uploadedBrands = [];
  let uploadedVendors = [];
  let vendorSummaries = [];

  try {
    const isGroupedManualPayload = Array.isArray(req.body?.items);
    const rows = buildManualOrderRows(req.body || {});
    const existingGroupId = String(req.body?.existing_group_id || "");
    let manualRequest = null;
    let additions = [];
    if (existingGroupId) {
      const requestId = String(req.body?.request_id || "");
      if (!isGroupedManualPayload || !mongoose.isObjectIdOrHexString(existingGroupId) ||
          !mongoose.isObjectIdOrHexString(requestId)) {
        throw manualPoError("Invalid manual PO save request.", 400);
      }
      additions = getManualQuantityAdditions(req.body?.quantity_additions ?? []);
      manualRequest = {
        id: requestId,
        user: req.user,
        hash: createHash("sha256").update(JSON.stringify([
          existingGroupId, req.body.po, req.body.items, additions,
        ])).digest("hex"),
      };
      const receipt = await readManualRequestReceipt(manualRequest);
      if (receipt) return res.status(200).json(manualReceiptResponse(receipt));
    } else if (req.body?.quantity_additions?.length) {
      throw manualPoError("Select an existing PO before adding to its quantities.", 400);
    }
    if (!rows.length && !additions.length) {
      return res.status(400).json({
        message: "At least one manual order item is required",
      });
    }

    totalRowsReceived = rows.length + additions.length;

    const normalizeValue = (value) => normalizeLooseString(value);
    const normalizeKey = (orderId, itemCode) =>
      `${normalizeOrderKey(orderId)}__${normalizeValue(itemCode).toUpperCase()}`;
    const isProvided = (value) =>
      !(
        value === undefined ||
        value === null ||
        (typeof value === "string" && value.trim() === "")
      );

    duplicateEntries = [];
    const seenKeys = new Set();
    const draftRows = rows.map((row, index) => ({
      rowNumber:
        Number(row?.row_number) > 0 ? Number(row.row_number) : index + 1,
      orderId: normalizeValue(row?.order_id ?? row?.orderId ?? row?.PO),
      itemCode: normalizeValue(row?.item_code ?? row?.itemCode),
      brand: normalizeValue(row?.brand),
      vendor: normalizeValue(row?.vendor),
      description: normalizeValue(row?.description),
      quantity: Number(row?.quantity),
      etdInput: row?.ETD ?? row?.etd,
      orderDateInput: row?.order_date ?? row?.orderDate,
    }));

    const uniqueItemCodes = [
      ...new Set(
        draftRows.map((row) => normalizeValue(row?.itemCode)).filter(Boolean),
      ),
    ];

    let itemDetailsByCodeKey = new Map();
    if (uniqueItemCodes.length > 0) {
      const itemDocs = await Item.find(
        applyDataAccessMatch(
          {
            $or: uniqueItemCodes.map((itemCode) => ({
              code: {
                $regex: `^${escapeRegex(itemCode)}$`,
                $options: "i",
              },
            })),
          },
          req.user,
          {
            brandFields: ["brand", "brand_name", "brands"],
            vendorFields: ["vendors"],
          },
        ),
      )
        .select("code description name brand brand_name brands vendors")
        .lean();

      itemDetailsByCodeKey = new Map(
        itemDocs.map((itemDoc) => {
          const normalizedCodeKey = normalizeLooseString(
            itemDoc?.code,
          ).toLowerCase();
          const normalizedDescription = normalizeLooseString(
            itemDoc?.description || itemDoc?.name || "",
          );
          const normalizedBrand = normalizeLooseString(
            itemDoc?.brand ||
              itemDoc?.brand_name ||
              (Array.isArray(itemDoc?.brands) ? itemDoc.brands[0] : "") ||
              "",
          );
          const normalizedVendors = normalizeDistinctValues(
            Array.isArray(itemDoc?.vendors) ? itemDoc.vendors : [],
          );

          return [
            normalizedCodeKey,
            {
              description: normalizedDescription,
              brand: normalizedBrand,
              vendors: normalizedVendors,
            },
          ];
        }),
      );
    }

    const missingRequiredEntries = [];
    const orders = draftRows
      .map((draftRow) => {
        const orderId = draftRow.orderId;
        const itemCode = draftRow.itemCode;
        const brand = draftRow.brand;
        const vendor = draftRow.vendor;
        const description = draftRow.description;
        const quantity = draftRow.quantity;
        const existingItemDetails =
          itemDetailsByCodeKey.get(
            normalizeLooseString(itemCode).toLowerCase(),
          ) || null;
        const existingDescription = normalizeLooseString(
          existingItemDetails?.description || "",
        );
        const existingBrand = normalizeLooseString(
          existingItemDetails?.brand || "",
        );
        const existingVendor = normalizeLooseString(
          Array.isArray(existingItemDetails?.vendors) &&
            existingItemDetails.vendors.length > 0
            ? existingItemDetails.vendors[0]
            : "",
        );
        const resolvedBrand = isGroupedManualPayload
          ? brand
          : brand || existingBrand;
        const resolvedVendor = isGroupedManualPayload
          ? vendor
          : vendor || existingVendor;
        const resolvedDescription = existingDescription || description;

        const missingFields = getMissingManualOrderFields({
          orderId,
          itemCode,
          description: resolvedDescription,
          brand: resolvedBrand,
          vendor: resolvedVendor,
          quantity,
          orderDate: draftRow.orderDateInput,
          etd: draftRow.etdInput,
        });
        if (missingFields.length > 0) {
          missingRequiredEntries.push({
            row_number: draftRow.rowNumber,
            order_id: orderId,
            item_code: itemCode,
            missing_fields: missingFields,
          });
          return null;
        }

        const parsedEtd = isProvided(draftRow.etdInput)
          ? parseDateLike(draftRow.etdInput)
          : null;
        if (isProvided(draftRow.etdInput) && !parsedEtd) {
          duplicateEntries.push({
            order_id: orderId,
            item_code: itemCode,
            reason: "invalid_etd",
          });
          return null;
        }

        const parsedOrderDate = isProvided(draftRow.orderDateInput)
          ? parseDateLike(draftRow.orderDateInput)
          : null;
        if (isProvided(draftRow.orderDateInput) && !parsedOrderDate) {
          duplicateEntries.push({
            order_id: orderId,
            item_code: itemCode,
            reason: "invalid_order_date",
          });
          return null;
        }

        const key = normalizeKey(orderId, itemCode);
        if (seenKeys.has(key)) {
          duplicateEntries.push({
            order_id: orderId,
            item_code: itemCode,
            reason: "duplicate_in_payload",
          });
          return null;
        }

        seenKeys.add(key);

        return {
          order_id: orderId,
          item: {
            item_code: itemCode,
            description: resolvedDescription,
          },
          brand: resolvedBrand,
          vendor: resolvedVendor,
          ETD: parsedEtd || undefined,
          order_date: parsedOrderDate || undefined,
          status: "Pending",
          quantity,
        };
      })
      .filter(Boolean);

    if (missingRequiredEntries.length > 0) {
      const message = formatManualOrderValidationMessage(
        missingRequiredEntries,
      );
      return res.status(400).json({
        message,
        missing_required_fields: missingRequiredEntries,
      });
    }

    const invalidDateEntries = duplicateEntries.filter((entry) =>
      ["invalid_etd", "invalid_order_date"].includes(entry.reason),
    );
    if (invalidDateEntries.length > 0) {
      return res.status(400).json({
        message: "Order Date and ETD must be valid dates",
        invalid_entries: invalidDateEntries,
      });
    }

    if (existingGroupId && duplicateEntries.length > 0) {
      throw manualPoError("Combine and confirm duplicate item quantities before saving.", 400);
    }
    totalRowsUnique = orders.length + additions.length;
    totalDistinctOrdersUploaded = new Set(
      orders.map((order) => normalizeOrderKey(order.order_id)).filter(Boolean),
    ).size;

    orders.forEach((order) =>
      assertUserDataAccess(req.user, {
        brands: [order?.brand],
        vendors: [order?.vendor],
      }),
    );
    await assertBrandVendorAssociations(
      orders.map((order) => ({ brand: order?.brand, vendor: order?.vendor })),
    );

    const brandVendorUploadMap = new Map();
    for (const order of orders) {
      const brand = normalizeValue(order.brand);
      const brandKey = normalizeBrandKey(brand);
      const vendor = normalizeValue(order.vendor);
      const vendorKey = normalizeVendorKey(vendor);
      const brandVendorKey = normalizeBrandVendorKey(brand, vendor);
      const orderId = normalizeValue(order.order_id);
      const orderKey = normalizeOrderKey(orderId);

      if (!brandKey || !vendorKey || !orderKey) continue;

      if (!brandVendorUploadMap.has(brandVendorKey)) {
        brandVendorUploadMap.set(brandVendorKey, {
          brand_vendor_key: brandVendorKey,
          brand_key: brandKey,
          brand,
          vendor_key: vendorKey,
          vendor,
          uploaded_order_ids: new Set(),
          items_per_order_count: new Map(),
        });
      }

      const brandVendorBucket = brandVendorUploadMap.get(brandVendorKey);
      brandVendorBucket.uploaded_order_ids.add(orderId);
      brandVendorBucket.items_per_order_count.set(
        orderId,
        Number(brandVendorBucket.items_per_order_count.get(orderId) || 0) + 1,
      );
    }

    uploadedBrands = [...brandVendorUploadMap.values()]
      .map((entry) => entry.brand)
      .filter(Boolean)
      .sort((a, b) => a.localeCompare(b));
    uploadedBrands = normalizeDistinctValues(uploadedBrands);

    uploadedVendors = [...brandVendorUploadMap.values()]
      .map((entry) => entry.vendor)
      .filter(Boolean)
      .sort((a, b) => a.localeCompare(b));
    uploadedVendors = normalizeDistinctValues(uploadedVendors);

    vendorSummaries = [...brandVendorUploadMap.values()]
      .sort((a, b) => {
        const brandCompare = a.brand.localeCompare(b.brand);
        if (brandCompare !== 0) return brandCompare;
        return a.vendor.localeCompare(b.vendor);
      })
      .map((brandVendorEntry) => {
        const uploadedOrderIds = [...brandVendorEntry.uploaded_order_ids].sort(
          (a, b) => a.localeCompare(b),
        );
        const itemsPerOrder = uploadedOrderIds.map((orderId) => ({
          order_id: orderId,
          items_count: Number(
            brandVendorEntry.items_per_order_count.get(orderId) || 0,
          ),
        }));

        return {
          brand: brandVendorEntry.brand,
          vendor: brandVendorEntry.vendor,
          uploaded_order_ids: uploadedOrderIds,
          uploaded_orders_count: uploadedOrderIds.length,
          uploaded_items_count: itemsPerOrder.reduce(
            (sum, entry) => sum + Number(entry?.items_count || 0),
            0,
          ),
          items_per_order: itemsPerOrder,
          missing_open_order_ids: [],
          missing_open_orders_count: 0,
          remark: "",
        };
      });

    let newOrders = orders;
    if (orders.length > 0 && !existingGroupId) {
      const existing = await Order.find({
        ...ACTIVE_ORDER_MATCH,
        $or: orders.map((order) => ({
          order_id: order.order_id,
          "item.item_code": order.item.item_code,
        })),
      }).select("order_id item.item_code");

      const existingKeys = new Set(
        existing.map((order) =>
          normalizeKey(order.order_id, order.item.item_code),
        ),
      );

      newOrders = orders.filter((order) => {
        const key = normalizeKey(order.order_id, order.item.item_code);
        if (existingKeys.has(key)) {
          duplicateEntries.push({
            order_id: order.order_id,
            item_code: order.item.item_code,
            reason: "already_exists",
          });
          return false;
        }
        return true;
      });
    }

    const pendingAdminReminders = await findPendingAdminReminderWarnings({
      targets: newOrders.map((order) => ({
        itemCode: order?.item?.item_code,
        targetOrderId: order?.order_id,
      })),
      user: req.user,
    });
    const unacknowledgedAdminReminders = getUnacknowledgedReminderWarnings({
      warnings: pendingAdminReminders,
      acknowledgedReminderIds: parseAcknowledgedReminderIds(
        req.body?.acknowledged_admin_reminder_ids ?? req.body?.acknowledgedAdminReminderIds,
      ),
    });
    if (unacknowledgedAdminReminders.length > 0) {
      return res.status(409).json({
        code: "PENDING_ADMIN_REMINDERS",
        message: "Resolve or acknowledge the pending Admin reminders before adding these orders.",
        reminders: unacknowledgedAdminReminders,
      });
    }

    if (existingGroupId) {
      const po = req.body.po || {};
      if (![po.order_id, po.brand, po.vendor].every((value) => typeof value === "string" && value.trim())) {
        throw manualPoError("Select the existing PO, brand and vendor before saving.", 400);
      }
      assertUserDataAccess(req.user, { brands: [po.brand], vendors: [po.vendor] });
      const { receipt, inserted, group } = await saveExistingManualPo({
        po, groupId: existingGroupId, additions, orders: newOrders, request: manualRequest,
        uploadId: req.body.reference_document_upload_id,
        log: {
          ...uploadMeta,
          total_rows_received: totalRowsReceived,
          total_rows_unique: totalRowsUnique,
          total_distinct_orders_uploaded: 1,
          uploaded_brands: [po.brand],
          uploaded_vendors: [po.vendor],
          vendor_summaries: vendorSummaries,
          remarks: [`${additions.length} existing item(s) increased.`],
        },
      });
      if (inserted.length) {
        try {
          await upsertItemsFromOrders(inserted);
        } catch (itemSyncError) {
          console.error("Item sync after manual addition failed:", itemSyncError);
        }
      }
      if (group) {
        try {
          await syncOrderGroup(group);
        } catch (syncError) {
          console.error("Calendar sync after manual addition failed:", syncError);
        }
      }
      return res.status(inserted.length ? 201 : 200).json(manualReceiptResponse(receipt));
    }

    if (newOrders.length > 0) {
      const { reference_document_upload_id, reference_document_upload_ids } = req.body || {};
      const uploadIds = Array.isArray(reference_document_upload_ids)
        ? reference_document_upload_ids
        : [reference_document_upload_id].filter(Boolean);
      const insertedOrders = await referenceDocuments.insertManualOrders(newOrders, uploadIds, req.user);
      insertedCount = newOrders.length;
      for (const order of insertedOrders) {
        await createOrderEditLog({
          reqUser: req.user,
          afterSnapshot: buildOrderEditLogSnapshot(order),
          itemHistoryOnly: true,
          extraRemarks: ["Order created manually."],
        });
      }

      try {
        await upsertItemsFromOrders(newOrders);
      } catch (itemSyncError) {
        console.error("Item sync after manual add failed:", {
          error: itemSyncError?.message || String(itemSyncError),
        });
      }

      const groups = new Map();
      for (const order of newOrders) {
        const key = `${order.order_id}__${order.brand}__${normalizeLooseString(order.vendor)}`;
        groups.set(key, {
          order_id: order.order_id,
          brand: order.brand,
          vendor: order.vendor,
        });
      }

      const uniqueGroups = [...groups.values()];
      const concurrency = 5;
      for (let i = 0; i < uniqueGroups.length; i += concurrency) {
        const batch = uniqueGroups.slice(i, i + concurrency);
        await Promise.all(
          batch.map(async (group) => {
            try {
              await syncOrderGroup(group);
            } catch (syncErr) {
              console.error(
                "Google Calendar sync failed for manual order group:",
                {
                  group,
                  error: syncErr?.message || String(syncErr),
                },
              );
            }
          }),
        );
      }
    }

    const remarks = [];
    if (duplicateEntries.length > 0) {
      remarks.push(
        `${duplicateEntries.length} row(s) were skipped due to duplicates, missing fields, missing description for new item codes, invalid quantity, or invalid dates.`,
      );
    }

    const uploadLog = await UploadLog.create({
      ...uploadMeta,
      total_rows_received: totalRowsReceived,
      total_rows_unique: totalRowsUnique,
      inserted_item_rows: insertedCount,
      duplicate_count: duplicateEntries.length,
      duplicate_entries: duplicateEntries,
      uploaded_brands: uploadedBrands,
      uploaded_vendors: uploadedVendors,
      total_distinct_orders_uploaded: totalDistinctOrdersUploaded,
      vendor_summaries: vendorSummaries,
      conflicts: [],
      remarks,
      status: "success",
    });

    const hasInsertions = newOrders.length > 0;
    const hasDuplicates = duplicateEntries.length > 0;
    const responseMessage = hasInsertions
      ? hasDuplicates
        ? "Orders added with duplicates skipped"
        : "Orders added successfully"
      : "No new orders to add";

    return res.status(hasInsertions ? 201 : 200).json({
      message: responseMessage,
      inserted_count: insertedCount,
      duplicate_count: duplicateEntries.length,
      duplicate_entries: duplicateEntries,
      total_distinct_orders_uploaded: totalDistinctOrdersUploaded,
      vendor_summaries: vendorSummaries,
      upload_log_id: uploadLog?._id || null,
    });
  } catch (error) {
    console.error("Manual order add failed:", error);

    try {
      await UploadLog.create({
        ...uploadMeta,
        total_rows_received: totalRowsReceived,
        total_rows_unique: totalRowsUnique,
        inserted_item_rows: insertedCount,
        duplicate_count: duplicateEntries.length,
        duplicate_entries: duplicateEntries,
        uploaded_brands: uploadedBrands,
        uploaded_vendors: uploadedVendors,
        total_distinct_orders_uploaded: totalDistinctOrdersUploaded,
        vendor_summaries: vendorSummaries,
        conflicts: [],
        remarks: [],
        status: "failed",
        error_message: error?.message || String(error),
      });
    } catch (uploadLogError) {
      console.error("Manual upload log save failed:", {
        error: uploadLogError?.message || String(uploadLogError),
      });
    }

    const isDocumentError = typeof error?.code === "string" &&
      (error.code.startsWith("REFERENCE_") || error.code === "MANUAL_PO_CHANGED");
    return res.status(error?.statusCode || 500).json({
      message: isDocumentError ? error.message : "Manual order add failed",
      error: error.message,
      ...(isDocumentError ? { code: error.code } : {}),
    });
  }
};

exports.rectifyPdfOrders = async (req, res) => {
  try {
    const brandInput = normalizeRectifyText(req.body?.brand);
    const vendorInput = normalizeRectifyText(req.body?.vendor);
    const shouldApplyChanges = parseBooleanInput(req.body?.apply_changes, true);

    let selectedRowsPayload = null;
    if (Array.isArray(req.body?.selected_rows)) {
      selectedRowsPayload = req.body.selected_rows;
    } else {
      const selectedRowsRaw = String(req.body?.selected_rows || "").trim();
      if (selectedRowsRaw) {
        try {
          const parsed = JSON.parse(selectedRowsRaw);
          if (Array.isArray(parsed)) {
            selectedRowsPayload = parsed;
          } else {
            return res
              .status(400)
              .json({ message: "selected_rows must be an array" });
          }
        } catch {
          return res
            .status(400)
            .json({ message: "selected_rows must be valid JSON array" });
        }
      }
    }

    if (Array.isArray(selectedRowsPayload) && selectedRowsPayload.length > 0) {
      const invalidEntries = [];
      const candidateRows = [];

      for (let index = 0; index < selectedRowsPayload.length; index += 1) {
        const normalizedRow = normalizeRectifiedSelectionRow(
          selectedRowsPayload[index],
          { brand: brandInput, vendor: vendorInput },
        );

        if (!normalizedRow.order_id || !normalizedRow.item_code) {
          invalidEntries.push({
            row_index: index + 1,
            reason: "missing_order_or_item_code",
            source: selectedRowsPayload[index],
          });
          continue;
        }

        if (!normalizedRow.brand || !normalizedRow.vendor) {
          invalidEntries.push({
            row_index: index + 1,
            reason: "missing_brand_or_vendor",
            source: selectedRowsPayload[index],
          });
          continue;
        }

        if (
          !normalizedRow.order_date ||
          !Number.isFinite(Number(normalizedRow.quantity)) ||
          Number(normalizedRow.quantity) <= 0
        ) {
          invalidEntries.push({
            row_index: index + 1,
            reason: normalizedRow.order_date ? "invalid_quantity" : "invalid_order_date",
            source: selectedRowsPayload[index],
          });
          continue;
        }
        assertUserDataAccess(req.user, {
          brands: [normalizedRow.brand],
          vendors: [normalizedRow.vendor],
        });
        candidateRows.push(normalizedRow);
      }

      const mergedSelection = mergeRectifyDuplicateRows(candidateRows);
      await assertBrandVendorAssociations(
        candidateRows.map((row) => ({ brand: row.brand, vendor: row.vendor })),
      );
      let dedupedRows = mergedSelection.rows;
      const duplicateInSelectionCount = mergedSelection.merged_input_rows;

      if (dedupedRows.length === 0) {
        return res.status(400).json({
          message: "No valid selected rows were provided",
          invalid_entries: invalidEntries.slice(0, 100),
        });
      }

      const existingOrders = await Order.find(
        applyDataAccessMatch(
          {
            ...ACTIVE_ORDER_MATCH,
            $or: dedupedRows.map((row) => ({
              order_id: row.order_id,
              "item.item_code": row.item_code,
            })),
          },
          req.user,
        ),
      )
        .select(
          "_id order_id item brand vendor quantity ETD order_date shipment qc_record",
        )
        .sort({ updatedAt: -1, createdAt: -1 })
        .lean();

      const existingByKey = new Map();
      for (const existingOrder of existingOrders) {
        const key = makeRectifyKey(
          existingOrder?.order_id,
          existingOrder?.item?.item_code,
        );
        if (!existingByKey.has(key)) {
          existingByKey.set(key, existingOrder);
        }
      }
      dedupedRows = await hydrateRectifyRowsWithFallbackDescriptions({
        rows: dedupedRows,
        existingByKey,
        user: req.user,
      });

      const rowsEligibleForApply = dedupedRows.filter(
        (row) => normalizeRectifyChangeType(row?.change_type) !== "closed",
      );

      let applySummary = {
        inserted_count: 0,
        updated_count: 0,
        quantity_skipped_count: 0,
        skipped_closed_count: dedupedRows.length - rowsEligibleForApply.length,
        warnings: [],
      };

      if (shouldApplyChanges && rowsEligibleForApply.length > 0) {
        applySummary = await applyRectifiedOrderRows({
          rows: rowsEligibleForApply,
          existingByKey,
          reqUser: req.user,
        });
        applySummary.skipped_closed_count =
          dedupedRows.length - rowsEligibleForApply.length;
      }

      const fallbackBrand =
        brandInput || normalizeRectifyText(dedupedRows[0]?.brand || "");
      const fallbackVendor =
        vendorInput || normalizeRectifyText(dedupedRows[0]?.vendor || "");

      const uploadLogId = shouldApplyChanges
        ? await createRectifyUploadLog({
            reqUser: req.user,
            brand: fallbackBrand,
            vendor: fallbackVendor,
            sourceFilename:
              normalizeRectifyText(req.body?.source_filename) ||
              "rectify_selection",
            sourceSizeBytes: 0,
            totalRowsReceived: selectedRowsPayload.length,
            totalRowsUnique: dedupedRows.length,
            invalidEntries,
            duplicateInPdfCount: duplicateInSelectionCount,
            rowsEligibleForApply,
            changedRows: dedupedRows,
            applySummary,
          })
        : null;

      const newCount = dedupedRows.filter(
        (row) => normalizeRectifyChangeType(row?.change_type) === "new",
      ).length;
      const modifiedCount = dedupedRows.filter(
        (row) => normalizeRectifyChangeType(row?.change_type) === "modified",
      ).length;
      const closedCount = dedupedRows.filter(
        (row) => normalizeRectifyChangeType(row?.change_type) === "closed",
      ).length;
      const unchangedCount = dedupedRows.filter(
        (row) => normalizeRectifyChangeType(row?.change_type) === "unchanged",
      ).length;

      return res.status(200).json({
        success: true,
        message: shouldApplyChanges
          ? "Checked rows updated in DB"
          : "Selected rows validated",
        summary: {
          extracted_rows: selectedRowsPayload.length,
          valid_rows: dedupedRows.length,
          invalid_rows: invalidEntries.length,
          duplicate_keys_in_pdf: duplicateInSelectionCount,
          merged_input_rows: duplicateInSelectionCount,
          merged_row_groups: mergedSelection.merged_row_groups,
          unchanged_rows: unchangedCount,
          changed_rows: dedupedRows.length - unchangedCount,
          new_rows: newCount,
          modified_rows: modifiedCount,
          closed_rows: closedCount,
        },
        apply: {
          applied: shouldApplyChanges,
          ...applySummary,
        },
        upload_log_id: uploadLogId,
        changed_rows_data: buildRectifyRowsForResponse(dedupedRows),
        invalid_entries: invalidEntries.slice(0, 100),
      });
    }

    if (!req.file) {
      return res.status(400).json({ message: "PDF file is required" });
    }

    if (!brandInput) {
      return res.status(400).json({ message: "brand is required" });
    }
    if (!vendorInput) {
      return res.status(400).json({ message: "vendor is required" });
    }
    assertUserDataAccess(req.user, {
      brands: [brandInput],
      vendors: [vendorInput],
    });
    await assertBrandVendorAssociations([
      { brand: brandInput, vendor: vendorInput },
    ]);

    const isPdfFile =
      String(req.file?.mimetype || "")
        .toLowerCase()
        .includes("pdf") ||
      String(req.file?.originalname || "")
        .toLowerCase()
        .endsWith(".pdf");
    if (!isPdfFile) {
      return res.status(400).json({ message: "Only PDF files are supported" });
    }

    const sourceFileStorage = await uploadSourceFileToWasabi(
      req.file,
      "orders/rectify-pdf",
    );
    const pdfBuffer = req.file.buffer;
    const extractedRows = extractTableRowsFromPdfBuffer(pdfBuffer);

    const invalidEntries = [];
    const candidateRows = [];
    const presentPdfKeys = new Set();

    for (let index = 0; index < extractedRows.length; index += 1) {
      const normalizedRow = normalizeRectifiedPdfRow(extractedRows[index], {
        brand: brandInput,
        vendor: vendorInput,
      });

      if (!normalizedRow.item_code) continue;

      if (!normalizedRow.order_id || !normalizedRow.item_code) {
        invalidEntries.push({
          row_index: index + 1,
          reason: "missing_order_or_item_code",
          source: extractedRows[index],
        });
        continue;
      }

      const key = makeRectifyKey(
        normalizedRow.order_id,
        normalizedRow.item_code,
      );
      presentPdfKeys.add(key);

      if (
        !normalizedRow.order_date ||
        !Number.isFinite(Number(normalizedRow.quantity)) ||
        Number(normalizedRow.quantity) <= 0
      ) {
        invalidEntries.push({
          row_index: index + 1,
          reason: normalizedRow.order_date ? "invalid_quantity" : "invalid_order_date",
          source: extractedRows[index],
        });
        continue;
      }
      candidateRows.push(normalizedRow);
    }

    const mergedPdfRows = mergeRectifyDuplicateRows(candidateRows);
    let dedupedRows = mergedPdfRows.rows;
    const duplicateInPdfCount = mergedPdfRows.merged_input_rows;

    const { existingByKey, openOrdersByKey } =
      await loadExistingOrdersForBrandVendorPairs(
        [{ brand: brandInput, vendor: vendorInput }],
        req.user,
      );
    dedupedRows = await hydrateRectifyRowsWithFallbackDescriptions({
      rows: dedupedRows,
      existingByKey,
      user: req.user,
    });

    const changedRows = [];
    const unchangedRows = [];
    let unchangedCount = 0;
    let newCount = 0;
    let modifiedCount = 0;
    let closedCount = 0;

    for (const row of dedupedRows) {
      const key = makeRectifyKey(row.order_id, row.item_code);
      const existing = existingByKey.get(key);

      if (!existing) {
        newCount += 1;
        changedRows.push({
          ...row,
          change_type: "new",
          changed_fields: ["new_order"],
          ...getExistingOrderPreviewMeta(null),
        });
        continue;
      }

      const changedFields = getRectifiedChangedFields(row, existing);
      if (changedFields.length === 0) {
        unchangedCount += 1;
        unchangedRows.push({
          ...row,
          change_type: "unchanged",
          changed_fields: [],
          ...getExistingOrderPreviewMeta(existing),
        });
        continue;
      }

      modifiedCount += 1;
      changedRows.push({
        ...row,
        change_type: "modified",
        changed_fields: changedFields,
        ...getExistingOrderPreviewMeta(existing),
      });
    }

    const previewRows = [...unchangedRows, ...changedRows];

    for (const [openKey, openOrder] of openOrdersByKey.entries()) {
      if (presentPdfKeys.has(openKey)) continue;

      const openQuantity = computeRectifyOpenQuantity(openOrder);
      if (!Number.isFinite(openQuantity) || openQuantity <= 0) continue;

      closedCount += 1;
      previewRows.push({
        order_id: normalizeOrderKey(openOrder?.order_id),
        item_code: normalizeRectifyText(openOrder?.item?.item_code),
        description: normalizeRectifyText(openOrder?.item?.description),
        brand: normalizeRectifyText(openOrder?.brand),
        vendor: normalizeRectifyText(openOrder?.vendor),
        quantity: openQuantity,
        ETD:
          openOrder?.ETD ||
          deriveRectifyDefaultEtd(openOrder?.order_date) ||
          null,
        order_date: openOrder?.order_date || null,
        change_type: "closed",
        changed_fields: ["missing_in_pdf"],
        ...getExistingOrderPreviewMeta(openOrder),
        source: {
          refer: "",
          raw_quantity: "",
        },
      });
    }

    const workbookBuffer = buildRectifyWorkbookBuffer(previewRows);
    const sanitizeFileNamePart = (value) =>
      String(value || "")
        .replace(/[<>:"/\\|?*\x00-\x1F]/g, " ")
        .replace(/\s+/g, " ")
        .trim();
    const safeBrandForFile = sanitizeFileNamePart(brandInput) || "Brand";
    const safeVendorForFile = sanitizeFileNamePart(vendorInput) || "Vendor";
    const outputFileName = `${safeBrandForFile} + ${safeVendorForFile}_rectified.xlsx`;

    let applySummary = {
      inserted_count: 0,
      updated_count: 0,
      quantity_skipped_count: 0,
      skipped_closed_count: 0,
      warnings: [],
    };

    const rowsEligibleForApply = changedRows.filter(
      (row) => row?.change_type !== "closed",
    );
    applySummary.skipped_closed_count =
      previewRows.length - unchangedRows.length - rowsEligibleForApply.length;

    if (shouldApplyChanges && rowsEligibleForApply.length > 0) {
      applySummary = await applyRectifiedOrderRows({
        rows: rowsEligibleForApply,
        existingByKey,
        reqUser: req.user,
      });
      applySummary.skipped_closed_count =
        previewRows.length - unchangedRows.length - rowsEligibleForApply.length;
    }

    const uploadLogId = shouldApplyChanges
      ? await createRectifyUploadLog({
          reqUser: req.user,
          brand: brandInput,
          vendor: vendorInput,
          sourceFilename: String(
            req.file?.originalname || "rectify_pdf",
          ).trim(),
          sourceSizeBytes: Number(req.file?.size || 0),
          totalRowsReceived: extractedRows.length,
          totalRowsUnique: dedupedRows.length,
          invalidEntries,
          duplicateInPdfCount,
          rowsEligibleForApply,
          changedRows,
          applySummary,
        })
      : null;

    const message =
      changedRows.length === 0
        ? "No new or modified entries found in this PDF"
        : shouldApplyChanges
          ? "PDF rectified, changed entries exported, and DB updates processed"
          : "PDF rectified and changed entries exported";

    return res.status(200).json({
      success: true,
      message,
      summary: {
        extracted_rows: extractedRows.length,
        valid_rows: dedupedRows.length,
        invalid_rows: invalidEntries.length,
        duplicate_keys_in_pdf: duplicateInPdfCount,
        merged_input_rows: duplicateInPdfCount,
        merged_row_groups: mergedPdfRows.merged_row_groups,
        unchanged_rows: unchangedCount,
        changed_rows: changedRows.length,
        new_rows: newCount,
        modified_rows: modifiedCount,
        closed_rows: closedCount,
      },
      apply: {
        applied: shouldApplyChanges,
        ...applySummary,
      },
      upload_log_id: uploadLogId,
      file_name: outputFileName,
      file_base64: workbookBuffer.toString("base64"),
      changed_rows_data: buildRectifyRowsForResponse([
        ...previewRows,
        ...buildRectifyReviewRows(invalidEntries, {
          brand: brandInput,
          vendor: vendorInput,
        }),
      ]),
      invalid_entries: invalidEntries.slice(0, 100),
    });
  } catch (error) {
    console.error("Rectify PDF Error:", error);
    return res.status(error?.statusCode || 500).json({
      success: false,
      message: "Failed to rectify PDF",
      error: error?.message || String(error),
    });
  }
};

exports.getUploadLogs = async (req, res) => {
  try {
    const page = parsePositiveInt(req.query.page, 1);
    const limit = Math.min(100, parsePositiveInt(req.query.limit, 20));
    const skip = (page - 1) * limit;

    const brand = normalizeFilterValue(req.query.brand);
    const vendor = normalizeFilterValue(req.query.vendor);
    const status = normalizeFilterValue(req.query.status);
    const orderId = normalizeFilterValue(
      req.query.order_id ?? req.query.orderId,
    );

    const match = {
      source_filename: { $nin: ["order_edit", "order_edit_archive"] },
    };

    if (brand) {
      match.uploaded_brands = brand;
    }

    if (vendor) {
      Object.assign(
        match,
        buildVendorsArrayFilter({
          field: "uploaded_vendors",
          vendorId: vendor,
          vendorName: vendor,
        }),
      );
    }

    if (status) {
      match.status = status;
    }

    if (orderId) {
      const escaped = escapeRegex(orderId);
      match.$or = [
        {
          "vendor_summaries.uploaded_order_ids": {
            $regex: escaped,
            $options: "i",
          },
        },
        {
          "vendor_summaries.items_per_order.order_id": {
            $regex: escaped,
            $options: "i",
          },
        },
        {
          "conflicts.order_id": {
            $regex: escaped,
            $options: "i",
          },
        },
      ];
    }

    const scopedMatch = applyDataAccessMatch(match, req.user, {
      brandFields: [
        "vendor_summaries.brand",
        "conflicts.brand",
        "uploaded_brands",
      ],
      vendorFields: [
        "vendor_summaries.vendor",
        "conflicts.vendor",
        "uploaded_vendors",
      ],
    });

    const [logs, totalRecords, statusesRaw, statusCountsRaw] =
      await Promise.all([
        UploadLog.find(scopedMatch)
          .sort({ createdAt: -1 })
          .skip(skip)
          .limit(limit)
          .lean(),
        UploadLog.countDocuments(scopedMatch),
        UploadLog.distinct("status", scopedMatch),
        UploadLog.aggregate([
          { $match: scopedMatch },
          {
            $group: {
              _id: "$status",
              count: { $sum: 1 },
            },
          },
        ]),
      ]);

    const summary = {
      total: totalRecords,
      success: 0,
      success_with_conflicts: 0,
      failed: 0,
    };

    statusCountsRaw.forEach((entry) => {
      const key = String(entry?._id || "").trim();
      if (!key) return;
      if (Object.prototype.hasOwnProperty.call(summary, key)) {
        summary[key] = Number(entry?.count || 0);
      }
    });

    const restrictLogDetails =
      hasDataAccessFilter(req.user) || getUserBrandScope(req.user) !== "all";
    const serializedLogs = logs.map((log) => {
      const vendorSummaries = (
        Array.isArray(log?.vendor_summaries) ? log.vendor_summaries : []
      )
        .filter((entry) =>
          isUserAllowedData(req.user, {
            brands: [entry?.brand],
            vendors: [entry?.vendor],
          }),
        )
        .map((entry) => ({
          ...entry,
          vendor: normalizeLooseString(entry?.vendor),
        }));
      const conflicts = (Array.isArray(log?.conflicts) ? log.conflicts : [])
        .filter((entry) =>
          isUserAllowedData(req.user, {
            brands: [entry?.brand],
            vendors: [entry?.vendor],
          }),
        )
        .map((entry) => ({
          ...entry,
          vendor: normalizeLooseString(entry?.vendor),
        }));

      return {
        ...log,
        uploaded_brands: restrictLogDetails
          ? normalizeDistinctValues([
              ...vendorSummaries.map((entry) => entry.brand),
              ...conflicts.map((entry) => entry.brand),
            ])
          : normalizeDistinctValues(log?.uploaded_brands),
        uploaded_vendors: restrictLogDetails
          ? normalizeVendorDisplayList([
              ...vendorSummaries.map((entry) => entry.vendor),
              ...conflicts.map((entry) => entry.vendor),
            ])
          : normalizeVendorDisplayList(log?.uploaded_vendors),
        vendor_summaries: vendorSummaries,
        conflicts,
        duplicate_entries: restrictLogDetails ? [] : log?.duplicate_entries,
      };
    });

    return res.status(200).json({
      success: true,
      data: serializedLogs,
      pagination: {
        page,
        limit,
        totalPages: Math.max(1, Math.ceil(totalRecords / limit)),
        totalRecords,
      },
      filters: {
        brands: normalizeDistinctValues(
          serializedLogs.flatMap((log) => log.uploaded_brands),
        ),
        vendors: normalizeVendorDisplayList(
          serializedLogs.flatMap((log) => log.uploaded_vendors),
        ),
        statuses: normalizeDistinctValues(statusesRaw),
      },
      summary,
    });
  } catch (error) {
    console.error("Get Upload Logs Error:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to fetch upload logs",
      error: error?.message || String(error),
    });
  }
};

exports.getOrderEditLogs = async (req, res) => {
  try {
    const page = parsePositiveInt(req.query.page, 1);
    const limit = Math.min(100, parsePositiveInt(req.query.limit, 20));
    const skip = (page - 1) * limit;

    const brand = normalizeFilterValue(req.query.brand);
    const vendor = normalizeFilterValue(req.query.vendor);
    const orderId = normalizeFilterValue(
      req.query.order_id ?? req.query.orderId,
    );
    const operationType = normalizeFilterValue(
      req.query.operation_type ?? req.query.operationType,
    );

    const match = {};

    if (brand) {
      match.brand = brand;
    }

    if (vendor) {
      Object.assign(
        match,
        buildVendorFilter({
          field: "vendor",
          vendorId: vendor,
          vendorName: vendor,
        }),
      );
    }

    if (orderId) {
      const escaped = escapeRegex(orderId);
      match.order_id = { $regex: escaped, $options: "i" };
    }

    if (
      operationType &&
      ["order_edit", "order_edit_archive"].includes(operationType)
    ) {
      match.operation_type = operationType;
    }

    const scopedMatch = applyDataAccessMatch(match, req.user, {
      brandFields: ["brand"],
      vendorFields: ["vendor"],
    });

    const [
      logs,
      totalRecords,
      brandsRaw,
      vendorsRaw,
      operationsRaw,
      totalsRaw,
    ] = await Promise.all([
      OrderEditLog.find(scopedMatch)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      OrderEditLog.countDocuments(scopedMatch),
      OrderEditLog.distinct("brand", scopedMatch),
      OrderEditLog.distinct("vendor", scopedMatch),
      OrderEditLog.distinct("operation_type", scopedMatch),
      OrderEditLog.aggregate([
        { $match: scopedMatch },
        {
          $group: {
            _id: null,
            total_logs: { $sum: 1 },
            total_field_changes: { $sum: "$changed_fields_count" },
          },
        },
      ]),
    ]);

    const totals =
      Array.isArray(totalsRaw) && totalsRaw.length > 0 ? totalsRaw[0] : null;

    return res.status(200).json({
      success: true,
      data: logs.map((log) => ({
        ...log,
        vendor: normalizeLooseString(log?.vendor),
      })),
      pagination: {
        page,
        limit,
        totalPages: Math.max(1, Math.ceil(totalRecords / limit)),
        totalRecords,
      },
      filters: {
        brands: normalizeDistinctValues(brandsRaw),
        vendors: normalizeVendorDisplayList(vendorsRaw),
        operation_types: normalizeDistinctValues(operationsRaw),
      },
      summary: {
        total_logs: Number(totals?.total_logs || 0),
        total_field_changes: Number(totals?.total_field_changes || 0),
      },
    });
  } catch (error) {
    console.error("Get Order Edit Logs Error:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to fetch order edit logs",
      error: error?.message || String(error),
    });
  }
};

// Get Orders (Pagination + Sorting)
exports.getOrders = async (req, res) => {
  try {
    const { page = 1, limit = 20, brand } = req.query;

    const skip = (page - 1) * limit;
    const match = { ...ACTIVE_ORDER_MATCH };
    if (brand) {
      match.brand = brand;
    }
    const scopedMatch = applyDataAccessMatch(match, req.user);

    const orders = await Order.find(scopedMatch)
      .populate({
        path: "qc_record",
        populate: [
          {
            path: "inspector",
            select: "name role",
          },
          {
            path: "inspection_record",
            select: "inspection_date requested_date status checked passed createdAt",
          },
        ],
      })
      .sort({ order_id: -1 })
      .skip(skip)
      .limit(Number(limit));

    const total = await Order.countDocuments(scopedMatch);

    res.json({
      data: orders.map((orderEntry) => {
        const orderDoc =
          typeof orderEntry?.toObject === "function"
            ? orderEntry.toObject()
            : orderEntry;
        return {
          ...orderDoc,
          status: deriveOrderStatus({ orderEntry: orderDoc }),
        };
      }),
      pagination: {
        page: Number(page),
        totalPages: Math.ceil(total / limit),
        totalRecords: total,
      },
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: err.message });
  }
};

exports.getPoStatusReport = async (req, res) => {
  try {
    const selectedBrand = normalizeFilterValue(req.query.brand);
    const selectedVendor = normalizeFilterValue(req.query.vendor);
    const selectedStatus = normalizePoStatusReportStatus(req.query.status);
    const activeMatch = applyDataAccessMatch(ACTIVE_ORDER_MATCH, req.user);
    const reportMatch = { ...ACTIVE_ORDER_MATCH };

    if (selectedBrand) {
      reportMatch.brand = selectedBrand;
    }
    if (selectedVendor) {
      Object.assign(
        reportMatch,
        buildVendorFilter({
          field: "vendor",
          vendorId: selectedVendor,
          vendorName: selectedVendor,
        }),
      );
    }
    const scopedReportMatch = applyDataAccessMatch(reportMatch, req.user);

    const [brandOptionsRaw, vendorOptionsRaw, reportOrdersRaw] =
      await Promise.all([
        Order.distinct("brand", activeMatch),
        Order.distinct("vendor", activeMatch),
        Order.find(scopedReportMatch)
          .select(
            "_id brand vendor order_id status quantity order_date ETD revised_ETD item qc_record shipment total_po_cbm",
          )
          .populate({
            path: "qc_record",
            select: "quantities request_history",
          })
          .lean(),
      ]);

    const poEntryMap = new Map();

    for (const orderEntry of reportOrdersRaw) {
      const vendorName =
        normalizeLooseString(orderEntry?.vendor || "") || "N/A";
      const brandName = normalizeLooseString(orderEntry?.brand || "") || "N/A";
      const orderId = normalizeOrderKey(orderEntry?.order_id || "") || "N/A";
      const effectiveEtd = resolveEffectiveOrderEtdDate(orderEntry);
      const poKey = buildDelayedPoGroupKey({
        orderId,
        brand: brandName,
        vendor: vendorName,
      });

      if (!poEntryMap.has(poKey)) {
        poEntryMap.set(poKey, {
          key: poKey,
          vendor: vendorName,
          brand: brandName,
          order_id: orderId,
          order_date: orderEntry?.order_date || null,
          effective_etd: effectiveEtd || null,
          item_counts: createPoStatusCounts(),
          status_items: [],
          inspected_items: [],
        });
      }

      const poEntry = poEntryMap.get(poKey);
      poEntry.order_date = resolveEarlierDate(
        poEntry.order_date,
        orderEntry?.order_date,
      );
      poEntry.effective_etd = resolveLaterDate(
        poEntry.effective_etd,
        effectiveEtd,
      );

      const tooltipItem = buildPoStatusTooltipItem(orderEntry);
      incrementPoStatusCounts(poEntry.item_counts, tooltipItem.status);
      poEntry.status_items.push(tooltipItem);

      if (!isPendingOrderStatus(tooltipItem.status)) {
        poEntry.inspected_items.push({ ...tooltipItem });
      }
    }

    const allPoEntries = Array.from(poEntryMap.values()).map((poEntry) => {
      const statusItems = Array.isArray(poEntry.status_items)
        ? [...poEntry.status_items]
        : [];
      const inspectedItems = Array.isArray(poEntry.inspected_items)
        ? [...poEntry.inspected_items]
        : [];
      statusItems.sort((left, right) => {
        const leftStatus = normalizeLooseString(
          left?.status || "",
        ).toLowerCase();
        const rightStatus = normalizeLooseString(
          right?.status || "",
        ).toLowerCase();
        const leftStatusRank = ORDER_STATUS_SEQUENCE.findIndex(
          (status) => status.toLowerCase() === leftStatus,
        );
        const rightStatusRank = ORDER_STATUS_SEQUENCE.findIndex(
          (status) => status.toLowerCase() === rightStatus,
        );
        if (leftStatusRank !== rightStatusRank) {
          return leftStatusRank - rightStatusRank;
        }

        const leftItemCode = normalizeLooseString(left?.item_code || "");
        const rightItemCode = normalizeLooseString(right?.item_code || "");
        return leftItemCode.localeCompare(rightItemCode, undefined, {
          numeric: true,
          sensitivity: "base",
        });
      });
      inspectedItems.sort((left, right) => {
        const leftStatus = normalizeLooseString(
          left?.status || "",
        ).toLowerCase();
        const rightStatus = normalizeLooseString(
          right?.status || "",
        ).toLowerCase();
        const leftStatusRank = ORDER_STATUS_SEQUENCE.findIndex(
          (status) => status.toLowerCase() === leftStatus,
        );
        const rightStatusRank = ORDER_STATUS_SEQUENCE.findIndex(
          (status) => status.toLowerCase() === rightStatus,
        );
        if (leftStatusRank !== rightStatusRank) {
          return leftStatusRank - rightStatusRank;
        }

        const leftItemCode = normalizeLooseString(left?.item_code || "");
        const rightItemCode = normalizeLooseString(right?.item_code || "");
        return leftItemCode.localeCompare(rightItemCode, undefined, {
          numeric: true,
          sensitivity: "base",
        });
      });

      return {
        ...poEntry,
        item_counts: { ...poEntry.item_counts },
        status_items: statusItems,
        inspected_items: inspectedItems,
        total_items_count:
          getPoOpenItemsCount(poEntry.item_counts) +
          getPoProgressedItemsCount(poEntry.item_counts),
        open_items_count: getPoOpenItemsCount(poEntry.item_counts),
        progressed_items_count: getPoProgressedItemsCount(poEntry.item_counts),
      };
    });

    const filteredPoEntries = allPoEntries
      .filter((poEntry) => {
        const openItemsCount = getPoOpenItemsCount(poEntry.item_counts);
        const progressedItemsCount = getPoProgressedItemsCount(
          poEntry.item_counts,
        );
        const shippedItemsCount = Number(poEntry?.item_counts?.shipped || 0);
        const totalItemsCount = Number(poEntry?.total_items_count || 0);

        if (selectedStatus === "Inspection Done") {
          return (
            openItemsCount === 0 &&
            progressedItemsCount > 0 &&
            shippedItemsCount < totalItemsCount
          );
        }

        return openItemsCount > 0 && progressedItemsCount > 0;
      })
      .sort((left, right) => {
        const leftVendor = normalizeLooseString(left?.vendor || "N/A");
        const rightVendor = normalizeLooseString(right?.vendor || "N/A");
        const vendorComparison = leftVendor.localeCompare(
          rightVendor,
          undefined,
          {
            sensitivity: "base",
          },
        );
        if (vendorComparison !== 0) return vendorComparison;

        const leftBrand = normalizeLooseString(left?.brand || "N/A");
        const rightBrand = normalizeLooseString(right?.brand || "N/A");
        const brandComparison = leftBrand.localeCompare(rightBrand, undefined, {
          sensitivity: "base",
        });
        if (brandComparison !== 0) return brandComparison;

        const leftOrderId = normalizeLooseString(left?.order_id || "");
        const rightOrderId = normalizeLooseString(right?.order_id || "");
        return leftOrderId.localeCompare(rightOrderId, undefined, {
          numeric: true,
          sensitivity: "base",
        });
      });

    const vendorsMap = new Map();
    const summaryCounts = createPoStatusCounts();

    for (const poEntry of filteredPoEntries) {
      const vendorName = normalizeLooseString(poEntry?.vendor || "") || "N/A";

      if (!vendorsMap.has(vendorName)) {
        vendorsMap.set(vendorName, {
          vendor: vendorName,
          po_count: 0,
          status_counts: createPoStatusCounts(),
          pos: [],
        });
      }

      const vendorEntry = vendorsMap.get(vendorName);
      vendorEntry.po_count += 1;
      sumPoStatusCounts(vendorEntry.status_counts, poEntry.item_counts);
      vendorEntry.pos.push(poEntry);

      sumPoStatusCounts(summaryCounts, poEntry.item_counts);
    }

    const vendors = Array.from(vendorsMap.values());

    return res.status(200).json({
      success: true,
      filters: {
        brand: selectedBrand || "",
        vendor: selectedVendor || "",
        status: selectedStatus,
        brand_options: normalizeDistinctValues(brandOptionsRaw),
        vendor_options: normalizeVendorDisplayList(vendorOptionsRaw),
        status_options: [...PO_STATUS_REPORT_STATUS_OPTIONS],
      },
      summary: {
        vendors_count: vendors.length,
        po_count: filteredPoEntries.length,
        pending_count: summaryCounts.pending,
        under_inspection_count: summaryCounts.under_inspection,
        inspection_done_count: summaryCounts.inspection_done,
        partially_shipped_count: summaryCounts.partially_shipped,
        shipped_count: summaryCounts.shipped,
        open_items_count: getPoOpenItemsCount(summaryCounts),
        progressed_items_count: getPoProgressedItemsCount(summaryCounts),
      },
      vendors,
    });
  } catch (error) {
    console.error("PO Status Report Error:", error);
    return res.status(500).json({
      message: error?.message || "Failed to fetch PO status report",
    });
  }
};

// Get Order by ID
exports.getOrderById = async (req, res) => {
  try {
    const orders = await Order.find(
      applyDataAccessMatch(
        {
          ...ACTIVE_ORDER_MATCH,
          order_id: req.params.id,
        },
        req.user,
      ),
    )
      .populate({
        path: "qc_record",
        select:
          "quantities request_history request_date request_type inspection_record inspector",
        populate: [
          {
            path: "inspector",
            select: "name role",
          },
          {
            path: "inspection_record",
            select:
              "request_history_id requested_date inspection_date status checked passed createdAt inspector",
          },
        ],
      })
      .lean();

    if (!Array.isArray(orders) || orders.length === 0) {
      return res.status(404).json({ error: "Not found" });
    }

    const itemCodes = [
      ...new Set(
        orders
          .map((orderRow) => normalizeLooseString(orderRow?.item?.item_code))
          .filter(Boolean),
      ),
    ];
    const itemDocs =
      itemCodes.length > 0
        ? await Item.find(
            applyDataAccessMatch({ code: { $in: itemCodes } }, req.user, {
              brandFields: ["brand", "brand_name", "brands"],
              vendorFields: ["vendors"],
            }),
          )
            .select(
              [
                "code",
                "cbm",
                ITEM_DESCRIPTION_HISTORY_FIELDS,
                "update_history.changed_fields",
                "update_history.before.inspected_box_sizes",
                "update_history.after.inspected_box_sizes",
                "update_history.metadata.qc_id",
                "inspected_item_sizes",
                "inspected_item_LBH",
                "inspected_item_top_LBH",
                "inspected_item_bottom_LBH",
                "inspected_box_sizes",
                "inspected_box_mode",
                "inspected_box_LBH",
                "inspected_box_top_LBH",
                "inspected_box_bottom_LBH",
                "inspected_top_LBH",
                "inspected_bottom_LBH",
                "pis_item_sizes",
                "pis_item_LBH",
                "pis_item_top_LBH",
                "pis_item_bottom_LBH",
                "pis_box_sizes",
                "pis_box_mode",
                "pis_box_LBH",
                "pis_box_top_LBH",
                "pis_box_bottom_LBH",
              ].join(" "),
            )
            .lean()
        : [];
    const itemMap = new Map(
      itemDocs.map((itemDoc) => [
        normalizeLooseString(itemDoc?.code).toLowerCase(),
        itemDoc,
      ]),
    );

    const sourceQcIdByItem = new Map([...itemMap].map(([code, item]) => [code, getInspectedBoxSourceQcId(item)]));
    const sourceQcIds = [...new Set([...sourceQcIdByItem.values()].filter(Boolean))];
    const sourceQcs = sourceQcIds.length > 0
      ? await QC.find(applyDataAccessMatch({ _id: { $in: sourceQcIds } }, req.user, {
          brandFields: ["order_meta.brand"],
          vendorFields: ["order_meta.vendor"],
        })).select("order_meta.order_id").lean()
      : [];
    const sourcePoByQcId = new Map(sourceQcs.map((qc) => [String(qc._id), qc.order_meta?.order_id]));

    const enrichedOrders = orders.map((orderRow) => {
      const itemCodeKey = normalizeLooseString(
        orderRow?.item?.item_code,
      ).toLowerCase();
      const itemDoc = itemMap.get(itemCodeKey) || null;
      const storedPoCbm = toPositiveCbmNumber(orderRow?.total_po_cbm);
      const cbmSummary = resolveOrderRowCbmSummaryWithStoredFallback({
        itemDoc,
        quantity: orderRow?.quantity,
        storedTotalCbm: storedPoCbm,
        orderEntry: orderRow,
        preferInspected: true,
      });
      if (cbmSummary.packing?.source === "inspected_box") {
        cbmSummary.packing.source_po = sourcePoByQcId.get(sourceQcIdByItem.get(itemCodeKey)) || null;
      }
      const shippedCbm = (
        Array.isArray(orderRow?.shipment) ? orderRow.shipment : []
      ).reduce(
        (sum, shipmentEntry) =>
          sum +
          resolveShipmentRowCbm({
            itemDoc,
            orderQuantity: orderRow?.quantity,
            storedPoCbm,
            shipmentQuantity: shipmentEntry?.quantity,
            orderEntry: orderRow,
            preferInspected: true,
          }),
        0,
      );
      const storedDescription = orderRow?.item?.description;
      return {
        ...orderRow,
        item_display_description: getItemDescriptionCorrections(itemDoc, storedDescription).length
          ? itemDoc.description
          : storedDescription,
        status: deriveOrderStatus({ orderEntry: orderRow }),
        cbm_summary: cbmSummary,
        pending_cbm: toRoundedCbmValue(
          Math.max(0, Number(cbmSummary?.total || 0) - shippedCbm),
        ),
      };
    });

    res.status(200).json(enrichedOrders);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

exports.getOrderItemHistory = async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.isObjectIdOrHexString(id)) {
      return res.status(400).json({ message: "Invalid order row" });
    }

    const order = await Order.findOne(applyDataAccessMatch({
      ...ACTIVE_ORDER_MATCH,
      _id: id,
    }, req.user)).select("order_id item brand vendor createdAt").lean();
    if (!order) {
      return res.status(404).json({ message: "Order row not found" });
    }

    return res.status(200).json({ success: true, data: await getOrderItemHistory(order, req.user) });
  } catch (error) {
    console.error("Get Order Item History Error:", error);
    return res.status(500).json({ message: "Failed to fetch order item history" });
  }
};

exports.getRevisedEtdHistory = async (req, res) => {
  try {
    const orderId = normalizeOrderKey(req.query.order_id ?? req.query.orderId);
    const itemCode = String(
      req.query.item_code ?? req.query.itemCode ?? "",
    ).trim();

    if (!orderId) {
      return res.status(400).json({
        success: false,
        message: "order_id is required",
      });
    }

    const match = {
      ...ACTIVE_ORDER_MATCH,
      order_id: {
        $regex: `^${escapeRegex(orderId)}$`,
        $options: "i",
      },
    };

    if (itemCode) {
      match["item.item_code"] = {
        $regex: `^${escapeRegex(itemCode)}$`,
        $options: "i",
      };
    }

    const orders = await Order.find(applyDataAccessMatch(match, req.user))
      .select(
        "order_id item revised_ETD revised_etd_history updatedAt createdAt",
      )
      .sort({ "item.item_code": 1, updatedAt: -1 })
      .lean();

    const items = (Array.isArray(orders) ? orders : []).map((orderDoc) => ({
      id: String(orderDoc?._id || ""),
      order_id: String(orderDoc?.order_id || "").trim(),
      item_code: String(orderDoc?.item?.item_code || "").trim(),
      description: String(orderDoc?.item?.description || "").trim(),
      current_revised_etd: orderDoc?.revised_ETD || null,
      history: getOrderRevisedEtdHistoryEntries(orderDoc),
    }));

    return res.status(200).json({
      success: true,
      order_id: orderId,
      item_code: itemCode,
      items,
      total_entries: items.reduce(
        (sum, entry) =>
          sum + (Array.isArray(entry?.history) ? entry.history.length : 0),
        0,
      ),
    });
  } catch (error) {
    console.error("Get Revised ETD History Error:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to fetch revised ETD history",
      error: error.message,
    });
  }
};

exports.getVendorSummaryByBrand = async (req, res) => {
  try {
    const { brand } = req.params;
    const country = normalizeFilterValue(req.query?.country);
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const dataset = await buildPoBucketDataset({
      brand,
      country,
      poBucket: "all",
      sortBy: "order_date",
      sortOrder: "desc",
      user: req.user,
    });

    const vendorMap = new Map();

    for (const row of dataset.rows) {
      const vendorName = normalizeLooseString(row?.vendor) || "N/A";
      const vendorKey = normalizeVendorKey(vendorName);
      if (!vendorMap.has(vendorKey)) {
        vendorMap.set(vendorKey, {
          vendor: vendorName,
          orders: new Set(),
          delayedOrders: new Set(),
          pendingOrders: new Set(),
          packedOrders: new Set(),
          partialShippedOrders: new Set(),
          shippedOrders: new Set(),
          onTimeOrders: new Set(),
          totalShippingPendingCbm: 0,
          totalPackingPendingCbm: 0,
        });
      }

      const vendorEntry = vendorMap.get(vendorKey);
      const orderId = normalizeOrderKey(row?.order_id) || row?.order_id;
      const totalStatus = normalizeOrderStatus(row?.totalStatus) || "Pending";
      const effectiveEtd = parseDateLike(row?.effective_ETD);
      const isActiveOrder = totalStatus !== "Shipped";
      const isDelayEligible = DELAY_ELIGIBLE_STATUSES.has(totalStatus);

      vendorEntry.orders.add(orderId);
      vendorEntry.totalShippingPendingCbm += Number(
        row?.total_shipping_pending_cbm || 0,
      );
      vendorEntry.totalPackingPendingCbm += Number(
        row?.total_packing_pending_cbm || 0,
      );

      if (
        Number(row?.total_quantity || 0) > 0 &&
        Number(row?.total_pending_inspection_quantity || 0) <= 0 &&
        Number(row?.total_shipped_quantity || 0) <= 0
      ) {
        vendorEntry.packedOrders.add(orderId);
      }

      if (
        ["Pending", "Under Inspection", "Inspection Done"].includes(totalStatus)
      ) {
        vendorEntry.pendingOrders.add(orderId);
      } else if (totalStatus === "Partial Shipped") {
        vendorEntry.partialShippedOrders.add(orderId);
      } else if (totalStatus === "Shipped") {
        vendorEntry.shippedOrders.add(orderId);
      }

      if (
        isActiveOrder &&
        effectiveEtd instanceof Date &&
        !Number.isNaN(effectiveEtd.getTime())
      ) {
        if (effectiveEtd.getTime() < today.getTime()) {
          if (isDelayEligible) {
            vendorEntry.delayedOrders.add(orderId);
          }
        } else {
          vendorEntry.onTimeOrders.add(orderId);
        }
      }
    }

    const result = Array.from(vendorMap.values())
      .map((entry) => ({
        vendor: entry.vendor,
        orders: [...entry.orders],
        delayedOrders: [...entry.delayedOrders],
        totalOrders: entry.orders.size,
        totalDelayedOrders: entry.delayedOrders.size,
        totalPending: entry.pendingOrders.size,
        totalPacked: entry.packedOrders.size,
        totalPartialShipped: entry.partialShippedOrders.size,
        totalShipped: entry.shippedOrders.size,
        totalOnTime: entry.onTimeOrders.size,
        totalShippingPendingCbm: toRoundedCbmValue(
          entry.totalShippingPendingCbm,
        ),
        totalPackingPendingCbm: toRoundedCbmValue(
          entry.totalPackingPendingCbm,
        ),
      }))
      .sort((left, right) => {
        const delayedCompare =
          Number(right?.totalDelayedOrders || 0) -
          Number(left?.totalDelayedOrders || 0);
        if (delayedCompare !== 0) return delayedCompare;
        return normalizeLooseString(left?.vendor).localeCompare(
          normalizeLooseString(right?.vendor),
        );
      });

    if (!result.length && !country) {
      return res.status(404).json({
        message: "No vendors found for this brand",
      });
    }

    res.status(200).json({
      message: "Distinct vendor orders retrieved successfully",
      data: result,
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};
exports.getEtdCalendarOrders = async (req, res) => {
  try {
    const range = resolveEtdCalendarRange(req.query?.start, req.query?.end);
    if (!range) {
      return res.status(400).json({
        message: "start and end must be valid, ordered YYYY-MM-DD dates",
      });
    }

    const baseMatch = combineMongoMatches(
      buildOrderListMatch({
        brand: req.query?.brand,
        includeVendor: false,
        includeStatus: false,
        user: req.user,
      }),
      await buildVendorCountryMatch(req.query?.country),
    );
    const candidateRows = await Order.find(
      combineMongoMatches(baseMatch, buildEffectiveEtdCalendarMatch(range)),
    )
      .select("_id order_id brand vendor")
      .lean();
    const candidateGroupKeys = new Set(
      candidateRows.map(buildEtdCalendarGroupKey),
    );
    const candidateOrderIds = [
      ...new Set(
        candidateRows
          .map((orderEntry) => normalizeLooseString(orderEntry?.order_id))
          .filter(Boolean),
      ),
    ];

    if (candidateOrderIds.length === 0) {
      return res.status(200).json({ success: true, count: 0, data: [] });
    }

    const groupMatch = combineMongoMatches(baseMatch, {
      order_id: { $in: candidateOrderIds },
    });
    const groupRows = await Order.find(groupMatch)
      .select("_id order_id brand vendor ETD revised_ETD status item.item_code quantity total_po_cbm shipment.stuffing_date")
      .lean();
    const itemCodes = [...new Set(
      groupRows.map((row) => normalizeLooseString(row?.item?.item_code)).filter(Boolean),
    )];
    const itemDocs = itemCodes.length > 0
      ? await Item.find(applyDataAccessMatch({ code: { $in: itemCodes } }, req.user, {
          brandFields: ["brand", "brand_name", "brands"],
          vendorFields: ["vendors"],
        }))
          .select("code cbm inspected_item_sizes inspected_box_sizes inspected_box_mode pis_item_sizes pis_box_sizes pis_box_mode")
          .lean()
      : [];
    const itemMap = new Map(
      itemDocs.map((item) => [normalizeLooseString(item.code).toLowerCase(), item]),
    );
    const data = buildEtdCalendarRows(groupRows, {
      candidateGroupKeys,
      range,
      itemMap,
    });

    return res.status(200).json({ success: true, count: data.length, data });
  } catch (error) {
    console.error("Get ETD Calendar Orders Error:", error);
    return res.status(500).json({ message: "Failed to load PO ETD calendar" });
  }
};

exports.getTodayEtdOrdersByBrand = async (req, res) => {
  try {
    const brand = normalizeFilterValue(req.params.brand ?? req.query.brand);
    const normalizedSortToken = normalizeFilterValue(req.query.sort);
    const rawSortBy = normalizeFilterValue(
      req.query.sort_by ?? req.query.sortBy,
    );
    const sortTokenDirection = String(normalizedSortToken || "").startsWith("-")
      ? "desc"
      : String(normalizedSortToken || "").startsWith("+")
        ? "asc"
        : null;
    const normalizedSortKey = String(
      rawSortBy ||
        String(normalizedSortToken || "").replace(/^[+-]/, "") ||
        "ETD",
    )
      .trim()
      .replace(/[^a-zA-Z0-9_]/g, "")
      .toLowerCase();
    const sortAliases = {
      po: "order_id",
      order: "order_id",
      orderid: "order_id",
      order_id: "order_id",
      etd: "ETD",
      date: "ETD",
    };
    const sortBy = sortAliases[normalizedSortKey] || "ETD";

    const explicitSortOrder = String(
      req.query.sort_order ?? req.query.sortOrder ?? "",
    )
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
    const clientDayRange = resolveClientDayRange(
      req.query.date,
      req.query.tz_offset_minutes ?? req.query.tzOffset ?? req.query.tz_offset,
    );
    let dayStart;
    let dayEnd;
    if (clientDayRange) {
      dayStart = clientDayRange.dayStart;
      dayEnd = clientDayRange.dayEnd;
    } else {
      dayStart = new Date();
      dayStart.setHours(0, 0, 0, 0);
      dayEnd = new Date(dayStart);
      dayEnd.setDate(dayEnd.getDate() + 1);
    }

    const dataset = await buildPoBucketDataset({
      brand,
      country: req.query.country,
      poBucket: "all",
      sortBy,
      sortOrder,
      user: req.user,
    });

    const resolveTodaySortValue = (row, key) => {
      if (key === "order_id") {
        return normalizeOrderKey(row?.order_id || "") || "";
      }

      if (key === "ETD") {
        const parsedDate = parseDateLike(row?.ETD);
        return parsedDate ? parsedDate.getTime() : 0;
      }

      return parseDateLike(row?.order_date)?.getTime() || 0;
    };

    const compareTodayValues = (leftValue, rightValue) => {
      if (typeof leftValue === "number" || typeof rightValue === "number") {
        return Number(leftValue || 0) - Number(rightValue || 0);
      }

      return String(leftValue || "").localeCompare(
        String(rightValue || ""),
        undefined,
        { numeric: true },
      );
    };

    const data = dataset.rows
      .filter((row) => {
        const etdDate = parseDateLike(row?.ETD);
        if (!(etdDate instanceof Date) || Number.isNaN(etdDate.getTime())) {
          return false;
        }

        return (
          etdDate.getTime() >= dayStart.getTime() &&
          etdDate.getTime() < dayEnd.getTime()
        );
      })
      .map((row) => ({
        order_id: row.order_id,
        brand: row.brand,
        vendor: row.vendor,
        ETD: row.ETD,
        revised_ETD: row.revised_ETD,
        effective_ETD: row.effective_ETD,
        itemCount: Number(row?.items || 0),
        status: row.totalStatus,
        inspectionDoneCount: Number(row?.status_counts?.inspection_done || 0),
        partialShippedCount: Number(row?.status_counts?.partially_shipped || 0),
        shippedCount: Number(row?.status_counts?.shipped || 0),
        pendingCount: Number(row?.status_counts?.pending || 0),
        underInspectionCount: Number(row?.status_counts?.under_inspection || 0),
        latestUpdatedAt:
          row.latest_shipment_date ||
          row.last_inspected_date ||
          row.order_date ||
          null,
        order_date: row.order_date,
      }))
      .sort((left, right) => {
        const primaryComparison = compareTodayValues(
          resolveTodaySortValue(left, sortBy),
          resolveTodaySortValue(right, sortBy),
        );
        if (primaryComparison !== 0) {
          return primaryComparison * sortDirection;
        }

        const orderCompare = String(left?.order_id || "").localeCompare(
          String(right?.order_id || ""),
          undefined,
          { numeric: true },
        );
        if (orderCompare !== 0) return orderCompare;

        return (
          (parseDateLike(right?.latestUpdatedAt)?.getTime() || 0) -
          (parseDateLike(left?.latestUpdatedAt)?.getTime() || 0)
        );
      })
      .map(({ order_date, ...row }) => row);

    return res.status(200).json({
      success: true,
      count: data.length,
      data,
      sort: {
        sort_by: sortBy,
        sort_order: sortOrder,
      },
    });
  } catch (error) {
    console.error("Get Today ETD Orders By Brand Error:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to fetch today's ETD orders list",
      error: error.message,
    });
  }
};

const respondWithOrdersByBrandAndStatus = async (req, res, exportOrderIds = null, format = "pdf") => {
  try {
    const normalizeFilterValue = (value) => {
      if (value === undefined || value === null) return null;
      const cleaned = String(value).trim();
      if (!cleaned) return null;
      const lowered = cleaned.toLowerCase();
      if (lowered === "all" || lowered === "undefined" || lowered === "null") {
        return null;
      }
      return cleaned;
    };

    const brand = normalizeFilterValue(req.query.brand ?? req.params.brand);
    const vendor = normalizeFilterValue(req.query.vendor ?? req.params.vendor);
    const status = normalizeFilterValue(req.query.status ?? req.params.status);
    const { isDelayed } = req.query;
    const normalizedSortToken = normalizeFilterValue(req.query.sort);
    const rawSortBy = normalizeFilterValue(
      req.query.sort_by ?? req.query.sortBy,
    );
    const sortTokenDirection = String(normalizedSortToken || "").startsWith("-")
      ? "desc"
      : String(normalizedSortToken || "").startsWith("+")
        ? "asc"
        : null;
    const normalizedSortKey = String(
      rawSortBy ||
        String(normalizedSortToken || "").replace(/^[+-]/, "") ||
        "order_date",
    )
      .trim()
      .replace(/[^a-zA-Z0-9_]/g, "")
      .toLowerCase();
    const sortAliases = {
      po: "order_id",
      order: "order_id",
      orderid: "order_id",
      order_id: "order_id",
      orderdate: "order_date",
      order_date: "order_date",
      etd: "ETD",
      revisedetd: "revised_ETD",
      revised_etd: "revised_ETD",
      totalcbm: "total_cbm",
      total_cbm: "total_cbm",
      cbm: "total_cbm",
      date: "order_date",
    };
    const sortBy = sortAliases[normalizedSortKey] || "order_date";
    const explicitSortOrder = String(
      req.query.sort_order ?? req.query.sortOrder ?? "",
    )
      .trim()
      .toLowerCase();
    let sortOrder = sortBy === "order_id" ? "asc" : "desc";
    if (sortTokenDirection) {
      sortOrder = sortTokenDirection;
    }
    if (explicitSortOrder === "asc" || explicitSortOrder === "desc") {
      sortOrder = explicitSortOrder;
    }
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const normalizedStatus = String(status || "")
      .trim()
      .toLowerCase();
    const isOnTimeStatus =
      normalizedStatus === "on-time" ||
      normalizedStatus === "on time" ||
      normalizedStatus === "ontime";
    const isPackedStatus = normalizedStatus === "packed";
    const isDelayedStatus = normalizedStatus === "delayed";
    const isDelayedFilter =
      String(isDelayed || "")
        .trim()
        .toLowerCase() === "true" || isDelayedStatus;
    const exactOrderStatus =
      ORDER_STATUS_SEQUENCE.find(
        (statusValue) => statusValue.toLowerCase() === normalizedStatus,
      ) || null;

    const dataset = await buildPoBucketDataset({
      brand,
      vendor,
      poBucket: "all",
      sortBy,
      sortOrder,
      user: req.user,
      includeItemDetails: true,
      includeShippingReadiness: !exportOrderIds,
      exportOrderIds,
    });

    const orders = dataset.rows.filter((row) => {
      const totalStatus = normalizeOrderStatus(row?.totalStatus) || "Pending";
      const effectiveEtd = parseDateLike(row?.effective_ETD);
      const hasEffectiveEtd =
        effectiveEtd instanceof Date && !Number.isNaN(effectiveEtd.getTime());

      if (normalizedStatus === "pending") {
        if (
          !["Pending", "Under Inspection", "Inspection Done"].includes(
            totalStatus,
          )
        ) {
          return false;
        }
      } else if (exactOrderStatus && totalStatus !== exactOrderStatus) {
        return false;
      }

      if (isPackedStatus) {
        return (
          Number(row?.total_quantity || 0) > 0 &&
          Number(row?.total_pending_inspection_quantity || 0) <= 0 &&
          Number(row?.total_shipped_quantity || 0) <= 0
        );
      }

      if (isOnTimeStatus) {
        return (
          totalStatus !== "Shipped" && hasEffectiveEtd && effectiveEtd >= today
        );
      }

      if (isDelayedFilter) {
        return (
          DELAY_ELIGIBLE_STATUSES.has(totalStatus) &&
          hasEffectiveEtd &&
          effectiveEtd < today
        );
      }

      return true;
    });

    if (exportOrderIds) {
      const ordersById = new Map(orders.map((order) => [normalizeOrderKey(order.order_id), order]));
      const selectedOrders = [...exportOrderIds].map((orderId) => ordersById.get(orderId));
      if (selectedOrders.some((order) => !order)) {
        return res.status(409).json({
          message: "Some selected orders are no longer in this list.",
        });
      }
      if (format === "xls") {
        const workbook = buildOrdersByBrandWorkbook(selectedOrders);
        return res.attachment("orders-by-brand.xls").send(workbook);
      }
      const pdf = await renderPdf(buildOrdersByBrandReport(selectedOrders, { brand, vendor }));
      return res.attachment("orders-by-brand.pdf").send(pdf);
    }

    const totalCbm = toRoundedCbmValue(
      orders.reduce((sum, row) => {
        const rowCbm =
          toPositiveCbmNumber(row?.total_cbm) ||
          toPositiveCbmNumber(row?.total_po_cbm) ||
          toPositiveCbmNumber(row?.top_po_cbm);
        return sum + rowCbm;
      }, 0),
    );

    return res.status(200).json({
      success: true,
      count: orders.length,
      data: orders,
      summary: {
        total_cbm: totalCbm,
        total_po_cbm: totalCbm,
      },
      sort: {
        sort_by: sortBy,
        sort_order: sortOrder,
      },
    });
  } catch (error) {
    const message = exportOrderIds ? "Failed to export selected orders" : "Failed to fetch orders";
    console.error(message, error);
    res.status(500).json({
      success: false,
      message,
      error: error.message,
    });
  }
};

exports.getOrdersByBrandAndStatus = (req, res) =>
  respondWithOrdersByBrandAndStatus(req, res);

exports.exportOrdersByBrandAndStatus = (req, res, format = "pdf") => {
  const orderIds = req.body?.order_ids;
  if (!Array.isArray(orderIds) || orderIds.length === 0 ||
      orderIds.some((id) => typeof id !== "string" || !id.trim())) {
    return res.status(400).json({ message: "Select at least one order to export." });
  }

  return respondWithOrdersByBrandAndStatus(req, res, new Set(orderIds.map(normalizeOrderKey)), format);
};

exports.getOrdersByFiltersDb = async (req, res) => {
  try {
    const brand = req.query.brand;
    const vendor = req.query.vendor;
    const country = req.query.country;
    const status = req.query.status;
    const order = req.query.order ?? req.query.order_id;
    const itemCode = req.query.item_code ?? req.query.itemCode;
    const poBucket = req.query.po_bucket ?? req.query.poBucket;

    const page = parsePositiveInt(req.query.page, 1);
    const limit = Math.min(200, parsePositiveInt(req.query.limit, 20));
    const skip = (page - 1) * limit;
    const normalizedSortToken = normalizeFilterValue(req.query.sort);
    const rawSortBy = normalizeFilterValue(
      req.query.sort_by ?? req.query.sortBy,
    );
    const sortTokenDirection = String(normalizedSortToken || "").startsWith("-")
      ? "desc"
      : String(normalizedSortToken || "").startsWith("+")
        ? "asc"
        : null;
    const normalizedSortKey = String(
      rawSortBy ||
        String(normalizedSortToken || "").replace(/^[+-]/, "") ||
        "order_date",
    )
      .trim()
      .replace(/[^a-zA-Z0-9_]/g, "")
      .toLowerCase();
    const sortAliases = {
      po: "order_id",
      order: "order_id",
      orderid: "order_id",
      order_id: "order_id",
      orderdate: "order_date",
      order_date: "order_date",
      etd: "ETD",
      totalcbm: "total_cbm",
      total_cbm: "total_cbm",
      cbm: "total_cbm",
      date: "order_date",
    };
    const sortBy = sortAliases[normalizedSortKey] || "order_date";
    const explicitSortOrder = String(
      req.query.sort_order ?? req.query.sortOrder ?? "",
    )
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
    const sortStage = {
      [sortBy]: sortDirection,
      ...(sortBy !== "order_date" ? { order_date: -1 } : {}),
      ...(sortBy !== "order_id" ? { order_id: 1 } : {}),
    };

    const dataset = await buildPoBucketDataset({
      brand,
      vendor,
      country,
      status,
      order,
      itemCode,
      poBucket,
      sortBy,
      sortOrder,
      user: req.user,
      includeShippingReadiness: normalizePoBucket(poBucket) === "all",
    });
    const totalRecords = dataset.rows.length;
    const data = dataset.rows.slice(skip, skip + limit);

    return res.status(200).json({
      success: true,
      data,
      pagination: {
        page,
        limit,
        totalPages: Math.max(1, Math.ceil(totalRecords / limit)),
        totalRecords,
      },
      sort: {
        sort_by: sortBy,
        sort_order: sortOrder,
      },
      filters: dataset.filters,
    });
  } catch (error) {
    console.error("Get Orders By Filters DB Error:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to fetch filtered orders",
      error: error.message,
    });
  }
};

exports.exportOrdersDb = async (req, res) => {
  try {
    const brand = req.query.brand;
    const vendor = req.query.vendor;
    const country = req.query.country;
    const status = req.query.status;
    const order = req.query.order ?? req.query.order_id;
    const itemCode = req.query.item_code ?? req.query.itemCode;
    const poBucket = req.query.po_bucket ?? req.query.poBucket;
    const orderDateFrom = req.query.order_date_from ?? req.query.orderDateFrom;
    const orderDateTo = req.query.order_date_to ?? req.query.orderDateTo;
    const etdFrom = req.query.etd_from ?? req.query.etdFrom;
    const etdTo = req.query.etd_to ?? req.query.etdTo;
    const tzOffsetValue =
      req.query.tz_offset_minutes ?? req.query.tzOffset ?? req.query.tz_offset;
    const exportFormat =
      String(req.query.format || "")
        .trim()
        .toLowerCase() === "csv"
        ? "csv"
        : "xlsx";

    const normalizedSortToken = normalizeFilterValue(req.query.sort);
    const rawSortBy = normalizeFilterValue(
      req.query.sort_by ?? req.query.sortBy,
    );
    const sortTokenDirection = String(normalizedSortToken || "").startsWith("-")
      ? "desc"
      : String(normalizedSortToken || "").startsWith("+")
        ? "asc"
        : null;
    const normalizedSortKey = String(
      rawSortBy ||
        String(normalizedSortToken || "").replace(/^[+-]/, "") ||
        "order_date",
    )
      .trim()
      .replace(/[^a-zA-Z0-9_]/g, "")
      .toLowerCase();
    const sortAliases = {
      po: "order_id",
      order: "order_id",
      orderid: "order_id",
      order_id: "order_id",
      orderdate: "order_date",
      order_date: "order_date",
      etd: "ETD",
      date: "order_date",
    };
    const sortBy = sortAliases[normalizedSortKey] || "order_date";
    const explicitSortOrder = String(
      req.query.sort_order ?? req.query.sortOrder ?? "",
    )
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
    const sortStage = {
      [sortBy]: sortDirection,
      ...(sortBy !== "order_date" ? { order_date: -1 } : {}),
      ...(sortBy !== "order_id" ? { order_id: 1 } : {}),
    };

    const orderDateRangeQuery = buildDateRangeQuery({
      fromValue: orderDateFrom,
      toValue: orderDateTo,
      tzOffsetValue,
      label: "Order date",
    });
    if (orderDateRangeQuery.error) {
      return res.status(400).json({
        success: false,
        message: orderDateRangeQuery.error,
      });
    }

    const etdRangeQuery = buildDateRangeQuery({
      fromValue: etdFrom,
      toValue: etdTo,
      tzOffsetValue,
      label: "ETD",
    });
    if (etdRangeQuery.error) {
      return res.status(400).json({
        success: false,
        message: etdRangeQuery.error,
      });
    }

    let orders = [];
    let itemMap;
    const hasPoBucket = Boolean(normalizeFilterValue(poBucket))
      || String(poBucket || "").trim().toLowerCase() === "all";

    if (hasPoBucket) {
      const dataset = await buildPoBucketDataset({
        brand,
        vendor,
        country,
        status,
        order,
        itemCode,
        poBucket,
        sortBy,
        sortOrder,
        orderDateRange: orderDateRangeQuery.range,
        etdRange: etdRangeQuery.range,
        user: req.user,
      });
      itemMap = dataset.itemMap;

      const visibleOrderIds = new Set(
        dataset.rows.map(
          (row) =>
            normalizeOrderKey(row?.order_id) ||
            normalizeLooseString(row?.order_id),
        ),
      );
      const visibleSourceOrderIds = [
        ...new Set(
          dataset.sourceOrders
            .filter((orderEntry) =>
              visibleOrderIds.has(
                normalizeOrderKey(orderEntry?.order_id) ||
                  normalizeLooseString(orderEntry?.order_id),
              ),
            )
            .map((orderEntry) => String(orderEntry?._id || "").trim())
            .filter((value) => mongoose.Types.ObjectId.isValid(value)),
        ),
      ];

      orders =
        visibleSourceOrderIds.length > 0
          ? await Order.find(
              applyDataAccessMatch(
                { _id: { $in: visibleSourceOrderIds } },
                req.user,
              ),
            )
              .select(
                "order_id brand vendor ETD order_date status quantity item shipment qc_record",
              )
              .populate({
                path: "qc_record",
                select:
                  "request_date request_type last_inspected_date item inspector cbm inspection_dates request_history inspection_record labels quantities remarks",
                populate: {
                  path: "inspector",
                  select: "name email role",
                },
              })
              .sort(sortStage)
              .lean()
          : [];
    } else {
      const matchStage = buildOrderListMatch({
        brand,
        vendor,
        status,
        order,
        itemCode,
        user: req.user,
      });

      if (orderDateRangeQuery.range) {
        matchStage.order_date = orderDateRangeQuery.range;
      }

      if (etdRangeQuery.range) {
        matchStage.ETD = etdRangeQuery.range;
      }

      orders = await Order.find(matchStage)
        .select(
          "order_id brand vendor ETD order_date status quantity item shipment qc_record",
        )
        .populate({
          path: "qc_record",
          select:
            "request_date request_type last_inspected_date item inspector cbm inspection_dates request_history inspection_record labels quantities remarks",
          populate: {
            path: "inspector",
            select: "name email role",
          },
        })
        .sort(sortStage)
        .lean();
      itemMap = mapItemsByCode(await findOrderItems(orders, req.user));
    }

    const measurements = buildMeasurementExport(orders.map((entry) =>
      itemMap.get(normalizeLooseString(entry?.item?.item_code).toLowerCase()),
    ));

    const toSafeNumber = (value) => {
      const parsed = Number(value);
      return Number.isFinite(parsed) ? parsed : 0;
    };

    const normalizeText = (value) => String(value ?? "").trim();

    const columns = [
      { key: "order_id", header: "Order ID", width: 9.28515625 },
      { key: "brand", header: "Brand", width: 6.85546875 },
      { key: "vendor", header: "Vendor", width: 9.28515625 },
      { key: "status", header: "Order Status", width: 16.28515625 },
      { key: "item_code", header: "Item Code", width: 10.85546875 },
      {
        key: "item_description",
        header: "Item Description",
        width: 60.28515625,
      },
      {
        key: "order_date",
        header: "Order Date",
        width: 11.85546875,
        numFmt: "mm-dd-yy",
      },
      { key: "etd", header: "ETD", width: 10.7109375 },
      { key: "order_quantity", header: "Order Quantity", width: 16.140625 },
      { key: "inspection_done", header: "Inspection Done", width: 17 },
      { key: "inspection_pending", header: "Inspection Pending", width: 20 },
      {
        key: "shipped_quantity",
        header: "Shipped Quantity",
        width: 18.5703125,
      },
      {
        key: "shipping_pending",
        header: "Shipping Pending",
        width: 18.42578125,
      },
      ...measurements.columns,
    ];

    const exportRows = orders.map((orderEntry, index) => {
      const qcRecord = orderEntry?.qc_record || null;
      const progress = deriveOrderProgress({ orderEntry, qcRecord });
      const orderQuantity = Math.max(0, toSafeNumber(progress.order_quantity));
      const shippedQuantity = Math.max(
        0,
        toSafeNumber(progress.shipped_quantity),
      );

      return {
        order_id: normalizeText(orderEntry?.order_id),
        brand: normalizeText(orderEntry?.brand),
        vendor: getVendorName(orderEntry?.vendor),
        status: normalizeText(progress.status),
        item_code: normalizeText(orderEntry?.item?.item_code),
        item_description: normalizeText(orderEntry?.item?.description),
        order_date: formatDateDDMMYYYY(orderEntry?.order_date, ""),
        etd: formatDateDDMMYYYY(orderEntry?.ETD, ""),
        order_quantity: orderQuantity,
        inspection_done: Math.max(0, toSafeNumber(progress.passed_quantity)),
        inspection_pending: Math.max(
          0,
          toSafeNumber(progress.pending_inspection_quantity),
        ),
        shipped_quantity: shippedQuantity,
        shipping_pending: Math.max(0, orderQuantity - shippedQuantity),
        ...measurements.rows[index],
      };
    });

    const headerRow = columns.map((column) => column.header);
    const dataRows = exportRows.map((row) =>
      columns.map((column) => row[column.key] ?? ""),
    );

    const fileDate = new Date().toISOString().slice(0, 10);
    const baseFileName = `orders-${fileDate}`;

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

    const workbook = new ExcelJS.Workbook();
    workbook.creator = "OMS";
    workbook.created = new Date();
    workbook.modified = new Date();
    const worksheet = workbook.addWorksheet("Sheet1", {
      properties: {
        defaultRowHeight: 15,
      },
      pageSetup: {
        margins: {
          left: 0.7,
          right: 0.7,
          top: 0.75,
          bottom: 0.75,
          header: 0.3,
          footer: 0.3,
        },
      },
      views: [
        {
          state: "normal",
          showGridLines: true,
          zoomScale: 100,
          zoomScaleNormal: 100,
        },
      ],
    });
    worksheet.columns = columns.map((column) => ({
      key: column.key,
      header: column.header,
      width: column.width,
      style: column.numFmt ? { numFmt: column.numFmt } : {},
    }));

    const headerFont = {
      name: "Calibri",
      family: 2,
      scheme: "minor",
      size: 12,
      bold: true,
      color: { argb: "FF000000" },
    };
    const bodyFont = {
      name: "Calibri",
      family: 2,
      scheme: "minor",
      size: 11,
      color: { argb: "FF000000" },
    };
    const centeredAlignment = { horizontal: "center" };

    const headerWorksheetRow = worksheet.getRow(1);
    headerWorksheetRow.height = 15.75;
    headerWorksheetRow.eachCell((cell) => {
      cell.font = headerFont;
      cell.alignment = centeredAlignment;
    });

    exportRows.forEach((row) => {
      const worksheetRow = worksheet.addRow(row);
      worksheetRow.eachCell((cell) => {
        cell.font = bodyFont;
        cell.alignment = centeredAlignment;
      });
    });

    const fileBuffer = await workbook.xlsx.writeBuffer();
    const fileName = `${baseFileName}.xlsx`;

    res.setHeader(
      "Content-Type",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    );
    res.setHeader("Content-Disposition", `attachment; filename="${fileName}"`);
    return res.status(200).send(fileBuffer);
  } catch (error) {
    console.error("Export Orders DB Error:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to export orders",
      error: error.message,
    });
  }
};

const buildDelayedPoReportDataset = async ({
  brand = "",
  vendor = "",
  etdRange = null,
  fromDate = "",
  toDate = "",
  includeDetails = false,
  user = null,
} = {}) => {
  const selectedBrand = normalizeFilterValue(brand) || "";
  const selectedVendor = normalizeFilterValue(vendor) || "";
  const todayUtc = toUtcDayStart(new Date());
  const normalizedFromDate = fromDate ? toISODateString(fromDate) : "";
  const normalizedToDate = toDate ? toISODateString(toDate) : "";
  const qcRecordPopulate = includeDetails
    ? {
        path: "qc_record",
        select:
          "request_date request_type item inspector cbm inspection_dates request_history inspection_record labels quantities remarks last_inspected_date",
        populate: {
          path: "inspector",
          select: "name email role",
        },
      }
    : {
        path: "qc_record",
        select:
          "quantities request_history last_inspected_date inspection_dates",
      };

  const orders = await Order.find(
    applyDataAccessMatch(ACTIVE_ORDER_MATCH, user),
  )
    .select(
      "order_id item brand vendor quantity status ETD revised_ETD order_date shipment qc_record",
    )
    .populate(qcRecordPopulate)
    .sort({ vendor: 1, brand: 1, order_id: 1, order_date: -1 })
    .lean();

  const groupedOrders = new Map();

  for (const orderEntry of orders) {
    const orderId =
      normalizeOrderKey(orderEntry?.order_id) ||
      normalizeLooseString(orderEntry?.order_id) ||
      "N/A";
    const vendorName = normalizeLooseString(orderEntry?.vendor) || "N/A";
    const brandName = normalizeLooseString(orderEntry?.brand) || "N/A";
    const groupKey = buildDelayedPoGroupKey({
      orderId,
      brand: brandName,
      vendor: vendorName,
    });

    if (!groupedOrders.has(groupKey)) {
      groupedOrders.set(groupKey, {
        order_id: orderId,
        brand: brandName,
        vendor: vendorName,
        order_date: null,
        etd: null,
        revised_etd: null,
        pending_count: 0,
        inspection_done_count: 0,
        shipped_count: 0,
        total_items: 0,
        total_quantity: 0,
        item_codes: new Set(),
        pending_item_codes: new Set(),
        inspection_done_item_codes: new Set(),
        shipped_item_codes: new Set(),
        last_shipment_date: null,
        last_inspected_date: null,
        item_details: [],
      });
    }

    const groupedEntry = groupedOrders.get(groupKey);
    const progress = deriveOrderProgress({ orderEntry });
    const status = progress.status;
    const itemCode = normalizeLooseString(orderEntry?.item?.item_code);
    const quantity = Math.max(
      0,
      Number(parseQuantityLike(orderEntry?.quantity) || 0),
    );
    const orderDate = parseDateLike(orderEntry?.order_date);
    const etdDate = parseDateLike(orderEntry?.ETD);
    const revisedEtdDate = parseDateLike(orderEntry?.revised_ETD);
    const latestShipmentDate = resolveLatestShipmentDate(orderEntry?.shipment);
    const latestInspectionDate = resolveLatestInspectionDate(
      orderEntry?.qc_record,
    );

    groupedEntry.order_date = resolveEarlierDate(
      groupedEntry.order_date,
      orderDate,
    );
    groupedEntry.etd = resolveEarlierDate(groupedEntry.etd, etdDate);
    groupedEntry.revised_etd = resolveEarlierDate(
      groupedEntry.revised_etd,
      revisedEtdDate,
    );
    groupedEntry.last_shipment_date = resolveLaterDate(
      groupedEntry.last_shipment_date,
      latestShipmentDate,
    );
    groupedEntry.last_inspected_date = resolveLaterDate(
      groupedEntry.last_inspected_date,
      latestInspectionDate,
    );
    groupedEntry.total_items += 1;
    groupedEntry.total_quantity += quantity;

    if (itemCode) {
      groupedEntry.item_codes.add(itemCode);
    }

    if (isShippedLikeOrderStatus(status)) {
      groupedEntry.shipped_count += 1;
      if (itemCode) {
        groupedEntry.shipped_item_codes.add(itemCode);
      }
    } else if (isInspectionDoneOrderStatus(status)) {
      groupedEntry.inspection_done_count += 1;
      if (itemCode) {
        groupedEntry.inspection_done_item_codes.add(itemCode);
      }
    } else if (isPendingOrderStatus(status)) {
      groupedEntry.pending_count += 1;
      if (itemCode) {
        groupedEntry.pending_item_codes.add(itemCode);
      }
    } else {
      groupedEntry.pending_count += 1;
      if (itemCode) {
        groupedEntry.pending_item_codes.add(itemCode);
      }
    }

    if (includeDetails) {
      groupedEntry.item_details.push(
        buildDelayedPoItemDetail({
          orderEntry,
          progress,
          status,
        }),
      );
    }
  }

  const allRows = Array.from(groupedOrders.values())
    .map((groupedEntry) => {
      const originalEtd = groupedEntry.etd;
      if (!originalEtd || !todayUtc) {
        return null;
      }

      const hasOpenItems =
        groupedEntry.pending_count > 0 ||
        groupedEntry.inspection_done_count > 0;
      const isFullyShipped =
        groupedEntry.pending_count === 0 &&
        groupedEntry.inspection_done_count === 0 &&
        groupedEntry.shipped_count > 0;
      const etdCrossed = originalEtd.getTime() < todayUtc.getTime();
      const isWithinSelectedEtdWindow =
        !etdRange ||
        ((!etdRange.$gte || originalEtd.getTime() >= etdRange.$gte.getTime()) &&
          (!etdRange.$lt || originalEtd.getTime() < etdRange.$lt.getTime()));

      if (
        isFullyShipped ||
        !(hasOpenItems && etdCrossed) ||
        !isWithinSelectedEtdWindow
      ) {
        return null;
      }

      const delayDays = Math.max(0, diffUtcDays(todayUtc, originalEtd));
      const lastProgress = resolveDelayedPoLastProgress(groupedEntry);
      const itemDetails = includeDetails
        ? groupedEntry.item_details.map((detail) => ({
            ...detail,
            po_delay_days: delayDays,
            po_last_progress: lastProgress.display,
            po_last_progress_type: lastProgress.type,
          }))
        : [];

      return {
        order_id: groupedEntry.order_id,
        brand: groupedEntry.brand,
        vendor: groupedEntry.vendor,
        order_date: toISODateString(groupedEntry.order_date),
        etd: toISODateString(groupedEntry.etd),
        revised_etd: toISODateString(groupedEntry.revised_etd),
        delay_days: delayDays,
        pending_count: groupedEntry.pending_count,
        inspection_done_count: groupedEntry.inspection_done_count,
        shipped_count: groupedEntry.shipped_count,
        total_items: groupedEntry.total_items,
        total_quantity: groupedEntry.total_quantity,
        item_codes: Array.from(groupedEntry.item_codes).sort((a, b) =>
          a.localeCompare(b),
        ),
        pending_item_codes: Array.from(groupedEntry.pending_item_codes).sort(
          (a, b) => a.localeCompare(b),
        ),
        inspection_done_item_codes: Array.from(
          groupedEntry.inspection_done_item_codes,
        ).sort((a, b) => a.localeCompare(b)),
        shipped_item_codes: Array.from(groupedEntry.shipped_item_codes).sort(
          (a, b) => a.localeCompare(b),
        ),
        last_shipment_date: toISODateString(groupedEntry.last_shipment_date),
        last_inspected_date: toISODateString(groupedEntry.last_inspected_date),
        last_progress: lastProgress.display,
        last_progress_type: lastProgress.type,
        last_progress_value: lastProgress.value,
        ...(includeDetails ? { item_details: itemDetails } : {}),
      };
    })
    .filter(Boolean)
    .sort((left, right) => {
      const vendorCompare = normalizeLooseString(left?.vendor).localeCompare(
        normalizeLooseString(right?.vendor),
      );
      if (vendorCompare !== 0) return vendorCompare;

      const delayCompare =
        Number(right?.delay_days || 0) - Number(left?.delay_days || 0);
      if (delayCompare !== 0) return delayCompare;

      const etdCompare =
        (parseDateLike(left?.etd)?.getTime() || 0) -
        (parseDateLike(right?.etd)?.getTime() || 0);
      if (etdCompare !== 0) return etdCompare;

      return String(left?.order_id || "").localeCompare(
        String(right?.order_id || ""),
      );
    });

  const brandOptions = normalizeDistinctValues(
    allRows.map((row) => row?.brand || ""),
  );
  const vendorOptions = normalizeDistinctValues(
    allRows.map((row) => row?.vendor || ""),
  );

  const filteredRows = allRows.filter((row) => {
    if (selectedBrand && row?.brand !== selectedBrand) return false;
    if (selectedVendor && row?.vendor !== selectedVendor) return false;
    return true;
  });

  const vendorMap = new Map();
  let totalDelayDays = 0;
  let totalPendingCount = 0;
  let totalInspectionDoneCount = 0;
  let totalShippedCount = 0;

  for (const row of filteredRows) {
    const vendorKey = normalizeVendorKey(row?.vendor);
    if (!vendorMap.has(vendorKey)) {
      vendorMap.set(vendorKey, {
        vendor: row.vendor,
        brands: new Set(),
        delayed_po_count: 0,
        pending_count: 0,
        inspection_done_count: 0,
        shipped_count: 0,
        total_delay_days: 0,
        rows: [],
      });
    }

    const vendorEntry = vendorMap.get(vendorKey);
    vendorEntry.brands.add(row.brand);
    vendorEntry.delayed_po_count += 1;
    vendorEntry.pending_count += Number(row.pending_count || 0);
    vendorEntry.inspection_done_count += Number(row.inspection_done_count || 0);
    vendorEntry.shipped_count += Number(row.shipped_count || 0);
    vendorEntry.total_delay_days += Number(row.delay_days || 0);
    vendorEntry.rows.push(row);

    totalDelayDays += Number(row.delay_days || 0);
    totalPendingCount += Number(row.pending_count || 0);
    totalInspectionDoneCount += Number(row.inspection_done_count || 0);
    totalShippedCount += Number(row.shipped_count || 0);
  }

  const vendors = Array.from(vendorMap.values())
    .map((vendorEntry) => ({
      vendor: vendorEntry.vendor,
      brands: Array.from(vendorEntry.brands).sort((a, b) =>
        String(a || "").localeCompare(String(b || "")),
      ),
      delayed_po_count: vendorEntry.delayed_po_count,
      pending_count: vendorEntry.pending_count,
      inspection_done_count: vendorEntry.inspection_done_count,
      shipped_count: vendorEntry.shipped_count,
      total_delay_days: vendorEntry.total_delay_days,
      average_delay_days:
        vendorEntry.delayed_po_count > 0
          ? Number(
              (
                vendorEntry.total_delay_days / vendorEntry.delayed_po_count
              ).toFixed(2),
            )
          : 0,
      rows: vendorEntry.rows,
    }))
    .sort((left, right) =>
      normalizeLooseString(left?.vendor).localeCompare(
        normalizeLooseString(right?.vendor),
      ),
    );

  return {
    filters: {
      brand: selectedBrand,
      vendor: selectedVendor,
      brand_options: brandOptions,
      vendor_options: vendorOptions,
      from_date: normalizedFromDate,
      to_date: normalizedToDate,
      report_date: toISODateString(todayUtc),
    },
    summary: {
      delayed_po_count: filteredRows.length,
      vendors_count: vendors.length,
      pending_count: totalPendingCount,
      inspection_done_count: totalInspectionDoneCount,
      shipped_count: totalShippedCount,
      total_delay_days: totalDelayDays,
      average_delay_days:
        filteredRows.length > 0
          ? Number((totalDelayDays / filteredRows.length).toFixed(2))
          : 0,
    },
    vendors,
    rows: filteredRows,
  };
};

const resolveDelayedPoReportFilterParams = (req = {}) => {
  const fromDate =
    req.query.from_date ??
    req.query.fromDate ??
    req.query.start_date ??
    req.query.startDate;
  const toDate =
    req.query.to_date ??
    req.query.toDate ??
    req.query.end_date ??
    req.query.endDate;

  const etdRangeResult = buildDateRangeQuery({
    fromValue: fromDate,
    toValue: toDate,
    tzOffsetValue: req.query.tz_offset ?? req.query.tzOffset,
    label: "ETD",
  });

  if (etdRangeResult.error) {
    return { error: etdRangeResult.error };
  }

  return {
    brand: req.query.brand,
    vendor: req.query.vendor,
    fromDate,
    toDate,
    etdRange: etdRangeResult.range,
  };
};

const buildReformedDelayedPoReportDataset = async ({
  brands = [],
  vendor = "",
  orderId = "",
  fromDate = "",
  user = null,
} = {}) => {
  const selectedBrands = normalizeFilterValues(brands);
  const selectedBrandKeys = new Set(
    selectedBrands.map((brandValue) => normalizeBrandKey(brandValue)),
  );
  const selectedVendor = normalizeFilterValue(vendor);
  const selectedOrderId = normalizeFilterValue(orderId);
  const reportDateUtc = resolveReportReferenceDate(fromDate);

  const orders = await Order.find(
    applyDataAccessMatch(ACTIVE_ORDER_MATCH, user),
  )
    .select(
      "order_id item brand vendor quantity shipment qc_record order_date ETD revised_ETD",
    )
    .populate({
      path: "qc_record",
      select: "quantities request_history last_inspected_date inspection_dates inspection_record",
      populate: {
        path: "inspection_record",
        select: "inspection_date requested_date status checked passed createdAt",
      },
    })
    .sort({ order_date: -1, order_id: 1, "item.item_code": 1 })
    .lean();

  const poGroups = new Map();

  (Array.isArray(orders) ? orders : []).forEach((orderEntry) => {
    const orderIdValue = normalizeOrderKey(orderEntry?.order_id) || "N/A";
    const brandValue = normalizeLooseString(orderEntry?.brand) || "N/A";
    const vendorValue = normalizeLooseString(orderEntry?.vendor) || "N/A";
    const poKey = [
      orderIdValue,
      normalizeBrandKey(brandValue),
      normalizeVendorKey(vendorValue),
    ].join("__");
    const progress = deriveOrderProgress({ orderEntry });
    const originalEtd = parseDateLike(orderEntry?.ETD);
    const effectiveEtd = resolveEffectiveOrderEtdDate(orderEntry);

    if (!poGroups.has(poKey)) {
      poGroups.set(poKey, {
        order_id: orderIdValue,
        brand: brandValue,
        vendor: vendorValue,
        effective_etd: effectiveEtd,
        has_pending_quantity: false,
        total_order_quantity: 0,
        total_shipped_quantity: 0,
        total_inspected_quantity: 0,
        total_passed_quantity: 0,
        total_pending_quantity: 0,
        last_inspected_date: null,
        rows: [],
      });
    }

    const group = poGroups.get(poKey);
    group.effective_etd = resolveEarlierDate(group.effective_etd, effectiveEtd);
    group.has_pending_quantity =
      group.has_pending_quantity ||
      Math.max(
        0,
        Number(progress?.order_quantity || 0) -
          Number(progress?.shipped_quantity || 0),
      ) > 0;
    group.total_order_quantity += Number(progress?.order_quantity || 0);
    group.total_shipped_quantity += Number(progress?.shipped_quantity || 0);
    group.total_inspected_quantity += Number(progress?.passed_quantity || 0);
    group.total_passed_quantity += Number(
      progress?.inspected_unshipped_quantity || 0,
    );
    group.total_pending_quantity += Number(
      progress?.pending_inspection_quantity || 0,
    );
    group.last_inspected_date = resolveLaterDate(
      group.last_inspected_date,
      resolveLatestInspectionDate(orderEntry?.qc_record),
    );
    group.rows.push({
      id: String(orderEntry?._id || ""),
      order_id: orderIdValue,
      item_code: normalizeLooseString(orderEntry?.item?.item_code) || "N/A",
      brand: brandValue,
      vendor: vendorValue,
      order_date: toISODateString(orderEntry?.order_date),
      etd: toISODateString(originalEtd),
      effective_etd: toISODateString(effectiveEtd),
      order_quantity: Number(progress?.order_quantity || 0),
      shipped_quantity: Number(progress?.shipped_quantity || 0),
      passed_quantity: Number(progress?.inspected_unshipped_quantity || 0),
      pending_quantity: Number(progress?.pending_inspection_quantity || 0),
      status: progress.status,
    });
  });

  const delayedGroups = Array.from(poGroups.values()).filter((group) => {
    if (!group?.effective_etd || !reportDateUtc) return false;
    const etdCrossed = group.effective_etd.getTime() < reportDateUtc.getTime();
    const completelyShipped =
      Number(group.total_order_quantity || 0) > 0 &&
      Number(group.total_shipped_quantity || 0) >=
        Number(group.total_order_quantity || 0);
    const completelyInspectedBeforeEtd =
      Number(group.total_order_quantity || 0) > 0 &&
      Number(group.total_inspected_quantity || 0) >=
        Number(group.total_order_quantity || 0) &&
      group.last_inspected_date &&
      group.last_inspected_date.getTime() < group.effective_etd.getTime();
    return (
      etdCrossed &&
      group.has_pending_quantity &&
      !completelyShipped &&
      !completelyInspectedBeforeEtd
    );
  });

  const allRows = delayedGroups
    .flatMap((group) =>
      group.rows.map((row) => {
        const effectiveEtdDate = group.effective_etd;
        const delayMs = effectiveEtdDate
          ? reportDateUtc.getTime() - effectiveEtdDate.getTime()
          : 0;
        const delayDays = Math.max(
          0,
          Math.floor(delayMs / (1000 * 60 * 60 * 24)),
        );
        return {
          ...row,
          po_effective_etd: toISODateString(group.effective_etd),
          delay_days: delayDays,
        };
      }),
    )
    .sort((left, right) => {
      const etdCompare = String(left?.po_effective_etd || "").localeCompare(
        String(right?.po_effective_etd || ""),
      );
      if (etdCompare !== 0) return etdCompare;
      const poCompare = String(left?.order_id || "").localeCompare(
        String(right?.order_id || ""),
        undefined,
        { numeric: true, sensitivity: "base" },
      );
      if (poCompare !== 0) return poCompare;
      return String(left?.item_code || "").localeCompare(
        String(right?.item_code || ""),
        undefined,
        { numeric: true, sensitivity: "base" },
      );
    });

  const brandFilteredRows = allRows.filter(
    (row) =>
      selectedBrandKeys.size === 0 ||
      selectedBrandKeys.has(normalizeBrandKey(row?.brand)),
  );
  const vendorFilteredRows = brandFilteredRows.filter(
    (row) =>
      !selectedVendor ||
      normalizeVendorKey(row?.vendor) === normalizeVendorKey(selectedVendor),
  );
  const rows = selectedOrderId
    ? vendorFilteredRows.filter(
        (row) =>
          normalizeOrderKey(row?.order_id) ===
          normalizeOrderKey(selectedOrderId),
      )
    : vendorFilteredRows;

  const poKeys = new Set(
    rows.map((row) =>
      [
        normalizeOrderKey(row?.order_id),
        normalizeBrandKey(row?.brand),
        normalizeVendorKey(row?.vendor),
      ].join("__"),
    ),
  );
  const brandFilterSource = selectedVendor
    ? allRows.filter(
        (row) =>
          normalizeVendorKey(row?.vendor) ===
          normalizeVendorKey(selectedVendor),
      )
    : allRows;
  const poSummaryMap = new Map();

  rows.forEach((row) => {
    const poKey = [
      normalizeOrderKey(row?.order_id),
      normalizeBrandKey(row?.brand),
      normalizeVendorKey(row?.vendor),
    ].join("__");

    if (!poSummaryMap.has(poKey)) {
      const summaryEtd = row?.po_effective_etd || row?.effective_etd || row?.etd || "";
      const summaryEtdDate = parseDateLike(summaryEtd);
      const delayMs = summaryEtdDate
        ? reportDateUtc.getTime() - summaryEtdDate.getTime()
        : 0;
      const delayDays = Math.max(
        0,
        Math.floor(delayMs / (1000 * 60 * 60 * 24)),
      );

      poSummaryMap.set(poKey, {
        order_id: row?.order_id || "N/A",
        brand: row?.brand || "N/A",
        vendor: row?.vendor || "N/A",
        order_date: row?.order_date || "",
        etd: summaryEtd,
        delay_days: delayDays,
        item_count: 0,
        shipped_item_count: 0,
        inspected_item_count: 0,
        pending_item_count: 0,
        total_order_quantity: 0,
        total_shipped_quantity: 0,
        total_passed_quantity: 0,
        total_pending_quantity: 0,
      });
    }

    const summaryRow = poSummaryMap.get(poKey);
    const currentOrderDate = parseDateLike(summaryRow.order_date);
    const rowOrderDate = parseDateLike(row?.order_date);
    if (
      rowOrderDate &&
      (!currentOrderDate || rowOrderDate.getTime() < currentOrderDate.getTime())
    ) {
      summaryRow.order_date = toISODateString(rowOrderDate);
    }
    summaryRow.item_count += 1;
    if (
      Number(row?.order_quantity || 0) > 0 &&
      Number(row?.shipped_quantity || 0) >= Number(row?.order_quantity || 0)
    ) {
      summaryRow.shipped_item_count += 1;
    } else if (Number(row?.passed_quantity || 0) > 0) {
      summaryRow.inspected_item_count += 1;
    } else {
      summaryRow.pending_item_count += 1;
    }
    summaryRow.total_order_quantity += Number(row?.order_quantity || 0);
    summaryRow.total_shipped_quantity += Number(row?.shipped_quantity || 0);
    summaryRow.total_passed_quantity += Number(row?.passed_quantity || 0);
    summaryRow.total_pending_quantity += Number(row?.pending_quantity || 0);
  });
  const poSummary = Array.from(poSummaryMap.values()).sort((left, right) => {
    const etdCompare = String(left?.etd || "").localeCompare(
      String(right?.etd || ""),
    );
    if (etdCompare !== 0) return etdCompare;
    return String(left?.order_id || "").localeCompare(
      String(right?.order_id || ""),
      undefined,
      { numeric: true, sensitivity: "base" },
    );
  });

  return {
    success: true,
    rows,
    po_summary: poSummary,
    filters: {
      brands: normalizeDistinctValues(
        brandFilterSource.map((row) => row?.brand),
      ),
      vendors: normalizeVendorDisplayList(
        brandFilteredRows.map((row) => row?.vendor),
      ),
      order_ids: normalizeDistinctValues(
        vendorFilteredRows.map((row) => row?.order_id),
      ),
      report_date: toISODateString(reportDateUtc),
    },
    summary: {
      row_count: rows.length,
      po_count: poKeys.size,
      total_order_quantity: rows.reduce(
        (sum, row) => sum + Number(row?.order_quantity || 0),
        0,
      ),
      total_shipped_quantity: rows.reduce(
        (sum, row) => sum + Number(row?.shipped_quantity || 0),
        0,
      ),
      total_passed_quantity: rows.reduce(
        (sum, row) => sum + Number(row?.passed_quantity || 0),
        0,
      ),
      total_pending_quantity: rows.reduce(
        (sum, row) => sum + Number(row?.pending_quantity || 0),
        0,
      ),
    },
  };
};

const buildUpcomingEtdReportDataset = async ({
  brand = "",
  vendor = "",
  fromDate = "",
  toDate = "",
  shippingDelay = false,
  user = null,
} = {}) => {
  const selectedBrands = normalizeFilterValues(brand);
  const selectedVendor = normalizeFilterValue(vendor) || "";
  const reportStartDateUtc = resolveReportReferenceDate(fromDate);
  const defaultRangeEnd = reportStartDateUtc
    ? new Date(reportStartDateUtc.getTime() + 10 * MS_PER_DAY)
    : null;
  const reportEndDateUtc = toDate
    ? resolveReportReferenceDate(toDate, "Until date")
    : defaultRangeEnd;

  if (
    !shippingDelay &&
    reportStartDateUtc &&
    reportEndDateUtc &&
    reportEndDateUtc.getTime() < reportStartDateUtc.getTime()
  ) {
    throw createReportDateError("Until date must be on or after From date.");
  }

  const orders = await Order.find(
    applyDataAccessMatch(ACTIVE_ORDER_MATCH, user),
  )
    .select(
      "order_id item brand vendor quantity status ETD revised_ETD order_date shipment qc_record",
    )
    .populate({
      path: "qc_record",
      select: "quantities request_history last_inspected_date inspection_dates",
    })
    .sort({ vendor: 1, brand: 1, order_id: 1, order_date: -1 })
    .lean();

  const groupedOrders = new Map();

  for (const orderEntry of orders) {
    const orderId =
      normalizeOrderKey(orderEntry?.order_id) ||
      normalizeLooseString(orderEntry?.order_id) ||
      "N/A";
    const vendorName = normalizeLooseString(orderEntry?.vendor) || "N/A";
    const brandName = normalizeLooseString(orderEntry?.brand) || "N/A";
    const groupKey = buildDelayedPoGroupKey({
      orderId,
      brand: brandName,
      vendor: vendorName,
    });

    if (!groupedOrders.has(groupKey)) {
      groupedOrders.set(groupKey, {
        order_id: orderId,
        brand: brandName,
        vendor: vendorName,
        order_date: null,
        etd: null,
        revised_etd: null,
        effective_etd: null,
        pending_count: 0,
        inspection_done_count: 0,
        shipped_count: 0,
        total_items: 0,
        total_quantity: 0,
        item_codes: new Set(),
        pending_item_codes: new Set(),
        inspection_done_item_codes: new Set(),
        shipped_item_codes: new Set(),
        last_shipment_date: null,
        last_inspected_date: null,
      });
    }

    const groupedEntry = groupedOrders.get(groupKey);
    const status = deriveOrderStatus({ orderEntry });
    const itemCode = normalizeLooseString(orderEntry?.item?.item_code);
    const quantity = Math.max(
      0,
      Number(parseQuantityLike(orderEntry?.quantity) || 0),
    );
    const orderDate = parseDateLike(orderEntry?.order_date);
    const etdDate = parseDateLike(orderEntry?.ETD);
    const revisedEtdDate = parseDateLike(orderEntry?.revised_ETD);
    const effectiveEtdDate = resolveEffectiveOrderEtdDate(orderEntry);
    const latestShipmentDate = resolveLatestShipmentDate(orderEntry?.shipment);
    const latestInspectionDate = resolveLatestInspectionDate(
      orderEntry?.qc_record,
    );

    groupedEntry.order_date = resolveEarlierDate(
      groupedEntry.order_date,
      orderDate,
    );
    groupedEntry.etd = resolveEarlierDate(groupedEntry.etd, etdDate);
    groupedEntry.revised_etd = resolveEarlierDate(
      groupedEntry.revised_etd,
      revisedEtdDate,
    );
    groupedEntry.effective_etd = resolveEarlierDate(
      groupedEntry.effective_etd,
      effectiveEtdDate,
    );
    groupedEntry.last_shipment_date = resolveLaterDate(
      groupedEntry.last_shipment_date,
      latestShipmentDate,
    );
    groupedEntry.last_inspected_date = resolveLaterDate(
      groupedEntry.last_inspected_date,
      latestInspectionDate,
    );
    groupedEntry.total_items += 1;
    groupedEntry.total_quantity += quantity;

    if (itemCode) {
      groupedEntry.item_codes.add(itemCode);
    }

    if (isShippedLikeOrderStatus(status)) {
      groupedEntry.shipped_count += 1;
      if (itemCode) {
        groupedEntry.shipped_item_codes.add(itemCode);
      }
    } else if (isInspectionDoneOrderStatus(status)) {
      groupedEntry.inspection_done_count += 1;
      if (itemCode) {
        groupedEntry.inspection_done_item_codes.add(itemCode);
      }
    } else if (isPendingOrderStatus(status)) {
      groupedEntry.pending_count += 1;
      if (itemCode) {
        groupedEntry.pending_item_codes.add(itemCode);
      }
    } else {
      groupedEntry.pending_count += 1;
      if (itemCode) {
        groupedEntry.pending_item_codes.add(itemCode);
      }
    }
  }

  const allRows = Array.from(groupedOrders.values())
    .map((groupedEntry) => {
      const effectiveEtd = groupedEntry.effective_etd;
      if (!effectiveEtd || !reportStartDateUtc || !reportEndDateUtc) {
        return null;
      }

      const hasOpenItems =
        groupedEntry.pending_count > 0 ||
        groupedEntry.inspection_done_count > 0;
      const isFullyShipped =
        groupedEntry.pending_count === 0 &&
        groupedEntry.inspection_done_count === 0 &&
        groupedEntry.shipped_count > 0;
      const isWithinUpcomingWindow =
        effectiveEtd.getTime() >= reportStartDateUtc.getTime() &&
        effectiveEtd.getTime() <= reportEndDateUtc.getTime();
      const isCompletelyPackedBeforeEtd =
        groupedEntry.total_items > 0 &&
        groupedEntry.inspection_done_count === groupedEntry.total_items &&
        groupedEntry.shipped_count === 0 &&
        groupedEntry.last_inspected_date &&
        groupedEntry.last_inspected_date.getTime() < effectiveEtd.getTime();
      const isPastEtd = effectiveEtd.getTime() < reportStartDateUtc.getTime();

      if (
        shippingDelay
          ? !(isCompletelyPackedBeforeEtd && isPastEtd)
          : isFullyShipped || !(hasOpenItems && isWithinUpcomingWindow)
      ) {
        return null;
      }

      const daysUntilEtd = shippingDelay
        ? Math.max(0, diffUtcDays(reportStartDateUtc, effectiveEtd))
        : Math.max(0, diffUtcDays(effectiveEtd, reportStartDateUtc));
      const lastProgress = resolveDelayedPoLastProgress(groupedEntry);

      return {
        order_id: groupedEntry.order_id,
        brand: groupedEntry.brand,
        vendor: groupedEntry.vendor,
        order_date: toISODateString(groupedEntry.order_date),
        etd: toISODateString(groupedEntry.etd),
        revised_etd: toISODateString(groupedEntry.revised_etd),
        effective_etd: toISODateString(groupedEntry.effective_etd),
        days_until_etd: daysUntilEtd,
        delay_days: shippingDelay ? daysUntilEtd : 0,
        pending_count: groupedEntry.pending_count,
        inspection_done_count: groupedEntry.inspection_done_count,
        shipped_count: groupedEntry.shipped_count,
        total_items: groupedEntry.total_items,
        total_quantity: groupedEntry.total_quantity,
        item_codes: Array.from(groupedEntry.item_codes).sort((a, b) =>
          a.localeCompare(b),
        ),
        pending_item_codes: Array.from(groupedEntry.pending_item_codes).sort(
          (a, b) => a.localeCompare(b),
        ),
        inspection_done_item_codes: Array.from(
          groupedEntry.inspection_done_item_codes,
        ).sort((a, b) => a.localeCompare(b)),
        shipped_item_codes: Array.from(groupedEntry.shipped_item_codes).sort(
          (a, b) => a.localeCompare(b),
        ),
        last_shipment_date: toISODateString(groupedEntry.last_shipment_date),
        last_inspected_date: toISODateString(groupedEntry.last_inspected_date),
        last_progress: lastProgress.display,
        last_progress_type: lastProgress.type,
        last_progress_value: lastProgress.value,
      };
    })
    .filter(Boolean)
    .sort((left, right) => {
      const vendorCompare = normalizeLooseString(left?.vendor).localeCompare(
        normalizeLooseString(right?.vendor),
      );
      if (vendorCompare !== 0) return vendorCompare;

      const daysCompare = shippingDelay
        ? Number(right?.delay_days || 0) - Number(left?.delay_days || 0)
        : Number(left?.days_until_etd || 0) -
          Number(right?.days_until_etd || 0);
      if (daysCompare !== 0) return daysCompare;

      const etdCompare =
        (parseDateLike(left?.effective_etd)?.getTime() || 0) -
        (parseDateLike(right?.effective_etd)?.getTime() || 0);
      if (etdCompare !== 0) return etdCompare;

      return String(left?.order_id || "").localeCompare(
        String(right?.order_id || ""),
      );
    });

  const brandOptions = normalizeDistinctValues(
    allRows.map((row) => row?.brand || ""),
  );
  const vendorOptions = normalizeDistinctValues(
    allRows.map((row) => row?.vendor || ""),
  );

  const filteredRows = allRows.filter((row) => {
    if (selectedBrands.length > 0 && !selectedBrands.includes(row?.brand))
      return false;
    if (selectedVendor && row?.vendor !== selectedVendor) return false;
    return true;
  });

  const vendorMap = new Map();
  let totalDaysUntilEtd = 0;
  let totalPendingCount = 0;
  let totalInspectionDoneCount = 0;
  let totalShippedCount = 0;

  for (const row of filteredRows) {
    const vendorKey = normalizeVendorKey(row?.vendor);
    if (!vendorMap.has(vendorKey)) {
      vendorMap.set(vendorKey, {
        vendor: row.vendor,
        brands: new Set(),
        upcoming_po_count: 0,
        pending_count: 0,
        inspection_done_count: 0,
        shipped_count: 0,
        total_days_until_etd: 0,
        rows: [],
      });
    }

    const vendorEntry = vendorMap.get(vendorKey);
    vendorEntry.brands.add(row.brand);
    vendorEntry.upcoming_po_count += 1;
    vendorEntry.pending_count += Number(row.pending_count || 0);
    vendorEntry.inspection_done_count += Number(row.inspection_done_count || 0);
    vendorEntry.shipped_count += Number(row.shipped_count || 0);
    vendorEntry.total_days_until_etd += Number(row.days_until_etd || 0);
    vendorEntry.rows.push(row);

    totalDaysUntilEtd += Number(row.days_until_etd || 0);
    totalPendingCount += Number(row.pending_count || 0);
    totalInspectionDoneCount += Number(row.inspection_done_count || 0);
    totalShippedCount += Number(row.shipped_count || 0);
  }

  const vendors = Array.from(vendorMap.values())
    .map((vendorEntry) => ({
      vendor: vendorEntry.vendor,
      brands: Array.from(vendorEntry.brands).sort((a, b) =>
        String(a || "").localeCompare(String(b || "")),
      ),
      upcoming_po_count: vendorEntry.upcoming_po_count,
      shipping_delay_po_count: shippingDelay
        ? vendorEntry.upcoming_po_count
        : 0,
      pending_count: vendorEntry.pending_count,
      inspection_done_count: vendorEntry.inspection_done_count,
      shipped_count: vendorEntry.shipped_count,
      total_days_until_etd: vendorEntry.total_days_until_etd,
      average_days_until_etd:
        vendorEntry.upcoming_po_count > 0
          ? Number(
              (
                vendorEntry.total_days_until_etd / vendorEntry.upcoming_po_count
              ).toFixed(2),
            )
          : 0,
      total_delay_days: shippingDelay ? vendorEntry.total_days_until_etd : 0,
      average_delay_days:
        shippingDelay && vendorEntry.upcoming_po_count > 0
          ? Number(
              (
                vendorEntry.total_days_until_etd / vendorEntry.upcoming_po_count
              ).toFixed(2),
            )
          : 0,
      rows: vendorEntry.rows,
    }))
    .sort((left, right) =>
      normalizeLooseString(left?.vendor).localeCompare(
        normalizeLooseString(right?.vendor),
      ),
    );

  return {
    filters: {
      brand: selectedBrands,
      vendor: selectedVendor,
      brand_options: brandOptions,
      vendor_options: vendorOptions,
      report_start_date: toISODateString(reportStartDateUtc),
      report_end_date: toISODateString(reportEndDateUtc),
    },
    summary: {
      upcoming_po_count: filteredRows.length,
      shipping_delay_po_count: shippingDelay ? filteredRows.length : 0,
      vendors_count: vendors.length,
      pending_count: totalPendingCount,
      inspection_done_count: totalInspectionDoneCount,
      shipped_count: totalShippedCount,
      total_days_until_etd: totalDaysUntilEtd,
      average_days_until_etd:
        filteredRows.length > 0
          ? Number((totalDaysUntilEtd / filteredRows.length).toFixed(2))
          : 0,
      total_delay_days: shippingDelay ? totalDaysUntilEtd : 0,
      average_delay_days:
        shippingDelay && filteredRows.length > 0
          ? Number((totalDaysUntilEtd / filteredRows.length).toFixed(2))
          : 0,
    },
    vendors,
    rows: filteredRows,
  };
};

const buildPendingPoReportDataset = async ({
  brand = "",
  vendor = "",
  orderId = "",
  sortBy = "order_id",
  sortOrder = "asc",
  user = null,
} = {}) => {
  const selectedBrand = normalizeFilterValue(brand) || "";
  const selectedVendor = normalizeFilterValue(vendor) || "";
  const selectedOrderId = normalizeFilterValue(orderId) || "";
  const selectedOrderNeedle = selectedOrderId.toLowerCase();
  const normalizedSortKey = String(sortBy || "order_id")
    .trim()
    .replace(/[^a-zA-Z0-9_]/g, "")
    .toLowerCase();
  const sortAliases = {
    po: "order_id",
    order: "order_id",
    orderid: "order_id",
    order_id: "order_id",
    vendor: "vendor",
    item: "item_code",
    itemcode: "item_code",
    item_code: "item_code",
    description: "description",
    orderquantity: "order_quantity",
    order_quantity: "order_quantity",
    pendingquantity: "pending_quantity",
    pending_quantity: "pending_quantity",
    inspectionpending: "inspection_pending_quantity",
    inspection_pending: "inspection_pending_quantity",
    inspectionpendingquantity: "inspection_pending_quantity",
    inspection_pending_quantity: "inspection_pending_quantity",
    shippingpending: "shipping_pending_quantity",
    shipping_pending: "shipping_pending_quantity",
    shippingpendingquantity: "shipping_pending_quantity",
    shipping_pending_quantity: "shipping_pending_quantity",
  };
  const selectedSortBy = sortAliases[normalizedSortKey] || "order_id";
  const selectedSortOrder =
    String(sortOrder || "")
      .trim()
      .toLowerCase() === "desc"
      ? "desc"
      : "asc";
  const sortDirection = selectedSortOrder === "desc" ? -1 : 1;

  const orders = await Order.find(
    applyDataAccessMatch(ACTIVE_ORDER_MATCH, user),
  )
    .select(
      "_id order_id item brand vendor quantity status shipment qc_record order_date ETD revised_ETD",
    )
    .populate({
      path: "qc_record",
      select: "quantities request_history",
    })
    .sort({ vendor: 1, brand: 1, order_id: 1, "item.item_code": 1 })
    .lean();

  const allRows = orders
    .map((orderEntry) => {
      const progress = deriveOrderProgress({ orderEntry });
      const orderQuantity = Number(progress.order_quantity || 0);
      const shippedQuantity = Number(progress.shipped_quantity || 0);
      const pendingQuantity = Math.max(0, orderQuantity - shippedQuantity);
      const inspectionPendingQuantity = Number(
        progress.pending_inspection_quantity || 0,
      );
      const shippingPendingQuantity = Number(
        progress.inspected_unshipped_quantity || 0,
      );

      if (pendingQuantity <= 0) return null;

      return {
        _id: String(orderEntry?._id || ""),
        order_id:
          normalizeOrderKey(orderEntry?.order_id) ||
          normalizeLooseString(orderEntry?.order_id) ||
          "N/A",
        brand: normalizeLooseString(orderEntry?.brand) || "N/A",
        vendor: normalizeLooseString(orderEntry?.vendor) || "N/A",
        item_code: normalizeLooseString(orderEntry?.item?.item_code) || "N/A",
        description: normalizeLooseString(orderEntry?.item?.description),
        order_quantity: orderQuantity,
        shipped_quantity: shippedQuantity,
        pending_quantity: pendingQuantity,
        inspection_pending_quantity: inspectionPendingQuantity,
        shipping_pending_quantity: shippingPendingQuantity,
        status: progress.status,
        order_date: toISODateString(orderEntry?.order_date),
        etd: toISODateString(resolveEffectiveOrderEtdDate(orderEntry)),
      };
    })
    .filter(Boolean);

  const filteredRows = allRows.filter((row) => {
    if (selectedBrand && row?.brand !== selectedBrand) return false;
    if (selectedVendor && row?.vendor !== selectedVendor) return false;
    if (
      selectedOrderNeedle &&
      !String(row?.order_id || "")
        .toLowerCase()
        .includes(selectedOrderNeedle)
    ) {
      return false;
    }
    return true;
  });
  const numericSortColumns = new Set([
    "order_quantity",
    "pending_quantity",
    "inspection_pending_quantity",
    "shipping_pending_quantity",
  ]);
  const sortedRows = [...filteredRows].sort((left, right) => {
    const isNumeric = numericSortColumns.has(selectedSortBy);
    const leftValue = left?.[selectedSortBy];
    const rightValue = right?.[selectedSortBy];

    let comparison = 0;
    if (isNumeric) {
      comparison = Number(leftValue || 0) - Number(rightValue || 0);
    } else {
      comparison = String(leftValue || "").localeCompare(
        String(rightValue || ""),
        undefined,
        { numeric: true, sensitivity: "base" },
      );
    }

    if (comparison === 0 && selectedSortBy !== "order_id") {
      comparison = String(left?.order_id || "").localeCompare(
        String(right?.order_id || ""),
        undefined,
        { numeric: true, sensitivity: "base" },
      );
    }

    return comparison * sortDirection;
  });

  const poKeys = new Set(
    filteredRows.map((row) =>
      [
        normalizeOrderKey(row?.order_id),
        normalizeBrandKey(row?.brand),
        normalizeVendorKey(row?.vendor),
      ].join("__"),
    ),
  );

  return {
    success: true,
    filters: {
      brand: selectedBrand,
      vendor: selectedVendor,
      order_id: selectedOrderId,
      brand_options: normalizeDistinctValues(allRows.map((row) => row?.brand)),
      vendor_options: normalizeVendorDisplayList(
        allRows.map((row) => row?.vendor),
      ),
      po_options: normalizeDistinctValues(allRows.map((row) => row?.order_id)),
    },
    summary: {
      row_count: filteredRows.length,
      po_count: poKeys.size,
      total_order_quantity: filteredRows.reduce(
        (sum, row) => sum + Number(row?.order_quantity || 0),
        0,
      ),
      total_shipped_quantity: filteredRows.reduce(
        (sum, row) => sum + Number(row?.shipped_quantity || 0),
        0,
      ),
      total_pending_quantity: filteredRows.reduce(
        (sum, row) => sum + Number(row?.pending_quantity || 0),
        0,
      ),
      total_inspection_pending_quantity: filteredRows.reduce(
        (sum, row) => sum + Number(row?.inspection_pending_quantity || 0),
        0,
      ),
      total_shipping_pending_quantity: filteredRows.reduce(
        (sum, row) => sum + Number(row?.shipping_pending_quantity || 0),
        0,
      ),
    },
    sort: {
      sort_by: selectedSortBy,
      sort_order: selectedSortOrder,
    },
    rows: sortedRows,
  };
};

exports.getPendingPoReport = async (req, res) => {
  try {
    const shouldPaginate =
      req.query.page !== undefined || req.query.limit !== undefined;
    const requestedPage = parsePositiveInt(req.query.page, 1);
    const requestedLimit = Math.min(200, parsePositiveInt(req.query.limit, 50));
    const dataset = await buildPendingPoReportDataset({
      brand: req.query.brand,
      vendor: req.query.vendor,
      orderId: req.query.order_id ?? req.query.order ?? req.query.po,
      sortBy: req.query.sort_by ?? req.query.sortBy,
      sortOrder: req.query.sort_order ?? req.query.sortOrder,
      user: req.user,
    });
    const totalRecords = dataset.rows.length;
    const page = shouldPaginate ? requestedPage : 1;
    const limit = shouldPaginate ? requestedLimit : Math.max(1, totalRecords);
    const totalPages = Math.max(1, Math.ceil(totalRecords / limit));
    const safePage = Math.min(page, totalPages);
    const skip = (safePage - 1) * limit;
    const paginatedRows = dataset.rows.slice(skip, skip + limit);

    return res.status(200).json({
      ...dataset,
      count: totalRecords,
      page_count: paginatedRows.length,
      rows: paginatedRows,
      pagination: {
        page: safePage,
        limit,
        totalPages,
        totalRecords,
      },
    });
  } catch (error) {
    console.error("Get Pending PO Report Error:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to load pending PO report",
      error: error.message,
    });
  }
};

exports.exportPendingPoReport = async (req, res) => {
  try {
    const exportFormat =
      String(req.query.format || "")
        .trim()
        .toLowerCase() === "csv"
        ? "csv"
        : "xlsx";
    const dataset = await buildPendingPoReportDataset({
      brand: req.query.brand,
      vendor: req.query.vendor,
      orderId: req.query.order_id ?? req.query.order ?? req.query.po,
      sortBy: req.query.sort_by ?? req.query.sortBy,
      sortOrder: req.query.sort_order ?? req.query.sortOrder,
      user: req.user,
    });

    const columns = [
      { key: "order_id", header: "PO" },
      { key: "vendor", header: "Vendor" },
      { key: "item_code", header: "Item Code" },
      { key: "description", header: "Description" },
      { key: "order_quantity", header: "Order Quantity" },
      { key: "inspection_pending_quantity", header: "Inspection Pending" },
      { key: "shipping_pending_quantity", header: "Shipping Pending" },
    ];
    const exportRows = (Array.isArray(dataset?.rows) ? dataset.rows : []).map(
      (row) => ({
        order_id: String(row?.order_id || "").trim(),
        vendor: normalizeLooseString(row?.vendor),
        item_code: String(row?.item_code || "").trim(),
        description: String(row?.description || "").trim(),
        order_quantity: Number(row?.order_quantity || 0),
        inspection_pending_quantity: Number(
          row?.inspection_pending_quantity || 0,
        ),
        shipping_pending_quantity: Number(row?.shipping_pending_quantity || 0),
      }),
    );

    const headerRow = columns.map((column) => column.header);
    const dataRows = exportRows.map((row) =>
      columns.map((column) => row[column.key] ?? ""),
    );
    const fileDate = new Date().toISOString().slice(0, 10);
    const baseFileName = `pending-po-report-${fileDate}`;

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

      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="${baseFileName}.csv"`,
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
    XLSX.utils.book_append_sheet(workbook, worksheet, "Pending PO Report");
    const fileBuffer = XLSX.write(workbook, {
      type: "buffer",
      bookType: "xlsx",
    });

    res.setHeader(
      "Content-Type",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    );
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="${baseFileName}.xlsx"`,
    );
    return res.status(200).send(fileBuffer);
  } catch (error) {
    console.error("Export Pending PO Report Error:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to export pending PO report",
      error: error.message,
    });
  }
};

exports.getDelayedPoReport = async (req, res) => {
  try {
    const dataset = await buildReformedDelayedPoReportDataset({
      brands: req.query.brand ?? req.query.brands ?? req.query["brand[]"],
      vendor: req.query.vendor,
      orderId: req.query.order_id ?? req.query.order ?? req.query.po,
      fromDate: req.query.from_date ?? req.query.fromDate,
      user: req.user,
    });

    return res.status(200).json(dataset);
  } catch (error) {
    if (!error?.statusCode) console.error("Get Delayed PO Report Error:", error);
    return res.status(error?.statusCode || 500).json({
      success: false,
      message: error?.statusCode ? error.message : "Failed to load delayed PO report",
      error: error.message,
    });
  }
};

exports.getUpcomingEtdReport = async (req, res) => {
  try {
    const dataset = await buildUpcomingEtdReportDataset({
      brand: req.query.brand,
      vendor: req.query.vendor,
      fromDate:
        req.query.from_date ??
        req.query.fromDate ??
        req.query.start_date ??
        req.query.startDate,
      toDate:
        req.query.to_date ??
        req.query.toDate ??
        req.query.date ??
        req.query.end_date ??
        req.query.endDate,
      user: req.user,
    });

    return res.status(200).json(dataset);
  } catch (error) {
    if (!error?.statusCode) console.error("Get Upcoming ETD Report Error:", error);
    return res.status(error?.statusCode || 500).json({
      success: false,
      message: error?.statusCode ? error.message : "Failed to load upcoming ETD report",
      error: error.message,
    });
  }
};

exports.getShippingDelayReport = async (req, res) => {
  try {
    const dataset = await buildUpcomingEtdReportDataset({
      brand: req.query.brand,
      vendor: req.query.vendor,
      shippingDelay: true,
      user: req.user,
    });

    return res.status(200).json(dataset);
  } catch (error) {
    console.error("Get Shipping Delay Report Error:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to load shipping delay report",
      error: error.message,
    });
  }
};

exports.exportUpcomingEtdReport = async (req, res) => {
  try {
    const dataset = await buildUpcomingEtdReportDataset({
      brand: req.query.brand,
      vendor: req.query.vendor,
      fromDate:
        req.query.from_date ??
        req.query.fromDate ??
        req.query.start_date ??
        req.query.startDate,
      toDate:
        req.query.to_date ??
        req.query.toDate ??
        req.query.date ??
        req.query.end_date ??
        req.query.endDate,
      user: req.user,
    });

    const columns = [
      { key: "vendor", header: "Vendor" },
      { key: "order_id", header: "PO" },
      { key: "brand", header: "Brand" },
      { key: "order_date", header: "Order Date" },
      { key: "etd", header: "Effective ETD" },
      { key: "days_until_etd", header: "Days Until ETD" },
      { key: "pending_count", header: "Pending" },
      { key: "inspection_done_count", header: "Inspection Done" },
      { key: "shipped_count", header: "Shipped" },
      { key: "last_progress", header: "Last Progress" },
    ];

    const exportRows = [];

    if (Array.isArray(dataset?.vendors)) {
      dataset.vendors.forEach((vendorEntry) => {
        const vendorName = normalizeLooseString(vendorEntry?.vendor);
        const rows = Array.isArray(vendorEntry?.rows) ? vendorEntry.rows : [];

        rows.forEach((row) => {
          exportRows.push({
            vendor: vendorName,
            order_id: String(row?.order_id || "").trim(),
            brand: String(row?.brand || "").trim(),
            order_date: formatDateDDMMYYYY(row?.order_date, ""),
            etd: formatDateDDMMYYYY(row?.effective_etd, ""),
            days_until_etd: Number(row?.days_until_etd || 0),
            pending_count: Number(row?.pending_count || 0),
            inspection_done_count: Number(row?.inspection_done_count || 0),
            shipped_count: Number(row?.shipped_count || 0),
            last_progress: String(row?.last_progress || "").trim(),
          });
        });
      });
    }

    const headerRow = columns.map((column) => column.header);
    const dataRows = exportRows.map((row) =>
      columns.map((column) => row[column.key] ?? ""),
    );
    const worksheet = XLSX.utils.aoa_to_sheet([headerRow, ...dataRows]);

    worksheet["!cols"] = columns.map((column, columnIndex) => {
      const maxDataLength = Math.max(
        ...dataRows.map((row) => String(row[columnIndex] ?? "").length),
        column.header.length,
      );
      return { wch: Math.min(40, Math.max(12, maxDataLength + 2)) };
    });

    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, "Upcoming ETD Report");
    const fileBuffer = XLSX.write(workbook, {
      type: "buffer",
      bookType: "xlsx",
    });
    const fileDate = new Date().toISOString().slice(0, 10);
    const fileName = `upcoming-etd-report-${fileDate}.xlsx`;

    res.setHeader(
      "Content-Type",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    );
    res.setHeader("Content-Disposition", `attachment; filename="${fileName}"`);
    return res.status(200).send(fileBuffer);
  } catch (error) {
    if (!error?.statusCode) console.error("Export Upcoming ETD Report Error:", error);
    return res.status(error?.statusCode || 500).json({
      success: false,
      message: error?.statusCode ? error.message : "Failed to export upcoming ETD report",
      error: error.message,
    });
  }
};

exports.exportShippingDelayReport = async (req, res) => {
  try {
    const dataset = await buildUpcomingEtdReportDataset({
      brand: req.query.brand,
      vendor: req.query.vendor,
      shippingDelay: true,
      user: req.user,
    });
    const columns = [
      { key: "vendor", header: "Vendor" },
      { key: "order_id", header: "PO" },
      { key: "brand", header: "Brand" },
      { key: "order_date", header: "Order Date" },
      { key: "etd", header: "ETD" },
      { key: "packed_date", header: "Packed Date" },
      { key: "delay_days", header: "Delay (Days)" },
      { key: "inspection_done_count", header: "Packed Items" },
    ];
    const exportRows = (
      Array.isArray(dataset?.vendors) ? dataset.vendors : []
    ).flatMap((vendorEntry) =>
      (Array.isArray(vendorEntry?.rows) ? vendorEntry.rows : []).map((row) => ({
        vendor: normalizeLooseString(vendorEntry?.vendor),
        order_id: String(row?.order_id || "").trim(),
        brand: String(row?.brand || "").trim(),
        order_date: formatDateDDMMYYYY(row?.order_date, ""),
        etd: formatDateDDMMYYYY(row?.effective_etd, ""),
        packed_date: formatDateDDMMYYYY(row?.last_inspected_date, ""),
        delay_days: Number(row?.delay_days || 0),
        inspection_done_count: Number(row?.inspection_done_count || 0),
      })),
    );
    const dataRows = exportRows.map((row) =>
      columns.map((column) => row[column.key] ?? ""),
    );
    const worksheet = XLSX.utils.aoa_to_sheet([
      columns.map((column) => column.header),
      ...dataRows,
    ]);
    worksheet["!cols"] = columns.map((column, index) => ({
      wch: Math.min(
        40,
        Math.max(
          12,
          column.header.length + 2,
          ...dataRows.map((row) => String(row[index] ?? "").length + 2),
        ),
      ),
    }));

    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, "Shipping Delay");
    const fileBuffer = XLSX.write(workbook, {
      type: "buffer",
      bookType: "xlsx",
    });
    const fileDate = new Date().toISOString().slice(0, 10);

    res.setHeader(
      "Content-Type",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    );
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="shipping-delay-report-${fileDate}.xlsx"`,
    );
    return res.status(200).send(fileBuffer);
  } catch (error) {
    console.error("Export Shipping Delay Report Error:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to export shipping delay report",
      error: error.message,
    });
  }
};

exports.exportDelayedPoReport = async (req, res) => {
  try {
    const filters = resolveDelayedPoReportFilterParams(req);
    if (filters.error) {
      return res.status(400).json({
        success: false,
        message: filters.error,
      });
    }

    const dataset = await buildDelayedPoReportDataset({
      ...filters,
      includeDetails: true,
      user: req.user,
    });
    const detailColumns = [
      { key: "order_id", header: "PO" },
      { key: "brand", header: "Brand" },
      { key: "vendor", header: "Vendor" },
      { key: "item_code", header: "Item Code" },
      { key: "item_description", header: "Item Description" },
      { key: "order_status", header: "Inspection / Order Status" },
      { key: "order_quantity", header: "Order Quantity" },
      { key: "shipped_quantity", header: "Shipped Quantity" },
      {
        key: "inspection_pending_quantity",
        header: "Inspection Pending Quantity",
      },
      { key: "shipping_pending_quantity", header: "Shipping Pending Quantity" },
      { key: "qc_available", header: "QC Available" },
      { key: "qc_request_date", header: "QC Request Date" },
      { key: "qc_request_type", header: "QC Request Type" },
      { key: "qc_last_inspected_date", header: "QC Last Inspected Date" },
      { key: "qc_inspector", header: "QC Inspector" },
      { key: "qc_client_demand", header: "QC Client Demand" },
      { key: "qc_quantity_requested", header: "QC Quantity Requested" },
      { key: "qc_vendor_provision", header: "QC Vendor Provision" },
      { key: "qc_checked", header: "QC Checked" },
      { key: "qc_passed", header: "QC Passed" },
      { key: "qc_pending", header: "QC Pending" },
      { key: "qc_rejected", header: "QC Rejected" },
      { key: "qc_labels", header: "QC Labels" },
      { key: "qc_inspection_dates", header: "QC Inspection Dates" },
      { key: "qc_request_history", header: "QC Request History" },
      {
        key: "qc_inspection_records_count",
        header: "QC Inspection Records Count",
      },
      { key: "qc_cbm_box1", header: "QC CBM Box 1" },
      { key: "qc_cbm_box2", header: "QC CBM Box 2" },
      { key: "qc_cbm_box3", header: "QC CBM Box 3" },
      { key: "qc_cbm_total", header: "QC CBM Total" },
      { key: "qc_remarks", header: "QC Remarks" },
      { key: "shipment_count", header: "Shipment Count" },
      { key: "latest_shipment_date", header: "Latest Shipment Date" },
      { key: "shipment_details", header: "Shipment Details" },
      { key: "order_date", header: "Order Date" },
      { key: "etd", header: "ETD" },
      { key: "revised_etd", header: "Revised ETD" },
      { key: "po_delay_days", header: "Delay Days" },
      { key: "po_last_progress", header: "PO Last Progress" },
    ];
    const summaryColumns = [
      { key: "order_id", header: "PO" },
      { key: "brand", header: "Brand" },
      { key: "vendor", header: "Vendor" },
      { key: "order_date", header: "Order Date" },
      { key: "etd", header: "ETD" },
      { key: "delay_days", header: "Delay Days" },
      { key: "pending_count", header: "Pending Count" },
      { key: "inspection_done_count", header: "Inspection Done Count" },
      { key: "shipped_count", header: "Shipped Count" },
      { key: "last_progress", header: "Last Progress" },
      { key: "last_shipment_date", header: "Last Shipment Date" },
      { key: "last_inspected_date", header: "Last Inspected Date" },
      { key: "total_items", header: "Item Count" },
      { key: "total_quantity", header: "Total Quantity" },
      { key: "pending_item_codes", header: "Pending Item Codes" },
      {
        key: "inspection_done_item_codes",
        header: "Inspection Done Item Codes",
      },
      { key: "shipped_item_codes", header: "Shipped Item Codes" },
    ];

    const detailRows = (Array.isArray(dataset?.rows) ? dataset.rows : [])
      .flatMap((row) =>
        Array.isArray(row?.item_details) ? row.item_details : [],
      )
      .map((detail) => ({
        order_id: String(detail?.order_id || "").trim(),
        brand: String(detail?.brand || "").trim(),
        vendor: normalizeLooseString(detail?.vendor),
        item_code: String(detail?.item_code || "").trim(),
        item_description: String(detail?.item_description || "").trim(),
        order_status: String(detail?.order_status || "").trim(),
        order_quantity: Number(detail?.order_quantity || 0),
        shipped_quantity: Number(detail?.shipped_quantity || 0),
        inspection_pending_quantity: Number(
          detail?.inspection_pending_quantity || 0,
        ),
        shipping_pending_quantity: Number(
          detail?.shipping_pending_quantity || 0,
        ),
        qc_available: String(detail?.qc_available || "").trim(),
        qc_request_date: formatDateDDMMYYYY(detail?.qc_request_date, ""),
        qc_request_type: String(detail?.qc_request_type || "").trim(),
        qc_last_inspected_date: formatDateDDMMYYYY(
          detail?.qc_last_inspected_date,
          "",
        ),
        qc_inspector: String(detail?.qc_inspector || "").trim(),
        qc_client_demand: detail?.qc_client_demand ?? "",
        qc_quantity_requested: detail?.qc_quantity_requested ?? "",
        qc_vendor_provision: detail?.qc_vendor_provision ?? "",
        qc_checked: detail?.qc_checked ?? "",
        qc_passed: detail?.qc_passed ?? "",
        qc_pending: detail?.qc_pending ?? "",
        qc_rejected: detail?.qc_rejected ?? "",
        qc_labels: String(detail?.qc_labels || "").trim(),
        qc_inspection_dates: String(detail?.qc_inspection_dates || "").trim(),
        qc_request_history: String(detail?.qc_request_history || "").trim(),
        qc_inspection_records_count: detail?.qc_inspection_records_count ?? "",
        qc_cbm_box1: String(detail?.qc_cbm_box1 || "").trim(),
        qc_cbm_box2: String(detail?.qc_cbm_box2 || "").trim(),
        qc_cbm_box3: String(detail?.qc_cbm_box3 || "").trim(),
        qc_cbm_total: String(detail?.qc_cbm_total || "").trim(),
        qc_remarks: String(detail?.qc_remarks || "").trim(),
        shipment_count: Number(detail?.shipment_count || 0),
        latest_shipment_date: formatDateDDMMYYYY(
          detail?.latest_shipment_date,
          "",
        ),
        shipment_details: String(detail?.shipment_details || "").trim(),
        order_date: formatDateDDMMYYYY(detail?.order_date, ""),
        etd: formatDateDDMMYYYY(detail?.etd, ""),
        revised_etd: formatDateDDMMYYYY(detail?.revised_etd, ""),
        po_delay_days: Number(detail?.po_delay_days || 0),
        po_last_progress: String(detail?.po_last_progress || "").trim(),
      }))
      .sort((left, right) => {
        const vendorCompare = normalizeLooseString(left?.vendor).localeCompare(
          normalizeLooseString(right?.vendor),
          undefined,
          { numeric: true, sensitivity: "base" },
        );
        if (vendorCompare !== 0) return vendorCompare;

        const poCompare = String(left?.order_id || "").localeCompare(
          String(right?.order_id || ""),
          undefined,
          { numeric: true, sensitivity: "base" },
        );
        if (poCompare !== 0) return poCompare;

        return String(left?.item_code || "").localeCompare(
          String(right?.item_code || ""),
          undefined,
          { numeric: true, sensitivity: "base" },
        );
      });

    const summaryRows = (Array.isArray(dataset?.rows) ? dataset.rows : []).map(
      (row) => ({
        order_id: String(row?.order_id || "").trim(),
        brand: String(row?.brand || "").trim(),
        vendor: normalizeLooseString(row?.vendor),
        order_date: formatDateDDMMYYYY(row?.order_date, ""),
        etd: formatDateDDMMYYYY(row?.etd, ""),
        delay_days: Number(row?.delay_days || 0),
        pending_count: Number(row?.pending_count || 0),
        inspection_done_count: Number(row?.inspection_done_count || 0),
        shipped_count: Number(row?.shipped_count || 0),
        last_progress: String(row?.last_progress || "").trim(),
        last_shipment_date: formatDateDDMMYYYY(row?.last_shipment_date, ""),
        last_inspected_date: formatDateDDMMYYYY(row?.last_inspected_date, ""),
        total_items: Number(row?.total_items || 0),
        total_quantity: Number(row?.total_quantity || 0),
        pending_item_codes: Array.isArray(row?.pending_item_codes)
          ? row.pending_item_codes.join(", ")
          : "",
        inspection_done_item_codes: Array.isArray(
          row?.inspection_done_item_codes,
        )
          ? row.inspection_done_item_codes.join(", ")
          : "",
        shipped_item_codes: Array.isArray(row?.shipped_item_codes)
          ? row.shipped_item_codes.join(", ")
          : "",
      }),
    );

    const buildWorksheet = (columns, rows) => {
      const headerRow = columns.map((column) => column.header);
      const dataRows = rows.map((row) =>
        columns.map((column) => row[column.key] ?? ""),
      );
      const worksheet = XLSX.utils.aoa_to_sheet([headerRow, ...dataRows]);

      worksheet["!cols"] = columns.map((column, columnIndex) => {
        const maxDataLength = Math.max(
          ...dataRows.map((row) => String(row[columnIndex] ?? "").length),
          column.header.length,
        );
        return { wch: Math.min(60, Math.max(12, maxDataLength + 2)) };
      });

      return worksheet;
    };

    const detailWorksheet = buildWorksheet(detailColumns, detailRows);
    const summaryWorksheet = buildWorksheet(summaryColumns, summaryRows);

    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(
      workbook,
      detailWorksheet,
      "Delayed Item Details",
    );
    XLSX.utils.book_append_sheet(workbook, summaryWorksheet, "PO Summary");
    const fileBuffer = XLSX.write(workbook, {
      type: "buffer",
      bookType: "xlsx",
    });
    const fileDate = new Date().toISOString().slice(0, 10);
    const fileName = `delayed-po-item-report-${fileDate}.xlsx`;

    res.setHeader(
      "Content-Type",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    );
    res.setHeader("Content-Disposition", `attachment; filename="${fileName}"`);
    return res.status(200).send(fileBuffer);
  } catch (error) {
    if (!error?.statusCode) console.error("Export Delayed PO Report Error:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to export delayed PO report",
      error: error.message,
    });
  }
};

exports.exportDelayedPoReport = async (req, res) => {
  try {
    const requestedReportType = String(
      req.query.report_type ?? req.query.reportType ?? "detailed",
    )
      .trim()
      .toLowerCase();
    const reportType =
      requestedReportType === "summary" ? "summary" : "detailed";
    const dataset = await buildReformedDelayedPoReportDataset({
      brands: req.query.brand ?? req.query.brands ?? req.query["brand[]"],
      vendor: req.query.vendor,
      orderId: req.query.order_id ?? req.query.order ?? req.query.po,
      fromDate: req.query.from_date ?? req.query.fromDate,
      user: req.user,
    });
    const columns = [
      { key: "order_id", header: "PO" },
      { key: "item_code", header: "Item Code" },
      { key: "brand", header: "Brand" },
      { key: "vendor", header: "Vendor" },
      { key: "status", header: "Status" },
      { key: "order_date", header: "Order Date" },
      { key: "etd", header: "ETD" },
      { key: "order_quantity", header: "Order Quantity" },
      { key: "pending_quantity", header: "Pending" },
      { key: "shipped_quantity", header: "Shipped" },
      { key: "passed_quantity", header: "Packed" },
    ];
    const summaryColumns = [
      { key: "order_id", header: "PO" },
      { key: "brand", header: "Brand" },
      { key: "vendor", header: "Vendor" },
      { key: "order_date", header: "Order Date" },
      { key: "etd", header: "Effective ETD" },
      { key: "delay_days", header: "Delay (Days)" },
      { key: "item_count", header: "Item Count" },
      { key: "shipped_item_count", header: "Shipped Items" },
      { key: "inspected_item_count", header: "Inspected Items" },
      { key: "pending_item_count", header: "Pending Items" },
      { key: "total_order_quantity", header: "Order Quantity" },
      { key: "total_shipped_quantity", header: "Shipped Quantity" },
      { key: "total_passed_quantity", header: "Passed Quantity" },
      { key: "total_pending_quantity", header: "Pending Quantity" },
    ];
    const exportRows = dataset.rows.map((row) => ({
      order_id: String(row?.order_id || "").trim(),
      item_code: String(row?.item_code || "").trim(),
      brand: String(row?.brand || "").trim(),
      vendor: normalizeLooseString(row?.vendor),
      status: row.status,
      order_date: formatDateDDMMYYYY(row?.order_date, ""),
      etd: formatDateDDMMYYYY(
        row?.po_effective_etd || row?.effective_etd || row?.etd,
        "",
      ),
      order_quantity: Number(row?.order_quantity || 0),
      shipped_quantity: Number(row?.shipped_quantity || 0),
      passed_quantity: Number(row?.passed_quantity || 0),
      pending_quantity: Number(row?.pending_quantity || 0),
    }));
    const summaryRows = (
      Array.isArray(dataset?.po_summary) ? dataset.po_summary : []
    ).map((row) => ({
      order_id: String(row?.order_id || "").trim(),
      brand: String(row?.brand || "").trim(),
      vendor: normalizeLooseString(row?.vendor),
      order_date: formatDateDDMMYYYY(row?.order_date, ""),
      etd: formatDateDDMMYYYY(row?.etd, ""),
      delay_days: Number(row?.delay_days || 0),
      item_count: Number(row?.item_count || 0),
      shipped_item_count: Number(row?.shipped_item_count || 0),
      inspected_item_count: Number(row?.inspected_item_count || 0),
      pending_item_count: Number(row?.pending_item_count || 0),
      total_order_quantity: Number(row?.total_order_quantity || 0),
      total_shipped_quantity: Number(row?.total_shipped_quantity || 0),
      total_passed_quantity: Number(row?.total_passed_quantity || 0),
      total_pending_quantity: Number(row?.total_pending_quantity || 0),
    }));
    const buildWorksheet = (sheetColumns, sheetRows) => {
      const headerRow = sheetColumns.map((column) => column.header);
      const dataRows = sheetRows.map((row) =>
        sheetColumns.map((column) => row[column.key] ?? ""),
      );
      const worksheet = XLSX.utils.aoa_to_sheet([headerRow, ...dataRows]);
      worksheet["!cols"] = sheetColumns.map((column, columnIndex) => ({
        wch: Math.min(
          32,
          Math.max(
            12,
            column.header.length + 2,
            ...dataRows.map((row) => String(row[columnIndex] ?? "").length + 2),
          ),
        ),
      }));
      return worksheet;
    };
    const selectedColumns = reportType === "summary" ? summaryColumns : columns;
    const selectedRows = reportType === "summary" ? summaryRows : exportRows;
    const worksheet = buildWorksheet(selectedColumns, selectedRows);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(
      workbook,
      worksheet,
      reportType === "summary" ? "PO Summary" : "Item Details",
    );
    const fileBuffer = XLSX.write(workbook, {
      type: "buffer",
      bookType: "xls",
    });
    const fileDate = new Date().toISOString().slice(0, 10);

    res.setHeader("Content-Type", "application/vnd.ms-excel");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="delayed-po-${reportType}-report-${fileDate}.xls"`,
    );
    return res.status(200).send(fileBuffer);
  } catch (error) {
    if (!error?.statusCode) console.error("Export Delayed PO Report Error:", error);
    return res.status(error?.statusCode || 500).json({
      success: false,
      message: error?.statusCode ? error.message : "Failed to export delayed PO report",
      error: error.message,
    });
  }
};

exports.getOrdersByFilters = async (req, res) => {
  try {
    const normalizeFilterValue = (value) => {
      if (value === undefined || value === null) return null;
      const cleaned = String(value).trim();
      if (!cleaned) return null;
      const lowered = cleaned.toLowerCase();
      if (lowered === "all" || lowered === "undefined" || lowered === "null") {
        return null;
      }
      return cleaned;
    };

    const parsePositiveInt = (value, fallback) => {
      const parsedValue = Number.parseInt(value, 10);
      if (Number.isNaN(parsedValue) || parsedValue < 1) {
        return fallback;
      }
      return parsedValue;
    };

    const vendor = normalizeFilterValue(req.query.vendor);
    const brand = normalizeFilterValue(req.query.brand);
    const status = normalizeFilterValue(req.query.status);

    const page = parsePositiveInt(req.query.page, 1);
    const limit = parsePositiveInt(req.query.limit, 20);
    const skip = (page - 1) * limit;

    const matchStage = { ...ACTIVE_ORDER_MATCH };

    if (vendor) {
      matchStage.vendor = vendor;
    }

    if (brand) {
      matchStage.brand = brand;
    }

    if (status) {
      matchStage.status = status;
    }
    const scopedMatchStage = applyDataAccessMatch(matchStage, req.user);

    const [orders, totalRecords] = await Promise.all([
      Order.find(scopedMatchStage)
        .populate({
          path: "qc_record",
          populate: {
            path: "inspector",
            select: "name role",
          },
        })
        .sort({ order_date: -1, order_id: -1 })
        .skip(skip)
        .limit(Number(limit)),
      Order.countDocuments(scopedMatchStage),
    ]);

    return res.status(200).json({
      success: true,
      data: orders,
      pagination: {
        page,
        limit,
        totalPages: Math.max(1, Math.ceil(totalRecords / limit)),
        totalRecords,
      },
    });
  } catch (error) {
    console.error("Get Orders By Filters Error:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to fetch filtered orders",
      error: error.message,
    });
  }
};

exports.getOrderSummary = async (req, res) => {
  try {
    const scopedActiveMatch = applyDataAccessMatch(
      ACTIVE_ORDER_MATCH,
      req.user,
    );
    const orders = await Order.find(scopedActiveMatch)
      .select("brand vendor")
      .lean();
    const brands = normalizeDistinctValues(orders.map((order) => order?.brand));
    const vendors = normalizeVendorDisplayList(
      orders.map((order) => order?.vendor),
    );
    const brandVendors = Object.fromEntries(
      brands.map((brand) => [
        brand,
        normalizeVendorDisplayList(
          orders
            .filter((order) => normalizeLooseString(order?.brand) === brand)
            .map((order) => order?.vendor),
        ),
      ]),
    );
    const vendorCountryOptions = (await getVendorAccessOptions({ user: req.user }))
      .filter((vendor) => vendor.is_active !== false)
      .map((vendor) => ({ name: vendor.name, country: vendor.country }));

    return res.status(200).json({
      vendors,
      brands,
      brand_vendors: brandVendors,
      vendor_country_options: vendorCountryOptions,
    });
  } catch (error) {
    console.error("Get Order Summary Error:", error);
    return res.status(500).json({
      message: "Failed to fetch order summary",
      error: error.message,
    });
  }
};

exports.getPackedGoods = async (req, res) => {
  try {
    const dataset = await buildPackedGoodsPeriodDataset({
      brands: req.query.brand ?? req.query.brands ?? req.query["brand[]"],
      vendor: req.query.vendor,
      orderId: req.query.order_id ?? req.query.order ?? req.query.po,
      fromDate: req.query.from_date ?? req.query.fromDate,
      toDate: req.query.to_date ?? req.query.toDate,
      user: req.user,
    });

    return res.status(200).json({
      success: true,
      data: dataset.rows,
      filters: dataset.filters,
      summary: dataset.summary,
      warnings: dataset.warnings,
      historical_limitations: dataset.historical_limitations,
    });
  } catch (error) {
    console.error("Get Packed Goods Error:", error);
    return res.status(error?.statusCode || 500).json({
      success: false,
      message: "Failed to fetch packed goods",
      error: error.message,
    });
  }
};

exports.getAllPackedGoods = async (req, res) => {
  try {
    const dataset = await buildPackedGoodsDataset({
      brands: req.query.brand ?? req.query.brands ?? req.query["brand[]"],
      vendor: req.query.vendor,
      orderId: req.query.order_id ?? req.query.order ?? req.query.po,
      user: req.user,
    });

    return res.status(200).json({ success: true, data: dataset.rows, filters: dataset.filters, summary: dataset.summary });
  } catch (error) {
    console.error("Get All Packed Goods Error:", error);
    return res.status(500).json({ success: false, message: "Failed to fetch packed goods", error: error.message });
  }
};

exports.exportPackedGoods = async (req, res) => {
  try {
    const exportFormat =
      String(req.query.format || "")
        .trim()
        .toLowerCase() === "xlsx"
        ? "xlsx"
        : "xls";

    const dataset = await buildPackedGoodsPeriodDataset({
      brands: req.query.brand ?? req.query.brands ?? req.query["brand[]"],
      vendor: req.query.vendor,
      orderId: req.query.order_id ?? req.query.order ?? req.query.po,
      fromDate: req.query.from_date ?? req.query.fromDate,
      toDate: req.query.to_date ?? req.query.toDate,
      user: req.user,
    });

    const columns = [
      { key: "order_id", header: "PO" },
      { key: "brand", header: "Brand" },
      { key: "vendor", header: "Vendor" },
      { key: "item_code", header: "Item Code" },
      { key: "order_quantity", header: "Order Quantity" },
      { key: "previously_packed_quantity", header: "Previously Packed Quantity" },
      { key: "period_packed_quantity", header: "This Period Packed" },
      { key: "total_packed_quantity", header: "Total Packed" },
      { key: "shipped_quantity", header: "Shipped Quantity" },
      { key: "total_packed_cbm", header: "Total Packed CBM" },
    ];

    const exportRows = dataset.rows.map((row) => ({
      order_id: String(row?.order_id || "").trim(),
      brand: String(row?.brand || "").trim(),
      vendor: normalizeLooseString(row?.vendor),
      item_code: String(row?.item_code || "").trim(),
      order_quantity: Number(row?.order_quantity || 0),
      previously_packed_quantity: Number(row?.previously_packed_quantity || 0),
      period_packed_quantity: Number(row?.period_packed_quantity || 0),
      total_packed_quantity: Number(row?.total_packed_quantity || 0),
      shipped_quantity: Number(row?.shipped_quantity || 0),
      total_packed_cbm: Number(row?.total_packed_cbm || 0),
    }));

    const headerRow = columns.map((column) => column.header);
    const dataRows = exportRows.map((row) =>
      columns.map((column) => row[column.key] ?? ""),
    );

    const selectedBrands = Array.isArray(dataset.filters?.brand)
      && dataset.filters.brand.length > 0
      ? dataset.filters.brand.join(", ")
      : "All Brands";
    const reportRows = [
      ["Weekly Packed Goods Inspection Period Report"],
      ["From", dataset.filters?.from_date || "", "To", dataset.filters?.to_date || ""],
      [
        "Brand", selectedBrands,
        "Vendor", dataset.filters?.vendor || "All Vendors",
        "PO", dataset.filters?.order_id || "All POs",
      ],
      ...(dataset.warnings?.length ? [["Note", dataset.warnings.join(" ")]] : []),
      [],
      headerRow,
      ...dataRows,
    ];
    const worksheet = XLSX.utils.aoa_to_sheet(reportRows);

    worksheet["!cols"] = columns.map((column, columnIndex) => {
      const maxDataLength = Math.max(
        ...dataRows.map((row) => String(row[columnIndex] ?? "").length),
        column.header.length,
      );
      return { wch: Math.min(28, Math.max(12, maxDataLength + 2)) };
    });

    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, "Weekly Packed Goods");
    const fileBuffer = XLSX.write(workbook, {
      type: "buffer",
      bookType: exportFormat,
    });
    const fileDate = new Date().toISOString().slice(0, 10);
    const fileName = `weekly-packed-goods-${fileDate}.${exportFormat}`;

    res.setHeader(
      "Content-Type",
      exportFormat === "xlsx"
        ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        : "application/vnd.ms-excel",
    );
    res.setHeader("Content-Disposition", `attachment; filename="${fileName}"`);
    return res.status(200).send(fileBuffer);
  } catch (error) {
    console.error("Export Packed Goods Error:", error);
    return res.status(error?.statusCode || 500).json({
      success: false,
      message: "Failed to export packed goods",
      error: error.message,
    });
  }
};


const buildShippingPendingDataset = async ({
  brands = [],
  vendor = "",
  orderId = "",
  fromDate = "",
  toDate = "",
  user = null,
} = {}) => {
  const selectedBrands = normalizeFilterValues(brands);
  const selectedBrandKeys = new Set(
    selectedBrands.map((brand) => normalizeBrandKey(brand)),
  );
  const selectedVendor = normalizeFilterValue(vendor);
  const selectedOrderId = normalizeFilterValue(orderId);

  const dateMatch = {};
  const parsedFromDate = toUtcDayStart(fromDate);
  const parsedToDate = toUtcDayStart(toDate);
  if (parsedFromDate) dateMatch.$gte = parsedFromDate;
  if (parsedToDate)
    dateMatch.$lt = new Date(parsedToDate.getTime() + MS_PER_DAY);
  const orderMatch =
    Object.keys(dateMatch).length > 0
      ? { ...ACTIVE_ORDER_MATCH, order_date: dateMatch }
      : ACTIVE_ORDER_MATCH;
  const orders = await Order.find(applyDataAccessMatch(orderMatch, user))
    .select(
      "order_id item brand vendor quantity shipment qc_record order_date ETD revised_ETD updatedAt",
    )
    .populate({
      path: "qc_record",
      select: "quantities request_history last_inspected_date inspection_dates",
    })
    .sort({ order_date: -1, updatedAt: -1, order_id: 1 })
    .lean();

  const allRows = (Array.isArray(orders) ? orders : [])
    .map((orderEntry) => {
      const progress = deriveOrderProgress({ orderEntry });
      const orderQuantity = Math.max(0, Number(orderEntry?.quantity || 0));
      const shippedQuantity = Math.max(
        0,
        Number(progress?.shipped_quantity || 0),
      );
      const openQuantity = Math.max(0, orderQuantity - shippedQuantity);
      if (openQuantity <= 0) {
        return null;
      }
      const packedQuantity = Math.max(
        0,
        Number(progress?.inspected_unshipped_quantity || 0),
      );

      const brand = normalizeLooseString(orderEntry?.brand);
      const vendorValue = normalizeLooseString(orderEntry?.vendor);
      const itemCode = normalizeLooseString(orderEntry?.item?.item_code);
      const normalizedOrderId =
        normalizeOrderKey(orderEntry?.order_id) || "N/A";
      return {
        id: String(orderEntry?._id || ""),
        qc_id: String(orderEntry?.qc_record?._id || "").trim(),
        order_id: normalizedOrderId,
        order_date: toISODateString(orderEntry?.order_date),
        etd: toISODateString(resolveEffectiveOrderEtdDate(orderEntry)),
        item_code: itemCode || "N/A",
        brand: brand || "N/A",
        vendor: vendorValue || "N/A",
        order_quantity: orderQuantity,
        open_quantity: openQuantity,
        packed_quantity: packedQuantity,
        shipped_quantity: shippedQuantity,
        status: progress.status,
        pending_quantity: Math.max(
          0,
          Number(progress?.pending_inspection_quantity || 0),
        ),
      };
    })
    .filter(Boolean);

  const brandFilteredRows = allRows.filter(
    (row) =>
      selectedBrandKeys.size === 0 ||
      selectedBrandKeys.has(normalizeBrandKey(row?.brand)),
  );
  const brandVendorFilteredRows = brandFilteredRows.filter(
    (row) =>
      !selectedVendor || normalizeLooseString(row?.vendor) === selectedVendor,
  );
  const rows = selectedOrderId
    ? brandVendorFilteredRows.filter(
        (row) =>
          normalizeOrderKey(row?.order_id) ===
          normalizeOrderKey(selectedOrderId),
      )
    : brandVendorFilteredRows;

  const brandFilterSource = selectedVendor
    ? allRows.filter(
        (row) => normalizeLooseString(row?.vendor) === selectedVendor,
      )
    : allRows;

  return {
    rows,
    filters: {
      brands: normalizeDistinctValues(
        brandFilterSource.map((row) => row?.brand),
      ),
      vendors: normalizeVendorDisplayList(
        brandFilteredRows.map((row) => row?.vendor),
      ),
      order_ids: normalizeDistinctValues(
        brandVendorFilteredRows.map((row) => row?.order_id),
      ),
    },
    summary: {
      total_rows: rows.length,
      total_packed_quantity: rows.reduce(
        (sum, row) => sum + Number(row?.packed_quantity || 0),
        0,
      ),
    },
  };
};

exports.getShippingPending = async (req, res) => {
  try {
    const dataset = await buildShippingPendingDataset({
      brands: req.query.brand ?? req.query.brands ?? req.query["brand[]"],
      vendor: req.query.vendor,
      orderId: req.query.order_id ?? req.query.order ?? req.query.po,
      fromDate: req.query.from_date ?? req.query.fromDate,
      toDate: req.query.to_date ?? req.query.toDate,
      user: req.user,
    });

    return res.status(200).json({
      success: true,
      data: dataset.rows,
      filters: dataset.filters,
      summary: dataset.summary,
    });
  } catch (error) {
    console.error("Get Shipping Pending Error:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to fetch shipping pending report",
      error: error.message,
    });
  }
};

exports.exportShippingPending = async (req, res) => {
  try {
    const exportFormat =
      String(req.query.format || "")
        .trim()
        .toLowerCase() === "xlsx"
        ? "xlsx"
        : "xls";

    const dataset = await buildShippingPendingDataset({
      brands: req.query.brand ?? req.query.brands ?? req.query["brand[]"],
      vendor: req.query.vendor,
      orderId: req.query.order_id ?? req.query.order ?? req.query.po,
      fromDate: req.query.from_date ?? req.query.fromDate,
      toDate: req.query.to_date ?? req.query.toDate,
      user: req.user,
    });

    const columns = [
      { key: "order_id", header: "PO" },
      { key: "item_code", header: "Item Code" },
      { key: "status", header: "Status" },
      { key: "open_quantity", header: "Open Quantity" },
      { key: "packed_quantity", header: "Packed Quantity" },
      { key: "shipped_quantity", header: "Shipped Quantity" },
    ];

    const exportRows = dataset.rows.map((row) => ({
      order_id: String(row?.order_id || "").trim(),
      item_code: String(row?.item_code || "").trim(),
      status: String(row?.status || "").trim(),
      open_quantity: Number(row?.open_quantity || 0),
      packed_quantity: Number(row?.packed_quantity || 0),
      shipped_quantity: Number(row?.shipped_quantity || 0),
    }));

    const headerRow = columns.map((column) => column.header);
    const dataRows = exportRows.map((row) =>
      columns.map((column) => row[column.key] ?? ""),
    );

    const worksheet = XLSX.utils.aoa_to_sheet([headerRow, ...dataRows]);
    worksheet["!cols"] = columns.map((column, columnIndex) => {
      const maxDataLength = Math.max(
        ...dataRows.map((row) => String(row[columnIndex] ?? "").length),
        column.header.length,
      );
      return { wch: Math.min(28, Math.max(12, maxDataLength + 2)) };
    });

    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, "Shipping Pending");
    const fileBuffer = XLSX.write(workbook, {
      type: "buffer",
      bookType: exportFormat,
    });
    const fileDate = new Date().toISOString().slice(0, 10);
    const fileName = `shipping-pending-${fileDate}.${exportFormat}`;

    res.setHeader(
      "Content-Type",
      exportFormat === "xlsx"
        ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        : "application/vnd.ms-excel",
    );
    res.setHeader("Content-Disposition", `attachment; filename="${fileName}"`);
    return res.status(200).send(fileBuffer);
  } catch (error) {
    console.error("Export Shipping Pending Error:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to export shipping pending report",
      error: error.message,
    });
  }
};

exports.getShipmentTimberCft = async (req, res) => {
  try {
    const code = String(req.params.itemCode || "").trim();
    if (!code) return res.status(400).json({ message: "Item code is required" });
    const item = await Item.findOne({ code: { $regex: `^${escapeRegex(code)}$`, $options: "i" } }).select("timber_cft timber_volume_input hs_code species_composition").lean();
    return res.json({ ...item, timber_cft: item?.timber_cft ?? null });
  } catch (error) {
    return res.status(500).json({ message: "Failed to fetch Timber_CFT" });
  }
};

exports.getDailyShipmentReport = async (req, res) => {
  try {
    const stuffingDate = parseDateOnly(req.query.stuffing_date);
    if (!stuffingDate) return res.status(400).json({ message: "A valid stuffing date is required" });
    // shortcut: group the existing shipment dataset in memory; move grouping to MongoDB if shipment history makes this slow.
    const shipmentData = await getShipmentDataset({
      brand: req.query.brand,
      vendor: req.query.vendor,
      fromDate: formatDateOnlyDDMMYYYY(stuffingDate),
      toDate: formatDateOnlyDDMMYYYY(stuffingDate),
      user: req.user,
    });
    const orderIds = [...new Set(shipmentData.rows.filter((row) => row.line_type !== "sample" && row.shipment_id).map((row) => row.order_id))];
    const orders = orderIds.length ? await Order.find(applyDataAccessMatch({
      ...ACTIVE_ORDER_MATCH,
      order_id: { $in: orderIds },
    }, req.user)).select("order_id brand vendor quantity shipment").lean() : [];
    const report = buildDailyShipmentReport({ rows: shipmentData.rows, orders, query: req.query });
    return res.json({ ...report, filters: { brands: shipmentData.filters.brands, vendors: shipmentData.filters.vendors } });
  } catch (error) {
    console.error("Daily Shipment Report Error:", error);
    return res.status(500).json({ message: "Failed to load daily shipment report" });
  }
};

exports.getShipmentsDb = async (req, res) => {
  try {
    const brand = req.query.brand;
    const vendor = req.query.vendor;
    const orderId = req.query.order_id ?? req.query.order;
    const itemCode = req.query.item_code;
    const container = req.query.container ?? req.query.container_number;
    const statusFilter = normalizeFilterValue(req.query.status);
    const page = parsePositiveInt(req.query.page, 1);
    const limit = Math.min(200, parsePositiveInt(req.query.limit, 20));
    const shipmentData = await getShipmentDataset({
      brand,
      vendor,
      orderId,
      itemCode,
      container,
      statusFilter,
      sortToken: req.query.sort,
      sortByInput: req.query.sort_by ?? req.query.sortBy,
      sortOrderInput: req.query.sort_order ?? req.query.sortOrder,
      user: req.user,
    });
    const totalRecords = shipmentData.rows.length;
    const totalPages = Math.max(1, Math.ceil(totalRecords / limit));
    const safePage = Math.min(page, totalPages);
    const skip = (safePage - 1) * limit;
    const paginatedData = shipmentData.rows.slice(skip, skip + limit);

    return res.status(200).json({
      success: true,
      count: totalRecords,
      page_count: paginatedData.length,
      total_count: totalRecords,
      data: paginatedData,
      pagination: {
        page: safePage,
        limit,
        totalPages,
        totalRecords,
      },
      sort: shipmentData.sort,
      summary: shipmentData.summary,
      filters: shipmentData.filters,
    });
  } catch (error) {
    console.error("Get Shipments DB Error:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to fetch shipment list",
      error: error.message,
    });
  }
};

exports.checkShipmentRows = async (req, res) => {
  try {
    const rawShipments = Array.isArray(req.body?.shipments)
      ? req.body.shipments
      : [];

    const shipmentRefs = rawShipments
      .map((entry) => ({
        lineType:
          String(entry?.line_type || entry?.lineType || "order")
            .trim()
            .toLowerCase() === "sample"
            ? "sample"
            : "order",
        entityId: String(
          entry?.order_id || entry?.orderId || entry?._id || "",
        ).trim(),
        shipmentId: String(
          entry?.shipment_id || entry?.shipmentId || entry?._shipment_id || "",
        ).trim(),
      }))
      .filter((entry) => entry.entityId || entry.shipmentId);

    if (shipmentRefs.length === 0) {
      return res.status(400).json({
        message: "Select at least one shipment row to check",
      });
    }

    const invalidRef = shipmentRefs.find(
      (entry) =>
        !mongoose.Types.ObjectId.isValid(entry.entityId) ||
        !mongoose.Types.ObjectId.isValid(entry.shipmentId),
    );
    if (invalidRef) {
      return res.status(400).json({
        message: "Invalid order or shipment row selected",
      });
    }

    const orderIds = [
      ...new Set(
        shipmentRefs
          .filter((entry) => entry.lineType === "order")
          .map((entry) => entry.entityId),
      ),
    ];
    const sampleIds = [
      ...new Set(
        shipmentRefs
          .filter((entry) => entry.lineType === "sample")
          .map((entry) => entry.entityId),
      ),
    ];
    const [orders, samples] = await Promise.all([
      orderIds.length > 0
        ? Order.find(applyDataAccessMatch({ _id: { $in: orderIds } }, req.user))
        : [],
      sampleIds.length > 0
        ? Sample.find(
            applyDataAccessMatch({ _id: { $in: sampleIds } }, req.user, {
              vendorFields: ["vendor"],
            }),
          )
        : [],
    ]);
    const ordersById = new Map(
      orders.map((orderDoc) => [String(orderDoc._id), orderDoc]),
    );
    const samplesById = new Map(
      samples.map((sampleDoc) => [String(sampleDoc._id), sampleDoc]),
    );
    const selectedRows = [];

    for (const ref of shipmentRefs) {
      const parentDoc =
        ref.lineType === "sample"
          ? samplesById.get(ref.entityId)
          : ordersById.get(ref.entityId);
      if (!parentDoc) {
        return res.status(404).json({
          message:
            ref.lineType === "sample"
              ? "One or more selected samples were not found"
              : "One or more selected orders were not found",
        });
      }

      const shipmentEntry = parentDoc.shipment?.id(ref.shipmentId);
      if (!shipmentEntry) {
        return res.status(404).json({
          message: "One or more selected shipment rows were not found",
        });
      }

      if (shipmentEntry?.checked?.checked) {
        return res.status(400).json({
          message: "One or more selected shipment rows are already checked",
        });
      }

      const container = String(shipmentEntry?.container || "").trim();
      if (!container) {
        return res.status(400).json({
          message: "Selected shipment rows must have a container number",
        });
      }

      selectedRows.push({
        lineType: ref.lineType,
        parentDoc,
        shipmentEntry,
        container,
      });
    }

    const selectedContainers = [
      ...new Set(selectedRows.map((entry) => entry.container.toLowerCase())),
    ];
    if (selectedContainers.length !== 1) {
      return res.status(400).json({
        message:
          "Shipment rows can be checked for only one selected container at a time",
      });
    }

    const updatedAt = new Date();
    const actor = buildAuditActor(req.user);
    const orderSnapshots = new Map();

    selectedRows.forEach(({ lineType, parentDoc, shipmentEntry }) => {
      if (lineType === "order") {
        const orderKey = String(parentDoc._id);
        if (!orderSnapshots.has(orderKey)) {
          orderSnapshots.set(orderKey, {
            orderDoc: parentDoc,
            beforeSnapshot: buildOrderEditLogSnapshot(parentDoc),
          });
        }
      }

      shipmentEntry.checked = {
        checked: true,
        checked_by: req.user?._id || null,
      };
      shipmentEntry.updated_at = updatedAt;
      shipmentEntry.updated_by = actor;
      parentDoc.updated_by = actor;
    });

    const parentDocsToSave = [
      ...new Map(
        selectedRows.map(({ lineType, parentDoc }) => [
          `${lineType}:${String(parentDoc?._id || "")}`,
          parentDoc,
        ]),
      ).values(),
    ];

    await Promise.all(
      parentDocsToSave.map(async (parentDoc) => parentDoc.save()),
    );

    await Promise.all(
      [...orderSnapshots.values()].map(({ orderDoc, beforeSnapshot }) =>
        createOrderEditLog({
          reqUser: req.user,
          operationType: "order_edit",
          beforeSnapshot,
          afterSnapshot: buildOrderEditLogSnapshot(orderDoc),
          extraRemarks: [
            `Shipment rows checked for container ${selectedRows[0]?.container || ""}.`,
          ],
        }),
      ),
    );

    return res.status(200).json({
      success: true,
      message: `${selectedRows.length} shipment row${selectedRows.length === 1 ? "" : "s"} checked successfully`,
      data: {
        checked_count: selectedRows.length,
        container: selectedRows[0]?.container || "",
      },
    });
  } catch (error) {
    console.error("Check Shipment Rows Error:", error);
    return res.status(500).json({
      message: "Failed to check shipment rows",
      error: error.message,
    });
  }
};

exports.exportShipmentsDb = async (req, res) => {
  try {
    const brand = req.query.brand;
    const vendor = req.query.vendor;
    const orderId = req.query.order_id ?? req.query.order;
    const itemCode = req.query.item_code;
    const container = req.query.container ?? req.query.container_number;
    const statusFilter = normalizeFilterValue(req.query.status);
    const exportFormat =
      String(req.query.format || "")
        .trim()
        .toLowerCase() === "csv"
        ? "csv"
        : "xlsx";

    const shipmentData = await getShipmentDataset({
      brand,
      vendor,
      orderId,
      itemCode,
      container,
      statusFilter,
      sortToken: req.query.sort,
      sortByInput: req.query.sort_by ?? req.query.sortBy,
      sortOrderInput: req.query.sort_order ?? req.query.sortOrder,
      user: req.user,
    });

    const columns = [
      { key: "order_id", header: "PO" },
      { key: "brand", header: "Brand" },
      { key: "vendor", header: "Vendor" },
      { key: "item_code", header: "Item Code" },
      { key: "description", header: "Description" },
      { key: "status", header: "Status" },
      { key: "order_quantity", header: "Order Quantity" },
      { key: "order_date", header: "Order Date" },
      { key: "etd", header: "ETD" },
      { key: "stuffing_date", header: "Stuffing Date" },
      { key: "container", header: "Container Number" },
      { key: "invoice_number", header: "Invoice Number" },
      { key: "quantity", header: "Shipment Quantity" },
      { key: "shipment_cbm", header: "Stuffed CBM" },
      { key: "shipment_cft", header: "Stuffed CFT" },
      { key: "pending", header: "Pending" },
      { key: "remaining_remarks", header: "Remarks" },
    ];

    const exportRows = shipmentData.rows.map((row) => ({
      order_id: String(row?.order_id || "").trim(),
      brand: String(row?.brand || "").trim(),
      vendor: normalizeLooseString(row?.vendor),
      item_code: String(row?.item_code || "").trim(),
      description: String(row?.description || "").trim(),
      status: String(row?.status || "").trim(),
      order_quantity: Number(row?.order_quantity || 0),
      order_date: formatDateDDMMYYYY(row?.order_date, ""),
      etd: formatDateDDMMYYYY(row?.ETD, ""),
      stuffing_date: formatDateDDMMYYYY(row?.stuffing_date, ""),
      container: String(row?.container || "").trim(),
      invoice_number: normalizeShipmentInvoiceNumber(row?.invoice_number),
      quantity: Number(row?.quantity || 0),
      shipment_cbm: Number(row?.shipment_cbm || 0),
      shipment_cft: !row?.shipment_id ? "" : row?.shipment_cft == null ? "Missing" : row.shipment_cft,
      pending: Number(row?.pending || 0),
      remaining_remarks: String(row?.remaining_remarks || "").trim(),
    }));

    const headerRow = columns.map((column) => column.header);
    const dataRows = exportRows.map((row) =>
      columns.map((column) => row[column.key] ?? ""),
    );

    const fileDate = new Date().toISOString().slice(0, 10);
    const baseFileName = `shipments-${fileDate}`;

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
    XLSX.utils.book_append_sheet(workbook, worksheet, "Shipments");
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
  } catch (error) {
    console.error("Export Shipments DB Error:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to export shipment list",
      error: error.message,
    });
  }
};

const getContainerFilters = (query) => ({
  brand: query.brand,
  vendor: query.vendor,
  country: query.country,
  container: query.container ?? query.container_number,
  checked_status: query.checked_status,
  dateType: query.date_type,
  fromDate: query.from_date ?? query.fromDate ?? query.start_date ?? query.startDate,
  toDate: query.to_date ?? query.toDate ?? query.end_date ?? query.endDate,
});

const addContainerEudrStatus = async (rows, user) => {
  const containers = rows
    .filter((row) => row.shipping_ETA && row.shipping_ETA >= "2026-12-28")
    .map((row) => row.container);
  const [statuses, chains] = await Promise.all([
    getContainerEudrStatuses(containers, user, ACTIVE_ORDER_MATCH),
    getContainerChainLinks(containers, user),
  ]);
  for (const row of rows) {
    const containerKey = eudrContainerKey(row.container);
    row.eudr_status = statuses.get(containerKey) ?? "not_applicable";
    row.eudr_chain = chains.links.get(containerKey) || null;
  }
  return chains.unavailable;
};

exports.getContainersDb = async (req, res) => {
  try {
    const shipmentMatch = { "shipment.container": /\S/ };
    const [orderBrands, sampleBrands] = await Promise.all([
      Order.distinct("brand", applyDataAccessMatch({ ...ACTIVE_ORDER_MATCH, ...shipmentMatch }, req.user)),
      Sample.distinct("brand", applyDataAccessMatch(shipmentMatch, req.user, { vendorFields: ["vendor"] })),
    ]);
    const containerData = await getContainerDataset({
      ...getContainerFilters(req.query),
      includeItemDetails: req.query.include_item_details === "true",
      user: req.user,
    });
    if (req.query.include_item_details === "true") {
      const shipmentKeys = containerData.rows.flatMap((row) =>
        row.item_details.map((item) => item.shipment_key).filter(Boolean),
      );
      const documents = await containerDocuments.listFilesByShipment(shipmentKeys);
      for (const row of containerData.rows) {
        const uniqueFiles = new Map();
        for (const item of row.item_details) {
          for (const file of documents.get(item.shipment_key) || []) {
            uniqueFiles.set(`${file.id}/${file.kind}/${file.version}`, { ...file, shipment_key: item.shipment_key });
          }
        }
        row.documents = [...uniqueFiles.values()].sort((a, b) => b.uploaded_at - a.uploaded_at);
      }
    }

    const includeEudrStatus = req.query.include_eudr_status === "true";
    let chainLookupUnavailable = false;
    if (includeEudrStatus) {
      chainLookupUnavailable = await addContainerEudrStatus(containerData.rows, req.user);
    }

    return res.status(200).json({
      success: true,
      count: containerData.rows.length,
      data: containerData.rows,
      summary: containerData.summary,
      ...(includeEudrStatus ? { eudr_chain_lookup_unavailable: chainLookupUnavailable } : {}),
      filters: { ...containerData.filters, weekly_report_brands: normalizeDistinctValues([...orderBrands, ...sampleBrands]) },
    });
  } catch (error) {
    console.error("Get Containers DB Error:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to fetch containers list",
      error: error.message,
    });
  }
};

exports.exportContainersDb = async (req, res) => {
  try {
    const { rows } = await getContainerDataset({
      ...getContainerFilters(req.query),
      user: req.user,
    });
    await addContainerEudrStatus(rows, req.user);

    const headers = [
      "Container", "Brand", "Vendor", "Country", "Shipping Date", "ETD", "ETA",
      "Checked Status", "EUDR Required", "Item Count", "Total CBM",
    ];
    const eudrLabels = {
      required: "EUDR required",
      needs_hsn_review: "Needs HSN review",
      not_required: "Not required",
      not_applicable: "NA",
    };
    const dataRows = rows.map((row) => [
      row.container,
      row.brand,
      row.vendor,
      row.country,
      formatDateDDMMYYYY(row.shipping_date),
      formatDateDDMMYYYY(row.shipping_ETD),
      formatDateDDMMYYYY(row.shipping_ETA),
      row.checked_status,
      row.eudr_chain ? "EUDR chain started" : eudrLabels[row.eudr_status] || "",
      row.item_count,
      row.total_cbm,
    ]);
    const worksheet = XLSX.utils.aoa_to_sheet([headers, ...dataRows]);
    worksheet["!cols"] = headers.map((header, index) => ({
      wch: Math.min(50, dataRows.reduce(
        (width, row) => Math.max(width, String(row[index] ?? "").length),
        header.length,
      ) + 2),
    }));
    worksheet["!autofilter"] = { ref: worksheet["!ref"] };
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, "Containers");

    const fileName = `containers-${new Date().toISOString().slice(0, 10)}.xlsx`;
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.setHeader("Content-Disposition", `attachment; filename="${fileName}"`);
    return res.status(200).send(XLSX.write(workbook, { type: "buffer", bookType: "xlsx" }));
  } catch (error) {
    console.error("Export Containers DB Error:", error);
    return res.status(500).json({ success: false, message: "Failed to export containers" });
  }
};

exports.exportFilteredContainerReport = async (req, res) => {
  try {
    const selectedFilters = getContainerFilters(req.query);
    const { rows, filters } = await getContainerDataset({
      ...selectedFilters,
      user: req.user,
    });
    const pdf = await renderPdf(buildFilteredContainerReport(rows, {
      dateType: filters.date_type,
      fromDate: filters.from_date,
      toDate: filters.to_date,
      brand: normalizeFilterValue(selectedFilters.brand),
      vendor: normalizeFilterValue(selectedFilters.vendor),
      country: normalizeFilterValue(selectedFilters.country),
      container: normalizeFilterValue(selectedFilters.container),
      checkedStatus: normalizeFilterValue(selectedFilters.checked_status),
    }));
    return res.attachment(`container-filtered-report-${toISODateString(new Date())}.pdf`).send(pdf);
  } catch (error) {
    console.error("Export Filtered Container Report Error:", error);
    return res.status(500).json({ message: "Failed to export the filtered container report" });
  }
};

exports.exportWeeklyContainerReport = async (req, res) => {
  const week = getContainerEtaWeek(req.query.date);
  if (!week) return res.status(400).json({ message: "Select a valid date for the ETA week" });

  try {
    const reportBrands = normalizeDistinctValues(
      [req.query.brand].flat().filter((brand) => typeof brand === "string").map(normalizeFilterValue),
    );
    const { rows } = await getContainerDataset({ reportBrands, user: req.user });
    const pdf = await renderPdf(buildWeeklyContainerReport(rows, { ...week, brands: reportBrands }));
    return res.attachment(`container-shipment-report-${week.start}.pdf`).send(pdf);
  } catch (error) {
    console.error("Export Weekly Container Report Error:", error);
    return res.status(500).json({ message: "Failed to export the weekly container report" });
  }
};

exports.uploadContainerDocuments = async (req, res) => {
  try {
    const container = String(req.body?.current_container || "").trim();
    let shipmentIds;
    try {
      shipmentIds = JSON.parse(req.body?.shipment_ids);
    } catch {
      return res.status(400).json({ message: "Select the shipments for these documents." });
    }
    if (!container || !Array.isArray(shipmentIds) || !shipmentIds.length ||
        !shipmentIds.every((id) => typeof id === "string" && mongoose.isObjectIdOrHexString(id))) {
      return res.status(400).json({ message: "Select the shipments for these documents." });
    }
    if (!Object.keys(req.files || {}).length) {
      return res.status(400).json({ message: "Choose an invoice or packing list to upload." });
    }

    const requestedIds = new Set(shipmentIds.map((id) => id.toLowerCase()));
    const match = {
      shipment: { $elemMatch: {
        _id: { $in: [...requestedIds] },
        container: { $regex: `^${escapeRegex(container)}$`, $options: "i" },
      } },
    };
    const [orders, samples] = await Promise.all([
      Order.find(applyDataAccessMatch({ ...ACTIVE_ORDER_MATCH, ...match }, req.user))
        .select("shipment._id shipment.container").lean(),
      Sample.find(applyDataAccessMatch(match, req.user, { vendorFields: ["vendor"] }))
        .select("shipment._id shipment.container").lean(),
    ]);
    const matchingIds = new Set();
    const shipmentKeys = [];
    const containerKey = container.toLowerCase();
    for (const [type, records] of [["order", orders], ["sample", samples]]) {
      for (const record of records) {
        for (const entry of record.shipment) {
          const id = String(entry._id);
          if (entry.container?.trim().toLowerCase() !== containerKey || !requestedIds.has(id)) continue;
          matchingIds.add(id);
          shipmentKeys.push(containerDocuments.shipmentKey(type, record._id, id));
        }
      }
    }
    if (matchingIds.size !== requestedIds.size) {
      return res.status(404).json({ message: "One or more shipment records were not found in this container." });
    }
    await containerDocuments.saveFiles(req.files, shipmentKeys, req.user._id);
    return res.status(204).end();
  } catch (error) {
    if (!error.statusCode || error.statusCode >= 500) console.error("Container document upload failed:", error);
    return res.status(error.statusCode || 502).json({
      message: error.statusCode ? error.message : "Could not save container documents. Retry the upload.",
    });
  }
};

exports.downloadContainerDocument = async (req, res) => {
  try {
    const { id, kind, key } = req.params;
    const notFound = () => res.status(404).json({ message: "Container document was not found." });
    const [type, parentId, shipmentId] = key.split(":");
    if (!/^(order|sample):[a-f0-9]{24}:[a-f0-9]{24}$/.test(key)) return notFound();

    const match = { _id: parentId, "shipment._id": shipmentId };
    const [batch, parent] = await Promise.all([
      ContainerDocument.findOne({ _id: id, shipment_keys: key }).lean(),
      type === "sample"
        ? Sample.exists(applyDataAccessMatch(match, req.user, { vendorFields: ["vendor"] }))
        : Order.exists(applyDataAccessMatch({ ...ACTIVE_ORDER_MATCH, ...match }, req.user)),
    ]);
    const file = batch?.files.find((entry) => entry.kind === kind);
    if (file && parent) {
      const url = await containerDocuments.getDownloadUrl(containerDocuments.getFileForShipment(batch, file, key));
      return res.set("Cache-Control", "private, no-store").redirect(302, url);
    }
    return notFound();
  } catch (error) {
    console.error("Container document download failed:", error);
    return res.status(502).json({ message: "Could not download the container document." });
  }
};

exports.updateContainer = async (req, res) => {
  try {
    const currentContainer = normalizeFilterValue(req.body?.current_container);
    const nextContainer = String(
      req.body?.container ?? currentContainer ?? "",
    ).trim();

    if (!currentContainer) {
      return res.status(400).json({ message: "Current container is required" });
    }

    if (!/^[A-Za-z]{4}-\d{6}-\d{1}$/.test(nextContainer)) {
      return res.status(400).json({
        message:
          "Container number must be in the format 'AAAA-111111-2' (4 letters, hyphen, 6 digits, hyphen, 1 digit)",
      });
    }

    const shipmentUpdates = { container: nextContainer };
    if (hasOwn(req.body, "invoice_number")) {
      shipmentUpdates.invoice_number = normalizeShipmentInvoiceNumber(
        req.body.invoice_number,
      );
    }

    for (const [field, label] of [
      ["stuffing_date", "shipping date"],
      ["shipping_ETD", "ETD"],
      ["shipping_ETA", "ETA"],
    ]) {
      if (!hasOwn(req.body, field)) continue;
      const value = req.body[field];
      if (value === null || String(value).trim() === "") {
        shipmentUpdates[field] = null;
        continue;
      }
      const parsedDate = parseDateLike(value);
      if (!parsedDate) {
        return res.status(400).json({ message: `Invalid ${label}` });
      }
      shipmentUpdates[field] = parsedDate;
    }

    const containerMatch = {
      "shipment.container": {
        $regex: `^${escapeRegex(currentContainer)}$`,
        $options: "i",
      },
    };
    const [orders, samples] = await Promise.all([
      Order.find(applyDataAccessMatch(containerMatch, req.user)),
      Sample.find(
        applyDataAccessMatch(containerMatch, req.user, {
          vendorFields: ["vendor"],
        }),
      ),
    ]);

    const updatedAt = new Date();
    const actor = buildAuditActor(req.user);
    const currentContainerKey = currentContainer.toLowerCase();
    const shipmentKeys = [];
    const updateShipmentEntries = (parentDoc, type) => {
      let count = 0;
      (Array.isArray(parentDoc?.shipment) ? parentDoc.shipment : []).forEach(
        (entry) => {
          if (
            String(entry?.container || "").trim().toLowerCase() !==
            currentContainerKey
          ) {
            return;
          }
          Object.assign(entry, shipmentUpdates, {
            updated_at: updatedAt,
            updated_by: actor,
          });
          shipmentKeys.push(containerDocuments.shipmentKey(type, parentDoc._id, entry._id));
          count += 1;
        },
      );
      if (count > 0) parentDoc.updated_by = actor;
      return count;
    };

    const orderUpdates = orders
      .map((orderDoc) => {
        const beforeSnapshot = buildOrderEditLogSnapshot(orderDoc);
        const shipmentCount = updateShipmentEntries(orderDoc, "order");
        return shipmentCount > 0
          ? { orderDoc, beforeSnapshot, shipmentCount }
          : null;
      })
      .filter(Boolean);
    const sampleUpdates = samples
      .map((sampleDoc) => ({
        sampleDoc,
        shipmentCount: updateShipmentEntries(sampleDoc, "sample"),
      }))
      .filter((entry) => entry.shipmentCount > 0);

    const updatedShipmentCount =
      orderUpdates.reduce((sum, entry) => sum + entry.shipmentCount, 0) +
      sampleUpdates.reduce((sum, entry) => sum + entry.shipmentCount, 0);
    if (updatedShipmentCount === 0) {
      return res.status(404).json({ message: "Container records were not found" });
    }

    await containerDocuments.saveFiles(req.files, shipmentKeys, req.user._id, req.body?.document_replacements);
    await Promise.all([
      ...orderUpdates.map(({ orderDoc }) => orderDoc.save()),
      ...sampleUpdates.map(({ sampleDoc }) => sampleDoc.save()),
    ]);
    await Promise.all(
      orderUpdates.map(({ orderDoc, beforeSnapshot }) =>
        createOrderEditLog({
          reqUser: req.user,
          operationType: "order_edit",
          beforeSnapshot,
          afterSnapshot: buildOrderEditLogSnapshot(orderDoc),
          extraRemarks: [
            `Container details updated for ${currentContainer}.`,
          ],
        }),
      ),
    );

    return res.status(200).json({
      success: true,
      message: `${updatedShipmentCount} shipment record${updatedShipmentCount === 1 ? "" : "s"} updated successfully`,
      data: {
        container: nextContainer,
        order_records: orderUpdates.length,
        sample_records: sampleUpdates.length,
        shipment_records: updatedShipmentCount,
      },
    });
  } catch (error) {
    if (!error.statusCode || error.statusCode >= 500) console.error("Update Container Error:", error);
    return res.status(error.statusCode || 500).json({
      success: false,
      message: error.statusCode ? error.message : "Failed to update container records",
    });
  }
};

exports.getShipments = async (req, res) => {
  try {
    const statusesToInclude = ["Inspection Done", "Partial Shipped", "Shipped"];

    const orders = await Order.find(
      applyDataAccessMatch(
        {
          ...ACTIVE_ORDER_MATCH,
          status: { $in: statusesToInclude },
        },
        req.user,
      ),
    )
      .select(
        "order_id item brand vendor status quantity shipment order_date updatedAt",
      )
      .sort({ order_date: -1, updatedAt: -1, order_id: -1 })
      .lean();

    const data = orders.flatMap((order) => {
      const shipmentEntries = Array.isArray(order?.shipment)
        ? order.shipment
        : [];
      const parsedOrderQuantity = Number(order?.quantity);
      const normalizedOrderQuantity = Number.isFinite(parsedOrderQuantity)
        ? parsedOrderQuantity
        : 0;

      const baseRow = {
        _id: order?._id || null,
        order_id: order?.order_id || "",
        brand: order?.brand || "",
        vendor: order?.vendor || "",
        item: {
          item_code: order?.item?.item_code || "",
          description: order?.item?.description || "",
        },
        item_code: order?.item?.item_code || "",
        description: order?.item?.description || "",
        order_quantity: normalizedOrderQuantity,
        shipment: shipmentEntries,
        status: order?.status || "",
      };

      if (shipmentEntries.length === 0) {
        return [
          {
            ...baseRow,
            shipment_id: null,
            stuffing_date: null,
            container: "",
            invoice_number: "N/A",
            quantity: normalizedOrderQuantity,
            pending: normalizedOrderQuantity,
            remaining_remarks: "",
          },
        ];
      }

      return shipmentEntries.map((entry, index) => {
        const parsedShipmentQuantity = Number(entry?.quantity);
        const parsedPending = Number(entry?.pending);

        return {
          ...baseRow,
          shipment_id: entry?._id || `${order?._id || "order"}-${index}`,
          stuffing_date: entry?.stuffing_date || null,
          container: entry?.container || "",
          invoice_number: normalizeShipmentInvoiceNumber(entry?.invoice_number),
          quantity: Number.isFinite(parsedShipmentQuantity)
            ? parsedShipmentQuantity
            : 0,
          pending: Number.isFinite(parsedPending) ? parsedPending : 0,
          remaining_remarks: entry?.remaining_remarks || "",
        };
      });
    });

    return res.status(200).json({
      success: true,
      count: data.length,
      data,
    });
  } catch (error) {
    console.error("Get Shipments Error:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to fetch shipment list",
      error: error.message,
    });
  }
};

exports.editOrder = async (req, res) => {
  try {
    const id = String(req.params.id || "").trim();
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ message: "Invalid order id" });
    }

    const order = await Order.findOne(
      applyDataAccessMatch({ _id: id, ...ACTIVE_ORDER_MATCH }, req.user),
    );
    if (!order) {
      return res.status(404).json({ message: "Order not found" });
    }

    const payload = req.body || {};
    const oldGroup = {
      order_id: order.order_id,
      brand: order.brand,
      vendor: normalizeLooseString(order.vendor),
    };

    const hasBrand = hasOwn(payload, "brand");
    const hasVendor =
      hasOwn(payload, "vendor") ||
      hasOwn(payload, "vendor_id") ||
      hasOwn(payload, "vendorId");
    const hasItemCode = hasOwn(payload, "item_code");
    const hasDescription = hasOwn(payload, "description");
    const hasQuantity = hasOwn(payload, "quantity");
    const hasShipment = hasOwn(payload, "shipment");
    const hasRevisedEtd =
      hasOwn(payload, "revised_ETD") ||
      hasOwn(payload, "revised_etd") ||
      hasOwn(payload, "revisedEtd");
    const requestedEditFields = [
      hasBrand ? "brand" : "",
      hasVendor ? "vendor" : "",
      hasItemCode ? "item_code" : "",
      hasDescription ? "description" : "",
      hasQuantity ? "quantity" : "",
      hasShipment ? "shipment" : "",
      hasRevisedEtd ? "revised_ETD" : "",
    ].filter(Boolean);
    const requesterRole = normalizeUserRoleKey(req.user?.role);
    const canRequesterEditShipmentDetails = isManagerLikeRole(requesterRole);
    const isRequesterAdmin = isAdminLikeRole(requesterRole);
    const archiveRemarkInput = String(
      payload.archive_remark ?? payload.archiveRemark ?? "",
    ).trim();
    const editRemarkInput = String(
      payload.edit_remark ?? payload.editRemark ?? payload.remark ?? "",
    ).trim();
    const beforeEditSnapshot = buildOrderEditLogSnapshot(order);

    if ((hasQuantity || hasShipment) && !canRequesterEditShipmentDetails) {
      return res.status(403).json({
        message:
          "Only admin or manager can edit shipping details or final quantity",
      });
    }

    const nextBrand = hasBrand
      ? String(payload.brand ?? "").trim()
      : String(order.brand || "").trim();
    const nextVendor = hasOwn(payload, "vendor_id")
      ? payload.vendor_id
      : hasOwn(payload, "vendorId")
        ? payload.vendorId
        : hasVendor
          ? payload.vendor
          : order.vendor;
    const nextItemCode = hasItemCode
      ? String(payload.item_code ?? "").trim()
      : String(order?.item?.item_code || "").trim();
    const nextDescription = hasDescription
      ? String(payload.description ?? "").trim()
      : String(order?.item?.description || "").trim();
    const nextQuantity = hasQuantity
      ? Number(payload.quantity)
      : Number(order.quantity || 0);
    const rawRevisedEtd = hasOwn(payload, "revised_ETD")
      ? payload.revised_ETD
      : hasOwn(payload, "revised_etd")
        ? payload.revised_etd
        : payload.revisedEtd;

    if (!nextBrand) {
      return res.status(400).json({ message: "brand is required" });
    }

    if (!normalizeLooseString(nextVendor)) {
      return res.status(400).json({ message: "vendor is required" });
    }

    assertUserDataAccess(req.user, {
      brands: [nextBrand],
      vendors: [nextVendor],
    });
    await assertBrandVendorAssociations([
      { brand: nextBrand, vendor: nextVendor },
    ]);

    if (!nextItemCode) {
      return res.status(400).json({ message: "item_code is required" });
    }

    if (!Number.isFinite(nextQuantity) || nextQuantity < 0) {
      return res.status(400).json({
        message: "quantity must be a valid non-negative number",
      });
    }

    let nextRevisedEtd = order.revised_ETD || null;
    if (hasRevisedEtd) {
      const revisedEtdInput = String(rawRevisedEtd ?? "").trim();
      if (!revisedEtdInput) {
        nextRevisedEtd = null;
      } else {
        const parsedRevisedEtd = parseDateLike(revisedEtdInput);
        if (!parsedRevisedEtd) {
          return res.status(400).json({
            message: "revised_ETD must be a valid date",
          });
        }
        nextRevisedEtd = parsedRevisedEtd;
      }
    }

    if (
      nextItemCode !== String(order?.item?.item_code || "").trim() &&
      (await Order.exists({
        _id: { $ne: order._id },
        ...ACTIVE_ORDER_MATCH,
        order_id: order.order_id,
        "item.item_code": nextItemCode,
      }))
    ) {
      return res.status(400).json({
        message:
          "Another item with the same order_id and item_code already exists",
      });
    }

    if (nextQuantity === 0) {
      if (!isRequesterAdmin) {
        return res.status(403).json({
          message: "Only admin can archive an order by setting quantity to 0",
        });
      }

      if (!archiveRemarkInput) {
        return res.status(400).json({
          message: "archive remark is required when quantity is 0",
        });
      }

      order.item = order.item || {};
      order.brand = nextBrand;
      order.vendor = nextVendor;
      order.item.item_code = nextItemCode;
      order.item.description = nextDescription;
      order.quantity = 0;
      order.shipment = [];
      order.archived_previous_status =
        normalizeRestorableArchivedStatus(order.status) || null;
      order.status = "Cancelled";
      order.total_po_cbm = 0;
      order.archived = true;
      order.archived_remark = archiveRemarkInput;
      order.archived_at = new Date();
      order.archived_by = {
        user: req.user?._id || null,
        name: buildArchivedByName(req.user),
      };
      order.updated_by = buildAuditActor(req.user);
      await order.save();

      const archiveCalendarSync = [];
      try {
        const syncResult = await syncOrderGroup(oldGroup);
        archiveCalendarSync.push({
          group: oldGroup,
          ok: true,
          result: syncResult,
        });
      } catch (syncErr) {
        archiveCalendarSync.push({
          group: oldGroup,
          ok: false,
          error: syncErr?.message || String(syncErr),
        });
        console.error("Google Calendar sync failed after archiving via edit:", {
          group: oldGroup,
          error: syncErr?.message || String(syncErr),
        });
      }

      await createOrderEditLog({
        reqUser: req.user,
        operationType: "order_edit_archive",
        beforeSnapshot: beforeEditSnapshot,
        afterSnapshot: buildOrderEditLogSnapshot(order),
        calendarSyncResults: archiveCalendarSync,
        extraRemarks: [
          "Order archived through edit-order route (quantity set to 0).",
          editRemarkInput ? `Edit remark: ${editRemarkInput}` : "",
          requestedEditFields.length > 0
            ? `Requested fields: ${requestedEditFields.join(", ")}.`
            : "",
        ],
      });

      return res.status(200).json({
        message: "Order archived successfully",
        archived: true,
        data: order,
      });
    }

    const updatedAt = new Date();
    const shouldRebuildShipment = hasShipment || hasQuantity;
    let adjustedShipment = Array.isArray(order.shipment) ? order.shipment : [];
    let qcRecord = null;
    if (order.qc_record && mongoose.Types.ObjectId.isValid(order.qc_record)) {
      qcRecord = await QC.findById(order.qc_record);
    }
    if (!qcRecord) {
      qcRecord = await QC.findOne({ order: order._id });
    }

    if (shouldRebuildShipment) {
      const shipmentSource = hasShipment
        ? payload.shipment
        : order.shipment || [];
      let normalizedShipmentSource;
      try {
        normalizedShipmentSource = normalizeShipmentEntries(shipmentSource);
      } catch (shipmentError) {
        return res.status(400).json({
          message: shipmentError?.message || "Invalid shipment payload",
        });
      }
      if (
        getShipmentQuantityTotal(normalizedShipmentSource) >
        getShippableQuantity({ orderQuantity: nextQuantity, qcRecord })
      ) {
        return res.status(400).json({
          message: "shipping quantity cannot exceed available qc passed quantity",
        });
      }
      adjustedShipment = fitShipmentEntriesToOrderQuantity(
        normalizedShipmentSource,
        nextQuantity,
        {
          user: req.user,
          updatedAt,
        },
      );
    }
    const shippedQuantity = getShipmentQuantityTotal(adjustedShipment);

    if (qcRecord) {
      qcRecord.item = qcRecord.item || {};
      qcRecord.order_meta = qcRecord.order_meta || {};
      qcRecord.quantities = qcRecord.quantities || {};

      qcRecord.item.item_code = nextItemCode;
      qcRecord.item.description = nextDescription;
      qcRecord.order_meta.brand = nextBrand;
      qcRecord.order_meta.vendor = nextVendor;

      if (hasQuantity) {
        updateQcOrderDemand(qcRecord, nextQuantity);
      }
    }

    order.item = order.item || {};
    order.brand = nextBrand;
    order.vendor = nextVendor;
    order.quantity = nextQuantity;
    order.item.item_code = nextItemCode;
    order.item.description = nextDescription;
    applyRevisedEtdUpdateToOrder({
      orderDoc: order,
      nextRevisedEtd,
      user: req.user,
      updatedAt,
    });
    if (shouldRebuildShipment) {
      order.shipment = adjustedShipment;
    }
    order.updated_by = buildAuditActor(req.user);

    order.status = computeOrderStatus({
      orderQuantity: nextQuantity,
      shippedQuantity,
      qcRecord,
    });

    if (qcRecord && !order.qc_record) {
      order.qc_record = qcRecord._id;
    }

    await applyTotalPoCbmToOrder(order);
    await order.save();
    if (qcRecord) {
      await qcRecord.save();
    }

    try {
      await upsertItemFromOrder(order, {
        overwriteDescription: hasDescription && beforeEditSnapshot.description !== nextDescription,
      });
    } catch (itemSyncError) {
      console.error("Item sync after order edit failed:", {
        orderId: order.order_id,
        itemCode: order?.item?.item_code,
        error: itemSyncError?.message || String(itemSyncError),
      });
    }

    const newGroup = {
      order_id: order.order_id,
      brand: order.brand,
      vendor: normalizeLooseString(order.vendor),
    };

    const groupMap = new Map();
    groupMap.set(
      `${oldGroup.order_id}__${oldGroup.brand}__${normalizeLooseString(oldGroup.vendor)}`,
      oldGroup,
    );
    groupMap.set(
      `${newGroup.order_id}__${newGroup.brand}__${normalizeLooseString(newGroup.vendor)}`,
      newGroup,
    );
    const groupsToSync = [...groupMap.values()];

    const syncSettled = await Promise.allSettled(
      groupsToSync.map((group) => syncOrderGroup(group)),
    );

    const calendar_sync = syncSettled.map((entry, index) => {
      const group = groupsToSync[index];
      if (entry.status === "fulfilled") {
        return { group, ok: true, result: entry.value };
      }
      return {
        group,
        ok: false,
        error: entry.reason?.message || String(entry.reason),
      };
    });

    await createOrderEditLog({
      reqUser: req.user,
      operationType: "order_edit",
      beforeSnapshot: beforeEditSnapshot,
      afterSnapshot: buildOrderEditLogSnapshot(order),
      calendarSyncResults: calendar_sync,
      extraRemarks: [
        requestedEditFields.length > 0
          ? `Requested fields: ${requestedEditFields.join(", ")}.`
          : "",
        editRemarkInput ? `Edit remark: ${editRemarkInput}` : "",
      ].filter(Boolean),
    });

    return res.status(200).json({
      message: "Order updated successfully",
      data: order,
      calendar_sync,
    });
  } catch (error) {
    console.error("Edit Order Error:", error);
    return res.status(error?.statusCode || 500).json({
      message: "Failed to update order",
      error: error.message,
    });
  }
};

exports.bulkUpdateRevisedEtd = async (req, res) => {
  try {
    const payload = req.body || {};
    const orderIds = [
      ...new Set(
        (Array.isArray(payload.order_ids) ? payload.order_ids : [])
          .map((value) => String(value || "").trim())
          .filter(Boolean),
      ),
    ];
    const rawRevisedEtd = hasOwn(payload, "revised_ETD")
      ? payload.revised_ETD
      : hasOwn(payload, "revised_etd")
        ? payload.revised_etd
        : payload.revisedEtd;

    if (orderIds.length === 0) {
      return res.status(400).json({
        message: "At least one order id is required",
      });
    }

    const invalidOrderIds = orderIds.filter(
      (value) => !mongoose.Types.ObjectId.isValid(value),
    );
    if (invalidOrderIds.length > 0) {
      return res.status(400).json({
        message: "One or more order ids are invalid",
      });
    }

    let nextRevisedEtd = null;
    const revisedEtdInput = String(rawRevisedEtd ?? "").trim();
    if (revisedEtdInput) {
      nextRevisedEtd = parseDateLike(revisedEtdInput);
      if (!nextRevisedEtd) {
        return res.status(400).json({
          message: "revised_ETD must be a valid date",
        });
      }
    }

    const orders = await Order.find(
      applyDataAccessMatch(
        {
          _id: { $in: orderIds },
          ...ACTIVE_ORDER_MATCH,
        },
        req.user,
      ),
    );

    if (orders.length !== orderIds.length) {
      return res.status(404).json({
        message: "One or more selected orders were not found",
      });
    }

    const updatedAt = new Date();
    const updatedRows = [];

    for (const orderDoc of orders) {
      const beforeSnapshot = buildOrderEditLogSnapshot(orderDoc);
      applyRevisedEtdUpdateToOrder({
        orderDoc,
        nextRevisedEtd,
        user: req.user,
        updatedAt,
      });
      orderDoc.updated_by = buildAuditActor(req.user);
      await orderDoc.save();

      await createOrderEditLog({
        reqUser: req.user,
        operationType: "order_edit",
        beforeSnapshot,
        afterSnapshot: buildOrderEditLogSnapshot(orderDoc),
        extraRemarks: [
          `Bulk revised ETD update applied to ${orders.length} row(s).`,
        ],
      });

      updatedRows.push({
        id: String(orderDoc?._id || ""),
        order_id: String(orderDoc?.order_id || "").trim(),
        item_code: String(orderDoc?.item?.item_code || "").trim(),
        revised_ETD: orderDoc?.revised_ETD || null,
      });
    }

    return res.status(200).json({
      message: `Revised ETD updated for ${updatedRows.length} item(s).`,
      count: updatedRows.length,
      data: updatedRows,
    });
  } catch (error) {
    console.error("Bulk Update Revised ETD Error:", error);
    return res.status(500).json({
      message: "Failed to bulk update revised ETD",
      error: error.message,
    });
  }
};

exports.editCompleteOrder = async (req, res) => {
  try {
    const id = String(req.params.id || "").trim();
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ message: "Invalid order id" });
    }

    const anchorOrder = await Order.findOne(
      applyDataAccessMatch({ _id: id, ...ACTIVE_ORDER_MATCH }, req.user),
    );
    if (!anchorOrder) {
      return res.status(404).json({ message: "Order not found" });
    }

    const payload = req.body || {};
    const hasOrderId = hasOwn(payload, "order_id");
    const hasBrand = hasOwn(payload, "brand");
    const hasVendor =
      hasOwn(payload, "vendor") ||
      hasOwn(payload, "vendor_id") ||
      hasOwn(payload, "vendorId");
    const hasOrderDate =
      hasOwn(payload, "order_date") || hasOwn(payload, "orderDate");
    const hasEtd = hasOwn(payload, "ETD") || hasOwn(payload, "etd");
    const requestedEditFields = [
      hasOrderId ? "order_id" : "",
      hasBrand ? "brand" : "",
      hasVendor ? "vendor" : "",
      hasOrderDate ? "order_date" : "",
      hasEtd ? "ETD" : "",
    ].filter(Boolean);

    const nextOrderId = hasOrderId
      ? normalizeOrderKey(payload.order_id)
      : normalizeOrderKey(anchorOrder.order_id);
    const nextBrand = hasBrand
      ? String(payload.brand ?? "").trim()
      : String(anchorOrder.brand || "").trim();
    const nextVendor = hasOwn(payload, "vendor_id")
      ? payload.vendor_id
      : hasOwn(payload, "vendorId")
        ? payload.vendorId
        : hasVendor
          ? payload.vendor
          : anchorOrder.vendor;

    const rawOrderDate = hasOwn(payload, "order_date")
      ? payload.order_date
      : payload.orderDate;
    const rawEtd = hasOwn(payload, "ETD") ? payload.ETD : payload.etd;

    if (!nextOrderId) {
      return res.status(400).json({ message: "order_id is required" });
    }
    if (!nextBrand) {
      return res.status(400).json({ message: "brand is required" });
    }
    if (!normalizeLooseString(nextVendor)) {
      return res.status(400).json({ message: "vendor is required" });
    }

    assertUserDataAccess(req.user, {
      brands: [nextBrand],
      vendors: [nextVendor],
    });
    await assertBrandVendorAssociations([
      { brand: nextBrand, vendor: nextVendor },
    ]);

    let nextOrderDate = anchorOrder.order_date || null;
    if (hasOrderDate) {
      const orderDateInput = String(rawOrderDate ?? "").trim();
      if (!orderDateInput) {
        return res.status(400).json({ message: "order_date is required" });
      }
      const parsedOrderDate = parseDateLike(orderDateInput);
      if (!parsedOrderDate) {
        return res
          .status(400)
          .json({ message: "order_date must be a valid date" });
      }
      nextOrderDate = parsedOrderDate;
    }

    let nextEtd = anchorOrder.ETD || null;
    if (hasEtd) {
      const etdInput = String(rawEtd ?? "").trim();
      if (!etdInput) {
        return res.status(400).json({ message: "ETD is required" });
      }
      const parsedEtd = parseDateLike(etdInput);
      if (!parsedEtd) {
        return res.status(400).json({ message: "ETD must be a valid date" });
      }
      nextEtd = parsedEtd;
    }

    const groupOrders = await Order.find(
      applyDataAccessMatch(
        {
          order_id: anchorOrder.order_id,
          ...ACTIVE_ORDER_MATCH,
        },
        req.user,
      ),
    );
    if (groupOrders.length === 0) {
      return res
        .status(404)
        .json({ message: "No active orders found for this PO" });
    }

    const groupOrderIds = groupOrders.map((orderDoc) => orderDoc._id);
    const beforeSnapshotsById = new Map(
      groupOrders.map((orderDoc) => [
        String(orderDoc._id),
        buildOrderEditLogSnapshot(orderDoc),
      ]),
    );

    const groupItemCodes = normalizeDistinctValues(
      groupOrders.map((orderDoc) => orderDoc?.item?.item_code || ""),
    );
    if (groupItemCodes.length > 0) {
      const conflictingOrder = await Order.findOne({
        _id: { $nin: groupOrderIds },
        ...ACTIVE_ORDER_MATCH,
        order_id: nextOrderId,
        "item.item_code": { $in: groupItemCodes },
      })
        .select("order_id item.item_code")
        .lean();

      if (conflictingOrder) {
        return res.status(400).json({
          message: `Another active order already exists with PO ${nextOrderId} and item ${String(conflictingOrder?.item?.item_code || "").trim() || "N/A"}`,
        });
      }
    }

    const qcRecords = await QC.find({ order: { $in: groupOrderIds } });
    const qcRecordsByOrderId = qcRecords.reduce((accumulator, qcRecord) => {
      const orderKey = String(qcRecord?.order || "").trim();
      if (!accumulator.has(orderKey)) {
        accumulator.set(orderKey, []);
      }
      accumulator.get(orderKey).push(qcRecord);
      return accumulator;
    }, new Map());

    const oldGroupMap = new Map();
    const vendorIdentities = new Map();
    const nextReferenceGroup = await referenceDocuments.groupKey({
      order_id: nextOrderId, brand: nextBrand, vendor: nextVendor,
    }, vendorIdentities);
    const previousReferenceGroups = new Set();
    const referenceGroupById = new Map();
    for (const orderDoc of groupOrders) {
      const previousReferenceGroup = await referenceDocuments.groupKey(orderDoc, vendorIdentities);
      referenceGroupById.set(String(orderDoc._id), previousReferenceGroup);
      if (previousReferenceGroup !== nextReferenceGroup) previousReferenceGroups.add(previousReferenceGroup);
      const oldGroup = {
        order_id: String(orderDoc?.order_id || "").trim(),
        brand: String(orderDoc?.brand || "").trim(),
        vendor: normalizeLooseString(orderDoc?.vendor),
      };
      oldGroupMap.set(
        `${oldGroup.order_id}__${oldGroup.brand}__${normalizeLooseString(oldGroup.vendor)}`,
        oldGroup,
      );

      orderDoc.order_id = nextOrderId;
      orderDoc.brand = nextBrand;
      orderDoc.vendor = nextVendor;
      orderDoc.order_date = nextOrderDate;
      orderDoc.ETD = nextEtd;
      orderDoc.updated_by = buildAuditActor(req.user);

      const linkedQcRecords =
        qcRecordsByOrderId.get(String(orderDoc._id)) || [];
      for (const qcRecord of linkedQcRecords) {
        qcRecord.order_meta = qcRecord.order_meta || {};
        qcRecord.order_meta.order_id = nextOrderId;
        qcRecord.order_meta.brand = nextBrand;
        qcRecord.order_meta.vendor = nextVendor;
      }
    }

    const groupsToMove = [...previousReferenceGroups];
    const moveReferenceHistory = groupsToMove.length > 0 && (
      mongoose.connection.$supportsTransactions !== false ||
      await Order.exists({ "order_reference_documents.group_key": { $in: groupsToMove } })
    );
    if (moveReferenceHistory) {
      await referenceDocuments.inTransaction(async (session) => {
        const currentOrders = await Order.find(
          applyDataAccessMatch({ order_id: anchorOrder.order_id, ...ACTIVE_ORDER_MATCH }, req.user),
        ).select("order_id brand vendor").session(session).lean();
        const vendors = new Map();
        for (const row of currentOrders) {
          if (referenceGroupById.get(String(row._id)) === await referenceDocuments.groupKey(row, vendors)) continue;
          throw Object.assign(new Error("The PO changed. Reload it and try again."), { statusCode: 409 });
        }
        if (currentOrders.length !== groupOrders.length) {
          throw Object.assign(new Error("The PO changed. Reload it and try again."), { statusCode: 409 });
        }
        for (const orderDoc of groupOrders) await orderDoc.save({ session });
        for (const qcRecord of qcRecords) await qcRecord.save({ session });
        await referenceDocuments.moveBatches(groupsToMove, nextReferenceGroup, session);
      });
    } else {
      await Promise.all(groupOrders.map((orderDoc) => orderDoc.save()));
      await Promise.all(qcRecords.map((qcRecord) => qcRecord.save()));
    }

    try {
      await Promise.all(
        groupOrders.map((orderDoc) => upsertItemFromOrder(orderDoc)),
      );
    } catch (itemSyncError) {
      console.error("Item sync after complete order edit failed:", {
        orderId: nextOrderId,
        error: itemSyncError?.message || String(itemSyncError),
      });
    }

    const newGroup = {
      order_id: nextOrderId,
      brand: nextBrand,
      vendor: normalizeLooseString(nextVendor),
    };
    const groupMap = new Map(oldGroupMap);
    groupMap.set(
      `${newGroup.order_id}__${newGroup.brand}__${normalizeLooseString(newGroup.vendor)}`,
      newGroup,
    );
    const groupsToSync = [...groupMap.values()];
    const syncSettled = await Promise.allSettled(
      groupsToSync.map((group) => syncOrderGroup(group)),
    );
    const calendar_sync = syncSettled.map((entry, index) => {
      const group = groupsToSync[index];
      if (entry.status === "fulfilled") {
        return { group, ok: true, result: entry.value };
      }
      return {
        group,
        ok: false,
        error: entry.reason?.message || String(entry.reason),
      };
    });

    for (const orderDoc of groupOrders) {
      await createOrderEditLog({
        reqUser: req.user,
        operationType: "order_edit",
        beforeSnapshot: beforeSnapshotsById.get(String(orderDoc._id)) || {},
        afterSnapshot: buildOrderEditLogSnapshot(orderDoc),
        calendarSyncResults: calendar_sync,
        extraRemarks: [
          `Complete order update applied to ${groupOrders.length} row(s) in this PO.`,
          requestedEditFields.length > 0
            ? `Requested fields: ${requestedEditFields.join(", ")}.`
            : "",
        ],
      });
    }

    return res.status(200).json({
      message: "Complete order updated successfully",
      rows_updated: groupOrders.length,
      group: newGroup,
      data: groupOrders,
      calendar_sync,
    });
  } catch (error) {
    console.error("Edit Complete Order Error:", error);
    return res.status(error?.statusCode || 500).json({
      message: "Failed to update complete order",
      error: error.message,
    });
  }
};

exports.archiveOrder = async (req, res) => {
  try {
    const id = String(req.params.id || "").trim();
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ message: "Invalid order id" });
    }

    const remark = String(
      req.body?.remark ??
        req.body?.archive_remark ??
        req.body?.archiveRemark ??
        "",
    ).trim();
    if (!remark) {
      return res.status(400).json({ message: "archive remark is required" });
    }

    const order = await Order.findOne(
      applyDataAccessMatch({ _id: id, ...ACTIVE_ORDER_MATCH }, req.user),
    );
    if (!order) {
      return res
        .status(404)
        .json({ message: "Order not found or already archived" });
    }

    const group = {
      order_id: order.order_id,
      brand: order.brand,
      vendor: order.vendor,
    };
    const beforeSnapshot = buildOrderEditLogSnapshot(order);

    order.archived = true;
    order.archived_previous_status =
      normalizeRestorableArchivedStatus(order.status) || null;
    order.status = "Cancelled";
    order.archived_remark = remark;
    order.archived_at = new Date();
    order.archived_by = {
      user: req.user?._id || null,
      name: buildArchivedByName(req.user),
    };
    order.updated_by = buildAuditActor(req.user);
    await order.save();

    try {
      await syncOrderGroup(group);
    } catch (syncErr) {
      console.error("Google Calendar sync failed after archiving order:", {
        group,
        error: syncErr?.message || String(syncErr),
      });
    }

    await createOrderEditLog({
      reqUser: req.user,
      operationType: "order_edit_archive",
      beforeSnapshot,
      afterSnapshot: buildOrderEditLogSnapshot(order),
      extraRemarks: ["Order archived through archive-order route."],
    });

    return res.status(200).json({
      success: true,
      message: "Order archived successfully",
      data: order,
    });
  } catch (error) {
    console.error("Archive Order Error:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to archive order",
      error: error.message,
    });
  }
};

exports.unarchiveOrder = async (req, res) => {
  try {
    const id = String(req.params.id || "").trim();
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ message: "Invalid order id" });
    }

    const order = await Order.findOne(
      applyDataAccessMatch({ _id: id, archived: true }, req.user),
    );
    if (!order) {
      return res.status(404).json({ message: "Archived order not found" });
    }

    if (Number(order.quantity || 0) <= 0) {
      return res.status(400).json({
        message: "Zero-quantity archived orders cannot be unarchived",
      });
    }

    const [orderWithRestoreStatus] = await attachArchivedRestoreStatus([
      order.toObject(),
    ]);
    const restoredStatus = normalizeRestorableArchivedStatus(
      orderWithRestoreStatus?.restore_status,
    );
    if (!restoredStatus) {
      return res.status(400).json({
        message:
          "Original status could not be determined for this archived order",
      });
    }

    const group = {
      order_id: order.order_id,
      brand: order.brand,
      vendor: order.vendor,
    };
    const beforeSnapshot = buildOrderEditLogSnapshot(order);

    order.archived = false;
    order.status = restoredStatus;
    order.archived_remark = "";
    order.archived_at = null;
    order.archived_previous_status = null;
    order.archived_by = {
      user: null,
      name: "",
    };
    order.updated_by = buildAuditActor(req.user);
    await order.save();

    try {
      await syncOrderGroup(group);
    } catch (syncErr) {
      console.error("Google Calendar sync failed after unarchiving order:", {
        group,
        error: syncErr?.message || String(syncErr),
      });
    }

    await createOrderEditLog({
      reqUser: req.user,
      operationType: "order_edit",
      beforeSnapshot,
      afterSnapshot: buildOrderEditLogSnapshot(order),
      extraRemarks: [
        `Order unarchived through archived-orders page. Restored status to ${restoredStatus}.`,
      ],
    });

    return res.status(200).json({
      success: true,
      message: `Order unarchived successfully. Restored status to ${restoredStatus}.`,
      restored_status: restoredStatus,
      data: order,
    });
  } catch (error) {
    console.error("Unarchive Order Error:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to unarchive order",
      error: error.message,
    });
  }
};

exports.getArchivedOrders = async (req, res) => {
  try {
    const page = parsePositiveInt(req.query.page, 1);
    const limit = Math.min(200, parsePositiveInt(req.query.limit, 20));
    const skip = (page - 1) * limit;

    const vendor = normalizeFilterValue(req.query.vendor);
    const brand = normalizeFilterValue(req.query.brand);
    const orderId = normalizeFilterValue(req.query.order_id ?? req.query.order);
    const itemSearch = normalizeFilterValue(
      req.query.item ?? req.query.item_search ?? req.query.item_code,
    );

    const match = { archived: true };
    if (vendor) {
      Object.assign(
        match,
        buildVendorFilter({
          field: "vendor",
          vendorId: vendor,
          vendorName: vendor,
        }),
      );
    }
    if (brand) {
      match.brand = brand;
    }
    if (orderId) {
      const escaped = escapeRegex(orderId);
      match.order_id = { $regex: escaped, $options: "i" };
    }
    if (itemSearch) {
      const escaped = escapeRegex(itemSearch);
      match.$or = [
        { "item.item_code": { $regex: escaped, $options: "i" } },
        { "item.description": { $regex: escaped, $options: "i" } },
      ];
    }
    const scopedMatch = applyDataAccessMatch(match, req.user);
    const scopedArchivedMatch = applyDataAccessMatch(
      { archived: true },
      req.user,
    );

    const [rows, totalRecords, vendorsRaw, brandsRaw] = await Promise.all([
      Order.find(scopedMatch)
        .select(
          "order_id item brand vendor quantity archived archived_remark archived_at archived_by archived_previous_status updatedAt",
        )
        .sort({ archived_at: -1, updatedAt: -1, order_id: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      Order.countDocuments(scopedMatch),
      Order.distinct("vendor", scopedArchivedMatch),
      Order.distinct("brand", scopedArchivedMatch),
    ]);
    const rowsWithRestoreStatus = await attachArchivedRestoreStatus(rows);

    return res.status(200).json({
      success: true,
      data: rowsWithRestoreStatus.map((row) => ({
        ...row,
        vendor: normalizeLooseString(row?.vendor),
      })),
      pagination: {
        page,
        limit,
        totalPages: Math.max(1, Math.ceil(totalRecords / limit)),
        totalRecords,
      },
      filters: {
        vendors: normalizeVendorDisplayList(vendorsRaw),
        brands: normalizeDistinctValues(brandsRaw),
      },
    });
  } catch (error) {
    console.error("Get Archived Orders Error:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to fetch archived orders",
      error: error.message,
    });
  }
};

exports.syncZeroQuantityOrdersArchive = async (req, res) => {
  try {
    const remarkInput = String(
      req.body?.remark ?? req.query?.remark ?? "",
    ).trim();
    const remark = remarkInput || "Auto-archived by sync route: quantity <= 0";
    const actorName = buildArchivedByName(req.user) || "System";
    const now = new Date();

    const archiveFilter = {
      quantity: { $lte: 0 },
      archived: { $ne: true },
    };

    const candidates = await Order.find(archiveFilter)
      .select("_id order_id brand vendor status")
      .lean();

    if (candidates.length === 0) {
      const [remarkBackfillResult, statusBackfillResult] = await Promise.all([
        Order.updateMany(
          {
            quantity: { $lte: 0 },
            archived: true,
            $or: [
              { archived_remark: { $exists: false } },
              { archived_remark: null },
              { archived_remark: "" },
            ],
          },
          {
            $set: {
              archived_remark: remark,
            },
          },
        ),
        Order.updateMany(
          {
            quantity: { $lte: 0 },
            archived: true,
            status: { $ne: "Cancelled" },
          },
          {
            $set: {
              status: "Cancelled",
            },
          },
        ),
      ]);

      return res.status(200).json({
        success: true,
        message: "No active zero-quantity orders found to archive",
        archived_count: 0,
        remark_backfilled_count: Number(
          remarkBackfillResult?.modifiedCount || 0,
        ),
        status_backfilled_count: Number(
          statusBackfillResult?.modifiedCount || 0,
        ),
        calendar_sync: [],
      });
    }

    const archiveResult = await Order.bulkWrite(
      candidates.map((entry) => ({
        updateOne: {
          filter: { _id: entry._id },
          update: {
            $set: {
              archived: true,
              status: "Cancelled",
              archived_previous_status:
                normalizeRestorableArchivedStatus(entry.status) || null,
              archived_remark: remark,
              archived_at: now,
              archived_by: {
                user: req.user?._id || null,
                name: actorName,
              },
              updated_by: {
                user: req.user?._id || null,
                name: actorName,
              },
            },
          },
        },
      })),
    );

    const groupMap = new Map();
    for (const order of candidates) {
      const key = `${order.order_id}__${order.brand}__${normalizeLooseString(order.vendor)}`;
      if (!groupMap.has(key)) {
        groupMap.set(key, {
          order_id: order.order_id,
          brand: order.brand,
          vendor: order.vendor,
        });
      }
    }
    const groupsToSync = [...groupMap.values()];
    const syncSettled = await Promise.allSettled(
      groupsToSync.map((group) => syncOrderGroup(group)),
    );
    const calendar_sync = syncSettled.map((entry, index) => {
      const group = groupsToSync[index];
      if (entry.status === "fulfilled") {
        return { group, ok: true, result: entry.value };
      }
      return {
        group,
        ok: false,
        error: entry.reason?.message || String(entry.reason),
      };
    });

    return res.status(200).json({
      success: true,
      message: "Zero-quantity orders archived successfully",
      archived_count: Number(archiveResult?.modifiedCount || 0),
      remark,
      calendar_sync,
    });
  } catch (error) {
    console.error("Sync Zero Quantity Archive Error:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to sync zero-quantity archived orders",
      error: error.message,
    });
  }
};

exports.finalizeOrder = async (req, res) => {
  try {
    const {
      stuffing_date,
      shipping_ETD,
      shipping_ETA,
      container,
      quantity,
      remarks,
      stuffed_by,
      stuffedBy,
      invoice_number,
      invoiceNumber,
      invoice,
    } = req.body;

    const order = await Order.findOne(
      applyDataAccessMatch(
        {
          _id: req.params.id,
          ...ACTIVE_ORDER_MATCH,
        },
        req.user,
      ),
    );
    if (!order) {
      return res.status(404).json({ message: "Order not found" });
    }

    if (order.status === "Shipped" || order.status === "Cancelled") {
      return res.status(400).json({
        message: "Order is already closed",
      });
    }

    if (!stuffing_date || container === undefined || quantity === undefined) {
      return res.status(400).json({
        message: "stuffing_date, container and quantity are required",
      });
    }

    const parsedStuffingDate = parseDateLike(stuffing_date);
    if (!parsedStuffingDate) {
      return res.status(400).json({ message: "Invalid stuffing date" });
    }

    const parsedContainer = String(container).trim();
    if (!parsedContainer) {
      return res.status(400).json({
        message: "container must be a valid non-empty string",
      });
    }
    const CONTAINER_REGEX = /^[A-Za-z]{4}-\d{6}-\d{1}$/;
    if (!CONTAINER_REGEX.test(parsedContainer)) {
      return res.status(400).json({
        message:
          "Container number must be in the format 'AAAA-111111-2' (4 letters, hyphen, 6 digits, hyphen, 1 digit)",
      });
    }

    const parsedInvoiceNumber = normalizeShipmentInvoiceNumber(
      invoice_number ?? invoiceNumber ?? invoice,
      "",
    );
    let shipmentDetails;
    try {
      shipmentDetails = {
        stuffed_by: normalizeShipmentStuffedBy(stuffed_by ?? stuffedBy),
        shipping_ETD: parseOptionalShipmentDate(shipping_ETD, "ETD"),
        shipping_ETA: parseOptionalShipmentDate(shipping_ETA, "ETA"),
      };
    } catch (error) {
      return res.status(400).json({ message: error.message });
    }

    const parsedQuantity = Number(quantity);
    if (!Number.isFinite(parsedQuantity) || parsedQuantity <= 0) {
      return res.status(400).json({
        message: "quantity must be a valid positive number",
      });
    }

    const qcRecord = order?.qc_record
      ? await QC.findById(order.qc_record).select("quantities.qc_passed")
      : await QC.findOne({ order: order._id }).select("quantities.qc_passed");
    const latestPassedInspectionDate = qcRecord
      ? getLatestQualifyingInspectionDate(
          await Inspection.find({ qc: qcRecord._id })
            .select("inspection_date passed status goods_not_ready createdAt")
            .lean(),
        )
      : "";
    if (
      latestPassedInspectionDate &&
      toISODateString(parsedStuffingDate) < latestPassedInspectionDate
    ) {
      return res.status(400).json({
        message: `Stuffing date cannot be before the inspection passed date (${formatDateOnlyDDMMYYYY(latestPassedInspectionDate)}).`,
      });
    }
    const beforeSnapshot = buildOrderEditLogSnapshot(order);
    const updatedAt = new Date();

    const passedQuantity = Number(qcRecord?.quantities?.qc_passed || 0);

    const shippedAlready = (order.shipment || []).reduce(
      (sum, entry) => sum + Number(entry?.quantity || 0),
      0,
    );

    const orderQuantity = Number(order.quantity || 0);
    const remainingQuantity = Math.max(0, orderQuantity - shippedAlready);
    const pending = Math.max(0, remainingQuantity - parsedQuantity);

    if (parsedQuantity > remainingQuantity) {
      return res.status(400).json({
        message: "shipping quantity cannot exceed remaining quantity",
      });
    }

    const shippableFromPassed = Math.max(0, passedQuantity - shippedAlready);
    if (shippableFromPassed <= 0) {
      return res.status(400).json({
        message: "No qc passed quantity is available for shipment",
      });
    }

    if (parsedQuantity > shippableFromPassed) {
      return res.status(400).json({
        message: "shipping quantity cannot exceed available qc passed quantity",
      });
    }

    const needsEudr = eudrNeeded(req.body.eudr_needed);
    if (needsEudr) {
      const item = await Item.findOne({ code: { $regex: `^${escapeRegex(order.item.item_code)}$`, $options: "i" } });
      if (!item) return res.status(400).json({ message: "Item must exist before recording EUDR shipping details" });
      const before = item.toObject();
      await applyShipmentWoodMetadata(item, req.body, req.user);
      appendItemUpdateHistory(item, { before, after: item.toObject(), reqUser: req.user, source: "shipment" });
      await item.save();
    }

    order.shipment = order.shipment || [];
    order.shipment.push({
      ...shipmentDetails,
      eudr_needed: needsEudr,
      container: parsedContainer,
      invoice_number: parsedInvoiceNumber,
      stuffing_date: parsedStuffingDate,
      quantity: parsedQuantity,
      pending,
      remaining_remarks: remarks,
      updated_at: updatedAt,
      updated_by: buildAuditActor(req.user),
    });

    const shippedAfter = shippedAlready + parsedQuantity;
    order.status = computeOrderStatus({
      orderQuantity,
      shippedQuantity: shippedAfter,
      qcRecord,
    });
    order.updated_by = buildAuditActor(req.user);

    await applyTotalPoCbmToOrder(order);
    await order.save();

    await createOrderEditLog({
      reqUser: req.user,
      operationType: "order_edit",
      beforeSnapshot,
      afterSnapshot: buildOrderEditLogSnapshot(order),
      extraRemarks: ["Shipment entry added through finalize-order route."],
    });

    return res.status(200).json({
      message: "Order shipment updated successfully",
      data: order,
      shipment_id: order.shipment.at(-1)._id,
      shipping_summary: {
        total_quantity: orderQuantity,
        shipped_quantity: shippedAfter,
        remaining_quantity: Math.max(0, orderQuantity - shippedAfter),
      },
    });
  } catch (error) {
    return res.status(error.statusCode || 500).json({
      message: error.statusCode === 400 ? error.message : "Failed to finalize order shipment",
      error: error.message,
    });
  }
};

exports.recalculateTotalPoCbm = async (req, res) => {
  try {
    const batchSize = Math.min(
      5000,
      parsePositiveInt(req.body?.batchSize || req.query?.batchSize, 500),
    );
    const dryRun = parseBooleanInput(
      req.body?.dryRun ?? req.query?.dryRun,
      false,
    );
    const forceUpdate = parseBooleanInput(
      req.body?.forceUpdate ?? req.query?.forceUpdate,
      false,
    );
    const requireCalculatedCbm = parseBooleanInput(
      req.body?.requireCalculatedCbm ?? req.query?.requireCalculatedCbm,
      false,
    );
    const eligibleOnly = parseBooleanInput(
      req.body?.eligibleOnly ?? req.query?.eligibleOnly,
      true,
    );
    const asyncRequested = parseBooleanInput(
      req.body?.async ?? req.query?.async,
      false,
    );

    if (asyncRequested) {
      const job = await enqueueAllOrderCbmRecalc({
        batchSize,
        dryRun,
        forceUpdate,
        requireCalculatedCbm,
        eligibleOnly,
      });
      if (job) {
        return res.status(202).json({
          success: true,
          message: "total_po_cbm recalculation queued",
          queue: QUEUE_NAMES.cbmRecalcQueue,
          job_id: job.id,
          status_url: `/jobs/${QUEUE_NAMES.cbmRecalcQueue}/${job.id}`,
        });
      }
    }

    const summary = await backfillTotalPoCbmForOrders({
      batchSize,
      dryRun,
      forceUpdate,
      requireCalculatedCbm,
      eligibleOnly,
    });

    return res.status(200).json({
      success: true,
      message: "total_po_cbm recalculation completed",
      summary,
      queued: false,
    });
  } catch (error) {
    console.error("total_po_cbm recalculation failed:", error);
    return res.status(500).json({
      success: false,
      message: "total_po_cbm recalculation failed",
      error: error?.message || String(error),
    });
  }
};

exports.reSync = async (req, res) => {
  try {
    const batchSize = Math.min(20, parsePositiveInt(req.query.batchSize, 5));
    const timeoutMs = Math.min(
      1200000,
      parsePositiveInt(req.query.timeoutMs, 300000),
    );
    const asyncRequested = parseBooleanInput(
      req.body?.async ?? req.query?.async,
      false,
    );

    if (asyncRequested) {
      const job = await enqueueBrandCalendarResync({
        brand: req.body?.brand || req.query?.brand || "",
        batchSize,
        timeoutMs,
      });

      if (job) {
        return res.status(202).json({
          success: true,
          message: "Calendar re-sync queued",
          queue: QUEUE_NAMES.calendarSyncQueue,
          job_id: job.id,
          status_url: `/jobs/${QUEUE_NAMES.calendarSyncQueue}/${job.id}`,
        });
      }
    }

    const purgeSummary = await withTimeout(
      purgeOmsEventsForConfiguredBrandCalendars(),
      timeoutMs,
      "purge existing OMS calendar events",
    );

    await Order.updateMany(ACTIVE_ORDER_MATCH, {
      $set: {
        "gcal.calendarId": null,
        "gcal.eventId": null,
        "gcal.lastSyncedAt": null,
        "gcal.lastSyncError": null,
      },
    });

    const groups = await Order.aggregate([
      {
        $match: applyDataAccessMatch(ACTIVE_ORDER_MATCH, req.user),
      },
      {
        $addFields: {
          vendor_display_name: {
            $cond: [
              { $eq: [{ $type: "$vendor" }, "object"] },
              "$vendor.name",
              "$vendor",
            ],
          },
        },
      },
      {
        $group: {
          _id: {
            order_id: "$order_id",
            brand: "$brand",
            vendor: "$vendor_display_name",
          },
        },
      },
      {
        $project: {
          _id: 0,
          order_id: "$_id.order_id",
          brand: "$_id.brand",
          vendor: "$_id.vendor",
        },
      },
      { $sort: { order_id: 1, brand: 1, vendor: 1 } },
    ]);

    if (groups.length === 0) {
      return res.status(200).json({
        success: true,
        message: "No order groups found to sync",
        purge: purgeSummary,
        groups: 0,
        processed: 0,
        successCount: 0,
        failureCount: 0,
        results: [],
      });
    }

    const results = [];
    let processed = 0;
    let successCount = 0;
    let failureCount = 0;

    for (let i = 0; i < groups.length; i += batchSize) {
      const batch = groups.slice(i, i + batchSize);
      const batchResults = await Promise.all(
        batch.map(async (group) => {
          try {
            const syncResult = await withTimeout(
              syncOrderGroup(group),
              timeoutMs,
              `reSync group ${group.order_id}/${group.brand}/${normalizeLooseString(group.vendor)}`,
            );
            successCount += 1;
            return { group, ok: true, result: syncResult };
          } catch (error) {
            failureCount += 1;
            const errorMessage = error?.message || String(error);
            console.error("reSync group failed:", {
              group,
              error: errorMessage,
            });
            await Order.updateMany(
              { ...group, ...ACTIVE_ORDER_MATCH },
              {
                $set: {
                  "gcal.lastSyncedAt": new Date(),
                  "gcal.lastSyncError": errorMessage,
                },
              },
            );
            return { group, ok: false, error: errorMessage };
          }
        }),
      );
      processed += batch.length;
      results.push(...batchResults);
    }

    return res.status(200).json({
      success: failureCount === 0,
      message:
        failureCount === 0
          ? "Calendar re-sync completed"
          : "Calendar re-sync completed with some failures",
      purge: purgeSummary,
      groups: groups.length,
      processed,
      successCount,
      failureCount,
      batchSize,
      timeoutMs,
      results,
    });
  } catch (error) {
    const getErrInfo = (error) => ({
      message: error?.message,
      code: error?.code,
      status: error?.response?.status,
      data: error?.response?.data,
      errors: error?.errors,
      stack: error?.stack,
    });
    console.error("reSync failed:", getErrInfo(error));
    return res.status(500).json({
      success: false,
      message: "Calendar re-sync failed",
      error: getErrInfo(error),
    });
  }
};

exports.__test__ = {
  buildEtdCalendarRows,
  buildEffectiveEtdCalendarMatch,
  resolveEtdCalendarRange,
};
