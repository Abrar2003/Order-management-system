import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import api from "../api/axios";
import { usePermissions } from "../auth/PermissionContext";
import Navbar from "../components/Navbar";
import ReportInfoBanner from "../components/ReportInfoBanner";
import SortHeaderButton from "../components/SortHeaderButton";
import {
  formatDateDDMMYYYY,
  getTodayDDMMYYYY,
  isValidDDMMYYYY,
  toDDMMYYYYInputValue,
  toISODateString,
} from "../utils/date";
import { formatCbm, formatPositiveCbm } from "../utils/cbm";
import { useRememberSearchParams } from "../hooks/useRememberSearchParams";
import { areSearchParamsEquivalent } from "../utils/searchParams";
import { exportElementToPdf } from "../services/pdfExport.service";
import "../App.css";

const DEFAULT_ALIGNED_SORT_BY = "request_date";
const DEFAULT_INSPECTION_SORT_BY = "inspection_date";

const normalizeQueryText = (value) => String(value || "").trim();
const getDefaultAlignedSortOrder = (sortBy) =>
  sortBy === "request_date" ? "desc" : "asc";
const getDefaultInspectionSortOrder = (sortBy) =>
  sortBy === "order_id" ? "asc" : "desc";

const parseAlignedSortBy = (value) => {
  const normalized = normalizeQueryText(value).toLowerCase();
  if (normalized === "vendor") return "vendor";
  if (
    normalized === "inspector_name"
    || normalized === "inspector"
    || normalized === "qc"
    || normalized === "qc_name"
  ) {
    return "inspector_name";
  }
  if (normalized === "order_id") return "order_id";
  if (normalized === "request_date") return "request_date";
  return DEFAULT_ALIGNED_SORT_BY;
};

const parseInspectionSortBy = (value) => {
  const normalized = normalizeQueryText(value).toLowerCase();
  if (normalized === "order_id") return "order_id";
  if (normalized === "inspection_date") return "inspection_date";
  return DEFAULT_INSPECTION_SORT_BY;
};

const parseSortOrder = (value, sortBy) => {
  const normalized = normalizeQueryText(value).toLowerCase();
  if (normalized === "asc" || normalized === "desc") return normalized;
  return sortBy === "inspection_date" || sortBy === "request_date"
    ? "desc"
    : "asc";
};

const normalizeInspectionStatus = (value) =>
  String(value || "").trim().toLowerCase();

const renderInspectionStatus = (value) => {
  const normalized = normalizeInspectionStatus(value);
  if (normalized === "rejected") {
    return <span className="text-danger fw-semibold">Rejected</span>;
  }
  if (normalized === "transfered" || normalized === "transferred") {
    return <span className="text-warning fw-semibold">Transferred</span>;
  }
  if (normalized === "goods not ready") {
    return <span className="text-danger fw-semibold">Goods Not Ready</span>;
  }
  if (normalized === "shifted for later") {
    return <span className="text-warning fw-semibold">Shifted for Later</span>;
  }
  if (normalized === "inspection done") {
    return <span className="text-success fw-semibold">Inspection Done</span>;
  }
  return <span className="text-danger fw-semibold">Pending</span>;
};

const getAlignedRequestRowClassName = (request) => {
  if (request?.request_pending_action) return "om-report-danger-row";
  const normalizedStatus = normalizeInspectionStatus(request?.inspection_status);
  if (normalizedStatus === "rejected") return "om-report-danger-row";
  if (normalizedStatus === "transfered" || normalizedStatus === "transferred") {
    return "weekly-summary-warning-row";
  }
  if (normalizedStatus === "goods not ready") return "weekly-summary-warning-row";
  if (normalizedStatus === "shifted for later") {
    return "weekly-summary-warning-row";
  }
  if (normalizedStatus === "inspection done") return "om-report-success-row";
  return "";
};

const renderResolvedCbm = (value) => formatPositiveCbm(value, "N/A");

const renderCbmOrNotAvailable = (value) => {
  if (value === null || value === undefined || value === "") return "N/A";
  return formatCbm(value);
};

