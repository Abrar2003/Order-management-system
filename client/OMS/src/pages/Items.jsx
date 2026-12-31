import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import api from "../api/axios";
import Navbar from "../components/Navbar";
import CreateItemModal from "../components/CreateItemModal";
import AddComplaintModal from "../components/complaints/AddComplaintModal";
import SampleModal from "../components/SampleModal";
import EditItemModal from "../components/EditItemModal";
import ItemOrderPresenceTooltip from "../components/ItemOrderPresenceTooltip";
import ProductImageThumbnail from "../components/ProductImageThumbnail";
import SortHeaderButton from "../components/SortHeaderButton";
import { usePermissions } from "../auth/PermissionContext";
import { isManagerLikeRole, isQcOnlyUserRole } from "../auth/permissions";
import { useRememberSearchParams } from "../hooks/useRememberSearchParams";
import { createComplaint } from "../services/complaints.service";
import {
  buildItemFileUploadRequest,
  DEFAULT_ITEM_FILE_TYPE,
  ITEM_FILE_UPLOAD_OPTIONS,
  ITEM_FILE_OPTIONS_BY_VALUE,
  getItemFileValues,
  isItemFileOptionAvailableForItem,
} from "../constants/itemFiles";
import { getCountryOfOriginOptions } from "../constants/countryOfOrigin";
import {
  getNextClientSortState,
  sortClientRows,
} from "../utils/clientSort";
import { formatCbm, resolvePreferredCbm } from "../utils/cbm";
import { formatFixedNumber } from "../utils/measurementDisplay";
import { formatDateDDMMYYYY } from "../utils/date";
import { getOptionText, normalizeTextOptions } from "../utils/optionText";
import { areSearchParamsEquivalent } from "../utils/searchParams";
import "../App.css";

const DEFAULT_LIMIT = 20;
const DEFAULT_COUNTRY_FILTER = "all";
const LIMIT_OPTIONS = [10, 20, 50, 100];
const parsePositiveInt = (value, fallback = 1) => {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed < 1) return fallback;
  return parsed;
};

const parseLimit = (value) => {
  const parsed = parsePositiveInt(value, DEFAULT_LIMIT);
  return LIMIT_OPTIONS.includes(parsed) ? parsed : DEFAULT_LIMIT;
};

const normalizeFilterParam = (value, fallback = "all") => {
  const cleaned = String(value || "").trim();
  if (!cleaned) return fallback;
  return cleaned;
};

const REMINDER_FILTER_OPTIONS = [
  ["all", "All items"],
  ["any", "Any reminders"],
  ["open", "Open reminders"],
  ["closed", "Closed reminders"],
];
const readReminderFilter = (params) => {
  const value = params.get("reminder_status");
  return REMINDER_FILTER_OPTIONS.some(([key]) => key === value) ? value : "all";
};

const ITEM_SEARCH_FIELDS = [
  ["item_search", "Item Code, Name or Description"],
  ["barcode", "Barcode"],
];
const ITEM_SEARCH_KEYS = ["search", "code", "name", "description", ...ITEM_SEARCH_FIELDS.map(([key]) => key)];
const readItemSearch = (params) =>
  Object.fromEntries(ITEM_SEARCH_KEYS.map((key) => [key, params.get(key)?.trim() || ""]));

const downloadBlobResponse = (response, fallbackName) => {
  const disposition = String(response?.headers?.["content-disposition"] || "");
  const match = disposition.match(/filename\*?=(?:UTF-8''|"?)([^";]+)/i);
  const fileName = match?.[1] ? decodeURIComponent(match[1].trim()) : fallbackName;
  const blob = new Blob([response.data], {
    type: response?.headers?.["content-type"] || "application/vnd.ms-excel",
  });
  const url = window.URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.URL.revokeObjectURL(url);
};

const normalizeMeasurementEntries = (entries = [], weightKey = "") =>
  (Array.isArray(entries) ? entries : [])
    .map((entry) => {
      const L = Number(entry?.L || 0);
      const B = Number(entry?.B || 0);
      const H = Number(entry?.H || 0);
      const weight = Number(weightKey ? entry?.[weightKey] : 0);
      return {
        remark: String(entry?.remark || entry?.type || "").trim(),
        L: Number.isFinite(L) ? L : 0,
        B: Number.isFinite(B) ? B : 0,
        H: Number.isFinite(H) ? H : 0,
        weight: Number.isFinite(weight) ? weight : 0,
      };
    })
    .filter((entry) => entry.L > 0 && entry.B > 0 && entry.H > 0)
    .slice(0, 3);
const getPrimaryMeasurementLbh = (entries = []) =>
  normalizeMeasurementEntries(entries)[0] || {};
const sumMeasurementWeights = (entries = [], weightKey = "") =>
  normalizeMeasurementEntries(entries, weightKey).reduce(
    (sum, entry) => sum + (Number(entry?.weight || 0) || 0),
    0,
  );

const formatMeasurementPartLabel = (remark = "", fallback = "Item") => {
  const normalized = String(remark || "").trim().toLowerCase();
  if (!normalized) return fallback;
  if (normalized === "top") return "Top";
  if (normalized === "base" || normalized === "bottom") return "Base";
  return normalized.replace(/([a-z]+)(\d+)/i, (_, prefix, number) =>
    `${prefix.charAt(0).toUpperCase()}${prefix.slice(1)} ${number}`,
  );
};

const formatSizeTableNumber = (value, decimals = 2) => {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return "-";
  return parsed.toFixed(decimals).replace(/\.?0+$/, "");
};

const getInspectedWeight = (item, key) => {
  const weightKey = key === "net" ? "net_weight" : "gross_weight";
  return key === "net"
    ? sumMeasurementWeights(item?.inspected_item_sizes, weightKey)
    : sumMeasurementWeights(item?.inspected_box_sizes, weightKey);
};

const getPisWeight = (item, key) => {
  const weightKey = key === "net" ? "net_weight" : "gross_weight";
  return key === "net"
    ? sumMeasurementWeights(item?.pis_item_sizes, weightKey)
    : sumMeasurementWeights(item?.pis_box_sizes, weightKey);
};

const getInspectedItemLbh = (item) =>
  getPrimaryMeasurementLbh(item?.inspected_item_sizes);
const getInspectedBoxLbh = (item) =>
  getPrimaryMeasurementLbh(item?.inspected_box_sizes);
const getPisItemLbh = (item) =>
  getPrimaryMeasurementLbh(item?.pis_item_sizes);
const getPisBoxLbh = (item) =>
  getPrimaryMeasurementLbh(item?.pis_box_sizes);
const getAvailableCalculatedCbm = (item) =>
  resolvePreferredCbm(
    item?.cbm?.calculated_inspected_total,
    item?.cbm?.calculated_pis_total,
    item?.cbm?.calculated_master_total,
    item?.cbm?.calculated_total,
    item?.cbm?.inspected_total,
    item?.cbm?.qc_total,
    item?.cbm?.total,
  );

