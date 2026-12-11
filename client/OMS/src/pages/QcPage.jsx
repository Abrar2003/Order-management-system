import { useCallback, useEffect, useState } from "react";
import axios from "../api/axios";
import Navbar from "../components/Navbar";
import SortHeaderButton from "../components/SortHeaderButton";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import TransferQcRequestModal from "../components/TransferQcRequestModal";
import AlignQCModal from "../components/AlignQcModal";
import QcFollowUpFailures from "../components/QcFollowUpFailures";
import { getUserFromToken } from "../auth/auth.utils";
import {
  isStrictAdminRole,
  isViewOnlyUser,
  normalizeUserRole,
} from "../auth/permissions";
import { usePermissions } from "../auth/PermissionContext";
import { useRememberSearchParams } from "../hooks/useRememberSearchParams";
import { areSearchParamsEquivalent } from "../utils/searchParams";
import {
  formatDateDDMMYYYY,
  toDDMMYYYYInputValue,
  toISODateString,
} from "../utils/date";
import { formatPositiveCbm } from "../utils/cbm";
import { canTransferLatestRequestToday } from "../utils/qcRequests";
import { getOptionText, normalizeTextOptions } from "../utils/optionText";
import { getCountryOfOriginOptions } from "../constants/countryOfOrigin";
import "../App.css";

const toSafeNumber = (value) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
};
const normalizeInspectionStatus = (value) =>
  String(value || "").trim().toLowerCase();

const isGoodsNotReady = (inspection = {}) => {
  const explicitStatus = normalizeInspectionStatus(inspection?.status);
  if (explicitStatus === "goods not ready") return true;

  const goodsNotReady = inspection?.goods_not_ready;
  if (typeof goodsNotReady === "boolean") return goodsNotReady;

  if (typeof goodsNotReady === "string") {
    return ["true", "1", "yes", "y"].includes(
      String(goodsNotReady).trim().toLowerCase(),
    );
  }

  if (!goodsNotReady || typeof goodsNotReady !== "object") {
    return false;
  }

  if (goodsNotReady.ready !== undefined) {
    return ["true", "1", "yes", "y"].includes(
      String(goodsNotReady.ready).trim().toLowerCase(),
    );
  }

  return Boolean(String(goodsNotReady.reason || "").trim());
};

const getQcInspectionStatus = (qc = {}) => {
  const derivedStatus = normalizeInspectionStatus(qc?.inspection_status);
  if (derivedStatus === "rejected") return "Rejected";
  if (derivedStatus === "transfered" || derivedStatus === "transferred") {
    return "Transferred";
  }
  if (derivedStatus === "goods not ready") return "Goods Not Ready";
  if (derivedStatus === "shifted for later") return "Shifted for Later";
  if (derivedStatus === "inspection done") return "Inspection Done";
  if (derivedStatus === "pending") return "Pending";

  const lastInspection = qc?.last_inspection || {};
  const explicitStatus = normalizeInspectionStatus(lastInspection?.status);

  if (explicitStatus === "rejected") {
    return "Rejected";
  }

  if (explicitStatus === "transfered" || explicitStatus === "transferred") {
    return "Transferred";
  }

  if (isGoodsNotReady(lastInspection)) {
    return "Goods Not Ready";
  }

  if (explicitStatus === "shifted for later") {
    return "Shifted for Later";
  }

  if (
    toSafeNumber(lastInspection?.checked) > 0 ||
    explicitStatus === "inspection done"
  ) {
    return "Inspection Done";
  }

  return "Pending";
};

const INSPECTION_STATUS_OPTIONS = [
  "Pending",
  "Inspection Done",
  "Goods Not Ready",
  "Shifted for Later",
  "Rejected",
  "Transferred",
];

const renderInspectionStatus = (qc = {}) => {
  const inspectionStatus = getQcInspectionStatus(qc);

  if (inspectionStatus === "Rejected") {
    return <span className="text-danger fw-semibold">Rejected</span>;
  }

  if (inspectionStatus === "Transferred") {
    return <span className="text-warning fw-semibold">Transferred</span>;
  }

  if (inspectionStatus === "Goods Not Ready") {
    return <span className="text-danger fw-semibold">Goods Not Ready</span>;
  }

  if (inspectionStatus === "Shifted for Later") {
    return <span className="text-warning fw-semibold">Shifted for Later</span>;
  }

  if (inspectionStatus === "Inspection Done") {
    return <span className="text-success fw-semibold">Inspection Done</span>;
  }

  return <span className="text-danger fw-semibold">Pending</span>;
};

const getPendingAlignmentInfo = (qc = {}) => {
  const pendingQty = Math.max(
    0,
    toSafeNumber(
      qc?.quantities?.pending ??
        (toSafeNumber(qc?.quantities?.client_demand)
          - toSafeNumber(qc?.quantities?.qc_passed)),
    ),
  );
  const requestedQty = Math.max(0, toSafeNumber(qc?.quantities?.quantity_requested));
  const hasRequestHistory =
    Array.isArray(qc?.request_history) && qc.request_history.length > 0;
  const hasRequest = hasRequestHistory || requestedQty > 0;
  const isAligned = hasRequest && (pendingQty <= 0 || requestedQty >= pendingQty);

  if (!hasRequest) {
    return {
      pendingQty,
      requestedQty,
      isAligned: false,
      tooltip: "QC request is not aligned yet.",
    };
  }

  if (pendingQty <= 0) {
    return {
      pendingQty,
      requestedQty,
      isAligned: true,
      tooltip: "No pending quantity.",
    };
  }

  if (isAligned) {
    return {
      pendingQty,
      requestedQty,
      isAligned: true,
      tooltip: `QC aligned for pending quantity (requested ${requestedQty}, pending ${pendingQty}).`,
    };
  }

  return {
    pendingQty,
    requestedQty,
    isAligned: false,
    tooltip: `QC request is partial (requested ${requestedQty}, pending ${pendingQty}). Update is allowed; realign if needed.`,
  };
};

