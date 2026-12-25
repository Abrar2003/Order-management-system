import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import api from "../api/axios";
import Navbar from "../components/Navbar";
import FilePreviewModal from "../components/FilePreviewModal";
import ItemOrderPresenceTooltip from "../components/ItemOrderPresenceTooltip";
import ProductImageThumbnail from "../components/ProductImageThumbnail";
import SortHeaderButton from "../components/SortHeaderButton";
import { usePermissions } from "../auth/PermissionContext";
import { getUserFromToken } from "../auth/auth.service";
import { isQcOnlyUserRole } from "../auth/permissions";
import { useRememberSearchParams } from "../hooks/useRememberSearchParams";
import {
  buildItemFileUploadRequest,
  DEFAULT_ITEM_FILE_TYPE,
  getItemFileApprovalInfo,
  getItemFileValues,
  getItemFileOption,
  getPrimaryStoredItemFile,
  hasStoredItemFile,
  isItemFileOptionAvailableForItem,
  isPisSpreadsheetUploadType,
  shouldOpenFilePreviewExternally,
  SHIPPING_MARK_FILE_PAGE_OPTIONS,
} from "../constants/itemFiles";
import { getCountryOfOriginOptions } from "../constants/countryOfOrigin";
import {
  getNextClientSortState,
  sortClientRows,
} from "../utils/clientSort";
import { formatCbm } from "../utils/cbm";
import { formatDateDDMMYYYY } from "../utils/date";
import { areSearchParamsEquivalent } from "../utils/searchParams";
import "../App.css";

const DEFAULT_LIMIT = 20;
const DEFAULT_COUNTRY_FILTER = "all";
const LIMIT_OPTIONS = [10, 20, 50, 100];
const QC_APPROVAL_FILE_TYPES = new Set(["cad_file", "assembly_file", "mounting_file"]);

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

const normalizeSearchParam = (value) => String(value || "").trim();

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

const getWeightValue = (weight = {}, key = "") => {
  const normalizedKey = String(key || "").trim();
  if (!normalizedKey) return 0;

  const weightKeyMap = {
    net: "total_net",
    gross: "total_gross",
  };
  const resolvedKey = weightKeyMap[normalizedKey] || normalizedKey;
  const rawValue = weight?.[resolvedKey] ?? 0;
  const parsed = Number(rawValue);
  return Number.isFinite(parsed) ? parsed : 0;
};

const getInspectedWeight = (item, key) => {
  const weightKey = key === "net" ? "net_weight" : "gross_weight";
  const sizeEntryWeight =
    key === "net"
      ? sumMeasurementWeights(item?.inspected_item_sizes, weightKey)
      : sumMeasurementWeights(item?.inspected_box_sizes, weightKey);
  return sizeEntryWeight;
};

const getInspectedItemLbh = (item) =>
  getPrimaryMeasurementLbh(item?.inspected_item_sizes);

const getInspectedBoxLbh = (item) =>
  getPrimaryMeasurementLbh(item?.inspected_box_sizes);

const getPisItemLbh = (item) =>
  getPrimaryMeasurementLbh(item?.pis_item_sizes);

const getPisBoxLbh = (item) =>
  getPrimaryMeasurementLbh(item?.pis_box_sizes);

const hasCompleteLbh = (value = {}) =>
  Number(value?.L || 0) > 0
  && Number(value?.B || 0) > 0
  && Number(value?.H || 0) > 0;

const getPreferredItemLbh = (item, preferPis = false) => {
  const pisValue = getPisItemLbh(item);
  return preferPis && hasCompleteLbh(pisValue)
    ? pisValue
    : getInspectedItemLbh(item);
};

const getPreferredBoxLbh = (item, preferPis = false) => {
  const pisValue = getPisBoxLbh(item);
  return preferPis && hasCompleteLbh(pisValue)
    ? pisValue
    : getInspectedBoxLbh(item);
};

const getPisWeight = (item, key) => {
  const weightKey = key === "net" ? "net_weight" : "gross_weight";
  const sizeEntryWeight =
    key === "net"
      ? sumMeasurementWeights(item?.pis_item_sizes, weightKey)
      : sumMeasurementWeights(item?.pis_box_sizes, weightKey);
  return sizeEntryWeight;
};

const getPreferredWeight = (item, key, preferPis = false) => {
  const pisWeight = getPisWeight(item, key);
  return preferPis && pisWeight > 0
    ? pisWeight
    : getInspectedWeight(item, key);
};

const formatMeasurementPartLabel = (remark = "", fallback = "Item") => {
  const normalized = String(remark || "").trim().toLowerCase();
  if (!normalized) return fallback;
  if (normalized === "top") return "Top";
  if (normalized === "base" || normalized === "bottom") return "Base";
  if (normalized === "base2") return "Base 2";
  if (normalized === "pedestal") return "Pedestal";
  if (normalized === "stretcher") return "Stretcher";
  if (normalized === "inner") return "Inner";
  if (normalized === "master" || normalized === "outer") return "Master";
  return normalized.replace(/([a-z]+)(\d+)/i, (_, prefix, number) =>
    `${prefix.charAt(0).toUpperCase()}${prefix.slice(1)} ${number}`,
  );
};

const formatSizeTableNumber = (value, decimals = 2) => {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return "-";
  return parsed.toFixed(decimals).replace(/\.?0+$/, "");
};

