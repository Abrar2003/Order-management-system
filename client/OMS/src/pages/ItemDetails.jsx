import PreviewImage from "../components/PreviewImage";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import api from "../api/axios";
import { usePermissions } from "../auth/PermissionContext";
import { getUserFromToken } from "../auth/auth.utils";
import { isManagerLikeRole, normalizeUserRole } from "../auth/permissions";
import { getItemPoTarget } from "../utils/itemNavigation";
import { confirmFileDeletion } from "../utils/fileDeletePassword";
import Navbar from "../components/Navbar";
import FilePreviewModal from "../components/FilePreviewModal";
import DropTestStatusTag from "../components/DropTestStatusTag";
import ItemDiscussions from "../components/ItemDiscussions";
import QcItemComplaintsSection from "../components/complaints/QcItemComplaintsSection";
import SortHeaderButton from "../components/SortHeaderButton";
import { ClaimPercentageModal } from "./Items";
import {
  getFilePreviewSource,
  getShippingMarkStatus,
  getItemFileValues,
  getStoredItemFileUrl,
  hasStoredItemFile,
  ITEM_FILE_OPTIONS,
  shouldOpenFilePreviewExternally,
  SHIPPING_MARKS_SUB_OPTIONS,
} from "../constants/itemFiles";
import { formatEan13BarcodeDisplay } from "../utils/barcode";
import { formatDateDDMMYYYY, formatDateTimeIST } from "../utils/date";
import { formatFixedNumber, formatLbhValue } from "../utils/measurementDisplay";
import { getDisplayedProductSpecFields } from "../utils/productTypeTemplates";
import {
  getNextClientSortState,
  sortClientRows,
} from "../utils/clientSort";
import "../App.css";

const SIZE_UNIT = "cm";
const WEIGHT_UNIT = "kg";
const ITEM_ENTRY_LIMIT = 5;
const BOX_ENTRY_LIMIT = 4;
const ITEM_INDEXED_REMARKS = [
  "top",
  "base",
  "base2",
  "pedestal",
  "stretcher",
  "item",
  "item1",
  "item2",
  "item3",
  "item4",
];
const BOX_INDEXED_REMARKS = ["top", "base", "box", "inner", "master", "box1", "box2", "box3", "box4"];

const normalizeText = (value) => String(value ?? "").trim();
const toDisplay = (value, fallback = "Not Set") => normalizeText(value) || fallback;
const toSafeNumber = (value) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
};
const formatNumber = (value) => {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return "Not Set";
  return formatFixedNumber(parsed);
};
const formatWeight = (value) => {
  const formatted = formatNumber(value);
  return formatted === "Not Set" ? formatted : `${formatted} ${WEIGHT_UNIT}`;
};
const formatCbm = (value) => {
  const formatted = formatNumber(value);
  return formatted;
};
const formatClaimPercentage = (value) => {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return "0";
  return parsed.toFixed(2).replace(/\.?0+$/, "");
};
const formatDisplayLbhValue = (value) =>
  formatLbhValue(value, { fallback: "Not Set", suffix: SIZE_UNIT });
const formatLabel = (value) =>
  normalizeText(value)
    .replace(/_/g, " ")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/\b\w/g, (character) => character.toUpperCase());

const getPrimaryBrand = (item = {}) =>
  normalizeText(
    item?.brand_name ||
      item?.brand ||
      (Array.isArray(item?.brands) && item.brands.length > 0 ? item.brands[0] : ""),
  );

const getVendors = (item = {}) =>
  Array.isArray(item?.vendors) && item.vendors.length > 0
    ? item.vendors.map(normalizeText).filter(Boolean).join(", ")
    : "Not Set";

const getRemarkLabel = (entry = {}, fallback = "Entry") => {
  const remark = normalizeText(entry?.remark || entry?.box_type || entry?.type).toLowerCase();
  if (!remark) return fallback;
  if (remark === "base") return "Base";
  if (remark === "base2") return "Base 2";
  if (remark === "pedestal") return "Pedestal";
  if (remark === "stretcher") return "Stretcher";
  if (remark === "top") return "Top";
  if (remark === "inner") return "Inner";
  if (remark === "master") return "Master";
  return remark.replace(/([a-z]+)(\d+)/i, (_, prefix, number) =>
    `${prefix.charAt(0).toUpperCase()}${prefix.slice(1)} ${number}`,
  );
};

const formatMeasurementRemark = (remark = "") => {
  const normalized = normalizeText(remark).toLowerCase();
  if (!normalized) return "";
  if (normalized === "top") return "Top";
  if (normalized === "base") return "Base";
  if (normalized === "base2") return "Base 2";
  if (normalized === "pedestal") return "Pedestal";
  if (normalized === "stretcher") return "Stretcher";
  return normalized.replace(/([a-z]+)(\d+)/i, (_, prefix, number) =>
    `${prefix.charAt(0).toUpperCase()}${prefix.slice(1)} ${number}`,
  );
};

const buildMeasurementEntryKey = (entry = {}, index = 0) => {
  const normalizedRemark = normalizeText(entry?.remark || entry?.type).toLowerCase();
  return normalizedRemark || `entry${index + 1}`;
};

const sortMeasurementEntries = (entries = [], remarkOrder = []) =>
  [...entries].sort((left, right) => {
    const leftKey = buildMeasurementEntryKey(left);
    const rightKey = buildMeasurementEntryKey(right);
    const safeOrder = Array.isArray(remarkOrder) ? remarkOrder : [];
    const leftIndex = safeOrder.indexOf(leftKey);
    const rightIndex = safeOrder.indexOf(rightKey);
    const safeLeftIndex = leftIndex >= 0 ? leftIndex : safeOrder.length + 1;
    const safeRightIndex = rightIndex >= 0 ? rightIndex : safeOrder.length + 1;
    if (safeLeftIndex !== safeRightIndex) return safeLeftIndex - safeRightIndex;
    return leftKey.localeCompare(rightKey);
  });

const hasIndexedMeasurementEntries = (entries = [], indexedRemarks = []) =>
  entries.some((entry) =>
    (Array.isArray(indexedRemarks) ? indexedRemarks : []).includes(
      normalizeText(entry?.remark || entry?.type).toLowerCase(),
    ));

const toPositiveWeightOrNull = (value) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
};

const hasAnyPositiveLbh = (value = {}) =>
  ["L", "B", "H"].some((key) => {
    const parsed = Number(value?.[key] || 0);
    return Number.isFinite(parsed) && parsed > 0;
  });

const pickDisplayableLbh = (...values) =>
  values.find((value) => hasAnyPositiveLbh(value)) || null;

const formatStructuredLbhValue = ({
  top = null,
  bottom = null,
  single = null,
  fallback = null,
  topLabel = "Top",
  bottomLabel = "Base",
} = {}) => {
  const resolvedTop = pickDisplayableLbh(top);
  const resolvedBottom = pickDisplayableLbh(bottom);
  const resolvedSingle = pickDisplayableLbh(single, fallback);

  if (resolvedTop || resolvedBottom) {
    return {
      mode: "split",
      top: resolvedTop,
      bottom: resolvedBottom,
      topLabel,
      bottomLabel,
      display: [
        resolvedTop ? `${topLabel}: ${formatDisplayLbhValue(resolvedTop)}` : "",
        resolvedBottom ? `${bottomLabel}: ${formatDisplayLbhValue(resolvedBottom)}` : "",
      ].filter(Boolean).join(" | "),
    };
  }

  return {
    mode: "single",
    value: resolvedSingle,
    display: formatDisplayLbhValue(resolvedSingle || {}),
  };
};

const hasPositiveWeightValue = (value) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0;
};

const pickFiniteWeightValue = (...values) => {
  for (const value of values) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
};

const formatStructuredWeightValue = ({
  top = null,
  bottom = null,
  single = null,
  fallback = null,
  topLabel = "Top",
  bottomLabel = "Base",
} = {}) => {
  const resolvedTop = hasPositiveWeightValue(top) ? Number(top) : null;
  const resolvedBottom = hasPositiveWeightValue(bottom) ? Number(bottom) : null;
  const resolvedSingle = pickFiniteWeightValue(single, fallback);

  if (resolvedTop !== null || resolvedBottom !== null) {
    return {
      mode: "split",
      top: resolvedTop,
      bottom: resolvedBottom,
      topLabel,
      bottomLabel,
      display: [
        resolvedTop !== null ? `${topLabel}: ${formatWeight(resolvedTop)}` : "",
        resolvedBottom !== null ? `${bottomLabel}: ${formatWeight(resolvedBottom)}` : "",
      ].filter(Boolean).join(" | "),
    };
  }

  return {
    mode: "single",
    value: resolvedSingle,
    display: formatWeight(resolvedSingle),
  };
};