const buildInspectedSizeRows = (item = {}) => {
  const itemEntries = normalizeMeasurementEntries(
    item?.inspected_item_sizes,
    "net_weight",
  );
  const boxEntries = normalizeMeasurementEntries(
    item?.inspected_box_sizes,
    "gross_weight",
  );
  const fallbackItemLbh = getInspectedItemLbh(item);
  const fallbackBoxLbh = getInspectedBoxLbh(item);
  const normalizedItemEntries =
    itemEntries.length > 0
      ? itemEntries
      : fallbackItemLbh?.L && fallbackItemLbh?.B && fallbackItemLbh?.H
        ? [
            {
              ...fallbackItemLbh,
              remark: "item",
              weight: getInspectedWeight(item, "net"),
            },
          ]
        : [];
  const normalizedBoxEntries =
    boxEntries.length > 0
      ? boxEntries
      : fallbackBoxLbh?.L && fallbackBoxLbh?.B && fallbackBoxLbh?.H
        ? [
            {
              ...fallbackBoxLbh,
              remark: "box",
              weight: getInspectedWeight(item, "gross"),
            },
          ]
        : [];

  return [
    ...normalizedItemEntries.map((entry, index) => ({
      ...entry,
      groupLabel: "Item",
      partLabel: formatMeasurementPartLabel(entry?.remark, index === 0 ? "Item" : `Entry ${index + 1}`),
      weightLabel: "Net",
    })),
    ...normalizedBoxEntries.map((entry, index) => ({
      ...entry,
      groupLabel: "Box",
      partLabel: formatMeasurementPartLabel(entry?.remark, index === 0 ? "Box" : `Entry ${index + 1}`),
      weightLabel: "Gross",
    })),
  ];
};