const buildPreferredSizeRows = (item = {}, preferPis = false) => {
  const sourceItemEntries = preferPis && normalizeMeasurementEntries(
    item?.pis_item_sizes,
    "net_weight",
  ).length > 0
    ? normalizeMeasurementEntries(item?.pis_item_sizes, "net_weight")
    : normalizeMeasurementEntries(item?.inspected_item_sizes, "net_weight");
  const sourceBoxEntries = preferPis && normalizeMeasurementEntries(
    item?.pis_box_sizes,
    "gross_weight",
  ).length > 0
    ? normalizeMeasurementEntries(item?.pis_box_sizes, "gross_weight")
    : normalizeMeasurementEntries(item?.inspected_box_sizes, "gross_weight");
  const fallbackItemLbh = getPreferredItemLbh(item, preferPis);
  const fallbackBoxLbh = getPreferredBoxLbh(item, preferPis);
  const itemEntries = sourceItemEntries.length > 0
    ? sourceItemEntries
    : hasCompleteLbh(fallbackItemLbh)
      ? [{
          ...fallbackItemLbh,
          remark: "item",
          weight: getPreferredWeight(item, "net", preferPis),
        }]
      : [];
  const boxEntries = sourceBoxEntries.length > 0
    ? sourceBoxEntries
    : hasCompleteLbh(fallbackBoxLbh)
      ? [{
          ...fallbackBoxLbh,
          remark: "box",
          weight: getPreferredWeight(item, "gross", preferPis),
        }]
      : [];

  return [
    ...itemEntries.map((entry, index) => ({
      ...entry,
      groupLabel: "Item",
      partLabel: formatMeasurementPartLabel(
        entry?.remark,
        index === 0 ? "Item" : `Entry ${index + 1}`,
      ),
      weightLabel: "Net",
    })),
    ...boxEntries.map((entry, index) => ({
      ...entry,
      groupLabel: "Box",
      partLabel: formatMeasurementPartLabel(
        entry?.remark,
        index === 0 ? "Box" : `Entry ${index + 1}`,
      ),
      weightLabel: "Gross",
    })),
  ];
};

