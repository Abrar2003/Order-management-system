import {
  formatDateTimeIST,
  getTodayISODate,
  toISODateString,
} from "./date.js";
import {
  buildUpdateQcPastDaysMessage,
  getUpdateQcPastDaysLimit,
} from "./qcUpdateAccess.js";

const normalizeRequestHistoryStatus = (value) => {
  const normalized = String(value || "").trim().toLowerCase();
  if (normalized === "transferred") return "transfered";
  if (normalized === "pending") return "open";
  return normalized;
};

const toSortableTimestamp = (value) => {
  const parsed = new Date(value).getTime();
  return Number.isFinite(parsed) ? parsed : 0;
};

export const resolveLatestRequestEntry = (requestHistory = [], latestRequestId = null) => {
  const entries = Array.isArray(requestHistory) ? requestHistory : [];
  if (latestRequestId) {
    return entries.find((entry) => String(entry?._id) === String(latestRequestId)) || null;
  }
  return entries.reduce((latest, entry) => {
    const time = (request) =>
      toSortableTimestamp(request?.createdAt || request?.created_at) ||
      toSortableTimestamp(request?.request_date || request?.requested_date);
    return !latest || time(entry) >= time(latest) ? entry : latest;
  }, null);
};

export const getCurrentQcRequest = (qc) =>
  resolveLatestRequestEntry(qc?.request_history, qc?.latest_request_history_id);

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

export const isPendingRequestHistoryStatus = (value) =>
  normalizeRequestHistoryStatus(value) === "open";

const isInspectionStatusMatching = (value = "", expected = "") =>
  normalizeRequestHistoryStatus(value) === normalizeRequestHistoryStatus(expected);

export const hasInspectionRecordActivity = ({
  checked = 0,
  passed = 0,
  rejected = 0,
  vendorOffered = 0,
  labelsAdded = [],
  labelRanges = [],
  goodsNotReady = null,
  status = "",
} = {}) =>
  isInspectionStatusMatching(status, "rejected") ||
  isInspectionStatusMatching(status, "shifted for later") ||
  isInspectionStatusMatching(status, "goods not ready") ||
  isInspectionStatusMatching(status, "Inspection Done") ||
  Boolean(goodsNotReady?.ready) ||
  Number(checked || 0) > 0 ||
  Number(passed || 0) > 0 ||
  Number(rejected || 0) > 0 ||
  Number(vendorOffered || 0) > 0 ||
  (Array.isArray(labelsAdded) && labelsAdded.length > 0) ||
  (Array.isArray(labelRanges) && labelRanges.length > 0);

export const isCurrentRequestInspectionRecordWithActivity = (record = {}) =>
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

const QC_USER_UPDATE_WINDOW_MS = 60 * 60 * 1000;
const QC_USER_MAX_UPDATES = 3;

const getQcUserUpdateAllowance = ({
  inspectionRecord = {},
  currentUserId = "",
  hasExistingUpdate = false,
} = {}) => {
  const recordInspectorId = String(
    inspectionRecord?.inspector?._id || inspectionRecord?.inspector || "",
  ).trim();
  if (!currentUserId || recordInspectorId !== String(currentUserId).trim()) {
    return {
      isAvailable: false,
      reason: "QC users can update only their own inspection record.",
      currentUpdateCount: 0,
    };
  }

  const storedCount = Math.max(
    0,
    Math.floor(Number(inspectionRecord?.qc_update_count) || 0),
  );
  const currentUpdateCount = storedCount || (hasExistingUpdate ? 1 : 0);
  if (currentUpdateCount === 0) {
    return { isAvailable: true, reason: "", currentUpdateCount };
  }

  const windowStartedAt = new Date(
    inspectionRecord?.qc_update_window_started_at ||
      inspectionRecord?.updatedAt ||
      inspectionRecord?.createdAt,
  );
  if (Number.isNaN(windowStartedAt.getTime())) {
    return {
      isAvailable: false,
      reason: "QC update window is invalid.",
      currentUpdateCount,
    };
  }
  if (currentUpdateCount >= QC_USER_MAX_UPDATES) {
    return {
      isAvailable: false,
      reason: "This inspection record has reached the 3-update limit.",
      currentUpdateCount,
    };
  }
  if (Date.now() - windowStartedAt.getTime() >= QC_USER_UPDATE_WINDOW_MS) {
    return {
      isAvailable: false,
      reason: "The 1-hour QC update window has expired.",
      currentUpdateCount,
    };
  }

  return { isAvailable: true, reason: "", currentUpdateCount };
};