const InspectedSizeCell = ({ item }) => {
  const entries = buildInspectedSizeRows(item);

  if (entries.length === 0) {
    return <span className="text-secondary">No size data</span>;
  }

  return (
    <div className="table-responsive">
      <table className="table table-sm align-middle mb-0 om-size-data-table items-size-data-table">
        <thead>
          <tr>
            <th>Type</th>
            <th>Part</th>
            <th>L x B x H</th>
            <th>Weight</th>
          </tr>
        </thead>
        <tbody>
          {entries.map((entry, index) => (
            <tr key={`${entry.groupLabel}-${entry?.remark || "entry"}-${index}`}>
              <td>{entry.groupLabel}</td>
              <td>{entry.partLabel}</td>
              <td>
                {formatSizeTableNumber(entry?.L)} x {formatSizeTableNumber(entry?.B)} x{" "}
                {formatSizeTableNumber(entry?.H)}
              </td>
              <td>
                {formatSizeTableNumber(entry?.weight)}
                <span className="items-size-weight-label"> {entry.weightLabel}</span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
};

const hasItemQcRecord = (item = {}) =>
  Boolean(
    String(
      item?.latest_inspection_report_qc_id
      || item?.qc?._id
      || item?.qc?.id
      || "",
    ).trim(),
  );

const getVendorNames = (item = {}) => {
  const vendors = normalizeTextOptions(
    Array.isArray(item?.vendors) ? item.vendors : [item?.vendor],
  );
  return vendors.length > 0 ? vendors.join(", ") : "N/A";
};

const getPrimaryBrand = (item = {}) =>
  String(
    item?.brand_name ||
      (Array.isArray(item?.brands) && item.brands.length > 0 ? item.brands[0] : "") ||
      item?.brand ||
      "",
  ).trim();

const getPrimaryVendor = (item = {}) =>
  getOptionText(Array.isArray(item?.vendors) && item.vendors.length > 0 ? item.vendors[0] : "");

const formatClaimPercentage = (value) => {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return "0";
  return parsed.toFixed(2).replace(/\.?0+$/, "");
};

const getTenureClaimPercentage = (claim = {}) => { const delivered = Number(claim?.delivered_quantity) || 0; return delivered > 0 ? ((Number(claim?.rejected_quantity) || 0) / delivered) * 100 : 0; };
const sameText = (left, right) => String(left || "").trim().toLocaleLowerCase() === String(right || "").trim().toLocaleLowerCase();
const createClaimTenureEntry = (value = {}) => ({
  tenure_id: String(value?.tenure_id || ""),
  delivered_quantity: value?.delivered_quantity ?? "",
  rejected_quantity: value?.rejected_quantity ?? "",
});

const hasUploadedItemFile = (item, option) =>
  getItemFileValues(item, option).length > 0;

export const ClaimPercentageModal = ({
  item,
  onClose,
  onSaved,
}) => {
  const [tenures, setTenures] = useState(Array.isArray(item?.tenures) ? item.tenures : []);
  const [claimTenures, setClaimTenures] = useState(() => {
    const existing = Array.isArray(item?.claim_tenures) ? item.claim_tenures : [];
    return existing.length > 0 ? existing.map(createClaimTenureEntry) : [createClaimTenureEntry()];
  });
  const [loadingTenures, setLoadingTenures] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const brand = getPrimaryBrand(item);

  useEffect(() => {
    let cancelled = false;
    setLoadingTenures(true);
    api.get("/reports/claims/tenures")
      .then((response) => {
        if (cancelled) return;
        const rows = Array.isArray(response?.data?.rows) ? response.data.rows : [];
        setTenures(rows.filter((tenure) => sameText(tenure?.brand, brand)));
      })
      .catch((loadError) => {
        if (!cancelled) setError(loadError?.response?.data?.message || "Failed to load brand tenures.");
      })
      .finally(() => { if (!cancelled) setLoadingTenures(false); });
    return () => { cancelled = true; };
  }, [brand]);

  const totals = useMemo(() => claimTenures.reduce(
    (summary, claim) => ({
      delivered: summary.delivered + (Number(claim.delivered_quantity) || 0),
      rejected: summary.rejected + (Number(claim.rejected_quantity) || 0),
    }),
    { delivered: 0, rejected: 0 },
  ), [claimTenures]);
  const calculatedPercentage = getTenureClaimPercentage({
    delivered_quantity: totals.delivered,
    rejected_quantity: totals.rejected,
  });
  const updateClaimTenure = (index, field, value) => setClaimTenures((current) =>
    current.map((claim, claimIndex) => claimIndex === index ? { ...claim, [field]: value } : claim),
  );
  const selectedTenureIds = new Set(claimTenures.map((claim) => String(claim.tenure_id)).filter(Boolean));

  const handleSubmit = async (event) => {
    event.preventDefault();
    if (claimTenures.some((claim) => !claim.tenure_id || claim.delivered_quantity === "" || claim.rejected_quantity === "")) {
      setError("Select a tenure and enter delivered and rejected quantities for every row.");
      return;
    }

    try {
      setSaving(true);
      setError("");
      const response = await api.put(`/reports/claims/items/${encodeURIComponent(item._id)}/tenures`, {
        claim_tenures: claimTenures,
      });
      onSaved(response?.data?.data || item);
    } catch (saveError) {
      setError(
        saveError?.response?.data?.message
        || saveError?.message
        || "Failed to save claim percentage.",
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="modal d-block om-modal-backdrop" tabIndex="-1" role="dialog">
      <div className="modal-dialog modal-dialog-centered" role="document">
        <form className="modal-content" onSubmit={handleSubmit}>
          <div className="modal-header">
            <div>
              <h5 className="modal-title">Claim Percentage</h5>
              <div className="small text-secondary">
                Item {item?.code || "N/A"} · {brand || "No brand"}
              </div>
            </div>
            <button
              type="button"
              className="btn-close"
              aria-label="Close"
              disabled={saving}
              onClick={onClose}
            />
          </div>
          <div className="modal-body">
            <div className="d-flex justify-content-between align-items-center mb-2">
              <label className="form-label mb-0">Claim tenures</label>
              <button type="button" className="btn btn-outline-primary btn-sm" disabled={saving || loadingTenures || tenures.length <= selectedTenureIds.size} onClick={() => setClaimTenures((current) => [...current, createClaimTenureEntry()])}>Add tenure</button>
            </div>
            <div className="row g-2">
              {claimTenures.map((claim, index) => <div className="col-12" key={`claim-tenure-${index}`}><div className="border rounded p-3">
                <div className="d-flex justify-content-between align-items-center mb-2"><span className="fw-semibold">Tenure {index + 1}</span>{claimTenures.length > 1 && <button type="button" className="btn btn-link text-danger btn-sm p-0" disabled={saving} onClick={() => setClaimTenures((current) => current.filter((_, claimIndex) => claimIndex !== index))}>Remove</button>}</div>
                <div className="row g-2">
                  <div className="col-12"><label className="form-label small">Tenure</label><select className="form-select" value={claim.tenure_id} disabled={saving || loadingTenures || tenures.length === 0} onChange={(event) => updateClaimTenure(index, "tenure_id", event.target.value)}><option value="">{loadingTenures ? "Loading tenures..." : "Select tenure"}</option>{tenures.map((tenure) => <option key={tenure.id} value={tenure.id} disabled={String(tenure.id) !== String(claim.tenure_id) && selectedTenureIds.has(String(tenure.id))}>{formatDateDDMMYYYY(tenure.from_date)} - {formatDateDDMMYYYY(tenure.to_date)}</option>)}</select></div>
                  <div className="col-md-6"><label className="form-label small">Delivered quantity</label><input type="number" min="1" step="1" className="form-control" value={claim.delivered_quantity} disabled={saving || !claim.tenure_id} onChange={(event) => updateClaimTenure(index, "delivered_quantity", event.target.value)} /></div>
                  <div className="col-md-6"><label className="form-label small">Rejected quantity</label><input type="number" min="0" step="1" className="form-control" value={claim.rejected_quantity} disabled={saving || !claim.tenure_id} onChange={(event) => updateClaimTenure(index, "rejected_quantity", event.target.value)} /></div>
                </div>
                <div className="small text-secondary mt-2">Tenure claim percentage: <strong>{formatClaimPercentage(getTenureClaimPercentage(claim))}%</strong></div>
              </div></div>)}
            </div>
            <div className="alert alert-light border mt-3 mb-0">
              <div>Delivered: <strong>{totals.delivered}</strong> pcs · Rejected: <strong>{totals.rejected}</strong> pcs</div>
              <div>Calculated claim percentage: <strong>{formatClaimPercentage(calculatedPercentage)}%</strong></div>
            </div>
            {error && <div className="alert alert-danger mt-3 mb-0">{error}</div>}
          </div>
          <div className="modal-footer">
            <button
              type="button"
              className="btn btn-outline-secondary"
              disabled={saving}
              onClick={onClose}
            >
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={saving}>
              {saving ? "Saving..." : "Save claim history"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

const Items = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const restoringQuery = useRememberSearchParams(searchParams, setSearchParams, "items", { previousDefaultCountry: "India" });
  const { canEditPis, hasPermission, role } = usePermissions();
  const isQcUser = isQcOnlyUserRole(role);
  const canViewReminderHistory = isQcUser || isManagerLikeRole(role);
  const canExportItems = !isQcUser || hasPermission("items", "export");
  const canSyncItems = !isQcUser && hasPermission("items", "sync");
  const canEditItems = !isQcUser && hasPermission("items", "edit");
  const canCreateItems = !isQcUser && hasPermission("items", "create") && canEditPis;
  const canUploadItemFiles = !isQcUser && hasPermission("images_documents", "upload");
  const canCreateComplaints =
    hasPermission("complaints", "create") && isManagerLikeRole(role);
  const workloadTask = normalizeFilterParam(searchParams.get("workload_task"), "");
  const workloadStatus = normalizeFilterParam(searchParams.get("workload_status"), "all");
  const workloadLabel = workloadTask === "shipping_marks_approval"
    ? "Shipping Marks Approval"
    : workloadTask === "product_database_creation"
      ? "Product Database Creation"
      : "";

  const [rows, setRows] = useState([]);
  const [selectedItem, setSelectedItem] = useState(null);
  const [claimPercentageItem, setClaimPercentageItem] = useState(null);
  const [complaintItem, setComplaintItem] = useState(null);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [showCreateSampleModal, setShowCreateSampleModal] = useState(false);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [savingComplaint, setSavingComplaint] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [itemSearch, setItemSearch] = useState(() => readItemSearch(searchParams));
  const [draftItemSearch, setDraftItemSearch] = useState(itemSearch);
  const [brandFilter, setBrandFilter] = useState(() =>
    normalizeFilterParam(searchParams.get("brand"), "all"),
  );
  const [draftBrandFilter, setDraftBrandFilter] = useState(() =>
    normalizeFilterParam(searchParams.get("brand"), "all"),
  );
  const [vendorFilter, setVendorFilter] = useState(() =>
    normalizeFilterParam(searchParams.get("vendor"), "all"),
  );
  const [draftVendorFilter, setDraftVendorFilter] = useState(() =>
    normalizeFilterParam(searchParams.get("vendor"), "all"),
  );
  const [countryFilter, setCountryFilter] = useState(() =>
    normalizeFilterParam(searchParams.get("country"), DEFAULT_COUNTRY_FILTER),
  );
  const [draftCountryFilter, setDraftCountryFilter] = useState(() =>
    normalizeFilterParam(searchParams.get("country"), DEFAULT_COUNTRY_FILTER),
  );
  const [reminderFilter, setReminderFilter] = useState(() => readReminderFilter(searchParams));
  const [draftReminderFilter, setDraftReminderFilter] = useState(reminderFilter);
  const [page, setPage] = useState(() =>
    parsePositiveInt(searchParams.get("page"), 1),
  );
  const [limit, setLimit] = useState(() => parseLimit(searchParams.get("limit")));
  const [totalPages, setTotalPages] = useState(1);
  const [totalRecords, setTotalRecords] = useState(0);
  const [vendorScope, setVendorScope] = useState(null);
  const [filters, setFilters] = useState({
    brands: [],
    vendors: [],
    item_codes: [],
  });
  const [syncedQuery, setSyncedQuery] = useState(null);
  const [selectedItemFileTypes, setSelectedItemFileTypes] = useState({});
  const [uploadingItemId, setUploadingItemId] = useState("");
  const [itemFilePickerContext, setItemFilePickerContext] = useState(null);
  const itemFileInputRef = useRef(null);
  const [complaintBrandOptions, setComplaintBrandOptions] = useState([]);
  const [complaintVendorOptions, setComplaintVendorOptions] = useState([]);
  const [loadingComplaintOptions, setLoadingComplaintOptions] = useState(false);
  const [sortBy, setSortBy] = useState("code");
  const [sortOrder, setSortOrder] = useState("asc");

  const fetchItems = useCallback(async () => {
    try {
      setLoading(true);
      setError("");

      const params = {
        ...itemSearch, brand: brandFilter, vendor: vendorFilter, country: countryFilter,
        workload_task: workloadTask, workload_status: workloadStatus,
        reminder_status: canViewReminderHistory ? reminderFilter : undefined,
        include_product_image_thumbnail: true, page, limit,
      };
      let res;
      try {
        res = await api.get("/items", { params });
      } catch (error) {
        if (error?.response?.data?.code !== "QC_VENDOR_ACCESS_REVOKED") throw error;
        res = await api.get("/items", { params: { ...params, vendor: "all", page: 1 } });
        setPage(1);
      }
      const scope = res?.data?.vendor_scope || null;
      setVendorScope(scope);
      if (scope) {
        setVendorFilter(scope.selected_vendor_id || "all");
        setDraftVendorFilter(scope.selected_vendor_id || "all");
      }

      setRows(Array.isArray(res?.data?.data) ? res.data.data : []);
      setTotalPages(Number(res?.data?.pagination?.totalPages || 1));
      setTotalRecords(Number(res?.data?.pagination?.totalRecords || 0));
      setFilters({
        brands: Array.isArray(res?.data?.filters?.brands)
          ? res.data.filters.brands
          : [],
        vendors: normalizeTextOptions(res?.data?.filters?.vendors),
        item_codes: Array.isArray(res?.data?.filters?.item_codes)
          ? res.data.filters.item_codes
          : [],
      });
    } catch (err) {
      setError(err?.response?.data?.message || "Failed to load items.");
      setRows([]);
      setTotalPages(1);
      setTotalRecords(0);
      setFilters({
        brands: [],
        vendors: [],
        item_codes: [],
      });
    } finally {
      setLoading(false);
    }
  }, [brandFilter, canViewReminderHistory, countryFilter, itemSearch, limit, page, reminderFilter, vendorFilter, workloadStatus, workloadTask]);

  useEffect(() => {
    fetchItems();
  }, [fetchItems]);

  useEffect(() => {
    if (!canCreateComplaints) return undefined;
    let cancelled = false;

    const loadComplaintOptions = async () => {
      try {
        setLoadingComplaintOptions(true);
        const response = await api.get("/orders/brands-and-vendors");
        if (cancelled) return;
        setComplaintBrandOptions(normalizeTextOptions(response?.data?.brands));
        setComplaintVendorOptions(normalizeTextOptions(response?.data?.vendors));
      } catch {
        if (!cancelled) {
          setComplaintBrandOptions([]);
          setComplaintVendorOptions([]);
        }
      } finally {
        if (!cancelled) setLoadingComplaintOptions(false);
      }
    };

    loadComplaintOptions();
    return () => {
      cancelled = true;
    };
  }, [canCreateComplaints]);

  useEffect(() => {
    const currentQuery = searchParams.toString();
    if (syncedQuery === currentQuery) return;

    const nextItemSearch = readItemSearch(searchParams);
    const nextBrandFilter = normalizeFilterParam(searchParams.get("brand"), "all");
    const nextVendorFilter = normalizeFilterParam(searchParams.get("vendor"), "all");
    const nextCountryFilter = normalizeFilterParam(
      searchParams.get("country"),
      DEFAULT_COUNTRY_FILTER,
    );
    const nextReminderFilter = readReminderFilter(searchParams);
    const nextPage = parsePositiveInt(searchParams.get("page"), 1);
    const nextLimit = parseLimit(searchParams.get("limit"));

    setItemSearch((prev) =>
      ITEM_SEARCH_KEYS.every((key) => prev[key] === nextItemSearch[key]) ? prev : nextItemSearch,
    );
    setDraftItemSearch(nextItemSearch);
    setBrandFilter((prev) => (prev === nextBrandFilter ? prev : nextBrandFilter));
    setDraftBrandFilter((prev) => (prev === nextBrandFilter ? prev : nextBrandFilter));
    setVendorFilter((prev) => (prev === nextVendorFilter ? prev : nextVendorFilter));
    setDraftVendorFilter((prev) => (prev === nextVendorFilter ? prev : nextVendorFilter));
    setCountryFilter((prev) => (prev === nextCountryFilter ? prev : nextCountryFilter));
    setDraftCountryFilter((prev) => (prev === nextCountryFilter ? prev : nextCountryFilter));
    setReminderFilter(nextReminderFilter);
    setDraftReminderFilter(nextReminderFilter);
    setPage((prev) => (prev === nextPage ? prev : nextPage));
    setLimit((prev) => (prev === nextLimit ? prev : nextLimit));
    setSyncedQuery((prev) => (prev === currentQuery ? prev : currentQuery));
  }, [searchParams, syncedQuery]);

  useEffect(() => {
    const currentQuery = searchParams.toString();
    if (restoringQuery.current || syncedQuery !== currentQuery) return;

    const next = new URLSearchParams();
    next.set("country", countryFilter);
    for (const [key, value] of Object.entries(itemSearch)) {
      if (value) next.set(key, value);
    }
    if (brandFilter && brandFilter !== "all") next.set("brand", brandFilter);
    if (vendorFilter && vendorFilter !== "all") next.set("vendor", vendorFilter);
    if (canViewReminderHistory && reminderFilter !== "all") next.set("reminder_status", reminderFilter);
    if (workloadTask) {
      next.set("workload_task", workloadTask);
      next.set("workload_status", workloadStatus);
    }
    if (page > 1) next.set("page", String(page));
    if (limit !== DEFAULT_LIMIT) next.set("limit", String(limit));

    if (!areSearchParamsEquivalent(next, searchParams)) {
      setSearchParams(next, { replace: true });
    }
  }, [
    brandFilter,
    canViewReminderHistory,
    countryFilter,
    itemSearch,
    limit,
    page,
    reminderFilter,
    restoringQuery,
    searchParams,
    setSearchParams,
    syncedQuery,
    vendorFilter,
    workloadStatus,
    workloadTask,
  ]);

  const handleSync = async () => {
    try {
      setSyncing(true);
      setError("");
      setSuccess("");

      const res = await api.post("/items/sync");
      const totalItems = Number(res?.data?.summary?.total_items || 0);
      const orderCreated = Number(res?.data?.summary?.order_sync?.created || 0);
      const orderUpdated = Number(res?.data?.summary?.order_sync?.updated || 0);
      const qcCreated = Number(res?.data?.summary?.qc_sync?.created || 0);
      const qcUpdated = Number(res?.data?.summary?.qc_sync?.updated || 0);
      const qcCbmUpdated = Number(res?.data?.summary?.qc_cbm_sync?.updated || 0);
      const inspectionCbmUpdated = Number(
        res?.data?.summary?.inspection_cbm_sync?.updated || 0,
      );
      const derivedUpdated = Number(res?.data?.summary?.derived_sync?.updated || 0);

      setSuccess(
        `Item sync complete. Total Items: ${totalItems}. QC CBM updated: ${qcCbmUpdated}. Inspection CBM updated: ${inspectionCbmUpdated}. Orders created/updated: ${orderCreated}/${orderUpdated}. QC created/updated: ${qcCreated}/${qcUpdated}. Derived fields updated: ${derivedUpdated}.`,
      );
      await fetchItems();
    } catch (err) {
      setError(err?.response?.data?.message || "Failed to sync items.");
    } finally {
      setSyncing(false);
    }
  };

  const handleExport = useCallback(async () => {
    try {
      setExporting(true);
      setError("");
      const response = await api.get("/items/export", {
        responseType: "blob",
        params: {
          ...itemSearch,
          brand: brandFilter,
          vendor: vendorFilter,
          country: countryFilter,
          reminder_status: canViewReminderHistory ? reminderFilter : undefined,
        },
      });
      const extension = response.headers?.["content-type"]?.includes("spreadsheetml") ? "xlsx" : "xls";
      downloadBlobResponse(response, `items-${new Date().toISOString().slice(0, 10)}.${extension}`);
    } catch (exportError) {
      console.error(exportError);
      let message = "Failed to export items to Excel.";
      if (exportError?.response?.data instanceof Blob) {
        try {
          message = JSON.parse(await exportError.response.data.text())?.message || message;
        } catch {
          // Keep the fallback when the error body is not JSON.
        }
      }
      setError(message);
    } finally {
      setExporting(false);
    }
  }, [brandFilter, canViewReminderHistory, countryFilter, itemSearch, reminderFilter, vendorFilter]);

  const handleApplyFilters = useCallback((event) => {
    event?.preventDefault();
    setPage(1);
    setItemSearch(Object.fromEntries(
      ITEM_SEARCH_FIELDS.map(([key]) => [key, draftItemSearch[key]?.trim() || ""]),
    ));
    setBrandFilter(normalizeFilterParam(draftBrandFilter, "all"));
    setVendorFilter(normalizeFilterParam(draftVendorFilter, "all"));
    setCountryFilter(normalizeFilterParam(draftCountryFilter, DEFAULT_COUNTRY_FILTER));
    setReminderFilter(draftReminderFilter);
    setSuccess("");
  }, [draftBrandFilter, draftCountryFilter, draftItemSearch, draftReminderFilter, draftVendorFilter]);

  const handleClearFilters = useCallback(() => {
    setPage(1);
    setDraftItemSearch({});
    setDraftBrandFilter("all");
    setDraftVendorFilter(isQcUser ? vendorFilter : "all");
    setDraftCountryFilter(DEFAULT_COUNTRY_FILTER);
    setDraftReminderFilter("all");
    setItemSearch({});
    setBrandFilter("all");
    setVendorFilter(isQcUser ? vendorFilter : "all");
    setCountryFilter(DEFAULT_COUNTRY_FILTER);
    setReminderFilter("all");
    setSuccess("");
  }, [isQcUser, vendorFilter]);

  const itemCodeOptions = useMemo(
    () => (Array.isArray(filters.item_codes) ? filters.item_codes : []),
    [filters.item_codes],
  );
  const countryOptions = useMemo(
    () => getCountryOfOriginOptions(
      draftCountryFilter === "all" ? "" : draftCountryFilter,
    ),
    [draftCountryFilter],
  );

  const handleSortColumn = useCallback(
    (column, defaultDirection = "asc") => {
      const nextSortState = getNextClientSortState(
        sortBy,
        sortOrder,
        column,
        defaultDirection,
      );
      setSortBy(nextSortState.sortBy);
      setSortOrder(nextSortState.sortOrder);
    },
    [sortBy, sortOrder],
  );

  const sortedRows = useMemo(
    () =>
      sortClientRows(rows, {
        sortBy,
        sortOrder,
        getSortValue: (item, column) => {
          if (column === "code") return item?.code;
          if (column === "name") return item?.name;
          if (column === "brand") return item?.brand_name || item?.brand;
          if (column === "vendor") return getVendorNames(item);
          if (column === "cbm") return getAvailableCalculatedCbm(item);
          if (column === "inspectedSize") {
            const firstSizeRow = buildInspectedSizeRows(item)[0] || {};
            return [
              firstSizeRow?.L || 0,
              firstSizeRow?.B || 0,
              firstSizeRow?.H || 0,
              firstSizeRow?.weight || 0,
            ];
          }
          return "";
        },
      }),
    [rows, sortBy, sortOrder],
  );

  const navigateToItemOrdersHistory = useCallback(
    (item) => {
      const itemCode = String(item?.code || "").trim();
      if (!itemCode) return;
      navigate(
        `/items/${encodeURIComponent(itemCode)}/orders-history`,
        {
          state: {
            fromItems: `${location.pathname}${location.search}`,
          },
        },
      );
    },
    [location.pathname, location.search, navigate],
  );

  const navigateToItemDetails = useCallback(
    (item, showReminderHistory = false) => {
      const itemCode = String(item?.code || "").trim();
      if (!itemCode) return;
      const query = isQcUser ? `?vendor=${encodeURIComponent(vendorFilter)}` : "";
      const hash = showReminderHistory ? "#reminder-history" : "";
      navigate(`/items/${encodeURIComponent(itemCode)}/details${query}${hash}`, {
        state: {
          fromItems: `${location.pathname}${location.search}`,
        },
      });
    },
    [location.pathname, location.search, navigate, isQcUser, vendorFilter],
  );

  const navigateToLatestInspectionReport = useCallback(
    (item) => {
      const qcId = String(item?.latest_inspection_report_qc_id || "").trim();
      if (!qcId) return;

      navigate(`/qc/${encodeURIComponent(qcId)}/inspection-report`, {
        state: {
          fromPreviousPage: `${location.pathname}${location.search}`,
        },
      });
    },
    [location.pathname, location.search, navigate],
  );

  const complaintInitialValues = useMemo(
    () => ({
      brand: getPrimaryBrand(complaintItem),
      vendor: getPrimaryVendor(complaintItem),
      item_code: String(complaintItem?.code || "").trim(),
      po: "",
      first_comment: "",
    }),
    [complaintItem],
  );

  const handleOpenComplaintModal = useCallback((item) => {
    setError("");
    setSuccess("");
    setComplaintItem(item);
  }, []);

  const handleCreateComplaint = useCallback(async (formData) => {
    try {
      setSavingComplaint(true);
      setError("");
      setSuccess("");
      await createComplaint(formData);
      setComplaintItem(null);
      setSuccess("Complain created successfully.");
    } catch (createError) {
      setError(createError?.response?.data?.message || "Failed to create complain.");
    } finally {
      setSavingComplaint(false);
    }
  }, []);

  const activeItemFilePickerConfig = useMemo(
    () =>
      ITEM_FILE_OPTIONS_BY_VALUE[itemFilePickerContext?.fileType]
      || ITEM_FILE_UPLOAD_OPTIONS[0],
    [itemFilePickerContext?.fileType],
  );

  const getSelectedItemFileType = useCallback(
    (itemId) => {
      const normalizedItemId = String(itemId || "").trim();
      const selectedType = String(
        selectedItemFileTypes[normalizedItemId] || DEFAULT_ITEM_FILE_TYPE,
      ).trim();
      return ITEM_FILE_OPTIONS_BY_VALUE[selectedType]
        ? selectedType
        : DEFAULT_ITEM_FILE_TYPE;
    },
    [selectedItemFileTypes],
  );

  const handleItemFileTypeChange = useCallback((itemId, nextFileType) => {
    const normalizedItemId = String(itemId || "").trim();
    const normalizedFileType = String(nextFileType || "").trim();
    if (!normalizedItemId || !ITEM_FILE_OPTIONS_BY_VALUE[normalizedFileType]) {
      return;
    }

    setSelectedItemFileTypes((prev) => ({
      ...prev,
      [normalizedItemId]: normalizedFileType,
    }));
  }, []);

  const handleOpenItemFilePicker = useCallback(
    (item) => {
      if (!canUploadItemFiles || uploadingItemId) return;

      const itemId = String(item?._id || "").trim();
      if (!itemId) return;
      const availableOptions = ITEM_FILE_UPLOAD_OPTIONS.filter((option) =>
        isItemFileOptionAvailableForItem(option, item),
      );
      const storedFileType = getSelectedItemFileType(itemId);
      const fileType = availableOptions.some((option) => option.value === storedFileType)
        ? storedFileType
        : availableOptions[0]?.value || DEFAULT_ITEM_FILE_TYPE;
      if (fileType === "qc_images" && !hasItemQcRecord(item)) {
        setSuccess("");
        setError("QC images can only be uploaded after a QC record exists for this item.");
        return;
      }

      setItemFilePickerContext({
        itemId,
        fileType,
      });

      window.setTimeout(() => {
        itemFileInputRef.current?.click();
      }, 0);
    },
    [canUploadItemFiles, getSelectedItemFileType, uploadingItemId],
  );

  const handleItemFileChange = useCallback(async (event) => {
    const inputElement = event.target;
    const selectedFiles = Array.from(inputElement?.files || []);
    const uploadContext = itemFilePickerContext;
    const fileConfig =
      ITEM_FILE_OPTIONS_BY_VALUE[uploadContext?.fileType]
      || ITEM_FILE_UPLOAD_OPTIONS[0];

    if (selectedFiles.length === 0 || !uploadContext?.itemId) {
      if (inputElement) inputElement.value = "";
      return;
    }

    try {
      setError("");
      setSuccess("");
      setUploadingItemId(uploadContext.itemId);

      for (const selectedFile of selectedFiles) {
        const normalizedName = String(selectedFile.name || "").toLowerCase();
        const normalizedType = String(selectedFile.type || "").toLowerCase();
        const hasAllowedExtension = fileConfig.extensions.some((extension) =>
          normalizedName.endsWith(extension)
        );
        const hasAllowedMimeType =
          !normalizedType || fileConfig.mimeTypes.includes(normalizedType);

        if (!hasAllowedExtension || !hasAllowedMimeType) {
          throw new Error(fileConfig.invalidMessage);
        }
      }

      const uploadRequest = buildItemFileUploadRequest({
        itemId: uploadContext.itemId,
        fileType: uploadContext.fileType,
        files: fileConfig.supportsMultiple ? selectedFiles : selectedFiles.slice(0, 1),
      });

      const response = await api.post(
        uploadRequest.path,
        uploadRequest.formData,
      );

      setSuccess(
        response?.data?.message || `${fileConfig.label} uploaded successfully.`,
      );
      await fetchItems();
    } catch (err) {
      setError(
        err?.response?.data?.message
          || err?.message
          || `Failed to upload ${fileConfig.label}.`,
      );
    } finally {
      setUploadingItemId("");
      setItemFilePickerContext(null);
      if (inputElement) inputElement.value = "";
    }
  }, [fetchItems, itemFilePickerContext]);

  return (
    <>
      <Navbar />

      <div className="page-shell py-3 items-page oms-responsive-list-page">
        <input
          ref={itemFileInputRef}
          type="file"
          className="d-none"
          accept={activeItemFilePickerConfig.accept}
          multiple={Boolean(activeItemFilePickerConfig.supportsMultiple)}
          disabled={!canUploadItemFiles || Boolean(uploadingItemId)}
          onChange={handleItemFileChange}
        />

        <div className="d-flex justify-content-between align-items-center mb-3 gap-3 flex-wrap oms-responsive-page-header">
          <button
            type="button"
            className="btn btn-outline-secondary btn-sm"
            onClick={() => navigate(-1)}
          >
            Back
          </button>
          <h2 className="h4 mb-0">Items</h2>
          {canSyncItems || canCreateItems || totalRecords > 0 ? (
            <div className="d-flex gap-2 flex-wrap justify-content-end oms-responsive-page-actions">
              {canExportItems && <button
                type="button"
                className="btn btn-outline-primary btn-sm"
                onClick={handleExport}
                disabled={loading || exporting || totalRecords === 0}
                title="Export all items matching the current filters and their current running POs"
              >
                {exporting ? "Exporting..." : "Export Excel"}
              </button>}
              {canCreateItems && (
                <>
                  <button
                    type="button"
                    className="btn btn-outline-primary btn-sm"
                    onClick={() => {
                      setError("");
                      setSuccess("");
                      setShowCreateModal(true);
                    }}
                  >
                    Create Item
                  </button>
                  <button
                    type="button"
                    className="btn btn-outline-secondary btn-sm"
                    onClick={() => {
                      setError("");
                      setSuccess("");
                      setShowCreateSampleModal(true);
                    }}
                  >
                    Create Sample
                  </button>
                </>
              )}
              {canSyncItems && (
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={syncing}
                  onClick={handleSync}
                >
                  {syncing ? "Syncing..." : "Sync Items"}
                </button>
              )}
            </div>
          ) : (
            <span className="d-none d-md-inline" />
          )}
        </div>

        {workloadLabel && (
          <div className="alert alert-light border mb-3 py-2 d-flex flex-wrap align-items-center justify-content-between gap-2">
            <span>Showing <strong>{workloadLabel}</strong> items: <strong>{workloadStatus}</strong>.</span>
            <button
              type="button"
              className="btn btn-sm btn-outline-secondary"
              onClick={() => {
                const next = new URLSearchParams(searchParams);
                next.delete("workload_task");
                next.delete("workload_status");
                next.delete("page");
                setSearchParams(next, { replace: true });
              }}
            >
              Remove workload filter
            </button>
          </div>
        )}

        <div className="card om-card mb-3">
          <div className="card-body">
            <form className="row g-2 align-items-end" onSubmit={handleApplyFilters}>
              {ITEM_SEARCH_KEYS.filter((key) => !ITEM_SEARCH_FIELDS.some(([field]) => field === key) && itemSearch[key]).map((key) => (
                <div className="col-12 small" key={key}>{key}: {itemSearch[key]}</div>
              ))}
              {ITEM_SEARCH_FIELDS.map(([key, label]) => (
                <div className="col-md-6" key={key}>
                  <label className="form-label" htmlFor={`items-filter-${key}`}>{label}</label>
                  <input
                    id={`items-filter-${key}`}
                    type="text"
                    className="form-control"
                    value={draftItemSearch[key] || ""}
                    list={key === "item_search" ? "item-code-options" : undefined}
                    placeholder={key === "barcode" ? "PIS barcode or logistics EAN" : "Search item code, name or description"}
                    onChange={(e) => setDraftItemSearch({ ...draftItemSearch, [key]: e.target.value })}
                  />
                </div>
              ))}
              <datalist id="item-code-options">
                {itemCodeOptions.map((code) => (
                  <option key={code} value={code} />
                ))}
              </datalist>
              <div className="col-sm-6 col-md-3">
                <label className="form-label">Brand</label>
                <select
                  className="form-select"
                  value={draftBrandFilter}
                  onChange={(e) => setDraftBrandFilter(e.target.value)}
                >
                  <option value="all">All Brands</option>
                  {filters.brands.map((brand) => (
                    <option key={brand} value={brand}>
                      {brand}
                    </option>
                  ))}
                </select>
              </div>
              <div className="col-sm-6 col-md-3">
                <label className="form-label">Vendor</label>
                <select
                  className="form-select"
                  value={draftVendorFilter}
                  disabled={isQcUser && (vendorScope?.vendors?.length || 0) <= 1}
                  onChange={(e) => setDraftVendorFilter(e.target.value)}
                >
                  {!isQcUser && <option value="all">All Vendors</option>}
                  {isQcUser ? (vendorScope?.vendors || []).map((vendor) => (
                    <option key={vendor.vendor_id || vendor.name} value={vendor.vendor_id || vendor.name}>{vendor.name}</option>
                  )) : filters.vendors.map((vendor) => (
                    <option key={vendor} value={vendor}>
                      {vendor}
                    </option>
                  ))}
                </select>
              </div>
              <div className="col-sm-6 col-md-3">
                <label className="form-label">Country of Origin</label>
                <select
                  className="form-select"
                  value={draftCountryFilter}
                  onChange={(e) => setDraftCountryFilter(e.target.value)}
                >
                  <option value="all">All Countries</option>
                  {countryOptions.map((country) => (
                    <option key={country.value} value={country.value}>
                      {country.label}
                    </option>
                  ))}
                </select>
              </div>
              {canViewReminderHistory && (
                <div className="col-sm-6 col-md-3">
                  <label className="form-label" htmlFor="items-filter-reminders">Reminders</label>
                  <select
                    id="items-filter-reminders"
                    className="form-select"
                    value={draftReminderFilter}
                    onChange={(e) => setDraftReminderFilter(e.target.value)}
                  >
                    {REMINDER_FILTER_OPTIONS.map(([value, label]) => (
                      <option key={value} value={value}>{label}</option>
                    ))}
                  </select>
                </div>
              )}
              <div className="col-sm-6 col-md-3 d-flex gap-2">
                <button type="submit" className="btn btn-primary flex-fill" disabled={loading}>
                  Apply
                </button>
                <button
                  type="button"
                  className="btn btn-outline-secondary flex-fill"
                  onClick={handleClearFilters}
                  disabled={loading}
                >
                  Clear
                </button>
              </div>
            </form>
          </div>
        </div>

        <div className="card om-card mb-3">
          <div className="card-body d-flex flex-wrap gap-2">
            <span className="om-summary-chip">Records: {totalRecords}</span>
            <span className="om-summary-chip">Page: {page}</span>
            <span className="om-summary-chip">Limit: {limit}</span>
          </div>
        </div>

        {error && (
          <div className="alert alert-danger mb-3" role="alert">
            {error}
          </div>
        )}

        {success && (
          <div className="alert alert-success mb-3" role="alert">
            {success}
          </div>
        )}

        <div className="card om-card">
          <div className="card-body p-0">
            {loading ? (
              <div className="text-center py-4">Loading...</div>
            ) : (
              <div className="table-responsive responsive-table-shell">
                <table className="table table-striped table-hover align-middle om-table items-table responsive-card-table mb-0">
                  <thead className="table-primary">
                    <tr>
                      <th>
                        <SortHeaderButton
                          label="Item Code"
                          isActive={sortBy === "code"}
                          direction={sortOrder}
                          onClick={() => handleSortColumn("code", "asc")}
                        />
                      </th>
                      <th>Image</th>
                      <th>
                        <SortHeaderButton
                          label="Name"
                          isActive={sortBy === "name"}
                          direction={sortOrder}
                          onClick={() => handleSortColumn("name", "asc")}
                        />
                      </th>
                      <th>
                        <SortHeaderButton
                          label="Brand Name"
                          isActive={sortBy === "brand"}
                          direction={sortOrder}
                          onClick={() => handleSortColumn("brand", "asc")}
                        />
                      </th>
                      <th>
                        <SortHeaderButton
                          label="Vendor Name"
                          isActive={sortBy === "vendor"}
                          direction={sortOrder}
                          onClick={() => handleSortColumn("vendor", "asc")}
                        />
                      </th>
                      <th>
                        <SortHeaderButton
                          label="CBM"
                          isActive={sortBy === "cbm"}
                          direction={sortOrder}
                          onClick={() => handleSortColumn("cbm", "desc")}
                        />
                      </th>
                      <th className="items-size-column">
                        <SortHeaderButton
                          label="Inspected Size"
                          isActive={sortBy === "inspectedSize"}
                          direction={sortOrder}
                          onClick={() => handleSortColumn("inspectedSize", "asc")}
                        />
                      </th>
                      <th className="items-action-column">Actions</th>
                      {/* <th>Source</th> */}
                      {/* <th>Updated At</th> */}
                    </tr>
                  </thead>
                  <tbody>
                    {sortedRows.length === 0 && (
                      <tr className="responsive-card-table-empty-row">
                        <td colSpan="8" className="text-center py-4">
                          {isQcUser && vendorScope?.vendors?.length === 0 ? "No open inspection requests assigned." : "No items found"}
                        </td>
                      </tr>
                    )}
                    {sortedRows.map((item) => {
                      const itemId = String(item?._id || "").trim();
                      const availableItemFileOptions = ITEM_FILE_UPLOAD_OPTIONS.filter((option) =>
                        isItemFileOptionAvailableForItem(option, item),
                      );
                      const storedSelectedFileType = getSelectedItemFileType(itemId);
                      const selectedFileType = availableItemFileOptions.some(
                        (option) => option.value === storedSelectedFileType,
                      )
                        ? storedSelectedFileType
                        : availableItemFileOptions[0]?.value || DEFAULT_ITEM_FILE_TYPE;
                      const isUploadingThisItem = uploadingItemId === itemId;
                      const isQcImageLocked =
                        selectedFileType === "qc_images" && !hasItemQcRecord(item);
                      const reminderCounts = item.reminder_counts;

                      return (
                        <tr key={item?._id || item?.code}>
                          <td data-label="Item Code">
                            {item?.code ? (
                              <ItemOrderPresenceTooltip
                                key={`${item.code}:${vendorFilter}`}
                                itemCode={item.code}
                                vendor={isQcUser ? vendorFilter : ""}
                                onClick={() => isQcUser ? navigateToItemDetails(item) : navigateToItemOrdersHistory(item)}
                                buttonClassName="p-0"
                              />
                            ) : (
                              "N/A"
                            )}
                            {canViewReminderHistory && item.code && reminderCounts && (
                              <button
                                type="button"
                                className="btn btn-link p-0 mt-1 d-flex flex-wrap gap-1 text-decoration-none"
                                onClick={() => navigateToItemDetails(item, true)}
                                aria-label={`View reminder history for ${item.code}: ${reminderCounts.open} open, ${reminderCounts.closed} closed`}
                              >
                                {reminderCounts.open > 0 && <span className="badge text-bg-warning">{reminderCounts.open} Open</span>}
                                {reminderCounts.closed > 0 && <span className="badge text-bg-success">{reminderCounts.closed} Closed</span>}
                              </button>
                            )}
                          </td>
                          <td data-label="Image">
                            <ProductImageThumbnail
                              src={item?.product_image_url}
                              originalName={item?.product_image?.originalName}
                              alt={`${item?.code || "Item"} product image`}
                              size="sm"
                            />
                          </td>
                          <td data-label="Name">{item?.name || "N/A"}</td>
                          <td data-label="Brand">
                            {item?.brand_name
                              || (Array.isArray(item?.brands) && item.brands.length > 0
                                ? item.brands[0]
                                : "N/A")}
                          </td>
                          <td data-label="Vendor">{getVendorNames(item)}</td>
                          <td data-label="CBM">{formatCbm(getAvailableCalculatedCbm(item))}</td>
                          <td className="items-size-column" data-label="Inspected Size">
                            <InspectedSizeCell item={item} />
                          </td>
                          <td className="items-action-column" data-label="Actions">
                            <div className="items-row-actions" aria-label={`Actions for ${item?.code || "item"}`}>
                              <button
                                type="button"
                                className="items-action-btn"
                                onClick={() => navigateToItemDetails(item)}
                                disabled={!item?.code}
                                title="Open item details"
                              >
                                View
                              </button>
                              <button
                                type="button"
                                className="items-action-btn"
                                onClick={() => navigateToLatestInspectionReport(item)}
                                disabled={!item?.latest_inspection_report_qc_id}
                                title={
                                  item?.latest_inspection_report_qc_id
                                    ? "Open latest inspection report"
                                    : "No inspection report available yet"
                                }
                              >
                                Report
                              </button>
                              {canEditItems && (
                                <button
                                  type="button"
                                  className={
                                    Number(item?.claim_percentage || 0) > 3
                                      ? "items-action-btn items-action-btn-danger"
                                      : "items-action-btn"
                                  }
                                  onClick={() => setClaimPercentageItem(item)}
                                  title="Set item claim percentage"
                                >
                                  Claim {formatClaimPercentage(item?.claim_percentage)}%
                                </button>
                              )}
                              {canEditItems && (
                                <button
                                  type="button"
                                  className="items-action-btn"
                                  onClick={() => setSelectedItem(item)}
                                  title="Edit item"
                                >
                                  Edit
                                </button>
                              )}
                              {canCreateComplaints && (
                                <button
                                  type="button"
                                  className="items-action-btn items-action-btn-danger"
                                  onClick={() => handleOpenComplaintModal(item)}
                                  disabled={savingComplaint}
                                  title="Create complain"
                                >
                                  Complain
                                </button>
                              )}
                              {canUploadItemFiles && itemId && (
                                <div className="items-upload-action">
                                  <select
                                    className="form-select form-select-sm items-upload-select"
                                    value={selectedFileType}
                                    disabled={Boolean(uploadingItemId)}
                                    onChange={(e) =>
                                      handleItemFileTypeChange(itemId, e.target.value)
                                    }
                                  >
                                    {availableItemFileOptions.map((option) => (
                                      <option key={option.value} value={option.value}>
                                        {option.label}
                                        {hasUploadedItemFile(item, option) ? " (Uploaded)" : ""}
                                      </option>
                                    ))}
                                  </select>
                                  <button
                                    type="button"
                                    className="items-action-btn items-upload-btn"
                                    onClick={() => handleOpenItemFilePicker(item)}
                                    disabled={Boolean(uploadingItemId) || isQcImageLocked}
                                    title={
                                      isQcImageLocked
                                        ? "QC images can only be uploaded after a QC record exists for this item."
                                        : ""
                                    }
                                  >
                                    {isUploadingThisItem ? "Uploading..." : "Upload"}
                                  </button>
                                </div>
                              )}
                            </div>
                          </td>
                          {/* <td>
                            {item?.source?.from_orders ? "Orders" : ""}
                            {item?.source?.from_orders && item?.source?.from_qc ? " + " : ""}
                            {item?.source?.from_qc ? "QC" : ""}
                            {!item?.source?.from_orders && !item?.source?.from_qc ? "N/A" : ""}
                          </td> */}
                          {/* <td>{formatDateLabel(item?.updatedAt)}</td> */}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>

        <div className="d-flex justify-content-center align-items-center gap-3 mt-3 oms-responsive-pagination">
          <button
            type="button"
            className="btn btn-outline-secondary btn-sm"
            disabled={page <= 1}
            onClick={() => setPage((prev) => Math.max(1, prev - 1))}
          >
            Prev
          </button>
          <span className="small fw-semibold">
            Page {page} of {totalPages}
          </span>
          <button
            type="button"
            className="btn btn-outline-secondary btn-sm"
            disabled={page >= totalPages}
            onClick={() => setPage((prev) => Math.min(totalPages, prev + 1))}
          >
            Next
          </button>
        </div>

        <div className="d-flex justify-content-end mt-3 oms-responsive-limit-row">
          <div className="input-group om-limit-control">
            <span className="input-group-text">Limit</span>
            <select
              className="form-select"
              value={limit}
              onChange={(e) => {
                setPage(1);
                setLimit(Number(e.target.value));
              }}
            >
              <option value={10}>10</option>
              <option value={20}>20</option>
              <option value={50}>50</option>
              <option value={100}>100</option>
            </select>
          </div>
        </div>
      </div>

      {selectedItem && canEditItems && (
        <EditItemModal
          item={selectedItem}
          onClose={() => setSelectedItem(null)}
          onUpdated={() => {
            setSelectedItem(null);
            fetchItems();
          }}
        />
      )}

      {claimPercentageItem && canEditItems && (
        <ClaimPercentageModal
          item={claimPercentageItem}
          onClose={() => setClaimPercentageItem(null)}
          onSaved={(updatedItem) => {
            setRows((currentRows) =>
              currentRows.map((row) =>
                String(row?._id) === String(updatedItem?._id)
                  ? { ...row, ...updatedItem }
                  : row,
              ),
            );
            setClaimPercentageItem(null);
            setSuccess(
              `Claim percentage for item ${updatedItem?.code || ""} saved successfully.`,
            );
          }}
        />
      )}

      {showCreateModal && canCreateItems && (
        <CreateItemModal
          brandOptions={Array.isArray(filters.brands) ? filters.brands : []}
          vendorOptions={Array.isArray(filters.vendors) ? filters.vendors : []}
          onClose={() => setShowCreateModal(false)}
          onCreated={(createdItem) => {
            setShowCreateModal(false);
            const createdCode = String(createdItem?.code || "").trim();
            setSuccess(
              createdCode
                ? `Item ${createdCode} created successfully.`
                : "Item created successfully.",
            );
            fetchItems();
          }}
        />
      )}

      {complaintItem && canCreateComplaints && (
        <AddComplaintModal
          brandOptions={complaintBrandOptions}
          initialValues={complaintInitialValues}
          itemCodeOptions={itemCodeOptions}
          loadingOptions={loadingComplaintOptions}
          onClose={() => setComplaintItem(null)}
          onSubmit={handleCreateComplaint}
          saving={savingComplaint}
          vendorOptions={complaintVendorOptions}
        />
      )}

      {showCreateSampleModal && canCreateItems && (
        <SampleModal
          mode="create"
          brandOptions={Array.isArray(filters.brands) ? filters.brands : []}
          vendorOptions={Array.isArray(filters.vendors) ? filters.vendors : []}
          onClose={() => setShowCreateSampleModal(false)}
          onCreated={(createdSample) => {
            setShowCreateSampleModal(false);
            const createdCode = String(createdSample?.code || "").trim();
            setSuccess(
              createdCode
                ? `Sample ${createdCode} created successfully.`
                : "Sample created successfully.",
            );
          }}
        />
      )}
    </>
  );
};

export default Items;