const normalizeMeasurementEntries = (
  entries = [],
  weightKey = "",
  remarkOrder = [],
  limit = ITEM_ENTRY_LIMIT,
) =>
  sortMeasurementEntries(
    (Array.isArray(entries) ? entries : [])
      .map((entry) => {
        const L = Number(entry?.L || 0);
        const B = Number(entry?.B || 0);
        const H = Number(entry?.H || 0);
        const weight = Number(weightKey ? entry?.[weightKey] : 0);
        return {
          remark: normalizeText(entry?.remark || entry?.type).toLowerCase(),
          L: Number.isFinite(L) ? L : 0,
          B: Number.isFinite(B) ? B : 0,
          H: Number.isFinite(H) ? H : 0,
          weight: Number.isFinite(weight) ? weight : 0,
        };
      })
      .filter((entry) => entry.L > 0 && entry.B > 0 && entry.H > 0)
      .slice(0, limit),
    remarkOrder,
  );

const toMeasurementRowEntry = (entry = {}, index = 0, value, display = "") => ({
  key: buildMeasurementEntryKey(entry, index),
  label: formatMeasurementRemark(entry?.remark) || `Entry ${index + 1}`,
  value,
  display,
});

const toStructuredLbhFromEntries = (entries = [], fallback = null, { indexedRemarks = [] } = {}) => {
  const normalizedEntries = Array.isArray(entries) ? entries : [];
  if (normalizedEntries.length === 0) return formatStructuredLbhValue({ single: fallback, fallback });
  if (normalizedEntries.length > 1 || hasIndexedMeasurementEntries(normalizedEntries, indexedRemarks)) {
    return {
      mode: "indexed",
      entries: normalizedEntries.map((entry, index) =>
        toMeasurementRowEntry(
          entry,
          index,
          { L: entry.L, B: entry.B, H: entry.H },
          formatDisplayLbhValue(entry),
        )),
    };
  }
  const [firstEntry] = normalizedEntries;
  if (firstEntry?.remark === "top" || firstEntry?.remark === "base") {
    return formatStructuredLbhValue({
      top: firstEntry?.remark === "top" ? firstEntry : null,
      bottom: firstEntry?.remark === "base" ? firstEntry : null,
    });
  }
  return formatStructuredLbhValue({ single: firstEntry });
};

const toStructuredWeightFromEntries = (entries = [], fallback = null, { indexedRemarks = [] } = {}) => {
  const normalizedEntries = Array.isArray(entries) ? entries : [];
  if (normalizedEntries.length === 0) return formatStructuredWeightValue({ single: fallback, fallback });
  if (normalizedEntries.length > 1 || hasIndexedMeasurementEntries(normalizedEntries, indexedRemarks)) {
    const indexedEntries = normalizedEntries.map((entry, index) =>
      toMeasurementRowEntry(
        entry,
        index,
        toPositiveWeightOrNull(entry?.weight),
        formatWeight(toPositiveWeightOrNull(entry?.weight)),
      ));
    return {
      mode: "indexed",
      entries: indexedEntries,
      display: indexedEntries.map((entry) => `${entry.label}: ${entry.display}`).join(" | "),
    };
  }
  const [firstEntry] = normalizedEntries;
  const firstWeight = toPositiveWeightOrNull(firstEntry?.weight);
  if (firstEntry?.remark === "top" || firstEntry?.remark === "base") {
    return formatStructuredWeightValue({
      top: firstEntry?.remark === "top" ? firstWeight : null,
      bottom: firstEntry?.remark === "base" ? firstWeight : null,
    });
  }
  return formatStructuredWeightValue({ single: firstWeight });
};

const buildMeasurementComparisonRows = ({
  attribute = "",
  comparisonType = "",
  pisMeta = null,
  checkedMeta = null,
  masterMeta = null,
  indexedRemarkOrder = [],
} = {}) => {
  const normalizedAttribute = normalizeText(attribute);
  if (!normalizedAttribute) return [];

  const pisEntries = Array.isArray(pisMeta?.entries) ? pisMeta.entries : [];
  const checkedEntries = Array.isArray(checkedMeta?.entries) ? checkedMeta.entries : [];
  const masterEntries = Array.isArray(masterMeta?.entries) ? masterMeta.entries : [];
  const hasIndexedRows =
    pisMeta?.mode === "indexed" ||
    checkedMeta?.mode === "indexed" ||
    masterMeta?.mode === "indexed";

  if (hasIndexedRows && comparisonType === "weight") {
    return [{
      key: normalizedAttribute,
      attribute: normalizedAttribute,
      pis: pisMeta?.display || "Not Set",
      inspected: checkedMeta?.display || "Not Set",
      master: masterMeta?.display || "Not Set",
    }];
  }

  if (!hasIndexedRows) {
    return [{
      key: normalizedAttribute,
      attribute: normalizedAttribute,
      pis: pisMeta?.display || "Not Set",
      inspected: checkedMeta?.display || "Not Set",
      master: masterMeta?.display || "Not Set",
    }];
  }

  const pisEntryMap = new Map(pisEntries.map((entry) => [entry.key, entry]));
  const checkedEntryMap = new Map(checkedEntries.map((entry) => [entry.key, entry]));
  const masterEntryMap = new Map(masterEntries.map((entry) => [entry.key, entry]));
  const preferredOrder = Array.isArray(indexedRemarkOrder) && indexedRemarkOrder.length > 0
    ? indexedRemarkOrder
    : [
        ...new Set([
          ...pisEntries.map((entry) => entry.key),
          ...checkedEntries.map((entry) => entry.key),
          ...masterEntries.map((entry) => entry.key),
        ]),
      ];
  const trailingKeys = [
    ...new Set([
      ...pisEntries.map((entry) => entry.key),
      ...checkedEntries.map((entry) => entry.key),
      ...masterEntries.map((entry) => entry.key),
    ]),
  ].filter((key) => !preferredOrder.includes(key));

  return [...preferredOrder, ...trailingKeys]
    .filter((key) => pisEntryMap.has(key) || checkedEntryMap.has(key) || masterEntryMap.has(key))
    .map((key, index) => {
      const pisEntry = pisEntryMap.get(key) || null;
      const checkedEntry = checkedEntryMap.get(key) || null;
      const masterEntry = masterEntryMap.get(key) || null;
      const label = pisEntry?.label || checkedEntry?.label || masterEntry?.label || formatMeasurementRemark(key) || `Entry ${index + 1}`;
      return {
        key: `${normalizedAttribute}-${key}`,
        attribute: `${normalizedAttribute} - ${label}`,
        pis: pisEntry?.display || "Not Set",
        inspected: checkedEntry?.display || "Not Set",
        master: masterEntry?.display || "Not Set",
      };
    });
};

const isMasterCartonBarcodeMode = (value) => {
  const normalized = normalizeText(value).toLowerCase();
  return normalized === "carton" || normalized === "individual_master";
};
const requiresInnerBarcodeMode = (value) => isMasterCartonBarcodeMode(value);
const isIndividualBoxMode = (value) => {
  const normalized = normalizeText(value).toLowerCase();
  return !normalized || normalized === "individual";
};

const getConditionalBarcodeValue = ({ mode, individual = "", cartonMaster = "", cartonInner = "", type = "" }) => {
  if (type === "individual") return isIndividualBoxMode(mode) ? formatEan13BarcodeDisplay(individual) : "Not Set";
  if (type === "cartonMaster") return isMasterCartonBarcodeMode(mode) ? formatEan13BarcodeDisplay(cartonMaster || individual) : "Not Set";
  if (type === "cartonInner") return requiresInnerBarcodeMode(mode) ? formatEan13BarcodeDisplay(cartonInner) : "Not Set";
  return "Not Set";
};

const hasSizeValue = (entry = {}, weightKey = "") =>
  ["L", "B", "H", weightKey, "item_count_in_inner", "box_count_in_master"].some((key) => {
    if (!key) return false;
    const parsed = Number(entry?.[key]);
    return Number.isFinite(parsed) && parsed > 0;
  });

const formatSizeEntries = (entries = [], weightKey = "") => {
  const limit = weightKey === "gross_weight" ? BOX_ENTRY_LIMIT : ITEM_ENTRY_LIMIT;
  const rows = (Array.isArray(entries) ? entries : [])
    .filter((entry) => hasSizeValue(entry, weightKey))
    .slice(0, limit);
  if (rows.length === 0) return "Not Set";

  return rows
    .map((entry, index) => {
      const size = formatLbhValue(entry, { fallback: "Not Set", suffix: SIZE_UNIT });
      const weight = weightKey && Number(entry?.[weightKey] || 0) > 0
        ? `${formatLabel(weightKey)}: ${formatWeight(entry?.[weightKey])}`
        : "";
      const counts = [
        Number(entry?.item_count_in_inner || 0) > 0
          ? `Inner count: ${formatNumber(entry.item_count_in_inner)}`
          : "",
        Number(entry?.box_count_in_master || 0) > 0
          ? `Master count: ${formatNumber(entry.box_count_in_master)}`
          : "",
      ].filter(Boolean);
      return [
        `${getRemarkLabel(entry, `Entry ${index + 1}`)}: ${size}`,
        weight,
        ...counts,
      ].filter(Boolean).join(" | ");
    })
    .join(" || ");
};