const getUtcDayOffsetFromToday = (isoDateValue) => {
  const normalizedIso = toISODateString(isoDateValue);
  if (!normalizedIso) return null;
  const [year, month, day] = normalizedIso.split("-").map(Number);
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) {
    return null;
  }

  const todayIso = getTodayISODate();
  if (!todayIso) return null;
  const [todayYear, todayMonth, todayDay] = todayIso.split("-").map(Number);
  const targetUtc = Date.UTC(year, month - 1, day);
  const todayUtc = Date.UTC(todayYear, todayMonth - 1, todayDay);
  const oneDayMs = 24 * 60 * 60 * 1000;
  return Math.round((todayUtc - targetUtc) / oneDayMs);
};

const isWithinPastDaysInclusive = (value, daysBack = 0) => {
  if (daysBack === null) return true;
  const offset = getUtcDayOffsetFromToday(value);
  return offset !== null && offset >= 0 && offset <= Math.max(0, Number(daysBack) || 0);
};

export const resolveLatestInspectionRecordForRequestEntry = (
  inspectionRecords = [],
  requestEntry = null,
) => getInspectionRecordsForRequestEntry(inspectionRecords, requestEntry).reduce((latest, record) => {
  const timestamp = (entry) => Math.max(
    toSortableTimestamp(entry?.inspection_date),
    toSortableTimestamp(entry?.requested_date),
    toSortableTimestamp(entry?.createdAt),
  );
  return !latest || timestamp(record) >= timestamp(latest) ? record : latest;
}, null);

const getInspectionRecordsForRequestEntry = (inspectionRecords, requestEntry) => {
  if (!requestEntry) return [];
  const records = Array.isArray(inspectionRecords) ? inspectionRecords : [];
  const requestId = String(requestEntry._id || requestEntry.request_history_id || requestEntry.id || "").trim();
  if (requestId) {
    const exact = records.filter((record) => String(record?.request_history_id || "").trim() === requestId);
    if (exact.length) return exact;
  }

  const date = toISODateString(requestEntry.request_date || requestEntry.requested_date);
  const inspector = String(requestEntry.inspector?._id || requestEntry.inspector || requestEntry.inspector_id || "").trim();
  if (!date || !inspector) return [];
  const legacy = records.filter((record) => !record?.request_history_id &&
    toISODateString(record?.requested_date || record?.inspection_date || record?.createdAt) === date &&
    String(record?.inspector?._id || record?.inspector || "").trim() === inspector);
  return legacy.length === 1 ? legacy : [];
};