const SizeDataCell = ({ item, preferPis = false }) => {
  const entries = buildPreferredSizeRows(item, preferPis);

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

const getCalculatedInspectedCbm = (item) =>
  item?.cbm?.calculated_inspected_total
  ?? item?.cbm?.inspected_total
  ?? item?.cbm?.calculated_total
  ?? item?.cbm?.qc_total
  ?? item?.cbm?.total
  ?? "0";

const getPreferredCbm = (item, preferPis = false) => {
  const pisCbm = Number(
    item?.cbm?.calculated_pis_total
    ?? item?.cbm?.total
    ?? 0,
  );
  return preferPis && Number.isFinite(pisCbm) && pisCbm > 0
    ? pisCbm
    : getCalculatedInspectedCbm(item);
};

const isProductImageFileType = (fileType = "") =>
  String(fileType || "").trim().toLowerCase() === "product_image";

const ItemFilesPage = ({ shippingMarkFiles = false }) => {
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const restoringQuery = useRememberSearchParams(
    searchParams, setSearchParams, shippingMarkFiles ? "shipping-mark-files" : "item-files",
    { previousDefaultCountry: "India" },
  );

  const { canEditPis, hasPermission } = usePermissions();
  const canUploadItemFiles = hasPermission("images_documents", "upload");

  const requestedFileType = normalizeFilterParam(
    shippingMarkFiles ? "shipping_marks" : searchParams.get("file_type"),
    DEFAULT_ITEM_FILE_TYPE,
  );
  const activeFileOption =
    getItemFileOption(requestedFileType) || getItemFileOption(DEFAULT_ITEM_FILE_TYPE);
  const activeFileType = activeFileOption?.value || DEFAULT_ITEM_FILE_TYPE;
  const pageFileOptions = shippingMarkFiles ? SHIPPING_MARK_FILE_PAGE_OPTIONS : [activeFileOption];
  const isQcUser = isQcOnlyUserRole(getUserFromToken()?.role);
  const requestedApprovalStatus = normalizeFilterParam(searchParams.get("approval_status"), "");
  const isQcApprovalMode =
    QC_APPROVAL_FILE_TYPES.has(activeFileType) && (isQcUser || Boolean(requestedApprovalStatus));
  const approvalStatus = isQcApprovalMode ? (requestedApprovalStatus || "pending") : "all";
  const canApproveActiveFile = isQcUser && approvalStatus === "pending";
  const preferPisMeasurements = isPisSpreadsheetUploadType(activeFileType);
  const canUploadActiveFile =
    !isQcApprovalMode && canUploadItemFiles &&
    (!isPisSpreadsheetUploadType(activeFileType) || canEditPis);

  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [searchInput, setSearchInput] = useState(() =>
    normalizeSearchParam(searchParams.get("search")),
  );
  const [draftSearchInput, setDraftSearchInput] = useState(() =>
    normalizeSearchParam(searchParams.get("search")),
  );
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
  const [fileStatus, setFileStatus] = useState(() =>
    normalizeFilterParam(searchParams.get("file_status"), "all"),
  );
  const [draftFileStatus, setDraftFileStatus] = useState(() =>
    normalizeFilterParam(searchParams.get("file_status"), "all"),
  );
  const [countryFilter, setCountryFilter] = useState(() =>
    normalizeFilterParam(searchParams.get("country"), DEFAULT_COUNTRY_FILTER),
  );
  const [draftCountryFilter, setDraftCountryFilter] = useState(() =>
    normalizeFilterParam(searchParams.get("country"), DEFAULT_COUNTRY_FILTER),
  );
  const [page, setPage] = useState(() =>
    parsePositiveInt(searchParams.get("page"), 1),
  );
  const [limit, setLimit] = useState(() => parseLimit(searchParams.get("limit")));
  const [totalPages, setTotalPages] = useState(1);
  const [totalRecords, setTotalRecords] = useState(0);
  const [filters, setFilters] = useState({
    brands: [],
    vendors: [],
    item_codes: [],
  });
  const [syncedQuery, setSyncedQuery] = useState(null);
  const [uploadingItemId, setUploadingItemId] = useState("");
  const [draggingItemId, setDraggingItemId] = useState("");
  const [itemFilePickerItemId, setItemFilePickerItemId] = useState("");
  const [pickerFileOption, setPickerFileOption] = useState(null);
  const [openingFileItemId, setOpeningFileItemId] = useState("");
  const [approvingItemId, setApprovingItemId] = useState("");
  const [submittingCommentItemId, setSubmittingCommentItemId] = useState("");
  const [approvalComments, setApprovalComments] = useState({});
  const [previewFile, setPreviewFile] = useState(null);
  const itemFileInputRef = useRef(null);
  const [sortBy, setSortBy] = useState("code");
  const [sortOrder, setSortOrder] = useState("asc");

  const fetchItems = useCallback(async () => {
    try {
      setLoading(true);
      setError("");

      const res = await api.get(
        isQcApprovalMode
          ? (isQcUser ? "/items/file-approvals/pending" : "/items/file-approvals")
          : "/items",
        {
        params: {
          search: searchInput,
          ...(!shippingMarkFiles && { file_type: activeFileType }),
          page,
          limit,
          ...(isQcApprovalMode
            ? { approval_status: approvalStatus }
            : {
                brand: brandFilter,
                vendor: vendorFilter,
                country: countryFilter,
                ...(!shippingMarkFiles && { file_status: fileStatus }),
              }),
        },
      });

      setRows(Array.isArray(res?.data?.data) ? res.data.data : []);
      setTotalPages(Number(res?.data?.pagination?.totalPages || 1));
      setTotalRecords(Number(res?.data?.pagination?.totalRecords || 0));
      setFilters({
        brands: Array.isArray(res?.data?.filters?.brands)
          ? res.data.filters.brands
          : [],
        vendors: Array.isArray(res?.data?.filters?.vendors)
          ? res.data.filters.vendors
          : [],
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
  }, [activeFileType, approvalStatus, brandFilter, countryFilter, fileStatus, isQcApprovalMode, isQcUser, limit, page, searchInput, shippingMarkFiles, vendorFilter]);

  useEffect(() => {
    fetchItems();
  }, [fetchItems]);

  useEffect(() => {
    const currentQuery = searchParams.toString();
    if (syncedQuery === currentQuery) return;

    const nextSearchInput = normalizeSearchParam(searchParams.get("search"));
    const nextBrandFilter = normalizeFilterParam(searchParams.get("brand"), "all");
    const nextVendorFilter = normalizeFilterParam(searchParams.get("vendor"), "all");
    const nextFileStatus = normalizeFilterParam(searchParams.get("file_status"), "all");
    const nextCountryFilter = normalizeFilterParam(
      searchParams.get("country"),
      DEFAULT_COUNTRY_FILTER,
    );
    const nextPage = parsePositiveInt(searchParams.get("page"), 1);
    const nextLimit = parseLimit(searchParams.get("limit"));

    setSearchInput((prev) => (prev === nextSearchInput ? prev : nextSearchInput));
    setDraftSearchInput((prev) => (prev === nextSearchInput ? prev : nextSearchInput));
    setBrandFilter((prev) => (prev === nextBrandFilter ? prev : nextBrandFilter));
    setDraftBrandFilter((prev) => (prev === nextBrandFilter ? prev : nextBrandFilter));
    setVendorFilter((prev) => (prev === nextVendorFilter ? prev : nextVendorFilter));
    setDraftVendorFilter((prev) => (prev === nextVendorFilter ? prev : nextVendorFilter));
    setFileStatus((prev) => (prev === nextFileStatus ? prev : nextFileStatus));
    setDraftFileStatus((prev) => (prev === nextFileStatus ? prev : nextFileStatus));
    setCountryFilter((prev) => (prev === nextCountryFilter ? prev : nextCountryFilter));
    setDraftCountryFilter((prev) => (prev === nextCountryFilter ? prev : nextCountryFilter));
    setPage((prev) => (prev === nextPage ? prev : nextPage));
    setLimit((prev) => (prev === nextLimit ? prev : nextLimit));
    setSyncedQuery((prev) => (prev === currentQuery ? prev : currentQuery));
  }, [searchParams, syncedQuery]);

  useEffect(() => {
    const currentQuery = searchParams.toString();
    if (restoringQuery.current || syncedQuery !== currentQuery) return;

    const next = new URLSearchParams();
    if (!shippingMarkFiles) next.set("file_type", activeFileType);
    next.set("country", isQcApprovalMode ? "India" : countryFilter);

    const searchValue = normalizeSearchParam(searchInput);
    if (searchValue) next.set("search", searchValue);
    if (!isQcApprovalMode && brandFilter && brandFilter !== "all") next.set("brand", brandFilter);
    if (!isQcApprovalMode && vendorFilter && vendorFilter !== "all") next.set("vendor", vendorFilter);
    if (isQcApprovalMode) next.set("approval_status", approvalStatus);
    else if (!shippingMarkFiles && ["missing", "uploaded"].includes(fileStatus)) next.set("file_status", fileStatus);
    if (page > 1) next.set("page", String(page));
    if (limit !== DEFAULT_LIMIT) next.set("limit", String(limit));

    if (!areSearchParamsEquivalent(next, searchParams)) {
      setSearchParams(next, { replace: true });
    }
  }, [
    activeFileType,
    approvalStatus,
    brandFilter,
    countryFilter,
    fileStatus,
    isQcApprovalMode,
    limit,
    page,
    restoringQuery,
    searchInput,
    searchParams,
    setSearchParams,
    shippingMarkFiles,
    syncedQuery,
    vendorFilter,
  ]);

  const handleApplyFilters = useCallback((event) => {
    event?.preventDefault();
    setPage(1);
    setSearchInput(normalizeSearchParam(draftSearchInput));
    setBrandFilter(normalizeFilterParam(draftBrandFilter, "all"));
    setVendorFilter(normalizeFilterParam(draftVendorFilter, "all"));
    setFileStatus(normalizeFilterParam(draftFileStatus, "all"));
    setCountryFilter(normalizeFilterParam(draftCountryFilter, DEFAULT_COUNTRY_FILTER));
    setSuccess("");
  }, [draftBrandFilter, draftCountryFilter, draftFileStatus, draftSearchInput, draftVendorFilter]);

  const handleClearFilters = useCallback(() => {
    setPage(1);
    setDraftSearchInput("");
    setDraftBrandFilter("all");
    setDraftVendorFilter("all");
    setDraftFileStatus("all");
    setDraftCountryFilter(DEFAULT_COUNTRY_FILTER);
    setSearchInput("");
    setBrandFilter("all");
    setVendorFilter("all");
    setFileStatus("all");
    setCountryFilter(DEFAULT_COUNTRY_FILTER);
    setSuccess("");
    if (isQcApprovalMode) {
      const next = new URLSearchParams(searchParams);
      next.set("approval_status", "all");
      next.delete("page");
      setSearchParams(next);
    }
  }, [isQcApprovalMode, searchParams, setSearchParams]);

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
          if (column === "cbm") {
            return Number(getPreferredCbm(item, preferPisMeasurements) || 0);
          }
          if (column === "sizeData") {
            const firstEntry = buildPreferredSizeRows(item, preferPisMeasurements)[0] || {};
            return [
              firstEntry?.groupLabel || "",
              firstEntry?.partLabel || "",
              firstEntry?.L || 0,
              firstEntry?.B || 0,
              firstEntry?.H || 0,
            ];
          }
          if (column === "file") {
            const storedFile = getPrimaryStoredItemFile(item, activeFileOption);
            return hasStoredItemFile(storedFile)
              ? String(storedFile?.originalName || activeFileOption.label).trim()
              : "";
          }
          return "";
        },
      }),
    [
      activeFileOption.field,
      activeFileOption.label,
      preferPisMeasurements,
      rows,
      sortBy,
      sortOrder,
    ],
  );

  const uploadedVisibleCount = useMemo(
    () => sortedRows.filter((item) => getItemFileValues(item, activeFileOption).length > 0).length,
    [activeFileOption, sortedRows],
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
    (item) => {
      const itemCode = String(item?.code || "").trim();
      if (!itemCode) return;
      navigate(`/items/${encodeURIComponent(itemCode)}/details`, {
        state: {
          fromItems: `${location.pathname}${location.search}`,
        },
      });
    },
    [location.pathname, location.search, navigate],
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

  const handleOpenItemFilePicker = useCallback((item, fileOption = activeFileOption) => {
    if (!canUploadActiveFile || uploadingItemId) return;
    if (!isItemFileOptionAvailableForItem(fileOption, item)) {
      setError(`${fileOption.label} is not enabled for this item.`);
      return;
    }

    const itemId = String(item?._id || "").trim();
    if (!itemId) return;

    setItemFilePickerItemId(itemId);
    setPickerFileOption(fileOption);

    window.setTimeout(() => {
      itemFileInputRef.current?.click();
    }, 0);
  }, [activeFileOption, canUploadActiveFile, uploadingItemId]);

  const uploadItemFiles = useCallback(async (itemId, selectedFiles, fileOption = activeFileOption) => {
    if (!itemId || selectedFiles.length === 0) return;

    try {
      setError("");
      setSuccess("");
      setUploadingItemId(itemId);

      for (const selectedFile of selectedFiles) {
        const normalizedName = String(selectedFile.name || "").toLowerCase();
        const normalizedType = String(selectedFile.type || "").toLowerCase();
        const hasAllowedExtension = fileOption.extensions.some((extension) =>
          normalizedName.endsWith(extension)
        );
        const hasAllowedMimeType =
          !normalizedType || fileOption.mimeTypes.includes(normalizedType);

        if (!hasAllowedExtension || !hasAllowedMimeType) {
          throw new Error(fileOption.invalidMessage);
        }
      }

      const uploadRequest = buildItemFileUploadRequest({
        itemId,
        fileType: fileOption.value,
        files: fileOption.supportsMultiple ? selectedFiles : selectedFiles.slice(0, 1),
      });
      const response = await api.post(uploadRequest.path, uploadRequest.formData);

      setSuccess(
        response?.data?.message || `${fileOption.label} uploaded successfully.`,
      );
      await fetchItems();
    } catch (err) {
      setError(
        err?.response?.data?.message
          || err?.message
          || `Failed to upload ${fileOption.label}.`,
      );
    } finally {
      setUploadingItemId("");
    }
  }, [activeFileOption, fetchItems]);

  const handleItemFileChange = useCallback(async (event) => {
    const inputElement = event.target;
    const selectedFiles = Array.from(inputElement?.files || []);

    if (selectedFiles.length === 0 || !itemFilePickerItemId) {
      if (inputElement) inputElement.value = "";
      return;
    }

    await uploadItemFiles(itemFilePickerItemId, selectedFiles, pickerFileOption || activeFileOption);
    setItemFilePickerItemId("");
    if (inputElement) inputElement.value = "";
  }, [activeFileOption, itemFilePickerItemId, pickerFileOption, uploadItemFiles]);

  const handleItemFileDrop = useCallback((event, item, fileOption = activeFileOption) => {
    event.preventDefault();
    setDraggingItemId("");
    if (!canUploadActiveFile || uploadingItemId) return;
    if (!isItemFileOptionAvailableForItem(fileOption, item)) {
      setError(`${fileOption.label} is not enabled for this item.`);
      return;
    }

    const itemId = String(item?._id || "").trim();
    const selectedFiles = Array.from(event.dataTransfer?.files || []);
    void uploadItemFiles(itemId, selectedFiles, fileOption);
  }, [activeFileOption, canUploadActiveFile, uploadItemFiles, uploadingItemId]);

  const handleItemFileDragOver = useCallback((event, item, fileOption = activeFileOption) => {
    if (!canUploadActiveFile || uploadingItemId) return;
    if (!isItemFileOptionAvailableForItem(fileOption, item)) return;

    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    setDraggingItemId(`${item?._id}:${fileOption.value}`);
  }, [activeFileOption, canUploadActiveFile, uploadingItemId]);

  const handlePreviewFile = useCallback(async (item, fileOption = activeFileOption) => {
    const itemId = String(item?._id || "").trim();
    const storedFile = getPrimaryStoredItemFile(item, fileOption);

    if (!itemId || !hasStoredItemFile(storedFile)) {
      setSuccess("");
      setError(`${fileOption.label} is not uploaded yet.`);
      return;
    }

    try {
      setOpeningFileItemId(itemId);
      setError("");
      const response = await api.get(
        `/items/${encodeURIComponent(itemId)}/files/${encodeURIComponent(fileOption.value)}/url`,
      );
      const fileUrl = String(response?.data?.data?.url || "").trim();
      if (!fileUrl) {
        throw new Error(`${fileOption.label} URL is not available.`);
      }

      if (shouldOpenFilePreviewExternally(fileOption.previewMode)) {
        window.open(fileUrl, "_blank", "noopener,noreferrer");
        return;
      }

      setPreviewFile({
        title: fileOption.label,
        url: fileUrl,
        originalName:
          String(response?.data?.data?.file?.originalName || storedFile?.originalName || "").trim(),
        previewMode: fileOption.previewMode,
      });
    } catch (previewError) {
      setError(
        previewError?.response?.data?.message
          || previewError?.message
          || `Failed to preview ${fileOption.label}.`,
      );
    } finally {
      setOpeningFileItemId("");
    }
  }, [activeFileOption]);

  const handleApproveFile = useCallback(async (item) => {
    const itemId = String(item?._id || "").trim();
    if (!itemId) return;

    try {
      setApprovingItemId(itemId);
      setError("");
      setSuccess("");
      const response = await api.post(
        `/items/${encodeURIComponent(itemId)}/file-approvals/${encodeURIComponent(activeFileType)}/approve`,
        { comment: String(approvalComments[itemId] || "").trim() },
      );
      setSuccess(response?.data?.message || `${activeFileOption.label} approved.`);
      setApprovalComments((current) => {
        const next = { ...current };
        delete next[itemId];
        return next;
      });
      await fetchItems();
    } catch (approveError) {
      setError(
        approveError?.response?.data?.message
          || approveError?.message
          || `Failed to approve ${activeFileOption.label}.`,
      );
    } finally {
      setApprovingItemId("");
    }
  }, [activeFileOption.label, activeFileType, approvalComments, fetchItems]);

  const handleSubmitApprovalComment = useCallback(async (item) => {
    const itemId = String(item?._id || "").trim();
    const comment = String(approvalComments[itemId] || "").trim();
    if (!itemId || !comment) {
      setError("Enter a comment before submitting it.");
      return;
    }

    try {
      setSubmittingCommentItemId(itemId);
      setError("");
      setSuccess("");
      const response = await api.post(
        `/items/${encodeURIComponent(itemId)}/file-approvals/${encodeURIComponent(activeFileType)}/comment`,
        { comment },
      );
      setSuccess(response?.data?.message || "Comment sent.");
      setApprovalComments((current) => ({ ...current, [itemId]: "" }));
      await fetchItems();
    } catch (commentError) {
      setError(
        commentError?.response?.data?.message
          || commentError?.message
          || "Failed to submit comment.",
      );
    } finally {
      setSubmittingCommentItemId("");
    }
  }, [activeFileType, approvalComments, fetchItems]);

  return (
    <>
      <Navbar />

      <div className={`page-shell py-3 item-files-page oms-responsive-list-page${shippingMarkFiles ? " shipping-mark-files-page" : ""}`}>
        <input
          ref={itemFileInputRef}
          type="file"
          className="d-none"
          accept={(pickerFileOption || activeFileOption).accept}
          multiple={Boolean((pickerFileOption || activeFileOption).supportsMultiple)}
          disabled={!canUploadActiveFile || Boolean(uploadingItemId)}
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
          <div className="text-center flex-grow-1">
            <h2 className="h4 mb-1">{shippingMarkFiles ? "Shipping Mark Files" : activeFileOption.label}</h2>
            <div className="text-secondary small">
              {shippingMarkFiles
                ? "Upload shipping marks, flat carton, EAN, logistics EAN and 3D carton files in their separate drop zones."
                : isQcApprovalMode
                ? `Indian ${activeFileOption.label.toLowerCase()} files with ${approvalStatus === "pending" ? "pending" : approvalStatus === "completed" ? "completed" : "all"} QC approvals.`
                : fileStatus === "missing"
                  ? `Items missing ${activeFileOption.label.toLowerCase()}.`
                  : fileStatus === "uploaded"
                    ? `Items with ${activeFileOption.label.toLowerCase()} uploaded.`
                  : `Item file upload view for ${activeFileOption.label.toLowerCase()}.`}
            </div>
          </div>
          <span className="d-none d-md-inline" />
        </div>

        <div className="card om-card mb-3">
          <div className="card-body">
            <form className="row g-2 align-items-end" onSubmit={handleApplyFilters}>
              <div className="col-md-3">
                <label className="form-label">Search (Code / Name / Description)</label>
                <input
                  type="text"
                  className="form-control"
                  value={draftSearchInput}
                  list="item-file-code-options"
                  placeholder="Search items"
                  onChange={(event) => setDraftSearchInput(event.target.value)}
                />
                <datalist id="item-file-code-options">
                  {itemCodeOptions.map((code) => (
                    <option key={code} value={code} />
                  ))}
                </datalist>
              </div>
              {!isQcApprovalMode && <>
                <div className="col-md-2">
                  <label className="form-label">Brand</label>
                  <select
                    className="form-select"
                    value={draftBrandFilter}
                    onChange={(event) => setDraftBrandFilter(event.target.value)}
                  >
                    <option value="all">All Brands</option>
                    {filters.brands.map((brand) => <option key={brand} value={brand}>{brand}</option>)}
                  </select>
                </div>
                <div className="col-md-2">
                  <label className="form-label">Vendor</label>
                  <select
                    className="form-select"
                    value={draftVendorFilter}
                    onChange={(event) => setDraftVendorFilter(event.target.value)}
                  >
                    <option value="all">All Vendors</option>
                    {filters.vendors.map((vendor) => <option key={vendor} value={vendor}>{vendor}</option>)}
                  </select>
                </div>
                {!shippingMarkFiles && <div className="col-md-2">
                  <label className="form-label">File status</label>
                  <select
                    className="form-select"
                    value={draftFileStatus}
                    onChange={(event) => setDraftFileStatus(event.target.value)}
                  >
                    <option value="all">All files</option>
                    <option value="missing">Missing only</option>
                    <option value="uploaded">Uploaded only</option>
                  </select>
                </div>}
              </>}
              {isQcApprovalMode && (
                <div className="col-md-2">
                  <label className="form-label">Approval status</label>
                  <select
                    className="form-select"
                    value={approvalStatus}
                    onChange={(event) => {
                      const next = new URLSearchParams(searchParams);
                      next.set("approval_status", event.target.value);
                      next.delete("page");
                      setSearchParams(next);
                    }}
                  >
                    <option value="all">All</option>
                    <option value="pending">Pending</option>
                    <option value="completed">Completed</option>
                  </select>
                </div>
              )}
              <div className="col-md-2">
                <label className="form-label">Country of Origin</label>
                {isQcApprovalMode ? (
                  <input className="form-control" value="India" readOnly />
                ) : (
                  <select
                    className="form-select"
                    value={draftCountryFilter}
                    onChange={(event) => setDraftCountryFilter(event.target.value)}
                  >
                    <option value="all">All Countries</option>
                    {countryOptions.map((country) => (
                      <option key={country.value} value={country.value}>{country.label}</option>
                    ))}
                  </select>
                )}
              </div>
              <div className="col-md-3 d-grid gap-2">
                <button type="submit" className="btn btn-primary" disabled={loading}>
                  Apply
                </button>
                <button
                  type="button"
                  className="btn btn-outline-secondary"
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
            <span className="om-summary-chip">File: {shippingMarkFiles ? "Shipping Mark Files" : activeFileOption.label}</span>
            {!shippingMarkFiles && !isQcApprovalMode && ["missing", "uploaded"].includes(fileStatus) && (
              <span className="om-summary-chip">Status: {fileStatus === "missing" ? "Missing only" : "Uploaded only"}</span>
            )}
            <span className="om-summary-chip">Records: {totalRecords}</span>
            {!shippingMarkFiles && <span className="om-summary-chip">
              {isQcApprovalMode ? `${approvalStatus === "completed" ? "Approved" : approvalStatus === "pending" ? "Pending approval" : "QC approval"}` : "Visible Uploaded"}: {uploadedVisibleCount}
            </span>}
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
                <table className={`table table-striped table-hover align-middle om-table items-table item-files-table responsive-card-table mb-0${shippingMarkFiles ? " shipping-mark-files-table" : ""}`}>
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
                      {!shippingMarkFiles && <>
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
                            label={preferPisMeasurements ? "PIS Size" : "Inspected Size"}
                            isActive={sortBy === "sizeData"}
                            direction={sortOrder}
                            onClick={() => handleSortColumn("sizeData", "asc")}
                          />
                        </th>
                      </>}
                      {shippingMarkFiles ? <th>Files</th> : <th>
                        <SortHeaderButton
                          label={activeFileOption.label}
                          isActive={sortBy === "file"}
                          direction={sortOrder}
                          onClick={() => handleSortColumn("file", "asc")}
                        />
                      </th>}
                      <th>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sortedRows.length === 0 && (
                      <tr className="responsive-card-table-empty-row">
                        <td colSpan={shippingMarkFiles ? 5 : 7} className="text-center py-4">
                          No items found
                        </td>
                      </tr>
                    )}
                    {sortedRows.map((item) => {
                      const itemId = String(item?._id || "").trim();
                      const isUploadingThisItem = uploadingItemId === itemId;
                      const isOpeningThisItem = openingFileItemId === itemId;
                      const isApprovingThisItem = approvingItemId === itemId;
                      const isSubmittingCommentThisItem = submittingCommentItemId === itemId;
                      const storedFiles = getItemFileValues(item, activeFileOption);
                      const hasFile = storedFiles.length > 0;

                      const fileCells = pageFileOptions.map((fileOption) => {
                        const FileCell = shippingMarkFiles ? "div" : "td";
                        const storedFiles = getItemFileValues(item, fileOption);
                        const storedFile = storedFiles[0] || null;
                        const hasFile = storedFiles.length > 0;
                        const canUploadThisFile = canUploadActiveFile && isItemFileOptionAvailableForItem(fileOption, item);
                        const {
                          isApproved: isFileApproved,
                          approvedByName,
                          approvedAt,
                        } = isQcApprovalMode
                          ? getItemFileApprovalInfo(item, fileOption)
                          : { isApproved: false, approvedByName: "", approvedAt: null };
                        const approvedAtLabel = approvedAt ? formatDateDDMMYYYY(approvedAt, "") : "";
                        return (
                          <FileCell key={fileOption.value} data-label={fileOption.label} className={shippingMarkFiles ? "shipping-mark-file-window" : undefined}>
                            <div className="d-flex flex-column gap-2">
                              {shippingMarkFiles && <strong className="shipping-mark-file-title">{fileOption.value === "shipping_marks" ? "Shipping Marks" : fileOption.label}</strong>}
                              {hasFile ? (
                                <div className="item-file-product-image-cell">
                                  {isProductImageFileType(fileOption.value) && (
                                    <ProductImageThumbnail
                                      src={item?.product_image_url}
                                      originalName={storedFile?.originalName}
                                      alt={`${item?.code || "Item"} product image`}
                                    />
                                  )}
                                  {!isProductImageFileType(fileOption.value) && (
                                    <span className={`badge align-self-start ${isQcApprovalMode ? (isFileApproved ? "text-bg-success" : "text-bg-warning") : "text-bg-success"}`}>
                                      {isQcApprovalMode
                                        ? isFileApproved ? "QC approved" : "Pending QC approval"
                                        : storedFiles.length > 1
                                          ? `${storedFiles.length} Uploaded`
                                          : "Uploaded"}
                                    </span>
                                  )}
                                </div>
                              ) : (
                                <div className="d-flex flex-column gap-1">
                                  <span className="text-secondary">Not uploaded</span>
                                  <span className="badge text-bg-secondary align-self-start">
                                    Missing
                                  </span>
                                </div>
                              )}
                              {isQcApprovalMode && isFileApproved && (
                                <small className="text-secondary">
                                  Approved by: {approvedByName || "Unknown"}
                                  {approvedAtLabel ? ` (${approvedAtLabel})` : ""}
                                </small>
                              )}
                              {canUploadThisFile && (
                                <button
                                  type="button"
                                  className={`item-file-dropzone${draggingItemId === `${itemId}:${fileOption.value}` ? " is-dragging" : ""}`}
                                  disabled={Boolean(uploadingItemId)}
                                  aria-label={`Upload ${fileOption.label} for ${item.code}`}
                                  onClick={() => handleOpenItemFilePicker(item, fileOption)}
                                  onDragOver={(event) => handleItemFileDragOver(event, item, fileOption)}
                                  onDragLeave={() => setDraggingItemId("")}
                                  onDrop={(event) => handleItemFileDrop(event, item, fileOption)}
                                >
                                  {isUploadingThisItem ? "Uploading..." : `Drop ${fileOption.buttonLabel} here or click`}
                                </button>
                              )}
                              {shippingMarkFiles && (
                                <>
                                  {!isItemFileOptionAvailableForItem(fileOption, item) && (
                                    <small className="text-secondary">Only available for KD items.</small>
                                  )}
                                  {storedFiles.map((file, index) => (
                                    <small key={file.key || file.url || index} className="text-break" title={file.originalName || fileOption.label}>{file.originalName || fileOption.label}</small>
                                  ))}
                                </>
                              )}
                              {canApproveActiveFile && hasFile && (
                                <textarea
                                  className="form-control form-control-sm item-file-approval-comment"
                                  rows="2"
                                  maxLength="2000"
                                  disabled={isSubmittingCommentThisItem}
                                  value={approvalComments[itemId] || ""}
                                  onChange={(event) => setApprovalComments((current) => ({
                                    ...current,
                                    [itemId]: event.target.value,
                                  }))}
                                  placeholder="Describe the needed update or add an approval note"
                                  aria-label={`${fileOption.label} approval comment`}
                                />
                              )}
                              {canApproveActiveFile && hasFile && (
                                <button
                                  type="button"
                                  className="btn btn-outline-warning btn-sm item-file-submit-comment"
                                  onClick={() => handleSubmitApprovalComment(item)}
                                  disabled={!String(approvalComments[itemId] || "").trim() || isSubmittingCommentThisItem}
                                >
                                  {isSubmittingCommentThisItem ? "Sending..." : "Submit Comment"}
                                </button>
                              )}
                              {item?.file_approvals?.[fileOption.value]?.comment && (
                                <small className="text-secondary">
                                  QC comment: {item.file_approvals[fileOption.value].comment}
                                </small>
                              )}
                            </div>
                          </FileCell>
                        );
                      });

                      return (
                        <tr key={item?._id || item?.code}>
                          <td data-label="Item Code">
                            {item?.code ? (
                              <ItemOrderPresenceTooltip
                                itemCode={item.code}
                                onClick={() => navigateToItemOrdersHistory(item)}
                                buttonClassName="p-0"
                              />
                            ) : (
                              "N/A"
                            )}
                          </td>
                          <td data-label="Name">{item?.name || "N/A"}</td>
                          <td data-label="Brand">
                            {item?.brand_name
                              || (Array.isArray(item?.brands) && item.brands.length > 0
                                ? item.brands[0]
                                : "N/A")}
                          </td>
                          {!shippingMarkFiles && <>
                            <td data-label="CBM">{formatCbm(getPreferredCbm(item, preferPisMeasurements))}</td>
                            <td
                              className="items-size-column"
                              data-label={preferPisMeasurements ? "PIS Size" : "Inspected Size"}
                            >
                              <SizeDataCell
                                item={item}
                                preferPis={preferPisMeasurements}
                              />
                            </td>
                          </>}
                          {shippingMarkFiles ? (
                            <td data-label="Files">
                              <div className="shipping-mark-file-grid">{fileCells}</div>
                            </td>
                          ) : fileCells}
                          <td data-label="Action">
                            {isQcApprovalMode ? (
                              <div className="d-flex flex-wrap gap-2 item-file-approval-actions">
                                <button
                                  type="button"
                                  className="btn btn-outline-secondary btn-sm item-file-approval-action"
                                  onClick={() => handlePreviewFile(item)}
                                  disabled={!hasFile || isOpeningThisItem}
                                >
                                  {isOpeningThisItem ? "Loading..." : "Preview"}
                                </button>
                                {canApproveActiveFile && (
                                  <button
                                    type="button"
                                    className="btn btn-outline-success btn-sm item-file-approval-action"
                                    onClick={() => handleApproveFile(item)}
                                    disabled={!hasFile || isApprovingThisItem || isSubmittingCommentThisItem}
                                  >
                                    {isApprovingThisItem ? "Approving..." : "Approve"}
                                  </button>
                                )}
                              </div>
                            ) : (
                              <div className="dropdown">
                              <button
                                type="button"
                                className="btn btn-outline-secondary btn-sm dropdown-toggle"
                                data-bs-toggle="dropdown"
                                data-bs-popper-config='{"strategy":"fixed"}'
                                aria-expanded="false"
                              >
                                Actions
                              </button>
                              <ul className="dropdown-menu dropdown-menu-end shadow">
                                <li>
                                  <button
                                    className="dropdown-item"
                                    type="button"
                                    onClick={() => navigateToItemDetails(item)}
                                    disabled={!item?.code}
                                    title="Open item details"
                                  >
                                    View Item
                                  </button>
                                </li>
                                <li>
                                  <button
                                    className="dropdown-item"
                                    type="button"
                                    onClick={() => navigateToLatestInspectionReport(item)}
                                    disabled={!item?.latest_inspection_report_qc_id}
                                    title={
                                      item?.latest_inspection_report_qc_id
                                        ? "Open latest inspection report"
                                        : "No inspection report available yet"
                                    }
                                  >
                                    Inspection Report
                                  </button>
                                </li>
                                {!shippingMarkFiles && <li>
                                  <button
                                    className="dropdown-item"
                                    type="button"
                                    onClick={() => handlePreviewFile(item)}
                                    disabled={!hasFile || isOpeningThisItem}
                                  >
                                    {isOpeningThisItem ? "Loading..." : "Preview"}
                                  </button>
                                </li>}
                                {!shippingMarkFiles && canUploadActiveFile && (
                                  <>
                                    <li>
                                      <hr className="dropdown-divider" />
                                    </li>
                                    <li>
                                      <button
                                        className="dropdown-item"
                                        type="button"
                                        onClick={() => handleOpenItemFilePicker(item)}
                                        disabled={Boolean(uploadingItemId)}
                                      >
                                        {isUploadingThisItem ? "Uploading..." : `Upload ${activeFileOption.label}`}
                                      </button>
                                    </li>
                                  </>
                                )}
                              </ul>
                              </div>
                            )}
                          </td>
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
              onChange={(event) => {
                setPage(1);
                setLimit(Number(event.target.value));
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

      {previewFile && (
        <FilePreviewModal
          title={previewFile.title}
          url={previewFile.url}
          originalName={previewFile.originalName}
          previewMode={previewFile.previewMode}
          onClose={() => setPreviewFile(null)}
        />
      )}
    </>
  );
};

export default ItemFilesPage;