const formatSpecValue = (field = {}) => {
  const valueType = normalizeText(field?.value_type).toLowerCase();
  if (valueType === "number") return formatNumber(field?.value_number);
  if (valueType === "boolean") {
    if (field?.value_boolean === null || field?.value_boolean === undefined) return "Not Set";
    return field.value_boolean ? "Yes" : "No";
  }
  if (valueType === "date") return field?.value_date ? formatDateDDMMYYYY(field.value_date) : "Not Set";
  if (valueType === "array") {
    return Array.isArray(field?.value_array) && field.value_array.length > 0
      ? field.value_array.join(", ")
      : "Not Set";
  }
  return toDisplay(field?.raw_value ?? field?.value_text);
};

const normalizeRawValues = (value) => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return [];
  return Object.entries(value)
    .filter(([, entryValue]) => entryValue !== null && entryValue !== undefined && entryValue !== "")
    .map(([key, entryValue]) => ({
      label: formatLabel(key),
      value: typeof entryValue === "object" ? JSON.stringify(entryValue) : String(entryValue),
    }));
};

const toBrandLogoDataUrl = (logoObj) => {
  if (typeof logoObj?.url === "string" && logoObj.url.trim()) return logoObj.url.trim();
  const raw = logoObj?.data?.data || logoObj?.data;
  if (!Array.isArray(raw) || raw.length === 0) return "";
  let binary = "";
  raw.forEach((byte) => {
    binary += String.fromCharCode(byte);
  });
  return `data:${logoObj?.contentType || "image/webp"};base64,${window.btoa(binary)}`;
};

const getBrandKey = (value) => normalizeText(value).toLowerCase();

const DetailCard = ({ title, children }) => (
  <div className="card om-card h-100 product-database-detail-card">
    <div className="card-body">
      <h3 className="h6 mb-3">{title}</h3>
      {children}
    </div>
  </div>
);

const KeyValueGrid = ({ rows = [] }) => (
  <div className="product-database-detail-grid">
    {rows.map((row) => (
      <div key={row.label} className="product-database-detail-field">
        <div className="small text-secondary">{row.label}</div>
        <div className="fw-semibold">{row.value || "Not Set"}</div>
      </div>
    ))}
  </div>
);

const getNestedValue = (obj, path) => {
  if (!obj || !path) return null;
  return path.split(".").reduce((acc, part) => acc && acc[part], obj);
};