export const getQcUserUpdateRequestAvailability = (
  qc = {},
  { currentUserId = "" } = {},
) => {
  const qcUserPastDaysLimit = getUpdateQcPastDaysLimit({
    role: "qc",
    userId: currentUserId,
  });
  const latestRequestEntry = getCurrentQcRequest(qc);

  if (!latestRequestEntry) {
    return {
      isAvailable: false,
      reason: "A new QC request is required before QC can update this record.",
      latestRequestEntry: null,
      latestInspectionRecord: null,
    };
  }

  const requestDateIso = toISODateString(
    latestRequestEntry?.request_date || qc?.request_date || "",
  );
  const deadlineValue = latestRequestEntry?.deadline;
  const deadlineTime = deadlineValue ? new Date(deadlineValue).getTime() : 0;
  if (deadlineValue && !Number.isFinite(deadlineTime)) {
    return {
      isAvailable: false,
      reason: "The shifted QC request deadline is invalid.",
      latestRequestEntry,
      latestInspectionRecord: null,
    };
  }
  if (deadlineTime && Date.now() >= deadlineTime) {
    const deadlineLabel = formatDateTimeIST(deadlineValue, "");
    return {
      isAvailable: false,
      reason: deadlineLabel
        ? `The shifted QC request deadline expired at ${deadlineLabel} IST.`
        : "The shifted QC request deadline has expired.",
      latestRequestEntry,
      latestInspectionRecord: null,
    };
  }
  if (
    !requestDateIso ||
    (!deadlineTime &&
      !isWithinPastDaysInclusive(requestDateIso, qcUserPastDaysLimit))
  ) {
    return {
      isAvailable: false,
      reason: buildUpdateQcPastDaysMessage("qc", qcUserPastDaysLimit),
      latestRequestEntry,
      latestInspectionRecord: null,
    };
  }

  const requestInspectorId = String(
    latestRequestEntry?.inspector?._id ||
      latestRequestEntry?.inspector ||
      qc?.inspector?._id ||
      qc?.inspector ||
      "",
  ).trim();
  const normalizedCurrentUserId = String(currentUserId || "").trim();
  if (
    normalizedCurrentUserId &&
    (!requestInspectorId || requestInspectorId !== normalizedCurrentUserId)
  ) {
    const latestRequestForCurrentUser = resolveLatestRequestEntryForInspector(
      qc?.request_history,
      normalizedCurrentUserId,
    );
    const latestRequestForCurrentUserStatus = normalizeRequestHistoryStatus(
      latestRequestForCurrentUser?.status || "",
    );
    return {
      isAvailable: false,
      reason:
        latestRequestForCurrentUserStatus === "transfered"
          ? "This QC request was transferred to another inspector and cannot be updated by you."
          : "Only the inspector assigned to this QC request can update it.",
      latestRequestEntry,
      latestInspectionRecord: null,
    };
  }

  const latestRequestStatus = normalizeRequestHistoryStatus(
    latestRequestEntry?.status || "open",
  );
  if (latestRequestStatus !== "open" && latestRequestStatus !== "inspected") {
    return {
      isAvailable: false,
      reason: "This QC request is already closed and cannot be updated again.",
      latestRequestEntry,
      latestInspectionRecord: null,
    };
  }

  const requestInspectionRecords = getInspectionRecordsForRequestEntry(
    qc?.inspection_record,
    latestRequestEntry,
  );
  const latestInspectionRecord =
    resolveLatestInspectionRecordForRequestEntry(qc?.inspection_record, latestRequestEntry);
  const latestRecordInspectorId = String(
    latestInspectionRecord?.inspector?._id || latestInspectionRecord?.inspector || "",
  ).trim();
  if (
    latestRecordInspectorId &&
    latestRecordInspectorId !== normalizedCurrentUserId
  ) {
    return {
      isAvailable: false,
      reason: "QC users can update only their own inspection record.",
      latestRequestEntry,
      latestInspectionRecord,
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
    const updateAllowance = getQcUserUpdateAllowance({
      inspectionRecord: latestInspectionRecord,
      currentUserId: normalizedCurrentUserId,
      hasExistingUpdate: true,
    });
    return {
      ...updateAllowance,
      latestRequestEntry,
      latestInspectionRecord,
    };
  }

  if (latestRequestStatus !== "open") {
    return {
      isAvailable: false,
      reason: "This QC request is already closed and cannot be updated again.",
      latestRequestEntry,
      latestInspectionRecord,
    };
  }

  return {
    isAvailable: true,
    reason: "",
    latestRequestEntry,
    latestInspectionRecord,
    currentUpdateCount: 0,
  };
};

const getPendingQuantity = (qc = {}) => {
  const parsed = Number(qc?.quantities?.pending);
  return Number.isFinite(parsed) ? Math.max(0, parsed) : 0;
};

export const canTransferLatestRequestToday = (
  qc = {},
  todayIso = getTodayISODate(),
) => {
  const latestRequestEntry = getCurrentQcRequest(qc);
  if (!latestRequestEntry) return false;

  if (!isPendingRequestHistoryStatus(latestRequestEntry?.status)) {
    return false;
  }

  const latestRequestDateIso = toISODateString(
    latestRequestEntry?.request_date || latestRequestEntry?.requested_date || "",
  );
  if (!latestRequestDateIso || latestRequestDateIso !== todayIso) {
    return false;
  }

  return getPendingQuantity(qc) > 0;
};