const DailyReport = () => {
  const navigate = useNavigate();
  const { hasPermission } = usePermissions();
  const [searchParams, setSearchParams] = useSearchParams();
  useRememberSearchParams(searchParams, setSearchParams, "daily-report");
  const initialSelectedDate = toDDMMYYYYInputValue(
    normalizeQueryText(searchParams.get("date")),
    getTodayDDMMYYYY(),
  );
  const initialAlignedSortBy = parseAlignedSortBy(
    searchParams.get("aligned_sort_by"),
  );
  const initialAlignedSortOrder = parseSortOrder(
    searchParams.get("aligned_sort_order"),
    initialAlignedSortBy,
  );
  const initialInspectionSortBy = parseInspectionSortBy(
    searchParams.get("inspection_sort_by"),
  );
  const initialInspectionSortOrder = parseSortOrder(
    searchParams.get("inspection_sort_order"),
    initialInspectionSortBy,
  );
  const initialBrandFilter = normalizeQueryText(searchParams.get("brand"));
  const initialVendorFilter = normalizeQueryText(searchParams.get("vendor"));

  const [selectedDate, setSelectedDate] = useState(initialSelectedDate);
  const [brandFilter, setBrandFilter] = useState(initialBrandFilter);
  const [vendorFilter, setVendorFilter] = useState(initialVendorFilter);
  const [loading, setLoading] = useState(true);
  const [exportingPdf, setExportingPdf] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState("");
  const [syncMessage, setSyncMessage] = useState("");
  const [alignedSortBy, setAlignedSortBy] = useState(initialAlignedSortBy);
  const [alignedSortOrder, setAlignedSortOrder] = useState(initialAlignedSortOrder);
  const [inspectionSortBy, setInspectionSortBy] = useState(initialInspectionSortBy);
  const [inspectionSortOrder, setInspectionSortOrder] = useState(initialInspectionSortOrder);
  const [syncedQuery, setSyncedQuery] = useState(null);
  const reportRef = useRef(null);
  const [report, setReport] = useState({
    date: getTodayDDMMYYYY(),
    summary: {
      aligned_requests_count: 0,
      inspectors_count: 0,
      inspections_count: 0,
      total_inspected_quantity: 0,
      total_inspected_cbm: 0,
    },
    filters: {
      brand: "",
      vendor: "",
      brand_options: [],
      vendor_options: [],
    },
    aligned_requests: [],
    inspector_compiled: [],
  });

  const handleAlignedSort = (column, defaultDirection = "asc") => {
    if (alignedSortBy === column) {
      setAlignedSortOrder((prev) => (prev === "asc" ? "desc" : "asc"));
      return;
    }
    setAlignedSortBy(column);
    setAlignedSortOrder(defaultDirection);
  };

  const handleInspectionSort = (column, defaultDirection = "asc") => {
    if (inspectionSortBy === column) {
      setInspectionSortOrder((prev) => (prev === "asc" ? "desc" : "asc"));
      return;
    }
    setInspectionSortBy(column);
    setInspectionSortOrder(defaultDirection);
  };
  const canSyncDailyReport = hasPermission("inspections", "sync");

  const fetchDailyReport = useCallback(async () => {
    try {
      setLoading(true);
      setError("");
      setSyncMessage("");
      const reportDateIso = toISODateString(selectedDate);
      if (!reportDateIso || !isValidDDMMYYYY(selectedDate)) {
        setError("Report date must be in DD/MM/YYYY format.");
        setReport((prev) => ({
          ...prev,
          aligned_requests: [],
          inspector_compiled: [],
        }));
        return;
      }

      const res = await api.get("/qc/daily-report", {
        params: {
          date: reportDateIso,
          brand: brandFilter,
          vendor: vendorFilter,
          aligned_sort_by: alignedSortBy,
          aligned_sort_order: alignedSortOrder,
          inspection_sort_by: inspectionSortBy,
          inspection_sort_order: inspectionSortOrder,
        },
      });

      setReport({
        date: toDDMMYYYYInputValue(res?.data?.date || selectedDate, selectedDate),
        summary: res?.data?.summary || {
          aligned_requests_count: 0,
          inspectors_count: 0,
          inspections_count: 0,
          total_inspected_quantity: 0,
          total_inspected_cbm: 0,
        },
        filters: res?.data?.filters || {
          brand: brandFilter,
          vendor: vendorFilter,
          brand_options: [],
          vendor_options: [],
        },
        aligned_requests: Array.isArray(res?.data?.aligned_requests)
          ? res.data.aligned_requests
          : [],
        inspector_compiled: Array.isArray(res?.data?.inspector_compiled)
          ? res.data.inspector_compiled
          : [],
      });
      console.log("Fetched daily report:", res.data);
    } catch (err) {
      setError(err?.response?.data?.message || "Failed to load daily report.");
      setReport((prev) => ({
        ...prev,
        aligned_requests: [],
        inspector_compiled: [],
      }));
    } finally {
      setLoading(false);
    }
  }, [
    selectedDate,
    brandFilter,
    vendorFilter,
    alignedSortBy,
    alignedSortOrder,
    inspectionSortBy,
    inspectionSortOrder,
  ]);

  useEffect(() => {
    fetchDailyReport();
  }, [fetchDailyReport]);

  const handleSyncDailyReport = useCallback(async () => {
    const reportDateIso = toISODateString(selectedDate);
    if (!reportDateIso || !isValidDDMMYYYY(selectedDate)) {
      setError("Report date must be in DD/MM/YYYY format before syncing.");
      return;
    }

    const confirmed = window.confirm(
      "Sync request and inspection data for the currently selected daily report filters?",
    );
    if (!confirmed) return;

    try {
      setSyncing(true);
      setError("");
      setSyncMessage("");
      const response = await api.post("/qc/sync-inspections", {
        scope: "daily_report",
        date: reportDateIso,
        brand: brandFilter,
        vendor: vendorFilter,
      });
      const summary = response?.data?.summary || {};
      await fetchDailyReport();
      setSyncMessage(
        `Sync complete. Processed ${summary.processed ?? 0} inspection row(s), updated ${summary.updated_qcs ?? 0} QC record(s), ${summary.updated_request_history ?? 0} request history row(s).`,
      );
    } catch (syncError) {
      setError(
        syncError?.response?.data?.message ||
          syncError?.response?.data?.error ||
          "Failed to sync daily report data.",
      );
    } finally {
      setSyncing(false);
    }
  }, [brandFilter, fetchDailyReport, selectedDate, vendorFilter]);

  useEffect(() => {
    const currentQuery = searchParams.toString();
    if (syncedQuery === currentQuery) return;

    const nextSelectedDate = toDDMMYYYYInputValue(
      normalizeQueryText(searchParams.get("date")),
      getTodayDDMMYYYY(),
    );
    const nextAlignedSortBy = parseAlignedSortBy(
      searchParams.get("aligned_sort_by"),
    );
    const nextAlignedSortOrder = parseSortOrder(
      searchParams.get("aligned_sort_order"),
      nextAlignedSortBy,
    );
    const nextInspectionSortBy = parseInspectionSortBy(
      searchParams.get("inspection_sort_by"),
    );
    const nextInspectionSortOrder = parseSortOrder(
      searchParams.get("inspection_sort_order"),
      nextInspectionSortBy,
    );
    const nextBrandFilter = normalizeQueryText(searchParams.get("brand"));
    const nextVendorFilter = normalizeQueryText(searchParams.get("vendor"));

    setSelectedDate((prev) => (prev === nextSelectedDate ? prev : nextSelectedDate));
    setBrandFilter((prev) => (prev === nextBrandFilter ? prev : nextBrandFilter));
    setVendorFilter((prev) => (prev === nextVendorFilter ? prev : nextVendorFilter));
    setAlignedSortBy((prev) => (prev === nextAlignedSortBy ? prev : nextAlignedSortBy));
    setAlignedSortOrder((prev) => (prev === nextAlignedSortOrder ? prev : nextAlignedSortOrder));
    setInspectionSortBy((prev) => (prev === nextInspectionSortBy ? prev : nextInspectionSortBy));
    setInspectionSortOrder((prev) => (
      prev === nextInspectionSortOrder ? prev : nextInspectionSortOrder
    ));
    setSyncedQuery((prev) => (prev === currentQuery ? prev : currentQuery));
  }, [searchParams, syncedQuery]);

  useEffect(() => {
    const currentQuery = searchParams.toString();
    if (syncedQuery !== currentQuery) return;

    const next = new URLSearchParams();
    const dateValue = normalizeQueryText(selectedDate);

    if (dateValue) next.set("date", dateValue);
    if (normalizeQueryText(brandFilter)) next.set("brand", normalizeQueryText(brandFilter));
    if (normalizeQueryText(vendorFilter)) next.set("vendor", normalizeQueryText(vendorFilter));
    if (alignedSortBy !== DEFAULT_ALIGNED_SORT_BY) {
      next.set("aligned_sort_by", alignedSortBy);
    }
    if (alignedSortOrder !== getDefaultAlignedSortOrder(alignedSortBy)) {
      next.set("aligned_sort_order", alignedSortOrder);
    }
    if (inspectionSortBy !== DEFAULT_INSPECTION_SORT_BY) {
      next.set("inspection_sort_by", inspectionSortBy);
    }
    if (inspectionSortOrder !== getDefaultInspectionSortOrder(inspectionSortBy)) {
      next.set("inspection_sort_order", inspectionSortOrder);
    }

    if (!areSearchParamsEquivalent(next, searchParams)) {
      setSearchParams(next, { replace: true });
    }
  }, [
    alignedSortBy,
    alignedSortOrder,
    brandFilter,
    inspectionSortBy,
    inspectionSortOrder,
    searchParams,
    selectedDate,
    setSearchParams,
    syncedQuery,
    vendorFilter,
  ]);

  const summary = useMemo(
    () =>
      report?.summary || {
        aligned_requests_count: 0,
        inspectors_count: 0,
        inspections_count: 0,
        total_inspected_quantity: 0,
        total_inspected_cbm: 0,
      },
    [report?.summary],
  );
  const reportFilters = useMemo(
    () =>
      report?.filters || {
        brand: "",
        vendor: "",
        brand_options: [],
        vendor_options: [],
      },
    [report?.filters],
  );
  const totalRequestedCbm = report.aligned_requests.reduce(
    (total, request) => total + (request.requested_cbm_total ?? 0),
    0,
  );

  const handleExportPdf = useCallback(async () => {
    const hasReportData =
      report.aligned_requests.length > 0 || report.inspector_compiled.length > 0;
    if (!reportRef.current || loading || exportingPdf || !hasReportData) {
      return;
    }

    const confirmed = window.confirm(
      "Confirm export of this daily inspection report as PDF?",
    );
    if (!confirmed) return;

    try {
      setExportingPdf(true);
      await new Promise((resolve) => window.setTimeout(resolve, 0));
      const safeDate = String(toISODateString(report?.date) || "daily-inspection-report")
        .replace(/[^a-zA-Z0-9_-]/g, "_");
      await exportElementToPdf({
        element: reportRef.current,
        reportKey: "daily-inspection-report",
        filename: `daily-inspection-report-${safeDate}.pdf`,
        landscape: false,
        extraCss: `
          .pdf-report .daily-report-aql-badge {
            display: inline-block;
            padding: 0.25em 0.6em;
            border-radius: 0.375rem;
            background-color: #0dcaf0;
            color: #000;
            font-size: 0.75em;
            font-weight: 700;
          }
        `,
        repeatHeader: {
          title: "Daily Inspection Report",
          subtitle: `Report date: ${formatDateDDMMYYYY(report?.date)}`,
        },
      });
    } catch (err) {
      console.error("Daily inspection report export failed:", err);
      alert("Failed to export daily inspection report PDF.");
    } finally {
      setExportingPdf(false);
    }
  }, [
    exportingPdf,
    loading,
    report?.date,
    report.aligned_requests.length,
    report.inspector_compiled.length,
  ]);

  return (
    <>
      <Navbar />

      <div className="page-shell om-report-page py-3">
        <div className="d-flex justify-content-between align-items-center mb-3">
          <button
            type="button"
            className="btn btn-outline-secondary btn-sm"
            onClick={() => navigate(-1)}
          >
            Back
          </button>
          <h2 className="h4 mb-0">Daily Inspection Reports</h2>
          <button
            type="button"
            className="btn btn-outline-primary btn-sm"
            onClick={handleExportPdf}
            disabled={
              loading
              || exportingPdf
              || syncing
              || (
                report.aligned_requests.length === 0
                && report.inspector_compiled.length === 0
              )
            }
          >
            {exportingPdf ? "Exporting..." : "Export PDF"}
          </button>
        </div>

        <ReportInfoBanner
          description="Views daily inspection schedules, assignments, and results for a selected date."
          dataShown="Aligned request listings, inspector names, requested vs passed quantities, requested and inspected CBM, status, and remarks."
          howItWorks="Compiles inspection requests and inspector activities for the selected date. Filterable by brand and vendor, and sortable by date, PO, or inspector."
        />

        <div ref={reportRef}>
          <div className="card om-card mb-3">
            <div className="card-body d-flex flex-wrap gap-2 align-items-end">
            <div>
              <label className="form-label mb-1">Report Date</label>
              <input
                type="date"
                lang="en-GB"
                  className="form-control"
                  value={toISODateString(selectedDate)}
                  onChange={(e) =>
                    setSelectedDate(toDDMMYYYYInputValue(e.target.value, ""))
                  }
                />
              </div>
              <div>
                <label className="form-label mb-1">Brand</label>
                <select
                  className="form-select"
                  value={brandFilter}
                  onChange={(e) => setBrandFilter(e.target.value)}
                >
                  <option value="">All Brands</option>
                  {(Array.isArray(reportFilters.brand_options)
                    ? reportFilters.brand_options
                    : []).map((brand) => (
                    <option key={brand} value={brand}>
                      {brand}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="form-label mb-1">Vendor</label>
                <select
                  className="form-select"
                  value={vendorFilter}
                  onChange={(e) => setVendorFilter(e.target.value)}
                >
                  <option value="">All Vendors</option>
                  {(Array.isArray(reportFilters.vendor_options)
                    ? reportFilters.vendor_options
                    : []).map((vendor) => (
                    <option key={vendor} value={vendor}>
                      {vendor}
                    </option>
                  ))}
                </select>
              </div>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={fetchDailyReport}
                disabled={loading || syncing}
              >
                {loading ? "Loading..." : "Refresh"}
              </button>
              {canSyncDailyReport && (
                <button
                  type="button"
                  className="btn btn-outline-primary btn-sm"
                  onClick={handleSyncDailyReport}
                  disabled={loading || syncing}
                >
                  {syncing ? "Syncing..." : "Sync"}
                </button>
              )}
              <span className="om-summary-chip">Date: {formatDateDDMMYYYY(report?.date)}</span>
              <span className="om-summary-chip">
                Brand: {brandFilter || "all"}
              </span>
              <span className="om-summary-chip">
                Vendor: {vendorFilter || "all"}
              </span>
              <span className="om-summary-chip">
                Aligned Requests: {summary?.aligned_requests_count ?? 0}
              </span>
              <span className="om-summary-chip">
                Inspectors: {summary?.inspectors_count ?? 0}
              </span>
              <span className="om-summary-chip">
                Inspections: {summary?.inspections_count ?? 0}
              </span>
              <span className="om-summary-chip">
                Total Inspected Qty: {summary?.total_inspected_quantity ?? 0}
              </span>
              <span className="om-summary-chip">
                Total CBM: {formatCbm(summary?.total_inspected_cbm)}
              </span>
            </div>
          </div>

          {error && (
            <div className="alert alert-danger mb-3" role="alert">
              {error}
            </div>
          )}
          {syncMessage && (
            <div className="alert alert-success mb-3" role="status">
              {syncMessage}
            </div>
          )}

          <div className="card om-card mb-3">
            <div className="card-body p-0">
              <div className="px-3 py-2 border-bottom">
                <h3 className="h6 mb-0">Requests For Selected Date</h3>
              </div>
              <div className="table-responsive">
                <table className="table table-sm table-striped align-middle mb-0">
                  <thead>
                    <tr>
                      <th>
                        <SortHeaderButton
                          label="Request Date"
                          isActive={alignedSortBy === "request_date"}
                          direction={alignedSortOrder}
                          onClick={() => handleAlignedSort("request_date", "desc")}
                        />
                      </th>
                      <th>
                        <SortHeaderButton
                          label="Order ID"
                          isActive={alignedSortBy === "order_id"}
                          direction={alignedSortOrder}
                          onClick={() => handleAlignedSort("order_id", "asc")}
                        />
                      </th>
                      <th>Item</th>
                      <th>
                        <SortHeaderButton
                          label="Vendor"
                          isActive={alignedSortBy === "vendor"}
                          direction={alignedSortOrder}
                          onClick={() => handleAlignedSort("vendor", "asc")}
                        />
                      </th>
                      <th>Brand</th>
                      <th>
                        <SortHeaderButton
                          label="QC"
                          isActive={alignedSortBy === "inspector_name"}
                          direction={alignedSortOrder}
                          onClick={() => handleAlignedSort("inspector_name", "asc")}
                        />
                      </th>
                      <th>Requested</th>
                      <th>Passed</th>
                      <th>CBM</th>
                      <th>Requested CBM</th>
                      <th>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.aligned_requests.length === 0 && (
                      <tr>
                        <td colSpan="11" className="text-center py-3">
                          No requests found for the selected date.
                        </td>
                      </tr>
                    )}

                    {report.aligned_requests.map((request) => (
                      <tr
                        key={request.request_row_id || request.qc_id}
                        className={getAlignedRequestRowClassName(request)}
                        style={{ cursor: "pointer" }}
                        onClick={() => navigate(`/qc/${request.qc_id}`)}
                      >
                        <td>
                          <div>{formatDateDDMMYYYY(request.request_date)}</div>
                          {(request.is_inspection_done || request.goods_not_ready || request.is_rejected) && request.inspection_date && (
                            <div className="small text-secondary">
                              {request.inspection_date_label || "Inspection"}: {formatDateDDMMYYYY(request.inspection_date)}
                            </div>
                          )}
                        </td>
                        <td>{request.order_id || "N/A"}</td>
                        <td>
                          <div>{request.item_code || "N/A"}</div>
                          {normalizeInspectionStatus(request?.inspection_status) ===
                          "rejected" ? (
                            <div className="small fw-semibold text-danger">Rejected</div>
                          ) : null}
                          {request?.is_transferred ? (
                            <div className="small fw-semibold">Transferred</div>
                          ) : null}
                          {request?.goods_not_ready ? (
                            <div className="small fw-semibold">Goods Not Ready</div>
                          ) : null}
                          {normalizeInspectionStatus(request?.inspection_status) ===
                          "shifted for later" ? (
                            <div className="small fw-semibold">Shifted for Later</div>
                          ) : null}
                          {request?.transfer_note ? (
                            <div className="small">{request.transfer_note}</div>
                          ) : null}
                          {request?.rejection_reason ? (
                            <div className="small text-danger">{request.rejection_reason}</div>
                          ) : null}
                          {request?.goods_not_ready_reason ? (
                            <div className="small">{request.goods_not_ready_reason}</div>
                          ) : null}
                        </td>
                        <td>{request.vendor || "N/A"}</td>
                        <td>{request.brand || "N/A"}</td>
                        <td>{request?.inspector?.name || "Unassigned"}</td>
                        <td>{request.quantity_requested ?? 0}</td>
                        <td>{request.quantity_passed ?? 0}</td>
                        <td>{renderCbmOrNotAvailable(request.report_cbm_per_unit)}</td>
                        <td>{renderCbmOrNotAvailable(request.requested_cbm_total)}</td>
                        <td>
                          {renderInspectionStatus(request.inspection_status)}
                          {request.request_type === "AQL" && (
                            <div className="mt-1">
                              <span className="badge text-bg-info daily-report-aql-badge">AQL</span>
                            </div>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="fw-semibold">
                      <th scope="row" colSpan="9" className="text-end">
                        Total Requested CBM
                      </th>
                      <td>{formatCbm(totalRequestedCbm)}</td>
                      <td />
                    </tr>
                  </tfoot>
                </table>
              </div>
            </div>
          </div>

          <div className="d-grid gap-3">
            {report.inspector_compiled.length === 0 ? (
              <div className="card om-card">
                <div className="card-body text-secondary">
                  No inspection activity found for this date.
                </div>
              </div>
            ) : (
              report.inspector_compiled.map((entry) => (
                <div className="card om-card" key={entry?.inspector?._id || entry?.inspector?.name}>
                  <div className="card-body p-0">
                    <div className="px-3 py-2 border-bottom d-flex flex-wrap gap-2">
                      <span className="fw-semibold">
                        Inspector: {entry?.inspector?.name || "Unassigned"}
                      </span>
                      <span className="om-summary-chip">
                        Total Inspected Qty: {entry?.total_inspected_quantity ?? 0}
                      </span>
                      <span className="om-summary-chip">
                        Inspections: {entry?.inspections_count ?? 0}
                      </span>
                    </div>

                    <div className="table-responsive">
                      <table className="table table-sm table-striped align-middle mb-0">
                        <thead>
                          <tr>
                            <th>
                              <SortHeaderButton
                                label="Date"
                                isActive={inspectionSortBy === "inspection_date"}
                                direction={inspectionSortOrder}
                                onClick={() => handleInspectionSort("inspection_date", "desc")}
                              />
                            </th>
                            <th>
                              <SortHeaderButton
                                label="Order ID"
                                isActive={inspectionSortBy === "order_id"}
                                direction={inspectionSortOrder}
                                onClick={() => handleInspectionSort("order_id", "asc")}
                              />
                            </th>
                            <th>Item</th>
                            <th>Vendor</th>
                            <th>Brand</th>
                            <th>Requested</th>
                            <th>Inspected</th>
                            <th>Passed</th>
                            <th>Inspected/PIS CBM</th>
                            <th>Inspected/PIS CBM Total</th>
                            <th>Remarks</th>
                          </tr>
                        </thead>
                        <tbody>
                          {(entry?.inspections || []).map((inspection) => (
                            <tr
                              key={inspection.inspection_id}
                              className={
                                inspection?.is_rejected
                                  ? "om-report-danger-row"
                                  : inspection?.goods_not_ready ||
                                      inspection?.is_transferred ||
                                      normalizeInspectionStatus(
                                        inspection?.inspection_status,
                                      ) === "shifted for later"
                                    ? "weekly-summary-warning-row"
                                    : ""
                              }
                            >
                              <td>{formatDateDDMMYYYY(inspection.inspection_date)}</td>
                              <td>{inspection.order_id || "N/A"}</td>
                              <td>
                                <div>{inspection.item_code || "N/A"}</div>
                                {inspection?.is_rejected ? (
                                  <div className="small fw-semibold text-danger">Rejected</div>
                                ) : null}
                                {inspection?.is_transferred ? (
                                  <div className="small fw-semibold">Transferred</div>
                                ) : null}
                                {inspection?.goods_not_ready ? (
                                  <div className="small fw-semibold">Goods Not Ready</div>
                                ) : null}
                                {normalizeInspectionStatus(
                                  inspection?.inspection_status,
                                ) === "shifted for later" ? (
                                  <div className="small fw-semibold">
                                    Shifted for Later
                                  </div>
                                ) : null}
                              </td>
                              <td>{inspection.vendor || "N/A"}</td>
                              <td>{inspection.brand || "N/A"}</td>
                              <td>{inspection.vendor_requested ?? 0}</td>
                              <td>{inspection.inspected_quantity ?? 0}</td>
                              <td>{inspection.passed_quantity ?? 0}</td>
                              <td>{renderResolvedCbm(inspection?.report_cbm_per_unit)}</td>
                              <td>{renderCbmOrNotAvailable(inspection?.report_cbm_total)}</td>
                              <td>
                                {inspection?.remarks
                                  || inspection?.transfer_note
                                  || inspection?.goods_not_ready_reason
                                  || "None"}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </>
  );
};

export default DailyReport;