const DEFAULT_SORT_BY = "request_date";
const DEFAULT_PAGE = 1;
const TABLE_COLUMN_COUNT = 12;

const parsePositiveInt = (value, fallback = 1) => {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed < 1) return fallback;
  return parsed;
};

const normalizeQueryText = (value) => String(value || "").trim();

const parseSortBy = (value) => {
  const normalized = normalizeQueryText(value).toLowerCase();
  if (normalized === "order_id") return "order_id";
  if (normalized === "request_date") return "request_date";
  if (normalized === "createdat" || normalized === "created_at") return "createdAt";
  return DEFAULT_SORT_BY;
};

const parseSortOrder = (value, sortBy = DEFAULT_SORT_BY) => {
  const normalized = normalizeQueryText(value).toLowerCase();
  if (normalized === "asc" || normalized === "desc") return normalized;
  return sortBy === "order_id" ? "asc" : "desc";
};

const buildQcFilterStateFromSearchParams = (
  searchParams,
  canUseInspectorFilter,
  requestedItemCode = "",
) => {
  const nextSearch =
    normalizeQueryText(searchParams.get("search")) || requestedItemCode;
  const nextFromRaw = normalizeQueryText(searchParams.get("from"));
  const nextToRaw = normalizeQueryText(searchParams.get("to"));

  return {
    search: nextSearch,
    inspector: canUseInspectorFilter
      ? normalizeQueryText(searchParams.get("inspector"))
      : "",
    vendor: normalizeQueryText(searchParams.get("vendor")),
    from: toDDMMYYYYInputValue(nextFromRaw, nextFromRaw),
    to: toDDMMYYYYInputValue(nextToRaw, nextToRaw),
    order: normalizeQueryText(searchParams.get("order")),
    inspectionStatus: normalizeQueryText(searchParams.get("inspection_status")),
    checkedStatus: normalizeQueryText(searchParams.get("checked_status")),
    country: normalizeQueryText(searchParams.get("country")) || "all",
    workloadTask: normalizeQueryText(searchParams.get("workload_task")),
    workloadStatus: normalizeQueryText(searchParams.get("workload_status")) || "all",
  };
};

const areQcFilterStatesEqual = (left = {}, right = {}) =>
  normalizeQueryText(left.search) === normalizeQueryText(right.search)
  && normalizeQueryText(left.inspector) === normalizeQueryText(right.inspector)
  && normalizeQueryText(left.vendor) === normalizeQueryText(right.vendor)
  && normalizeQueryText(left.from) === normalizeQueryText(right.from)
  && normalizeQueryText(left.to) === normalizeQueryText(right.to)
  && normalizeQueryText(left.order) === normalizeQueryText(right.order)
  && normalizeQueryText(left.inspectionStatus) === normalizeQueryText(right.inspectionStatus)
  && normalizeQueryText(left.checkedStatus) === normalizeQueryText(right.checkedStatus)
  && normalizeQueryText(left.country) === normalizeQueryText(right.country)
  && normalizeQueryText(left.workloadTask) === normalizeQueryText(right.workloadTask)
  && normalizeQueryText(left.workloadStatus) === normalizeQueryText(right.workloadStatus);