const ItemDetails = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const { hasPermission } = usePermissions();
  const isQcUser = normalizeUserRole(getUserFromToken()?.role) === "qc";
  const selectedVendor = new URLSearchParams(location.search).get("vendor") || "";
  const { itemCode } = useParams();
  const resolvedItemCode = useMemo(
    () => decodeURIComponent(String(itemCode || "")).trim(),
    [itemCode],
  );
  const backTarget = useMemo(() => {
    const fromItems = String(location.state?.fromItems || location.state?.fromPreviousPage || "").trim();
    return fromItems.startsWith("/") ? fromItems : `/items${isQcUser && selectedVendor ? `?vendor=${encodeURIComponent(selectedVendor)}` : ""}`;
  }, [location.state, isQcUser, selectedVendor]);

  const [effectiveVendor, setEffectiveVendor] = useState(selectedVendor);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [details, setDetails] = useState(null);
  const [brandLogoSrc, setBrandLogoSrc] = useState("");
  const [previewFile, setPreviewFile] = useState(null);
  const [deletingFileKey, setDeletingFileKey] = useState("");
  const [downloadingFileKey, setDownloadingFileKey] = useState("");
  const [claimPercentageItem, setClaimPercentageItem] = useState(null);
  const [updatingShippingMark, setUpdatingShippingMark] = useState(false);
  const [poSortBy, setPoSortBy] = useState("po");
  const [poSortOrder, setPoSortOrder] = useState("asc");
  const [reminderComment, setReminderComment] = useState("");
  const [reminderType, setReminderType] = useState("qc");
  const [reminderImage, setReminderImage] = useState(null);
  const [savingReminder, setSavingReminder] = useState(false);
  const [reminderMessage, setReminderMessage] = useState("");
  const [resolveReminderError, setResolveReminderError] = useState("");
  const [editingReminder, setEditingReminder] = useState(null);
  const [changingReminder, setChangingReminder] = useState(false);
  const [adminReminderPopupOpen, setAdminReminderPopupOpen] = useState(false);
  const [resolvingReminderId, setResolvingReminderId] = useState("");
  const adminReminderPopupShownRef = useRef("");
  const reminderHistoryRef = useRef(null);
  const canDeleteItemFiles = !isQcUser && hasPermission("images_documents", "delete");
  const canEditItems = !isQcUser && hasPermission("items", "edit");
  const canEditQc = !isQcUser && hasPermission("qc", "edit");

  const fetchDetails = useCallback(async () => {
    if (!resolvedItemCode) {
      setError("Item code is required.");
      setLoading(false);
      return;
    }

    try {
      setLoading(true);
      setError("");
      const response = await api.get(`/items/${encodeURIComponent(resolvedItemCode)}/details`, {
        params: isQcUser ? { vendor: selectedVendor } : {},
      });
      setDetails(response?.data?.data || null);
      setEffectiveVendor(response?.data?.vendor_scope?.selected_vendor_id || selectedVendor);
    } catch (fetchError) {
      setDetails(null);
      setError(fetchError?.response?.data?.message || "Failed to load item details.");
    } finally {
      setLoading(false);
    }
  }, [resolvedItemCode, isQcUser, selectedVendor]);

  useEffect(() => {
    fetchDetails();
  }, [fetchDetails]);

  const item = details?.item || {};
  const productDatabase = details?.product_database || {};
  const orders = Array.isArray(details?.orders) ? details.orders : [];
  const itemReminders = Array.isArray(details?.reminders) ? details.reminders : [];
  const reminderAnchor = details?.reminder_anchor || null;
  const currentRole = normalizeUserRole(getUserFromToken()?.role);
  const isManager = isManagerLikeRole(currentRole);
  const canViewReminderHistory = isManager || isQcUser;
  const openReminderCount = itemReminders.filter((reminder) => reminder.status === "pending").length;
  const closedReminderCount = itemReminders.length - openReminderCount;

  useEffect(() => {
    if (!loading && location.hash === "#reminder-history") {
      reminderHistoryRef.current?.scrollIntoView();
    }
  }, [loading, location.hash]);
  const shippingMarkStatus = getShippingMarkStatus(item);
  const canUpdateShippingMark = isManager && hasPermission("qc", "edit");
  const handleShippingMarkUpdatedToggle = useCallback(async () => {
    if (!canUpdateShippingMark || !item._id || updatingShippingMark || shippingMarkStatus === "Not Uploaded") return;
    const nextValue = !Boolean(item.shipping_mark_updated);
    if (!window.confirm(`Mark shipping mark as ${nextValue ? "approved" : "not approved"} for ${item.code || "this item"}?`)) return;
    try {
      setUpdatingShippingMark(true);
      setError("");
      const response = await api.patch(`/items/${encodeURIComponent(item._id)}/shipping-mark-updated`, { shipping_mark_updated: nextValue });
      setDetails((current) => current ? { ...current, item: { ...current.item, shipping_mark_updated: response.data.shipping_mark_updated } } : current);
    } catch (error) {
      setError(error?.response?.data?.message || "Failed to update shipping mark status.");
    } finally { setUpdatingShippingMark(false); }
  }, [canUpdateShippingMark, item._id, item.code, item.shipping_mark_updated, shippingMarkStatus, updatingShippingMark]);
  const canCreateReminder = canEditQc && (isManager || Boolean(reminderAnchor?.can_qc_create));
  const pendingAdminReminders = itemReminders.filter(
    (reminder) => reminder?.type === "admin" && reminder?.status === "pending",
  );
  const pendingAdminReminderKey = [
    String(item?.code || resolvedItemCode || "").trim(),
    ...pendingAdminReminders.map((reminder) => String(reminder?._id || "")).sort(),
  ].filter(Boolean).join(":");

  useEffect(() => {
    if (!isManager || pendingAdminReminders.length === 0 || !pendingAdminReminderKey) {
      setAdminReminderPopupOpen(false);
      return;
    }
    if (adminReminderPopupShownRef.current === pendingAdminReminderKey) {
      return;
    }
    adminReminderPopupShownRef.current = pendingAdminReminderKey;
    setAdminReminderPopupOpen(true);
  }, [isManager, pendingAdminReminderKey, pendingAdminReminders.length]);

  const saveItemReminder = useCallback(async () => {
    if (!canCreateReminder || !reminderAnchor) return;
    const comment = String(reminderComment || "").trim();
    if (!comment) {
      setReminderMessage("A reminder comment is required.");
      return;
    }

    const formData = new FormData();
    const reminder = { type: isManager ? reminderType : "qc", comment };
    if (reminderImage) {
      reminder.image_index = 0;
      formData.append("images", reminderImage);
    }
    formData.append("reminders", JSON.stringify([reminder]));

    try {
      setSavingReminder(true);
      setReminderMessage("");
      const response = await api.post(`/items/${encodeURIComponent(resolvedItemCode)}/reminders`, formData);
      setReminderComment("");
      setReminderImage(null);
      setReminderType("qc");
      setReminderMessage(response?.data?.message || "Reminder saved successfully.");
      await fetchDetails();
    } catch (saveError) {
      setReminderMessage(saveError?.response?.data?.message || "Failed to save reminder.");
    } finally {
      setSavingReminder(false);
    }
  }, [canCreateReminder, fetchDetails, isManager, reminderAnchor, reminderComment, reminderImage, reminderType, resolvedItemCode]);

  const changeReminder = async (reminderId, comment) => {
    if (changingReminder || resolvingReminderId) return;
    const deleting = comment === undefined;
    if (deleting && !window.confirm("Delete this reminder from the item's history?")) return;
    setChangingReminder(true);
    setResolveReminderError("");
    try {
      const url = `/qc/reminders/${encodeURIComponent(reminderId)}`;
      if (deleting) await api.delete(url);
      else await api.patch(url, { comment });
      setEditingReminder(null);
      await fetchDetails();
    } catch (error) {
      setResolveReminderError(error?.response?.data?.message || "Failed to change reminder.");
    } finally {
      setChangingReminder(false);
    }
  };

  const resolveReminder = useCallback(async (reminderId) => {
    if (!reminderId || resolvingReminderId) return;
    try {
      setResolvingReminderId(reminderId);
      setResolveReminderError("");
      await api.patch(`/qc/reminders/${encodeURIComponent(reminderId)}/resolve`);
      await fetchDetails();
    } catch (resolveError) {
      setResolveReminderError(resolveError?.response?.data?.message || "Failed to resolve reminder.");
    } finally {
      setResolvingReminderId("");
    }
  }, [fetchDetails, resolvingReminderId]);
  const brandName = getPrimaryBrand(item);
  const productImageUrl = getStoredItemFileUrl(item?.image);
  const claimPercentage = Math.max(0, toSafeNumber(item?.claim_percentage));

  useEffect(() => {
    if (!brandName) {
      setBrandLogoSrc("");
      return;
    }

    let cancelled = false;
    const loadBrandLogoDirect = async () => {
      try {
        const logoUrl = `/brands/${encodeURIComponent(brandName)}/logo`;
        const response = await api.get(logoUrl, { responseType: "blob" });
        if (cancelled) return;

        const reader = new FileReader();
        reader.onloadend = () => {
          if (!cancelled) {
            setBrandLogoSrc(reader.result);
          }
        };
        reader.onerror = () => {
          if (!cancelled) {
            setBrandLogoSrc("");
          }
        };
        reader.readAsDataURL(response.data);
      } catch (error) {
        console.error("Failed to fetch brand logo:", error);
        if (!cancelled) {
          setBrandLogoSrc("");
        }
      }
    };
    loadBrandLogoDirect();
    return () => {
      cancelled = true;
    };
  }, [brandName]);

  const [selectedDetailsShippingMark, setSelectedDetailsShippingMark] = useState("shipping_marks_1");

  const uploadedFiles = useMemo(
    () =>
      ITEM_FILE_OPTIONS
        .filter((option) => option.value !== "shipping_marks")
        .map((option) => {
          const file = getNestedValue(item, option.field) || null;
          const isImage = file?.contentType?.startsWith("image/") || /\.(jpg|jpeg|png)$/i.test(file?.originalName || "");
          return {
            ...option,
            file,
            previewMode: isImage ? "image" : option.previewMode,
          };
        })
        .filter((entry) => hasStoredItemFile(entry.file)),
    [item],
  );

  const shippingMarksFiles = useMemo(() => {
    return SHIPPING_MARKS_SUB_OPTIONS.flatMap((opt) => {
      const files = getItemFileValues(item, opt);
      return files.map((file, index) => {
        const isImage = file?.contentType?.startsWith("image/")
          || /\.(jpg|jpeg|png)$/i.test(file?.originalName || "");
        return {
          ...opt,
          value: `${opt.value}-${index}`,
          fileType: opt.value,
          label: files.length > 1 ? `${opt.label} ${index + 1}` : opt.label,
          file,
          previewMode: isImage ? "image" : "pdf",
        };
      });
    });
  }, [item]);

  const activeDetailsShippingMarkFile = useMemo(() => {
    return shippingMarksFiles.find(file => file.value === selectedDetailsShippingMark) || shippingMarksFiles[0] || null;
  }, [shippingMarksFiles, selectedDetailsShippingMark]);

  useEffect(() => {
    if (shippingMarksFiles.length > 0) {
      if (!shippingMarksFiles.some(file => file.value === selectedDetailsShippingMark)) {
        setSelectedDetailsShippingMark(shippingMarksFiles[0].value);
      }
    }
  }, [shippingMarksFiles, selectedDetailsShippingMark]);

  const finishRows = useMemo(
    () =>
      (Array.isArray(item?.finish) ? item.finish : [])
        .map((entry, index) => ({
          key: entry?._id || `${entry?.unique_code || "finish"}-${index}`,
          uniqueCode: toDisplay(entry?.unique_code, "N/A"),
          vendor: toDisplay(entry?.vendor, "N/A"),
          vendorCode: toDisplay(entry?.vendor_code, "N/A"),
          color: toDisplay(entry?.color, "N/A"),
          colorCode: toDisplay(entry?.color_code, "N/A"),
          frontImageUrl: getStoredItemFileUrl(entry?.front_image),
          backImageUrl: getStoredItemFileUrl(entry?.back_image),
        }))
        .filter((entry) =>
          Boolean(entry.frontImageUrl || entry.backImageUrl) ||
          [entry.uniqueCode, entry.vendor, entry.vendorCode, entry.color, entry.colorCode]
            .some((value) => value !== "N/A"),
        ),
    [item?.finish],
  );

  const handlePoSort = (column, defaultDirection = "asc") => {
    const next = getNextClientSortState(poSortBy, poSortOrder, column, defaultDirection);
    setPoSortBy(next.sortBy);
    setPoSortOrder(next.sortOrder);
  };

  const getPoRowTarget = useCallback((row = {}) => {
    return getItemPoTarget(row, isQcUser);
  }, [isQcUser]);

  const handlePoRowClick = useCallback(
    (row = {}) => {
      const target = getPoRowTarget(row);
      if (!target) return;
      navigate(target, {
        state: { fromPreviousPage: `${location.pathname}${location.search}` },
      });
    },
    [getPoRowTarget, location.pathname, location.search, navigate],
  );

  const sortedOrders = useMemo(
    () =>
      sortClientRows(orders, {
        sortBy: poSortBy,
        sortOrder: poSortOrder,
        getSortValue: (row, column) => {
          if (column === "po") return row?.po;
          if (column === "orderDate") return new Date(row?.order_date || 0).getTime();
          if (column === "etd") return new Date(row?.etd || 0).getTime();
          if (column === "lastInspected") return new Date(row?.last_inspected_date || 0).getTime();
          if (column === "quantity") return Number(row?.order_quantity || 0);
          if (column === "status") return row?.current_status;
          if (column === "count") return Number(row?.inspection_count || 0);
          return "";
        },
      }),
    [orders, poSortBy, poSortOrder],
  );

  const attributeRows = useMemo(
    () => {
      const pisItemEntries = normalizeMeasurementEntries(item?.pis_item_sizes, "net_weight", ITEM_INDEXED_REMARKS);
      const inspectedItemEntries = normalizeMeasurementEntries(item?.inspected_item_sizes, "net_weight", ITEM_INDEXED_REMARKS);
      const masterItemEntries = normalizeMeasurementEntries(item?.master_item_sizes, "net_weight", ITEM_INDEXED_REMARKS);
      const pisBoxEntries = normalizeMeasurementEntries(
        item?.pis_box_sizes,
        "gross_weight",
        BOX_INDEXED_REMARKS,
        BOX_ENTRY_LIMIT,
      );
      const inspectedBoxEntries = normalizeMeasurementEntries(
        item?.inspected_box_sizes,
        "gross_weight",
        BOX_INDEXED_REMARKS,
        BOX_ENTRY_LIMIT,
      );
      const masterBoxEntries = normalizeMeasurementEntries(
        item?.master_box_sizes,
        "gross_weight",
        BOX_INDEXED_REMARKS,
        BOX_ENTRY_LIMIT,
      );
      const barcodeRows = [];
      const sourceModes = [
        item?.pis_box_mode,
        item?.inspected_box_mode,
        item?.master_box_mode,
      ];
      const showIndividualBarcode = sourceModes.some(isIndividualBoxMode);
      const showMasterCartonBarcode = sourceModes.some(isMasterCartonBarcodeMode);
      const showInnerBarcode = sourceModes.some(requiresInnerBarcodeMode);

      if (showIndividualBarcode) {
        barcodeRows.push({
          key: "Barcode",
          attribute: "Barcode",
          pis: getConditionalBarcodeValue({
            mode: item?.pis_box_mode,
            individual: item?.pis_master_barcode || item?.pis_barcode,
            type: "individual",
          }),
          inspected: getConditionalBarcodeValue({
            mode: item?.inspected_box_mode,
            individual: item?.qc?.master_barcode || item?.qc?.barcode,
            type: "individual",
          }),
          master: getConditionalBarcodeValue({
            mode: item?.master_box_mode,
            individual: item?.master_master_barcode || item?.master_barcode,
            type: "individual",
          }),
        });
      }

      if (showMasterCartonBarcode) {
        barcodeRows.push({
            key: "Master Barcode",
            attribute: "Master Barcode",
            pis: getConditionalBarcodeValue({
              mode: item?.pis_box_mode,
              individual: item?.pis_barcode,
              cartonMaster: item?.pis_master_barcode || item?.pis_barcode,
              type: "cartonMaster",
            }),
            inspected: getConditionalBarcodeValue({
              mode: item?.inspected_box_mode,
              individual: item?.qc?.barcode,
              cartonMaster: item?.qc?.master_barcode || item?.qc?.barcode,
              type: "cartonMaster",
            }),
            master: getConditionalBarcodeValue({
              mode: item?.master_box_mode,
              individual: item?.master_barcode,
              cartonMaster: item?.master_master_barcode || item?.master_barcode,
              type: "cartonMaster",
            }),
          });
      }

      if (showInnerBarcode) {
        barcodeRows.push({
            key: "Inner Barcode",
            attribute: "Inner Barcode",
            pis: getConditionalBarcodeValue({
              mode: item?.pis_box_mode,
              cartonInner: item?.pis_inner_barcode,
              type: "cartonInner",
            }),
            inspected: getConditionalBarcodeValue({
              mode: item?.inspected_box_mode,
              cartonInner: item?.qc?.inner_barcode,
              type: "cartonInner",
            }),
            master: getConditionalBarcodeValue({
              mode: item?.master_box_mode,
              cartonInner: item?.master_inner_barcode,
              type: "cartonInner",
            }),
          });
      }

      return [
        ...buildMeasurementComparisonRows({
          attribute: "Product Size (L x B x H)",
          comparisonType: "lbh",
          pisMeta: toStructuredLbhFromEntries(pisItemEntries, null, { indexedRemarks: ITEM_INDEXED_REMARKS }),
          checkedMeta: toStructuredLbhFromEntries(inspectedItemEntries, null, { indexedRemarks: ITEM_INDEXED_REMARKS }),
          masterMeta: toStructuredLbhFromEntries(masterItemEntries, null, { indexedRemarks: ITEM_INDEXED_REMARKS }),
          indexedRemarkOrder: ITEM_INDEXED_REMARKS,
        }),
        ...buildMeasurementComparisonRows({
          attribute: "Box Size (L x B x H)",
          comparisonType: "lbh",
          pisMeta: toStructuredLbhFromEntries(pisBoxEntries, null, { indexedRemarks: BOX_INDEXED_REMARKS }),
          checkedMeta: toStructuredLbhFromEntries(inspectedBoxEntries, null, { indexedRemarks: BOX_INDEXED_REMARKS }),
          masterMeta: toStructuredLbhFromEntries(masterBoxEntries, null, { indexedRemarks: BOX_INDEXED_REMARKS }),
          indexedRemarkOrder: BOX_INDEXED_REMARKS,
        }),
        ...buildMeasurementComparisonRows({
          attribute: "Net Weight",
          comparisonType: "weight",
          pisMeta: toStructuredWeightFromEntries(
            pisItemEntries,
            null,
            { indexedRemarks: ITEM_INDEXED_REMARKS },
          ),
          checkedMeta: toStructuredWeightFromEntries(
            inspectedItemEntries,
            null,
            { indexedRemarks: ITEM_INDEXED_REMARKS },
          ),
          masterMeta: toStructuredWeightFromEntries(
            masterItemEntries,
            null,
            { indexedRemarks: ITEM_INDEXED_REMARKS },
          ),
          indexedRemarkOrder: ITEM_INDEXED_REMARKS,
        }),
        ...buildMeasurementComparisonRows({
          attribute: "Gross Weight",
          comparisonType: "weight",
          pisMeta: toStructuredWeightFromEntries(
            pisBoxEntries,
            null,
            { indexedRemarks: BOX_INDEXED_REMARKS },
          ),
          checkedMeta: toStructuredWeightFromEntries(
            inspectedBoxEntries,
            null,
            { indexedRemarks: BOX_INDEXED_REMARKS },
          ),
          masterMeta: toStructuredWeightFromEntries(
            masterBoxEntries,
            null,
            { indexedRemarks: BOX_INDEXED_REMARKS },
          ),
          indexedRemarkOrder: BOX_INDEXED_REMARKS,
        }),
        {
          key: "Box 1 CBM",
          attribute: "Box 1 CBM",
          pis: formatCbm(item?.cbm?.top),
          inspected: formatCbm(item?.cbm?.inspected_top || item?.cbm?.qc_top),
          master: "Not Set",
        },
        {
          key: "Box 2 CBM",
          attribute: "Box 2 CBM",
          pis: formatCbm(item?.cbm?.bottom),
          inspected: formatCbm(item?.cbm?.inspected_bottom || item?.cbm?.qc_bottom),
          master: "Not Set",
        },
        {
          key: "Total Box CBM",
          attribute: "Total Box CBM",
          pis: formatCbm(item?.cbm?.calculated_pis_total || item?.cbm?.total),
          inspected: formatCbm(item?.cbm?.calculated_inspected_total || item?.cbm?.calculated_total || item?.cbm?.qc_total),
          master: "Not Set",
        },
        ...barcodeRows,
      ];
    },
    [item],
  );

  const specGroups = useMemo(() => {
    const groups = new Map();
    getDisplayedProductSpecFields(item).forEach((field) => {
      const groupLabel = toDisplay(field?.group_label || field?.group_key, "Product Specs");
      const rows = groups.get(groupLabel) || [];
      rows.push({
        label: field?.label || formatLabel(field?.key),
        value: formatSpecValue(field),
      });
      groups.set(groupLabel, rows);
    });
    return groups;
  }, [item]);

  const rawValueRows = useMemo(
    () => normalizeRawValues(item?.product_specs?.raw_values),
    [item?.product_specs?.raw_values],
  );

  const handlePreviewFile = (entry) => {
    const fileUrl = getStoredItemFileUrl(entry.file);
    if (!getFilePreviewSource({ fileUrl, previewMode: entry.previewMode })) return;
    if (shouldOpenFilePreviewExternally(entry.previewMode)) {
      window.open(fileUrl, "_blank", "noopener,noreferrer");
      return;
    }
    setPreviewFile({
      title: entry.label,
      originalUrl: fileUrl,
      mode: entry.previewMode,
    });
  };

  const handleDeleteFile = useCallback(async (entry) => {
    const itemId = String(item?._id || "").trim();
    const fileType = String(entry?.fileType || entry?.value || "").trim();
    const fileKey = String(entry?.file?.key || entry?.file?.public_id || "").trim();
    if (!itemId || !fileType || !fileKey || deletingFileKey) return;
    if (!confirmFileDeletion(entry.label || "this file")) return;

    try {
      setDeletingFileKey(fileKey);
      const response = await api.delete(
        `/items/${encodeURIComponent(itemId)}/files/${encodeURIComponent(fileType)}`,
        { params: { file_key: fileKey } },
      );
      alert(response?.data?.message || `${entry.label || "File"} deleted successfully.`);
      setPreviewFile(null);
      await fetchDetails();
    } catch (deleteError) {
      console.error(deleteError);
      alert(
        deleteError?.response?.data?.message
          || deleteError?.message
          || `Failed to delete ${entry.label || "file"}.`,
      );
    } finally {
      setDeletingFileKey("");
    }
  }, [deletingFileKey, fetchDetails, item?._id]);

  const handleDownloadFile = useCallback(async (entry) => {
    const itemId = String(item?._id || "").trim();
    const fileType = String(entry?.fileType || entry?.value || "").trim();
    const fileKey = String(entry?.file?.key || entry?.file?.public_id || "").trim();
    if (!itemId || !fileType || downloadingFileKey) return;

    try {
      setDownloadingFileKey(fileKey || fileType);
      const response = await api.get(
        `/items/${encodeURIComponent(itemId)}/files/${encodeURIComponent(fileType)}/url`,
        { params: { download: true, file_key: fileKey, ...(isQcUser ? { vendor: effectiveVendor } : {}) } },
      );
      const url = String(response?.data?.data?.url || "").trim();
      if (!url) throw new Error("Download URL is unavailable.");
      window.location.assign(url);
    } catch (downloadError) {
      console.error(downloadError);
      alert(
        downloadError?.response?.data?.message
          || downloadError?.message
          || `Failed to download ${entry?.label || "file"}.`,
      );
    } finally {
      setDownloadingFileKey("");
    }
  }, [downloadingFileKey, item?._id, isQcUser, effectiveVendor]);

  return (
    <>
      <Navbar />
      <div className="page-shell py-3 inspection-report-page">
        <div className="d-flex justify-content-between align-items-center mb-3 inspection-report-header">
          <button type="button" className="btn btn-outline-secondary btn-sm" onClick={() => navigate(backTarget)}>
            Back
          </button>
          <h2 className="h4 mb-0">Item Details</h2>
          <button type="button" className="btn btn-outline-primary btn-sm" onClick={() => fetchDetails()} disabled={loading}>
            Refresh
          </button>
        </div>

        {error && <div className="alert alert-danger">{error}</div>}

        <div className="card om-card inspection-report-card item-details-main-card">
          <div className="card-body d-grid gap-4">
            {loading ? (
              <div className="text-center py-5">Loading item details...</div>
            ) : (
              <>
                <section>
                  <div className="qc-order-heading mb-4">
                    <h3 className="h3 mb-0">Item Details</h3>
                    <div className="qc-order-status-tags">
                      <DropTestStatusTag requirement={details?.drop_test} />
                      <div className={`qc-order-status-tag${shippingMarkStatus === "Approved" ? " is-updated" : ""}`} role="status" aria-label="Shipping mark status">
                        <span>Shipping mark</span><strong>{updatingShippingMark ? "Saving…" : shippingMarkStatus}</strong>
                      </div>
                      <button type="button" className="qc-claim-percentage-corner-tag" onClick={() => setClaimPercentageItem(item)}
                        disabled={!canEditItems} title={canEditItems ? "Edit claim details" : "You do not have permission to edit claim details"}>
                        <span>Claim percentage</span><strong>{formatClaimPercentage(claimPercentage)}%</strong>
                      </button>
                    </div>
                  </div>
                  <div className="inspection-report-summary-line mb-3">
                    <span><strong>Item Code:</strong> {toDisplay(item?.code, resolvedItemCode)}</span>
                    <span><strong>Description:</strong> {toDisplay(item?.description || item?.name)}</span>
                    <span><strong>Timber CFT per item:</strong> {item?.timber_cft == null ? "Not set" : Number(item.timber_cft).toFixed(3)}</span>
                    <span><strong>Vendor:</strong> {getVendors(item)}</span>
                  </div>
                  <div className="inspection-report-summary-block">
                    <div className="inspection-report-summary-column inspection-report-summary-media inspection-report-summary-media--brand">
                      <div className="inspection-report-brand-panel">
                        {brandLogoSrc ? (
                          <PreviewImage src={brandLogoSrc} alt={`${brandName} logo`} className="inspection-report-brand-logo inspection-report-brand-logo--brand" />
                        ) : (
                          <div className="inspection-report-media-empty">{brandName || "Brand"} logo not available</div>
                        )}
                      </div>
                    </div>
                    <div className="inspection-report-summary-column inspection-report-summary-media inspection-report-summary-media--product">
                      <div className="inspection-report-brand-panel">
                        {productImageUrl ? (
                          <PreviewImage src={productImageUrl} alt={`${item?.description || item?.code || "Item"} product`} className="inspection-report-brand-logo inspection-report-brand-logo--product" />
                        ) : (
                          <div className="inspection-report-image-skeleton"><span>Product Image not available yet</span></div>
                        )}
                      </div>
                    </div>
                    <div className="inspection-report-summary-column inspection-report-summary-media inspection-report-summary-media--finish">
                      <div className="inspection-report-brand-panel inspection-report-finish-summary-panel">
                        {finishRows.length > 0 ? (
                          <div className="inspection-report-finish-list">
                            {finishRows.map((finish) => (
                              <div key={finish.key} className="inspection-report-finish-summary-entry">
                                <div className="inspection-report-finish-images">
                                  {[["Front", finish.frontImageUrl], ["Back", finish.backImageUrl]].map(([label, imageUrl]) => imageUrl ? (
                                    <figure key={label} className="mb-0 text-center">
                                      <button
                                        type="button"
                                        className="finish-image-trigger"
                                        onClick={() => setPreviewFile({
                                          title: `${finish.uniqueCode} ${label} Finish`,
                                          originalUrl: imageUrl,
                                          mode: "image",
                                          modalClassName: "finish-image-preview-modal",
                                        })}
                                      >
                                        <img src={imageUrl} alt={`${finish.uniqueCode} ${label.toLowerCase()} finish`} className="inspection-report-brand-logo inspection-report-brand-logo--finish" />
                                      </button>
                                      <figcaption className="small text-secondary">{label}</figcaption>
                                    </figure>
                                  ) : null)}
                                </div>
                                <div className="inspection-report-finish-banner-meta">
                                  <div className="fw-semibold">{finish.uniqueCode}</div>
                                  {finish.color !== "N/A" && (
                                    <div className="text-secondary small">
                                      {finish.color}{finish.colorCode !== "N/A" ? ` (${finish.colorCode})` : ""}
                                    </div>
                                  )}
                                </div>
                              </div>
                            ))}
                          </div>
                        ) : (
                          <div className="inspection-report-media-empty">Finish not mapped</div>
                        )}
                      </div>
                    </div>
                  </div>
                </section>

                <section>
                  <div className="d-flex justify-content-between align-items-center mb-3">
                    <h3 className="h6 mb-0">Related Files</h3>
                    <span className="small text-secondary">
                      {uploadedFiles.length + (shippingMarksFiles.length > 0 ? 1 : 0)} file(s)
                    </span>
                  </div>
                  {uploadedFiles.length > 0 || shippingMarksFiles.length > 0 ? (
                    <div className="row g-3">
                      {uploadedFiles.map((entry) => {
                        const fileUrl = getStoredItemFileUrl(entry.file);
                        const fileKey = String(entry.file?.key || entry.file?.public_id || "").trim();
                        return (
                          <div key={entry.value} className="col-md-6 col-xl-4">
                            <div className="card h-100 shadow-sm border-0">
                              <div className="card-body d-flex flex-column gap-2">
                                <div className="fw-semibold">{entry.label}</div>
                                <div className="small text-secondary">{toDisplay(entry.file?.originalName || entry.file?.original_name, "Uploaded file")}</div>
                                <div className="mt-auto d-flex flex-wrap gap-2">
                                  <button type="button" className="btn btn-outline-primary btn-sm rounded-pill" onClick={() => handlePreviewFile(entry)} disabled={!fileUrl}>
                                    Preview
                                  </button>
                                  <a href={fileUrl || "#"} target="_blank" rel="noreferrer" className="btn btn-outline-secondary btn-sm rounded-pill" onClick={(event) => { if (!fileUrl) event.preventDefault(); }}>
                                    Open File
                                  </a>
                                  <button
                                    type="button"
                                    className="btn btn-outline-success btn-sm rounded-pill"
                                    onClick={() => handleDownloadFile(entry)}
                                    disabled={!fileKey || Boolean(downloadingFileKey)}
                                  >
                                    {downloadingFileKey === fileKey ? "Preparing..." : "Download File"}
                                  </button>
                                  {canDeleteItemFiles && (
                                    <button
                                      type="button"
                                      className="btn btn-outline-danger btn-sm rounded-pill"
                                      onClick={() => handleDeleteFile(entry)}
                                      disabled={!fileKey || Boolean(deletingFileKey)}
                                    >
                                      {deletingFileKey === fileKey ? "Deleting..." : "Delete File"}
                                    </button>
                                  )}
                                </div>
                              </div>
                            </div>
                          </div>
                        );
                      })}

                      {shippingMarksFiles.length > 0 && (
                        <div className="col-md-6 col-xl-4">
                          <div className="card h-100 shadow-sm border-0" style={{ borderLeft: "4px solid #0d6efd" }}>
                            <div className="card-body d-flex flex-column gap-2">
                              <div className="fw-semibold">Shipping Marks</div>
                              <div className="small text-secondary">Select a shipping marks file to view or open:</div>
                              <select
                                className="form-select form-select-sm my-1"
                                value={selectedDetailsShippingMark}
                                onChange={(e) => setSelectedDetailsShippingMark(e.target.value)}
                              >
                                {shippingMarksFiles.map((entry) => (
                                  <option key={entry.value} value={entry.value}>
                                    {entry.label}
                                  </option>
                                ))}
                              </select>
                              {activeDetailsShippingMarkFile && (
                                <div className="small text-secondary text-truncate mb-2">
                                  {String(activeDetailsShippingMarkFile.file?.originalName || "Uploaded file").trim()}
                                </div>
                              )}
                              <div className="mt-auto">
                                <div className="d-flex flex-wrap gap-2">
                                  <button
                                    type="button"
                                    className="btn btn-outline-primary btn-sm rounded-pill"
                                    onClick={() => handlePreviewFile(activeDetailsShippingMarkFile)}
                                    disabled={!activeDetailsShippingMarkFile?.file}
                                  >
                                    Preview
                                  </button>
                                  <a
                                    href={activeDetailsShippingMarkFile ? getStoredItemFileUrl(activeDetailsShippingMarkFile.file) : "#"}
                                    target="_blank"
                                    rel="noreferrer"
                                    className={`btn btn-outline-secondary btn-sm rounded-pill ${!activeDetailsShippingMarkFile ? "disabled" : ""}`}
                                    onClick={(event) => {
                                      if (!activeDetailsShippingMarkFile) event.preventDefault();
                                    }}
                                  >
                                    Open File
                                  </a>
                                  <button
                                    type="button"
                                    className="btn btn-outline-success btn-sm rounded-pill"
                                    onClick={() => handleDownloadFile(activeDetailsShippingMarkFile)}
                                    disabled={!activeDetailsShippingMarkFile?.file || Boolean(downloadingFileKey)}
                                  >
                                    {downloadingFileKey === String(
                                      activeDetailsShippingMarkFile?.file?.key
                                      || activeDetailsShippingMarkFile?.file?.public_id
                                      || "",
                                    ).trim() ? "Preparing..." : "Download File"}
                                  </button>
                                  {canDeleteItemFiles && (
                                    <button
                                      type="button"
                                      className="btn btn-outline-danger btn-sm rounded-pill"
                                      onClick={() => handleDeleteFile(activeDetailsShippingMarkFile)}
                                      disabled={
                                        !String(
                                          activeDetailsShippingMarkFile?.file?.key
                                          || activeDetailsShippingMarkFile?.file?.public_id
                                          || "",
                                        ).trim()
                                        || Boolean(deletingFileKey)
                                      }
                                    >
                                      {deletingFileKey === String(
                                        activeDetailsShippingMarkFile?.file?.key
                                        || activeDetailsShippingMarkFile?.file?.public_id
                                        || "",
                                      ).trim()
                                        ? "Deleting..."
                                        : "Delete File"}
                                    </button>
                                  )}
                                  {canUpdateShippingMark && (
                                    <button type="button" className={`btn btn-sm rounded-pill ${shippingMarkStatus === "Approved" ? "btn-outline-success" : "btn-outline-primary"}`}
                                      onClick={handleShippingMarkUpdatedToggle} disabled={updatingShippingMark || shippingMarkStatus === "Not Uploaded"}
                                      title="Toggle shipping mark approval">
                                      {updatingShippingMark ? "Saving…" : shippingMarkStatus === "Approved" ? "Shipping Mark Approved" : "Approve Shipping Mark"}
                                    </button>
                                  )}
                                </div>
                              </div>
                            </div>
                          </div>
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="text-secondary small">No related item files uploaded yet.</div>
                  )}
                </section>

                <section>
                  <h3 className="h6 mb-3">Finish Details</h3>
                  {finishRows.length > 0 ? (
                    <div className="table-responsive inspection-report-table-wrap">
                      <table className="table table-sm table-striped align-middle mb-0 inspection-report-finish-table">
                        <thead>
                          <tr>
                            <th>Unique Code</th>
                            <th>Vendor</th>
                            <th>Vendor Code</th>
                            <th>Color</th>
                            <th>Color Code</th>
                            <th>Front</th>
                            <th>Back</th>
                          </tr>
                        </thead>
                        <tbody>
                          {finishRows.map((row) => (
                            <tr key={row.key}>
                              <td>{row.uniqueCode}</td>
                              <td>{row.vendor}</td>
                              <td>{row.vendorCode}</td>
                              <td>{row.color}</td>
                              <td>{row.colorCode}</td>
                              {["front", "back"].map((side) => {
                                const imageUrl = side === "front" ? row.frontImageUrl : row.backImageUrl;
                                return <td key={side}>{imageUrl ? (
                                  <button
                                    type="button"
                                    className="finish-image-trigger"
                                    onClick={() => setPreviewFile({
                                      title: `${row.uniqueCode} ${side === "front" ? "Front" : "Back"} Finish`,
                                      originalUrl: imageUrl,
                                      mode: "image",
                                      modalClassName: "finish-image-preview-modal",
                                    })}
                                  >
                                    <img src={imageUrl} alt={`${row.uniqueCode} ${side} finish`} className="inspection-report-finish-image" />
                                  </button>
                                ) : "N/A"}</td>;
                              })}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <div className="text-secondary small">No finish details mapped for this item.</div>
                  )}
                </section>

                <ItemDiscussions key={`${item?._id}:${effectiveVendor}`} itemId={item?._id} vendor={isQcUser ? effectiveVendor : ""} />
                <QcItemComplaintsSection enabled={!isQcUser} itemCode={item?.code || resolvedItemCode} />

                {!isQcUser && <section className="border rounded p-3 d-grid gap-3 item-reminder-form">
                  <div>
                    <h3 className="h6 mb-1">Add reminder</h3>
                    <div className="small text-secondary">
                      {reminderAnchor
                        ? `New reminders link to PO ${reminderAnchor.order_id} (${reminderAnchor.source}).`
                        : "No eligible PO is available for a reminder."}
                    </div>
                  </div>
                  <div className="row g-2 align-items-end">
                    <div className="col-md-6">
                      <label className="form-label small mb-1" htmlFor="item-reminder-comment">Comment</label>
                      <textarea
                        id="item-reminder-comment"
                        className="form-control"
                        rows="1"
                        maxLength="2000"
                        value={reminderComment}
                        onChange={(event) => setReminderComment(event.target.value)}
                        disabled={!canCreateReminder || savingReminder}
                      />
                    </div>
                    <div className="col-md-2">
                      <label className="form-label small mb-1" htmlFor="item-reminder-type">Type</label>
                      <select
                        id="item-reminder-type"
                        className="form-select"
                        value={isManager ? reminderType : "qc"}
                        onChange={(event) => setReminderType(event.target.value)}
                        disabled={!isManager || !canCreateReminder || savingReminder}
                      >
                        <option value="qc">QC</option>
                        {isManager && <option value="admin">Admin</option>}
                      </select>
                    </div>
                    <div className="col-md-3">
                      <label className="form-label small mb-1" htmlFor="item-reminder-image">Image (optional)</label>
                      <input
                        id="item-reminder-image"
                        className="form-control"
                        type="file"
                        accept=".jpg,.jpeg,.png"
                        onChange={(event) => setReminderImage(event.target.files?.[0] || null)}
                        disabled={!canCreateReminder || savingReminder}
                      />
                    </div>
                    <div className="col-md-1 d-grid">
                      <button type="button" className="btn btn-primary" onClick={saveItemReminder} disabled={!canCreateReminder || savingReminder}>
                        {savingReminder ? "Saving..." : "Save"}
                      </button>
                    </div>
                  </div>
                  {!canCreateReminder && reminderAnchor && (
                    <div className="small text-secondary">Only the QC aligned to this PO, or a manager/admin, can add a reminder.</div>
                  )}
                  {reminderMessage && <div className="small text-secondary">{reminderMessage}</div>}
                </section>}

                {canViewReminderHistory && (
                  <section ref={reminderHistoryRef} id="reminder-history" aria-labelledby="reminder-history-heading" className="border rounded p-3 d-grid gap-3">
                    <div className="d-flex flex-wrap align-items-center justify-content-between gap-2">
                      <h3 id="reminder-history-heading" className="h6 mb-0">Reminder history</h3>
                      <div className="d-flex gap-2">
                        <span className="badge text-bg-warning">{openReminderCount} Open</span>
                        <span className="badge text-bg-success">{closedReminderCount} Closed</span>
                      </div>
                    </div>
                    {resolveReminderError && <div className="small text-danger" role="alert">{resolveReminderError}</div>}
                    {itemReminders.length === 0 ? (
                      <p className="small text-secondary mb-0">No reminders for this item.</p>
                    ) : (
                      <ul className="list-group">
                        {itemReminders.map((reminder) => {
                          const isClosed = reminder.status === "resolved";
                          const type = reminder.type === "admin" ? "Admin" : "QC";
                          const imageUrl = reminder.image?.preview?.url || reminder.image?.url || reminder.image?.storage?.source_url;
                          return (
                            <li key={`${reminder.order_db_id}:${reminder._id}`} className="list-group-item py-3">
                              <div className="d-flex flex-wrap align-items-center gap-2">
                                <span className="fw-semibold">{type} reminder</span>
                                <span className="small text-secondary">PO {reminder.order_id || "—"}</span>
                                <span className={`badge ${isClosed ? "text-bg-success" : "text-bg-warning"}`}>{isClosed ? "Closed" : "Open"}</span>
                              </div>
                              {editingReminder?.id === reminder._id ? (
                                <form className="mt-2" onSubmit={(event) => {
                                  event.preventDefault();
                                  void changeReminder(reminder._id, editingReminder.comment.trim());
                                }}>
                                  <textarea aria-label="Reminder comment" className="form-control mb-2" rows={3} maxLength={2000} value={editingReminder.comment} disabled={changingReminder}
                                    onChange={(event) => setEditingReminder({ ...editingReminder, comment: event.target.value })} />
                                  <button type="submit" className="btn btn-primary btn-sm me-2" disabled={changingReminder || !editingReminder.comment.trim()}>Save</button>
                                  <button type="button" className="btn btn-outline-secondary btn-sm" disabled={changingReminder} onClick={() => setEditingReminder(null)}>Cancel</button>
                                </form>
                              ) : (
                                <div className="mt-1 text-break" style={{ whiteSpace: "pre-wrap" }}>{reminder.comment}</div>
                              )}
                              <div className="small text-secondary mt-2">
                                Added by {reminder.created_by?.name || "—"} · {formatDateTimeIST(reminder.createdAt)}
                              </div>
                              {isClosed && (
                                <div className="small text-secondary">
                                  Resolved by {reminder.resolved_by?.name || "—"} · {formatDateTimeIST(reminder.resolvedAt)}
                                </div>
                              )}
                              <div className="d-flex flex-wrap align-items-center gap-2 mt-2">
                                {imageUrl && (
                                  <button type="button" className="btn btn-outline-secondary btn-sm" onClick={() => setPreviewFile({
                                    title: `${type} reminder attachment`, originalUrl: imageUrl, mode: "image",
                                  })}>
                                    View attachment
                                  </button>
                                )}
                                {isManager && canEditQc && editingReminder?.id !== reminder._id && (
                                  <>
                                    <button type="button" className="btn btn-outline-primary btn-sm" disabled={changingReminder || Boolean(resolvingReminderId)} onClick={() => {
                                      setResolveReminderError("");
                                      setEditingReminder({ id: reminder._id, comment: reminder.comment });
                                    }}>Edit</button>
                                    <button type="button" className="btn btn-outline-danger btn-sm" disabled={changingReminder || Boolean(resolvingReminderId)} onClick={() => changeReminder(reminder._id)}>Delete</button>
                                  </>
                                )}
                                {!isClosed && reminder.type === "admin" && isManager && canEditQc && (
                                  <button type="button" className="btn btn-outline-success btn-sm" onClick={() => resolveReminder(reminder._id)} disabled={changingReminder || Boolean(resolvingReminderId)}>
                                    {resolvingReminderId === reminder._id ? "Resolving..." : "Resolve"}
                                  </button>
                                )}
                              </div>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </section>
                )}

                <section>
                  <h3 className="h6 mb-3">POs</h3>
                  <div className="table-responsive inspection-report-table-wrap">
                    <table className="table table-sm table-striped align-middle mb-0 inspection-report-record-table">
                      <thead>
                        <tr>
                          <th><SortHeaderButton label="PO" isActive={poSortBy === "po"} direction={poSortOrder} onClick={() => handlePoSort("po", "asc")} /></th>
                          <th><SortHeaderButton label="Order Date" isActive={poSortBy === "orderDate"} direction={poSortOrder} onClick={() => handlePoSort("orderDate", "desc")} /></th>
                          <th><SortHeaderButton label="ETD" isActive={poSortBy === "etd"} direction={poSortOrder} onClick={() => handlePoSort("etd", "desc")} /></th>
                          <th><SortHeaderButton label="Last Inspected Date" isActive={poSortBy === "lastInspected"} direction={poSortOrder} onClick={() => handlePoSort("lastInspected", "desc")} /></th>
                          <th><SortHeaderButton label="Order Qty" isActive={poSortBy === "quantity"} direction={poSortOrder} onClick={() => handlePoSort("quantity", "desc")} /></th>
                          <th><SortHeaderButton label="Current Status" isActive={poSortBy === "status"} direction={poSortOrder} onClick={() => handlePoSort("status", "asc")} /></th>
                          <th><SortHeaderButton label="Inspection Count" isActive={poSortBy === "count"} direction={poSortOrder} onClick={() => handlePoSort("count", "desc")} /></th>
                        </tr>
                      </thead>
                      <tbody>
                        {sortedOrders.length === 0 ? (
                          <tr><td colSpan={7} className="text-center text-secondary">No POs found for this item.</td></tr>
                        ) : sortedOrders.map((row) => (
                          <tr
                            key={row.id || row.po}
                            tabIndex={getPoRowTarget(row) ? 0 : undefined}
                            onKeyDown={(event) => {
                              if (getPoRowTarget(row) && ["Enter", " "].includes(event.key)) {
                                event.preventDefault();
                                handlePoRowClick(row);
                              }
                            }}
                            style={{ cursor: getPoRowTarget(row) ? "pointer" : "default" }}
                            onClick={() => handlePoRowClick(row)}
                          >
                            <td>{toDisplay(row.po, "N/A")}</td>
                            <td>{row.order_date ? formatDateDDMMYYYY(row.order_date) : "Not Set"}</td>
                            <td>{row.etd ? formatDateDDMMYYYY(row.etd) : "Not Set"}</td>
                            <td>{row.last_inspected_date ? formatDateDDMMYYYY(row.last_inspected_date) : "Not Set"}</td>
                            <td>{Number(row.order_quantity || 0)}</td>
                            <td>{toDisplay(row.current_status, "N/A")}</td>
                            <td>{Number(row.inspection_count || 0)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </section>

                <section>
                  <h3 className="h6 mb-3">Product Packing Details</h3>
                  <div className="table-responsive mb-3 inspection-report-table-wrap">
                    <table className="table table-sm table-striped table-bordered align-middle mb-0 inspection-report-packing-table">
                      <thead>
                        <tr>
                          <th>Attribute</th>
                          <th>PIS</th>
                          <th>Inspected</th>
                          <th>Master</th>
                        </tr>
                      </thead>
                      <tbody>
                        {attributeRows.map((row) => (
                          <tr key={row.attribute}>
                            <td>{row.attribute}</td>
                            <td>{row.pis}</td>
                            <td>{row.inspected}</td>
                            <td>{row.master}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </section>

                <section>
                  <h3 className="h6 mb-3">Product Database Material Details</h3>
                  <div className="row g-4">
                    <div className="col-xl-6">
                      <DetailCard title="Product Database Summary">
                        <KeyValueGrid
                          rows={[
                            { label: "Status", value: toDisplay(productDatabase?.pd_checked) },
                            { label: "Country Of Origin", value: toDisplay(productDatabase?.country_of_origin || item?.country_of_origin) },
                            { label: "Product Type", value: toDisplay(item?.product_type?.label || item?.product_type?.key) },
                            { label: "Template Version", value: item?.product_type?.version ? `v${item.product_type.version}` : "Not Set" },
                          ]}
                        />
                      </DetailCard>
                    </div>
                    <div className="col-xl-6">
                      <DetailCard title="Product Database Barcodes">
                        <KeyValueGrid
                          rows={[
                            { label: "Single / Master Barcode", value: formatEan13BarcodeDisplay(item?.pd_master_barcode || item?.pd_barcode) },
                            { label: "Inner Barcode", value: formatEan13BarcodeDisplay(item?.pd_inner_barcode) },
                          ]}
                        />
                      </DetailCard>
                    </div>
                    <div className="col-12">
                      <DetailCard title="Product Database Measurements">
                        <div className="table-responsive">
                          <table className="table table-sm align-middle mb-0">
                            <thead>
                              <tr>
                                <th>Type</th>
                                <th>Values</th>
                              </tr>
                            </thead>
                            <tbody>
                              <tr><td>Item Sizes</td><td>{formatSizeEntries(item?.pd_item_sizes, "net_weight")}</td></tr>
                              <tr><td>Box Sizes</td><td>{formatSizeEntries(item?.pd_box_sizes, "gross_weight")}</td></tr>
                              <tr><td>Box Mode</td><td>{toDisplay(item?.pd_box_mode || item?.product_specs?.box_mode)}</td></tr>
                            </tbody>
                          </table>
                        </div>
                      </DetailCard>
                    </div>
                    {[...specGroups.entries()].map(([groupLabel, rows]) => (
                      <div className="col-xl-6" key={groupLabel}>
                        <DetailCard title={groupLabel}>
                          <KeyValueGrid rows={rows} />
                        </DetailCard>
                      </div>
                    ))}
                    {specGroups.size === 0 && (
                      <div className="col-12">
                        <DetailCard title="Product Specs">
                          <div className="text-secondary small">No product spec fields stored.</div>
                        </DetailCard>
                      </div>
                    )}
                  </div>
                </section>
              </>
            )}
          </div>
        </div>
      </div>

      {adminReminderPopupOpen && (
        <div className="om-notification-popup-backdrop" role="dialog" aria-modal="true" aria-labelledby="admin-reminders-title">
          <div className="om-notification-popup qc-claim-warning-modal">
            <div className="om-notification-popup-header">
              <div>
                <h5 id="admin-reminders-title" className="mb-1">Pending Admin Reminders</h5>
                <div className="text-secondary small">These reminders remain open for this item.</div>
              </div>
            </div>
            <div className="om-notification-popup-body overflow-auto" style={{ maxHeight: "60vh" }}>
              <div className="d-grid gap-2">
                {pendingAdminReminders.map((reminder) => (
                  <div key={reminder._id} className="border rounded p-2">
                    <div className="fw-semibold">PO {reminder.order_id || "N/A"}</div>
                    <div>{reminder.comment}</div>
                  </div>
                ))}
              </div>
            </div>
            <div className="om-notification-popup-footer">
              <button type="button" className="btn btn-primary" onClick={() => setAdminReminderPopupOpen(false)}>Acknowledge</button>
            </div>
          </div>
        </div>
      )}

      {previewFile && (
        <FilePreviewModal
          title={previewFile.title}
          url={previewFile.originalUrl}
          previewMode={previewFile.mode}
          modalClassName={previewFile.modalClassName}
          onClose={() => setPreviewFile(null)}
        />
      )}
      {claimPercentageItem && canEditItems && (
        <ClaimPercentageModal
          item={claimPercentageItem}
          onClose={() => setClaimPercentageItem(null)}
          onSaved={() => {
            setClaimPercentageItem(null);
            fetchDetails();
          }}
        />
      )}
    </>
  );
};

export default ItemDetails;