const QCPage = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  useRememberSearchParams(searchParams, setSearchParams, "qc-list");
  const requestedItemCode = normalizeQueryText(searchParams.get("item_code"));
  const initialSortBy = parseSortBy(
    searchParams.get("sort_by") ?? searchParams.get("sort"),
  );
  const initialSortOrder = parseSortOrder(
    searchParams.get("sort_order"),
    initialSortBy,
  );
  const navigate = useNavigate();
  const location = useLocation();
  const currentUser = getUserFromToken();
  const { hasPermission } = usePermissions();
  const isViewOnly = isViewOnlyUser(currentUser);
  const normalizedRole = normalizeUserRole(currentUser?.role);
  const isQcUser = normalizedRole === "qc";
  const canManageCheckedStatus =
    isStrictAdminRole(normalizedRole)
    || normalizedRole === "inspection_manager";
  const canManageQcFollowUps = ["admin", "super_admin", "inspection_manager"].includes(normalizedRole);
  const canAlignQc = hasPermission("qc", "assign");
  const canTransferRequest = hasPermission("qc", "assign");
  const showActionColumn = true;
  const showCheckedColumn = canManageCheckedStatus;
  const tableColumnCount = TABLE_COLUMN_COUNT - (showActionColumn ? 0 : 1) - (showCheckedColumn ? 0 : 1);
  const canUseInspectorFilter = !isQcUser;
  const canExportQcList = hasPermission("qc", "export");
  const initialFilters = buildQcFilterStateFromSearchParams(
    searchParams,
    canUseInspectorFilter,
    requestedItemCode,
  );
  const [qcList, setQcList] = useState([]);
  const [inspectors, setInspectors] = useState([]);
  const [vendors, setVendors] = useState([]);
  const [orders, setOrders] = useState([]);
  const [itemCodes, setItemCodes] = useState([]);

  // draft filters shown in inputs
  const [search, setSearch] = useState(initialFilters.search);
  const [inspector, setInspector] = useState(initialFilters.inspector);
  const [vendor, setVendor] = useState(initialFilters.vendor);
  const [from, setFrom] = useState(initialFilters.from);
  const [to, setTo] = useState(initialFilters.to);
  const [order, setOrder] = useState(initialFilters.order);
  const [inspectionStatus, setInspectionStatus] = useState(
    initialFilters.inspectionStatus,
  );
  const [checkedStatus, setCheckedStatus] = useState(
    initialFilters.checkedStatus,
  );
  const [country, setCountry] = useState(initialFilters.country);

  // applied filters used for API + URL sync
  const [appliedFilters, setAppliedFilters] = useState(initialFilters);
  const [sortBy, setSortBy] = useState(initialSortBy);
  const [sortOrder, setSortOrder] = useState(initialSortOrder);

  const [page, setPage] = useState(() =>
    parsePositiveInt(searchParams.get("page"), DEFAULT_PAGE),
  );
  const [totalPages, setTotalPages] = useState(1);
  const [alignContext, setAlignContext] = useState(null);
  const [transferRequestQc, setTransferRequestQc] = useState(null);
  const [exporting, setExporting] = useState(false);
  const [loading, setLoading] = useState(true);
  const [updatingCheckedIds, setUpdatingCheckedIds] = useState([]);
  const [syncedQuery, setSyncedQuery] = useState(null);
  const [showQcFollowUps, setShowQcFollowUps] = useState(
    searchParams.get("follow_up_state") === "failed",
  );

  useEffect(() => {
    if (searchParams.get("follow_up_state") === "failed") setShowQcFollowUps(true);
  }, [searchParams]);

  const fetchQC = useCallback(async () => {
    const fromIso = toISODateString(appliedFilters.from);
    const toIso = toISODateString(appliedFilters.to);

    setLoading(true);

    try {
      const res = await axios.get("/qc/list", {
        params: {
          view: "summary",
          order: appliedFilters.order,
          page,
          limit: 20,
          search: appliedFilters.search,
          inspector: canUseInspectorFilter ? appliedFilters.inspector : "",
          vendor: appliedFilters.vendor,
          inspection_status: appliedFilters.inspectionStatus,
          country: appliedFilters.country,
          workload_task: appliedFilters.workloadTask,
          workload_status: appliedFilters.workloadStatus,
          checked_status: canManageCheckedStatus ? appliedFilters.checkedStatus : "",
          from: fromIso || "",
          to: toIso || "",
          sort_by: sortBy,
          sort_order: sortOrder,
        },
      });

      setQcList(res.data?.data || []);
      setTotalPages(res.data?.pagination?.totalPages || 1);

      const backendFilters = res.data?.filters || {};
      setVendors(normalizeTextOptions(backendFilters.vendors));
      setOrders(Array.isArray(backendFilters.orders) ? backendFilters.orders : []);
      setItemCodes(Array.isArray(backendFilters.item_codes) ? backendFilters.item_codes : []);
    } catch (err) {
      console.error(err);
      setQcList([]);
      setTotalPages(1);
      setVendors([]);
      setOrders([]);
      setItemCodes([]);
    } finally {
      setLoading(false);
    }
  }, [
    appliedFilters,
    canManageCheckedStatus,
    canUseInspectorFilter,
    page,
    sortBy,
    sortOrder,
  ]);

  const fetchInspectors = useCallback(async () => {
    if (!canUseInspectorFilter) {
      setInspectors([]);
      return;
    }
    try {
      const res = await axios.get("/auth/?role=QC", {
      });
      setInspectors(Array.isArray(res?.data) ? res.data : []);
    } catch {
      setInspectors([]);
    }
  }, [canUseInspectorFilter]);

  useEffect(() => {
    fetchQC();
  }, [fetchQC]);

  useEffect(() => {
    fetchInspectors();
  }, [fetchInspectors]);

  useEffect(() => {
    const nextRequestedItemCode = normalizeQueryText(searchParams.get("item_code"));
    const nextFilters = buildQcFilterStateFromSearchParams(
      searchParams,
      canUseInspectorFilter,
      nextRequestedItemCode,
    );
    const nextSortBy = parseSortBy(
      searchParams.get("sort_by") ?? searchParams.get("sort"),
    );
    const nextSortOrder = parseSortOrder(
      searchParams.get("sort_order"),
      nextSortBy,
    );
    const nextOrder = normalizeQueryText(searchParams.get("order"));
    const nextPage = parsePositiveInt(searchParams.get("page"), DEFAULT_PAGE);
    const currentQuery = searchParams.toString();

    setSearch((prev) => (prev === nextFilters.search ? prev : nextFilters.search));
    setInspector((prev) => (prev === nextFilters.inspector ? prev : nextFilters.inspector));
    setVendor((prev) => (prev === nextFilters.vendor ? prev : nextFilters.vendor));
    setFrom((prev) => (prev === nextFilters.from ? prev : nextFilters.from));
    setTo((prev) => (prev === nextFilters.to ? prev : nextFilters.to));
    setOrder((prev) => (prev === nextFilters.order ? prev : nextFilters.order));
    setInspectionStatus((prev) => (
      prev === nextFilters.inspectionStatus ? prev : nextFilters.inspectionStatus
    ));
    setCheckedStatus((prev) => (
      prev === nextFilters.checkedStatus ? prev : nextFilters.checkedStatus
    ));
    setCountry((prev) => (prev === nextFilters.country ? prev : nextFilters.country));
    setAppliedFilters((prev) => (
      areQcFilterStatesEqual(prev, nextFilters) ? prev : nextFilters
    ));
    setSortBy((prev) => (prev === nextSortBy ? prev : nextSortBy));
    setSortOrder((prev) => (prev === nextSortOrder ? prev : nextSortOrder));
    setPage((prev) => (prev === nextPage ? prev : nextPage));
    setSyncedQuery((prev) => (prev === currentQuery ? prev : currentQuery));
  }, [canUseInspectorFilter, searchParams]);

  useEffect(() => {
    const currentQuery = searchParams.toString();
    if (syncedQuery !== currentQuery) return;

    const next = new URLSearchParams();
    if (normalizeQueryText(appliedFilters.search)) {
      next.set("search", normalizeQueryText(appliedFilters.search));
    }
    if (normalizeQueryText(appliedFilters.order)) {
      next.set("order", normalizeQueryText(appliedFilters.order));
    }
    if (canUseInspectorFilter && normalizeQueryText(appliedFilters.inspector)) {
      next.set("inspector", normalizeQueryText(appliedFilters.inspector));
    }
    if (normalizeQueryText(appliedFilters.vendor)) {
      next.set("vendor", normalizeQueryText(appliedFilters.vendor));
    }
    if (normalizeQueryText(appliedFilters.country) && normalizeQueryText(appliedFilters.country).toLowerCase() !== "all") {
      next.set("country", normalizeQueryText(appliedFilters.country));
    }
    if (normalizeQueryText(appliedFilters.workloadTask)) {
      next.set("workload_task", normalizeQueryText(appliedFilters.workloadTask));
      next.set("workload_status", normalizeQueryText(appliedFilters.workloadStatus) || "all");
    }
    if (normalizeQueryText(appliedFilters.inspectionStatus)) {
      next.set(
        "inspection_status",
        normalizeQueryText(appliedFilters.inspectionStatus),
      );
    }
    if (canManageCheckedStatus && normalizeQueryText(appliedFilters.checkedStatus)) {
      next.set(
        "checked_status",
        normalizeQueryText(appliedFilters.checkedStatus),
      );
    }
    if (normalizeQueryText(appliedFilters.from)) {
      next.set("from", normalizeQueryText(appliedFilters.from));
    }
    if (normalizeQueryText(appliedFilters.to)) {
      next.set("to", normalizeQueryText(appliedFilters.to));
    }
    if (page > DEFAULT_PAGE) next.set("page", String(page));
    if (sortBy !== DEFAULT_SORT_BY) next.set("sort_by", sortBy);
    if (sortOrder !== parseSortOrder("", sortBy)) next.set("sort_order", sortOrder);

    if (!areSearchParamsEquivalent(next, searchParams)) {
      setSearchParams(next, { replace: true });
    }
  }, [
    appliedFilters,
    page,
    sortBy,
    sortOrder,
    syncedQuery,
    searchParams,
    setSearchParams,
    canUseInspectorFilter,
  ]);

  const handleDetailsClick = (qc) => {
    const qcId = String(qc?._id || "").trim();
    if (!qcId) return;

    const fromQcList = `${location.pathname}${location.search || ""}`;
    navigate(`/qc/${encodeURIComponent(qcId)}`, {
      state: { fromQcList },
    });
  };

  const openAlignModal = useCallback((qc) => {
    const pendingQty = Math.max(0, toSafeNumber(qc?.quantities?.pending));
    if (pendingQty <= 0) return;

    const orderRecord = qc?.order || {};
    const orderItem = orderRecord?.item || qc?.item || {};
    const orderId = String(orderRecord?._id || "").trim();
    const itemCode = String(orderItem?.item_code || "").trim();
    if (!orderId || !itemCode) return;

    setAlignContext({
      order: {
        _id: orderId,
        item: orderItem,
        quantity: Math.max(
          0,
          toSafeNumber(qc?.quantities?.client_demand ?? orderRecord?.quantity),
        ),
      },
      initialInspector: String(qc?.inspector?._id || qc?.inspector || ""),
      initialQuantityRequested: pendingQty,
      initialRequestDate: "",
      initialRequestType: String(qc?.request_type || "FULL"),
      openQuantity: pendingQty,
    });
  }, []);

  // keep filter controls consistent: when filter changes, reset page 1
  const resetToFirstPage = useCallback(() => setPage(1), []);

  const draftFilters = {
    search: normalizeQueryText(search),
    inspector: canUseInspectorFilter ? normalizeQueryText(inspector) : "",
    vendor: normalizeQueryText(vendor),
    from: normalizeQueryText(from),
    to: normalizeQueryText(to),
    order: normalizeQueryText(order),
    inspectionStatus: normalizeQueryText(inspectionStatus),
    checkedStatus: normalizeQueryText(checkedStatus),
    country: normalizeQueryText(country) || "all",
    workloadTask: normalizeQueryText(appliedFilters.workloadTask),
    workloadStatus: normalizeQueryText(appliedFilters.workloadStatus) || "all",
  };
  const hasPendingFilterChanges = !areQcFilterStatesEqual(
    appliedFilters,
    draftFilters,
  );

  const handleApplyFilters = useCallback(() => {
    setAppliedFilters((prev) => (
      areQcFilterStatesEqual(prev, draftFilters) ? prev : draftFilters
    ));
    setPage(1);
  }, [draftFilters]);

  const handleClearFilters = useCallback(() => {
    const emptyFilters = {
      search: "",
      inspector: "",
      vendor: "",
      from: "",
      to: "",
      order: "",
      inspectionStatus: "",
      checkedStatus: "",
      country: "all",
      workloadTask: "",
      workloadStatus: "all",
    };

    setSearch("");
    setInspector("");
    setVendor("");
    setFrom("");
    setTo("");
    setOrder("");
    setInspectionStatus("");
    setCheckedStatus("");
    setCountry("all");
    setAppliedFilters(emptyFilters);
    setPage(1);
  }, []);

  const handleSortColumn = (column, defaultDirection = "asc") => {
    resetToFirstPage();
    if (sortBy === column) {
      setSortOrder((prev) => (prev === "asc" ? "desc" : "asc"));
      return;
    }
    setSortBy(column);
    setSortOrder(defaultDirection);
  };

  const handleExport = useCallback(async (format = "xlsx") => {
    try {
      setExporting(true);
      const fromIso = toISODateString(appliedFilters.from);
      const toIso = toISODateString(appliedFilters.to);
      const response = await axios.get("/qc/export", {
        responseType: "blob",
        params: {
          order: appliedFilters.order,
          search: appliedFilters.search,
          inspector: canUseInspectorFilter ? appliedFilters.inspector : "",
          vendor: appliedFilters.vendor,
          inspection_status: appliedFilters.inspectionStatus,
          checked_status: canManageCheckedStatus ? appliedFilters.checkedStatus : "",
          from: fromIso || "",
          to: toIso || "",
          sort_by: sortBy,
          sort_order: sortOrder,
          format,
        },
      });

      const disposition = String(response?.headers?.["content-disposition"] || "");
      const match = disposition.match(/filename\*?=(?:UTF-8''|\"?)([^\";]+)/i);
      const fallbackName = `qc-records-${new Date().toISOString().slice(0, 10)}.${format === "csv" ? "csv" : "xlsx"}`;
      const fileName = match?.[1]
        ? decodeURIComponent(match[1].trim())
        : fallbackName;

      const blob = new Blob(
        [response.data],
        {
          type:
            response?.headers?.["content-type"]
            || (format === "csv"
              ? "text/csv; charset=utf-8"
              : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"),
        },
      );
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.URL.revokeObjectURL(url);
    } catch (err) {
      console.error(err);
      alert(`Failed to export QC records as ${String(format).toUpperCase()}.`);
    } finally {
      setExporting(false);
    }
  }, [
    appliedFilters,
    canUseInspectorFilter,
    sortBy,
    sortOrder,
  ]);

  const handleCheckedStatusChange = useCallback(async (qc, checked) => {
    const qcId = String(qc?._id || "").trim();
    if (!qcId || !canManageCheckedStatus) return;

    setUpdatingCheckedIds((previous) => [...previous, qcId]);
    setQcList((previous) =>
      previous.map((entry) =>
        String(entry?._id || "") === qcId
          ? {
              ...entry,
              checked: {
                ...(entry.checked || {}),
                checked_status: checked,
              },
            }
          : entry,
      ),
    );

    try {
      const response = await axios.patch(`/qc/${qcId}/checked`, {
        checked_status: checked,
      });
      setQcList((previous) =>
        previous.map((entry) =>
          String(entry?._id || "") === qcId
            ? { ...entry, checked: response?.data?.checked || entry.checked }
            : entry,
        ),
      );
    } catch (err) {
      setQcList((previous) =>
        previous.map((entry) =>
          String(entry?._id || "") === qcId
            ? {
                ...entry,
                checked: {
                  ...(entry.checked || {}),
                  checked_status: !checked,
                },
              }
            : entry,
        ),
      );
      alert(
        err?.response?.data?.message
        || "Failed to update QC checked status.",
      );
    } finally {
      setUpdatingCheckedIds((previous) =>
        previous.filter((id) => id !== qcId),
      );
    }
  }, [canManageCheckedStatus]);

  return (
    <>
      <Navbar />

      <div className="page-shell py-3 qc-list-page">
        <div className="d-flex justify-content-between align-items-center mb-3 qc-list-header">
          <button
            type="button"
            className="btn btn-outline-secondary btn-sm"
            onClick={() => navigate(-1)}
          >
            Back
          </button>
          <h2 className="h4 mb-0">QC Records</h2>
          {canExportQcList || canManageQcFollowUps ? (
            <div className="d-flex gap-2 qc-list-export-actions">
              {canManageQcFollowUps && <button type="button" className="btn btn-outline-danger btn-sm" onClick={() => setShowQcFollowUps(true)}>QC Sync Failures</button>}
              {canExportQcList && <>
              <button
                type="button"
                className="btn btn-outline-primary btn-sm"
                onClick={() => handleExport("xlsx")}
                disabled={exporting}
              >
                {exporting ? "Exporting..." : "Export XLSX"}
              </button>
              <button
                type="button"
                className="btn btn-outline-secondary btn-sm"
                onClick={() => handleExport("csv")}
                disabled={exporting}
              >
                {exporting ? "Exporting..." : "Export CSV"}
              </button>
              </>}
            </div>
          ) : (
            <span className="d-none d-md-inline" />
          )}
        </div>

        <div className="card om-card">
          <div className="card-body p-0">
            <div className="qc-list-toolbar">
              <div className="qc-list-toolbar-copy">
                <span className="qc-list-toolbar-title">Filters</span>
                <span className="qc-list-toolbar-note">
                  Refine the table using the controls below.
                </span>
              </div>
              <div className="qc-list-filter-actions">
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={handleApplyFilters}
                  disabled={loading || !hasPendingFilterChanges}
                >
                  Apply Filters
                </button>
                <button
                  type="button"
                  className="btn btn-outline-secondary btn-sm"
                  onClick={handleClearFilters}
                  disabled={loading && !hasPendingFilterChanges}
                >
                  Clear Filters
                </button>
              </div>
            </div>
            <div className="qc-list-desktop-filters">
              <div className="qc-list-filter-field">
                <label>PO</label>
                <input
                  type="text"
                  className="form-control form-control-sm"
                  placeholder="PO"
                  list="qc-po-options"
                  value={order}
                  onChange={(e) => setOrder(e.target.value)}
                />
                <datalist id="qc-po-options">
                  {orders.map((o) => (
                    <option key={o} value={o} />
                  ))}
                </datalist>
              </div>
              <div className="qc-list-filter-field">
                <label>Vendor</label>
                <select
                  className="form-select form-select-sm"
                  value={vendor}
                  onChange={(e) => setVendor(e.target.value)}
                >
                  <option value="">All</option>
                  {vendors.map((v) => (
                    <option key={v} value={v}>
                      {v}
                    </option>
                  ))}
                </select>
              </div>
              <div className="qc-list-filter-field">
                <label>Item</label>
                <input
                  type="text"
                  className="form-control form-control-sm"
                  placeholder="Item code"
                  list="qc-item-code-options"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
                <datalist id="qc-item-code-options">
                  {itemCodes.map((itemCode) => (
                    <option key={itemCode} value={itemCode} />
                  ))}
                </datalist>
              </div>
              <div className="qc-list-filter-field">
                <label>Country</label>
                <select
                  className="form-select form-select-sm"
                  value={country}
                  onChange={(e) => setCountry(e.target.value)}
                >
                  <option value="all">All</option>
                  {getCountryOfOriginOptions("").map((option) => (
                    <option key={option.value} value={option.value}>{option.label}</option>
                  ))}
                </select>
              </div>
              <div className="qc-list-filter-field qc-list-filter-date-field">
                <label>Request Date</label>
                <div className="qc-list-desktop-date-range">
                  <input
                    type="date"
                    lang="en-GB"
                    className="form-control form-control-sm"
                    aria-label="Request date from"
                    value={toISODateString(from)}
                    onChange={(e) => {
                      setFrom(toDDMMYYYYInputValue(e.target.value, ""));
                    }}
                  />
                  <input
                    type="date"
                    lang="en-GB"
                    className="form-control form-control-sm"
                    aria-label="Request date to"
                    value={toISODateString(to)}
                    onChange={(e) => {
                      setTo(toDDMMYYYYInputValue(e.target.value, ""));
                    }}
                  />
                </div>
              </div>
              <div className="qc-list-filter-field">
                <label>Status</label>
                <select
                  className="form-select form-select-sm"
                  value={inspectionStatus}
                  onChange={(e) => setInspectionStatus(e.target.value)}
                >
                  <option value="">All</option>
                  {INSPECTION_STATUS_OPTIONS.map((status) => (
                    <option key={status} value={status}>
                      {status}
                    </option>
                  ))}
                </select>
              </div>
              <div className="qc-list-filter-field">
                <label>Inspector</label>
                {canUseInspectorFilter ? (
                  <select
                    className="form-select form-select-sm"
                    value={inspector}
                    onChange={(e) => setInspector(e.target.value)}
                  >
                    <option value="">All</option>
                    {inspectors.map((qc) => (
                      <option key={qc._id} value={qc._id}>
                        {qc.name}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    type="text"
                    className="form-control form-control-sm"
                    value="Self"
                    disabled
                    readOnly
                  />
                )}
              </div>
              {canManageCheckedStatus && (
                <div className="qc-list-filter-field">
                  <label>Checked</label>
                  <select
                    className="form-select form-select-sm"
                    value={checkedStatus}
                    onChange={(e) => setCheckedStatus(e.target.value)}
                  >
                    <option value="">All</option>
                    <option value="checked">Checked</option>
                    <option value="unchecked">Unchecked</option>
                  </select>
                </div>
              )}
            </div>
            <div className="qc-list-mobile-filters border-bottom bg-body-tertiary p-3">
              <div className="qc-list-mobile-filter-grid">
                <div>
                  <label className="form-label small text-secondary">PO</label>
                  <input
                    type="text"
                    className="form-control form-control-sm"
                    placeholder="PO"
                    list="qc-po-options"
                    value={order}
                    onChange={(e) => setOrder(e.target.value)}
                  />
                </div>
                <div>
                  <label className="form-label small text-secondary">Vendor</label>
                  <select
                    className="form-select form-select-sm"
                    value={vendor}
                    onChange={(e) => setVendor(e.target.value)}
                  >
                    <option value="">All</option>
                    {vendors.map((v) => (
                      <option key={v} value={v}>
                        {v}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="form-label small text-secondary">Item</label>
                  <input
                    type="text"
                    className="form-control form-control-sm"
                    placeholder="Item code"
                    list="qc-item-code-options"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                  />
                </div>
                <div>
                  <label className="form-label small text-secondary">Country</label>
                  <select
                    className="form-select form-select-sm"
                    value={country}
                    onChange={(e) => setCountry(e.target.value)}
                  >
                    <option value="all">All</option>
                    {getCountryOfOriginOptions("").map((option) => (
                      <option key={option.value} value={option.value}>{option.label}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="form-label small text-secondary">Status</label>
                  <select
                    className="form-select form-select-sm"
                    value={inspectionStatus}
                    onChange={(e) => setInspectionStatus(e.target.value)}
                  >
                    <option value="">All</option>
                    {INSPECTION_STATUS_OPTIONS.map((status) => (
                      <option key={status} value={status}>
                        {status}
                      </option>
                    ))}
                  </select>
                </div>
                {canUseInspectorFilter && (
                  <div>
                    <label className="form-label small text-secondary">Inspector</label>
                    <select
                      className="form-select form-select-sm"
                      value={inspector}
                      onChange={(e) => setInspector(e.target.value)}
                    >
                      <option value="">All</option>
                      {inspectors.map((qc) => (
                        <option key={qc._id} value={qc._id}>
                          {qc.name}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
                {canManageCheckedStatus && (
                  <div>
                    <label className="form-label small text-secondary">Checked</label>
                    <select
                      className="form-select form-select-sm"
                      value={checkedStatus}
                      onChange={(e) => setCheckedStatus(e.target.value)}
                    >
                      <option value="">All</option>
                      <option value="checked">Checked</option>
                      <option value="unchecked">Unchecked</option>
                    </select>
                  </div>
                )}
                <div>
                  <label className="form-label small text-secondary">From</label>
                  <input
                    type="date"
                    lang="en-GB"
                    className="form-control form-control-sm"
                    value={toISODateString(from)}
                    onChange={(e) => {
                      setFrom(toDDMMYYYYInputValue(e.target.value, ""));
                    }}
                  />
                </div>
                <div>
                  <label className="form-label small text-secondary">To</label>
                  <input
                    type="date"
                    lang="en-GB"
                    className="form-control form-control-sm"
                    value={toISODateString(to)}
                    onChange={(e) => {
                      setTo(toDDMMYYYYInputValue(e.target.value, ""));
                    }}
                  />
                </div>
              </div>
            </div>
            <div className="table-responsive qc-list-table-wrap">
              <table className="table table-striped table-hover align-middle om-table mb-0 qc-list-table">
                <thead className="table-primary">
                  {/* Column titles */}
                  <tr className="qc-list-heading-row">
                    <th>
                      <SortHeaderButton
                        label="PO"
                        isActive={sortBy === "order_id"}
                        direction={sortOrder}
                        onClick={() => handleSortColumn("order_id", "asc")}
                      />
                    </th>
                    <th>Vendor</th>
                    <th>Item</th>
                    <th>
                      <SortHeaderButton
                        label="Request Date"
                        isActive={sortBy === "request_date"}
                        direction={sortOrder}
                        onClick={() => handleSortColumn("request_date", "desc")}
                      />
                    </th>
                    <th>Last Inspected Date</th>
                    <th>Order Quantity</th>
                    {/* <th>Requested</th>
                    <th>Offered</th> */}
                    {/* <th>Last Inspection (O/C/P)</th> */}
                    <th>Inspection Status</th>
                    <th>QC Passed</th>
                    <th>Pending</th>
                    <th>Inspector</th>
                    {canManageCheckedStatus && <th className="text-center">Checked</th>}
                    {showActionColumn && <th className="qc-list-action-col">Actions</th>}
                  </tr>

                </thead>

                <tbody>
                  {loading ? (
                    <tr>
                      <td colSpan={tableColumnCount} className="text-center py-4">
                        Loading...
                      </td>
                    </tr>
                  ) : (
                    qcList.map((qc) => {
                      const hasAqlRequests = qc.request_type === "AQL" || qc.request_history?.some((request) => request.request_type === "AQL");
                      const pendingAlignmentInfo = getPendingAlignmentInfo(qc);
                      const hasAlignTarget =
                        Boolean(String(qc?.order?._id || "").trim()) &&
                        Boolean(
                          String(
                            qc?.order?.item?.item_code ||
                              qc?.item?.item_code ||
                              "",
                          ).trim(),
                        );
                      const canRaiseNewRequest =
                        canAlignQc &&
                        hasAlignTarget &&
                        pendingAlignmentInfo.pendingQty > 0;
                      const canShowTransferRequest =
                        canTransferRequest && canTransferLatestRequestToday(qc);

                      return (
                        <tr key={qc._id}>
                          {/* Prefer order.order_id if you populate order.
                              Vendor should come from order_meta now */}
                          <td
                            className={qc?._id ? "table-clickable" : undefined}
                            onClick={() => handleDetailsClick(qc)}
                            title={qc?._id ? "Open QC details" : undefined}
                          >
                            {qc?.order_meta?.order_id ||
                              qc?.order?.order_id ||
                              "N/A"}
                          </td>
                          <td>
                            {getOptionText(qc?.order_meta?.vendor || qc?.order?.vendor) || "N/A"}
                          </td>
                          <td>{qc?.item?.item_code || "N/A"}</td>
                          <td>{formatDateDDMMYYYY(qc?.request_date)}</td>
                          <td>{formatDateDDMMYYYY(qc?.last_inspected_date)}</td>
                          <td>{qc?.quantities?.client_demand ?? 0}</td>
                          {/* <td>{qc?.quantities?.quantity_requested ?? 0}</td>
                          <td>{toSafeNumber(qc?.last_inspection?.vendor_offered) ?? 0}</td> */}
                          {/* <td>
                            {qc?.last_inspection
                              ? `${toSafeNumber(qc.last_inspection.vendor_offered)} / ${toSafeNumber(qc.last_inspection.checked)} / ${toSafeNumber(qc.last_inspection.passed)}`
                              : "N/A"}
                          </td> */}
                          <td>
                            {renderInspectionStatus(qc)}
                            {qc.request_type === "AQL" && <span className="badge text-bg-info ms-1">AQL</span>}
                          </td>
                          <td>{toSafeNumber(hasAqlRequests ? qc?.quantities?.qc_passed : qc?.last_inspection?.passed) ?? 0}</td>
                          <td>
                            <span
                              className={[
                                "om-table-tooltip-trigger",
                                pendingAlignmentInfo.isAligned
                                  ? ""
                                  : "text-danger fw-semibold",
                              ]
                                .filter(Boolean)
                                .join(" ")}
                              data-tooltip={pendingAlignmentInfo.tooltip}
                              tabIndex={0}
                            >
                              {pendingAlignmentInfo.pendingQty}
                            </span>
                          </td>
                          <td>{qc?.inspector?.name || "N/A"}</td>
                          {canManageCheckedStatus && (
                            <td className="text-center">
                              <input
                                type="checkbox"
                                className="form-check-input"
                                checked={Boolean(qc?.checked?.checked_status)}
                                disabled={updatingCheckedIds.includes(String(qc?._id || ""))}
                                aria-label={`Mark QC ${qc?.order_meta?.order_id || ""} as checked`}
                                title="Update checked status"
                                onChange={(event) =>
                                  handleCheckedStatusChange(qc, event.target.checked)
                                }
                              />
                            </td>
                          )}
                          {showActionColumn && (
                            <td className="qc-list-action-col">
                              <div className="d-flex flex-column gap-2 qc-list-row-actions">
                                <button
                                  type="button"
                                  className="btn btn-outline-secondary btn-sm qc-list-action-btn"
                                  onClick={(e) => {
                                    e.preventDefault();
                                    handleDetailsClick(qc);
                                  }}
                                >
                                  See Details
                                </button>
                                {canRaiseNewRequest && (
                                  <button
                                    type="button"
                                    className="btn btn-outline-primary btn-sm qc-list-action-btn"
                                    onClick={(e) => {
                                      e.preventDefault();
                                      openAlignModal(qc);
                                    }}
                                  >
                                    Raise New Request
                                  </button>
                                )}
                                {canShowTransferRequest && (
                                  <button
                                    type="button"
                                    className="btn btn-outline-warning btn-sm qc-list-action-btn"
                                    onClick={(e) => {
                                      e.preventDefault();
                                      setTransferRequestQc(qc);
                                    }}
                                  >
                                    Transfer Request
                                  </button>
                                )}
                              </div>
                            </td>
                          )}
                        </tr>
                      );
                    })
                  )}

                  {!loading && qcList.length === 0 && (
                    <tr>
                      <td colSpan={tableColumnCount} className="text-center py-4">
                        No QC records found
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>

        <div className="d-flex justify-content-center align-items-center gap-3 mt-3">
          <button
            type="button"
            className="btn btn-outline-secondary btn-sm"
            disabled={page === 1 || loading}
            onClick={() => setPage(page - 1)}
          >
            Prev
          </button>
          <span className="small fw-semibold">
            Page {page} of {totalPages}
          </span>
          <button
            type="button"
            className="btn btn-outline-secondary btn-sm"
            disabled={page === totalPages || loading}
            onClick={() => setPage(page + 1)}
          >
            Next
          </button>
        </div>

        {transferRequestQc && (
          <TransferQcRequestModal
            qc={transferRequestQc}
            onClose={() => setTransferRequestQc(null)}
            onTransferred={() => {
              setTransferRequestQc(null);
              return fetchQC();
            }}
          />
        )}

        {alignContext?.order && (
          <AlignQCModal
            order={alignContext.order}
            initialInspector={alignContext.initialInspector}
            initialQuantityRequested={alignContext.initialQuantityRequested}
            initialRequestDate={alignContext.initialRequestDate}
            initialRequestType={alignContext.initialRequestType}
            openQuantity={alignContext.openQuantity}
            onClose={() => setAlignContext(null)}
            onSuccess={() => {
              setAlignContext(null);
              return fetchQC();
            }}
          />
        )}
      </div>
      {canManageQcFollowUps && <QcFollowUpFailures open={showQcFollowUps} onClose={() => setShowQcFollowUps(false)} />}
    </>
  );
};

export default QCPage;
