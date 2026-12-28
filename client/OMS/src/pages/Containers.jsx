import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import api from "../api/axios";
import Navbar from "../components/Navbar";
import ContainerDocumentUpdateFields from "../components/ContainerDocumentUpdateFields";
import ContainerDocumentLinks from "../components/ContainerDocumentLinks";
import SortHeaderButton from "../components/SortHeaderButton";
import {
  getNextClientSortState,
  sortClientRows,
} from "../utils/clientSort";
import { formatDateDDMMYYYY, getTodayISODate, toISODateString } from "../utils/date";
import { downloadPdfResponse } from "../services/pdfExport.service";
import { useRememberSearchParams } from "../hooks/useRememberSearchParams";
import { areSearchParamsEquivalent } from "../utils/searchParams";
import { validateContainerDocuments, withContainerDocuments } from "../utils/containerDocuments";
import { getUserFromToken } from "../auth/auth.service";
import { hasShipmentEditRole, isQcOnlyUserRole, isViewerRole } from "../auth/permissions";
import { usePermissions } from "../auth/PermissionContext";
import "../App.css";

const normalizeSearchParam = (value) => String(value || "").trim();

const normalizeFilterParam = (value, fallback = "all") => {
  const cleaned = String(value || "").trim();
  if (!cleaned) return fallback;
  return cleaned;
};

const normalizeDateParam = (value) => toISODateString(value) || "";

const DATE_TYPES = [
  { value: "shipping_date", label: "Shipping Date" },
  { value: "etd", label: "ETD" },
  { value: "eta", label: "ETA" },
];

const normalizeDateType = (value) =>
  DATE_TYPES.find((type) => type.value === String(value || "").trim().toLowerCase())?.value || "shipping_date";

const CHECKED_STATUS_SORT_ORDER = {
  Checked: 0,
  "Partially Checked": 1,
  "Checking Pending": 2,
};

const CHECKED_STATUS_SUMMARY_FILTERS = [
  {
    label: "Checked",
    value: "checked",
    summaryKey: "checked",
  },
  {
    label: "Partially Checked",
    value: "partially checked",
    summaryKey: "partially_checked",
  },
  {
    label: "Checking Pending",
    value: "checking pending",
    summaryKey: "checking_pending",
  },
];

const getCheckedStatusClassName = (status) => {
  if (status === "Checked") return "text-success fw-semibold";
  if (status === "Partially Checked") return "text-warning fw-semibold";
  return "text-secondary fw-semibold";
};

function ContainerEudrStatus({ row }) {
  if (row.eudr_status === "not_applicable") return "NA";
  const chain = row.eudr_chain;
  if (chain) {
    const base = import.meta.env.VITE_EUDR_V2_URL || "/eudr-tool/";
    const params = new URLSearchParams(
      chain.chain_id ? { chain: chain.chain_id } : { container: chain.container_key },
    );
    return (
      <a
        className="container-eudr-chain-link fw-semibold"
        href={base.replace(/\/$/, "") + "/api/auth/launch?" + params}
        onClick={(event) => event.stopPropagation()}
      >
        {chain.status === "linked" ? "EUDR proofs linked" : "EUDR chain started"}
      </a>
    );
  }
  if (row.eudr_status === "required") return <span className="container-eudr-required fw-semibold">EUDR required</span>;
  if (row.eudr_status === "needs_hsn_review") return "Needs HSN review";
  return row.eudr_status === "not_required" ? "Not required" : "—";
}

const Containers = () => {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  useRememberSearchParams(searchParams, setSearchParams, "containers-list");
  const user = getUserFromToken();
  const { hasPermission, role: permissionRole } = usePermissions();
  const canAccessBulkShipping =
    !isQcOnlyUserRole(user?.role) &&
    !isViewerRole(permissionRole || user?.role) &&
    (hasPermission("containers", "edit") || hasPermission("containers", "manage"));
  const canUpdateContainers =
    hasPermission("containers", "edit") ||
    hasPermission("shipments", "edit") ||
    hasShipmentEditRole(user?.role);

  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [chainLookupUnavailable, setChainLookupUnavailable] = useState(false);
  const [success, setSuccess] = useState("");
  const [containerSearch, setContainerSearch] = useState(() =>
    normalizeSearchParam(searchParams.get("container")),
  );
  const [draftContainerSearch, setDraftContainerSearch] = useState(() =>
    normalizeSearchParam(searchParams.get("container")),
  );
  const [vendorFilter, setVendorFilter] = useState(() =>
    normalizeFilterParam(searchParams.get("vendor"), "all"),
  );
  const [draftVendorFilter, setDraftVendorFilter] = useState(() =>
    normalizeFilterParam(searchParams.get("vendor"), "all"),
  );
  const [brandFilter, setBrandFilter] = useState(() =>
    normalizeFilterParam(searchParams.get("brand"), "all"),
  );
  const [draftBrandFilter, setDraftBrandFilter] = useState(() =>
    normalizeFilterParam(searchParams.get("brand"), "all"),
  );
  const [countryFilter, setCountryFilter] = useState(() =>
    normalizeFilterParam(searchParams.get("country")),
  );
  const [draftCountryFilter, setDraftCountryFilter] = useState(countryFilter);
  const [checkedStatusFilter, setCheckedStatusFilter] = useState(() =>
    normalizeFilterParam(searchParams.get("checked_status"), "all"),
  );
  const [draftCheckedStatusFilter, setDraftCheckedStatusFilter] = useState(() =>
    normalizeFilterParam(searchParams.get("checked_status"), "all"),
  );
  const [dateTypeFilter, setDateTypeFilter] = useState(() =>
    normalizeDateType(searchParams.get("date_type")),
  );
  const [draftDateTypeFilter, setDraftDateTypeFilter] = useState(dateTypeFilter);
  const [fromDateFilter, setFromDateFilter] = useState(() =>
    normalizeDateParam(searchParams.get("from_date") || searchParams.get("fromDate")),
  );
  const [draftFromDateFilter, setDraftFromDateFilter] = useState(() =>
    normalizeDateParam(searchParams.get("from_date") || searchParams.get("fromDate")),
  );
  const [toDateFilter, setToDateFilter] = useState(() =>
    normalizeDateParam(searchParams.get("to_date") || searchParams.get("toDate")),
  );
  const [draftToDateFilter, setDraftToDateFilter] = useState(() =>
    normalizeDateParam(searchParams.get("to_date") || searchParams.get("toDate")),
  );
  const [summary, setSummary] = useState({ total: 0 });
  const [syncedQuery, setSyncedQuery] = useState(null);
  const [filterOptions, setFilterOptions] = useState({
    brands: [],
    weeklyReportBrands: [],
    vendors: [],
    countries: [],
    containers: [],
  });
  const [sortBy, setSortBy] = useState("shippingEtd");
  const [sortOrder, setSortOrder] = useState("asc");
  const [expandedContainer, setExpandedContainer] = useState(null);
  const columnCount = canUpdateContainers ? 12 : 11;
  const [selectedContainer, setSelectedContainer] = useState(null);
  const [documentSelections, setDocumentSelections] = useState({});
  const [containerUpdateError, setContainerUpdateError] = useState("");
  const [containerUpdate, setContainerUpdate] = useState({
    container: "",
    invoice_number: "",
    stuffing_date: "",
    shipping_ETD: "",
    shipping_ETA: "",
  });
  const [updatingContainer, setUpdatingContainer] = useState(false);
  const [reportDate, setReportDate] = useState(getTodayISODate);
  const [reportBrands, setReportBrands] = useState([]);
  const [exportingReport, setExportingReport] = useState(false);
  const [exportingContainers, setExportingContainers] = useState("");
  const latestRequest = useRef(0);

  const appliedFilters = useMemo(() => ({
    container: containerSearch,
    vendor: vendorFilter,
    brand: brandFilter,
    country: countryFilter,
    checked_status: checkedStatusFilter,
    date_type: dateTypeFilter,
    from_date: fromDateFilter,
    to_date: toDateFilter,
  }), [brandFilter, checkedStatusFilter, containerSearch, countryFilter, dateTypeFilter, fromDateFilter, toDateFilter, vendorFilter]);

  const exportContainers = async (format) => {
    setExportingContainers(format);
    setError("");
    try {
      const response = await api.get(format === "pdf" ? "/orders/containers/export/pdf" : "/orders/containers/export", {
        params: appliedFilters,
        responseType: "blob",
      });
      if (format === "pdf") {
        downloadPdfResponse(response, `container-filtered-report-${getTodayISODate()}.pdf`);
        return;
      }
      const url = window.URL.createObjectURL(response.data);
      const link = document.createElement("a");
      link.href = url;
      link.download = `containers-${getTodayISODate()}.xlsx`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.URL.revokeObjectURL(url);
    } catch {
      setError("Failed to export the filtered containers. Please try again.");
    } finally {
      setExportingContainers("");
    }
  };

  const exportWeeklyReport = async (event) => {
    event.preventDefault();
    setExportingReport(true);
    setError("");
    try {
      const params = new URLSearchParams({ date: reportDate });
      reportBrands.forEach((brand) => params.append("brand", brand));
      const response = await api.get("/orders/containers/weekly-report", {
        params,
        responseType: "blob",
      });
      downloadPdfResponse(response, `container-shipment-report-${reportDate}.pdf`);
    } catch {
      setError("Failed to export the weekly container report. Please try again.");
    } finally {
      setExportingReport(false);
    }
  };

  const fetchContainers = useCallback(async () => {
    const requestId = ++latestRequest.current;
    try {
      setLoading(true);
      setError("");
      setChainLookupUnavailable(false);

      const response = await api.get("/orders/containers", {
        params: {
          ...appliedFilters,
          include_item_details: true,
          include_eudr_status: true,
        },
      });

      if (requestId !== latestRequest.current) return;
      setRows(Array.isArray(response?.data?.data) ? response.data.data : []);
      setChainLookupUnavailable(response?.data?.eudr_chain_lookup_unavailable === true);
      setSummary(response?.data?.summary || { total: 0 });
      setFilterOptions({
        brands: Array.isArray(response?.data?.filters?.brands)
          ? response.data.filters.brands
          : [],
        weeklyReportBrands: Array.isArray(response?.data?.filters?.weekly_report_brands)
          ? response.data.filters.weekly_report_brands
          : [],
        vendors: Array.isArray(response?.data?.filters?.vendors)
          ? response.data.filters.vendors
          : [],
        countries: Array.isArray(response?.data?.filters?.countries)
          ? response.data.filters.countries
          : [],
        containers: Array.isArray(response?.data?.filters?.containers)
          ? response.data.filters.containers
          : [],
      });
    } catch (err) {
      if (requestId !== latestRequest.current) return;
      setError(err?.response?.data?.message || "Failed to load containers.");
      setRows([]);
      setSummary({ total: 0 });
      setFilterOptions({
        brands: [],
        weeklyReportBrands: [],
        vendors: [],
        countries: [],
        containers: [],
      });
    } finally {
      if (requestId === latestRequest.current) setLoading(false);
    }
  }, [appliedFilters]);

  useEffect(() => {
    fetchContainers();
  }, [fetchContainers]);

  useEffect(() => {
    const currentQuery = searchParams.toString();
    const nextContainerSearch = normalizeSearchParam(searchParams.get("container"));
    const nextVendorFilter = normalizeFilterParam(searchParams.get("vendor"), "all");
    const nextBrandFilter = normalizeFilterParam(searchParams.get("brand"), "all");
    const nextCountryFilter = normalizeFilterParam(searchParams.get("country"));
    const nextCheckedStatusFilter = normalizeFilterParam(searchParams.get("checked_status"), "all");
    const nextDateTypeFilter = normalizeDateType(searchParams.get("date_type"));
    const nextFromDateFilter = normalizeDateParam(
      searchParams.get("from_date") || searchParams.get("fromDate"),
    );
    const nextToDateFilter = normalizeDateParam(
      searchParams.get("to_date") || searchParams.get("toDate"),
    );

    setContainerSearch((prev) =>
      prev === nextContainerSearch ? prev : nextContainerSearch,
    );
    setDraftContainerSearch((prev) =>
      prev === nextContainerSearch ? prev : nextContainerSearch,
    );
    setVendorFilter((prev) =>
      prev === nextVendorFilter ? prev : nextVendorFilter,
    );
    setDraftVendorFilter((prev) =>
      prev === nextVendorFilter ? prev : nextVendorFilter,
    );
    setBrandFilter((prev) =>
      prev === nextBrandFilter ? prev : nextBrandFilter,
    );
    setDraftBrandFilter((prev) =>
      prev === nextBrandFilter ? prev : nextBrandFilter,
    );
    setCountryFilter(nextCountryFilter);
    setDraftCountryFilter(nextCountryFilter);
    setCheckedStatusFilter((prev) =>
      prev === nextCheckedStatusFilter ? prev : nextCheckedStatusFilter,
    );
    setDraftCheckedStatusFilter((prev) =>
      prev === nextCheckedStatusFilter ? prev : nextCheckedStatusFilter,
    );
    setDateTypeFilter(nextDateTypeFilter);
    setDraftDateTypeFilter(nextDateTypeFilter);
    setFromDateFilter((prev) =>
      prev === nextFromDateFilter ? prev : nextFromDateFilter,
    );
    setDraftFromDateFilter((prev) =>
      prev === nextFromDateFilter ? prev : nextFromDateFilter,
    );
    setToDateFilter((prev) =>
      prev === nextToDateFilter ? prev : nextToDateFilter,
    );
    setDraftToDateFilter((prev) =>
      prev === nextToDateFilter ? prev : nextToDateFilter,
    );
    setSyncedQuery((prev) => (prev === currentQuery ? prev : currentQuery));
  }, [searchParams]);

  useEffect(() => {
    const currentQuery = searchParams.toString();
    if (syncedQuery !== currentQuery) return;

    const next = new URLSearchParams();
    const containerValue = normalizeSearchParam(containerSearch);

    if (containerValue) next.set("container", containerValue);
    if (vendorFilter && vendorFilter !== "all") next.set("vendor", vendorFilter);
    if (brandFilter && brandFilter !== "all") next.set("brand", brandFilter);
    if (countryFilter !== "all") next.set("country", countryFilter);
    if (checkedStatusFilter && checkedStatusFilter !== "all") next.set("checked_status", checkedStatusFilter);
    if (dateTypeFilter !== "shipping_date") next.set("date_type", dateTypeFilter);
    if (fromDateFilter) next.set("from_date", fromDateFilter);
    if (toDateFilter) next.set("to_date", toDateFilter);

    if (!areSearchParamsEquivalent(next, searchParams)) {
      setSearchParams(next, { replace: true });
    }
  }, [
    brandFilter,
    checkedStatusFilter,
    containerSearch,
    countryFilter,
    dateTypeFilter,
    fromDateFilter,
    searchParams,
    setSearchParams,
    syncedQuery,
    toDateFilter,
    vendorFilter,
  ]);

  const handleOpenShipments = useCallback(
    (containerNumber) => {
      const normalizedContainer = String(containerNumber || "").trim();
      if (!normalizedContainer) return;

      navigate({
        pathname: "/shipments",
        search: `?container=${encodeURIComponent(normalizedContainer)}`,
      });
    },
    [navigate],
  );

  const handleOpenContainerUpdate = useCallback((row) => {
    setSelectedContainer(row);
    setDocumentSelections({});
    setContainerUpdateError("");
    setContainerUpdate({
      container: String(row?.container || "").trim(),
      invoice_number: String(row?.invoice_number || "").trim(),
      stuffing_date: toISODateString(row?.common_shipping_date),
      shipping_ETD: toISODateString(row?.shipping_ETD),
      shipping_ETA: toISODateString(row?.shipping_ETA),
    });
  }, []);

  const handleUpdateContainer = async (event) => {
    event.preventDefault();
    const currentContainer = String(selectedContainer?.container || "").trim();
    const nextContainer = String(containerUpdate.container || "").trim();
    if (!currentContainer || !nextContainer) return;

    const selections = Object.entries(documentSelections).filter(([, selection]) => selection);
    const documentFiles = Object.fromEntries(selections.map(([field, { file }]) => [field, file]));
    const documentError = validateContainerDocuments(documentFiles);
    if (documentError) {
      setContainerUpdateError(documentError);
      return;
    }

    const payload = {
      current_container: currentContainer,
      container: nextContainer,
    };
    ["invoice_number", "stuffing_date", "shipping_ETD", "shipping_ETA"].forEach(
      (field) => {
        const value = String(containerUpdate[field] || "").trim();
        if (value) payload[field] = value;
      },
    );
    const replacements = Object.fromEntries(selections.flatMap(([field, { replacement }]) => {
      if (!replacement) return [];
      const { id, version, shipment_key } = replacement;
      return [[field, { id, version, shipment_key }]];
    }));
    if (Object.keys(replacements).length) payload.document_replacements = JSON.stringify(replacements);

    try {
      setUpdatingContainer(true);
      setError("");
      setSuccess("");
      setContainerUpdateError("");
      const response = await api.patch("/orders/containers/update", withContainerDocuments(payload, documentFiles));
      setSuccess(response?.data?.message || "Container updated successfully.");
      setSelectedContainer(null);
      await fetchContainers();
    } catch (err) {
      setContainerUpdateError(err?.response?.data?.message || "Failed to update container.");
    } finally {
      setUpdatingContainer(false);
    }
  };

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

  const handleApplyFilters = (event) => {
    event?.preventDefault();
    setContainerSearch(normalizeSearchParam(draftContainerSearch));
    setVendorFilter(normalizeFilterParam(draftVendorFilter, "all"));
    setBrandFilter(normalizeFilterParam(draftBrandFilter, "all"));
    setCountryFilter(normalizeFilterParam(draftCountryFilter));
    setCheckedStatusFilter(normalizeFilterParam(draftCheckedStatusFilter, "all"));
    setDateTypeFilter(draftDateTypeFilter);
    setFromDateFilter(normalizeDateParam(draftFromDateFilter));
    setToDateFilter(normalizeDateParam(draftToDateFilter));
  };

  const handleClearFilters = () => {
    setDraftContainerSearch("");
    setDraftVendorFilter("all");
    setDraftBrandFilter("all");
    setDraftCountryFilter("all");
    setDraftCheckedStatusFilter("all");
    setDraftDateTypeFilter("shipping_date");
    setDraftFromDateFilter("");
    setDraftToDateFilter("");
    setContainerSearch("");
    setVendorFilter("all");
    setBrandFilter("all");
    setCountryFilter("all");
    setCheckedStatusFilter("all");
    setDateTypeFilter("shipping_date");
    setFromDateFilter("");
    setToDateFilter("");
  };

  const handleSummaryStatusFilter = useCallback((statusValue) => {
    const nextStatus = normalizeFilterParam(statusValue, "all");

    setDraftCheckedStatusFilter(nextStatus);
    setCheckedStatusFilter(nextStatus);
  }, []);

  const sortedRows = useMemo(
    () =>
      sortClientRows(rows, {
        sortBy,
        sortOrder,
        blankLast: sortBy === "shippingEtd",
        getSortValue: (row, column) => {
          if (column === "container") return row?.container;
          if (column === "brand") return row?.brand;
          if (column === "vendor") return row?.vendor;
          if (column === "shippingDate") return new Date(row?.shipping_date || 0).getTime();
          if (column === "shippingEtd") return row?.shipping_ETD;
          if (column === "shippingEta") return new Date(row?.shipping_ETA || 0).getTime();
          if (column === "checkedStatus") {
            return CHECKED_STATUS_SORT_ORDER[row?.checked_status] ?? 99;
          }
          if (column === "itemCount") return Number(row?.item_count || 0);
          if (column === "totalCbm") return Number(row?.total_cbm || 0);
          return "";
        },
      }),
    [rows, sortBy, sortOrder],
  );

  return (
    <>
      <Navbar />

      <div className="page-shell py-3 containers-page-shell">
        <div className="d-flex justify-content-between align-items-center mb-3">
          <button
            type="button"
            className="btn btn-outline-secondary btn-sm"
            onClick={() => navigate(-1)}
          >
            Back
          </button>
          <h2 className="h4 mb-0">Containers</h2>
          <div className="d-flex flex-wrap justify-content-end gap-2">
            {canAccessBulkShipping && (
              <Link className="btn btn-outline-primary btn-sm" to="/container">
                Bulk Shipping
              </Link>
            )}
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={fetchContainers}
              disabled={loading}
            >
              {loading ? "Loading..." : "Refresh"}
            </button>
          </div>
        </div>

        <div className="card om-card mb-3">
          <div className="card-body">
            <form className="containers-filters" onSubmit={handleApplyFilters}>
              <div className="containers-filter-fields">
                <div>
                  <label className="form-label" htmlFor="containers-page-search">Container</label>
                  <input
                    id="containers-page-search"
                    type="text"
                    className="form-control"
                    value={draftContainerSearch}
                    list="containers-page-container-options"
                    onChange={(event) => setDraftContainerSearch(event.target.value)}
                    placeholder="Enter container number"
                  />
                  <datalist id="containers-page-container-options">
                    {filterOptions.containers.map((containerValue) => (
                      <option key={containerValue} value={containerValue} />
                    ))}
                  </datalist>
                </div>
                <div>
                  <label className="form-label" htmlFor="containers-page-vendor">Vendor</label>
                  <select
                    id="containers-page-vendor"
                    className="form-select"
                    value={draftVendorFilter}
                    onChange={(event) => setDraftVendorFilter(event.target.value)}
                  >
                    <option value="all">All Vendors</option>
                    {filterOptions.vendors.map((vendor) => (
                      <option key={vendor} value={vendor}>
                        {vendor}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="form-label" htmlFor="containers-page-brand">Brand</label>
                  <select
                    id="containers-page-brand"
                    className="form-select"
                    value={draftBrandFilter}
                    onChange={(event) => setDraftBrandFilter(event.target.value)}
                  >
                    <option value="all">All Brands</option>
                    {filterOptions.brands.map((brand) => (
                      <option key={brand} value={brand}>
                        {brand}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="form-label" htmlFor="containers-page-country">Country</label>
                  <select
                    id="containers-page-country"
                    className="form-select"
                    value={draftCountryFilter}
                    onChange={(event) => setDraftCountryFilter(event.target.value)}
                  >
                    <option value="all">All Countries</option>
                    {draftCountryFilter !== "all" && !filterOptions.countries.includes(draftCountryFilter) && (
                      <option value={draftCountryFilter}>{draftCountryFilter}</option>
                    )}
                    {filterOptions.countries.map((country) => (
                      <option key={country} value={country}>{country}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="form-label" htmlFor="containers-page-checked-status">Checked Status</label>
                  <select
                    id="containers-page-checked-status"
                    className="form-select"
                    value={draftCheckedStatusFilter}
                    onChange={(event) => setDraftCheckedStatusFilter(event.target.value)}
                  >
                    <option value="all">All Statuses</option>
                    <option value="checked">Checked</option>
                    <option value="partially checked">Partially Checked</option>
                    <option value="checking pending">Checking Pending</option>
                  </select>
                </div>
              </div>
              <div className="containers-date-toolbar">
                <fieldset className="containers-date-field">
                  <legend className="form-label">Filter dates by</legend>
                  <div className="containers-date-switch">
                    {DATE_TYPES.map(({ value, label }) => (
                      <Fragment key={value}>
                        <input
                          type="radio"
                          name="container-date-type"
                          className="btn-check"
                          id={`containers-date-type-${value}`}
                          value={value}
                          checked={draftDateTypeFilter === value}
                          onChange={() => setDraftDateTypeFilter(value)}
                        />
                        <label className="btn btn-outline-primary" htmlFor={`containers-date-type-${value}`}>{label}</label>
                      </Fragment>
                    ))}
                  </div>
                </fieldset>
                <div>
                  <label className="form-label" htmlFor="containers-page-from-date">From Date</label>
                  <input
                    id="containers-page-from-date"
                    type="date"
                    className="form-control"
                    max={draftToDateFilter || undefined}
                    value={draftFromDateFilter}
                    onChange={(event) =>
                      setDraftFromDateFilter(normalizeDateParam(event.target.value))
                    }
                  />
                </div>
                <div>
                  <label className="form-label" htmlFor="containers-page-to-date">To Date</label>
                  <input
                    id="containers-page-to-date"
                    type="date"
                    className="form-control"
                    min={draftFromDateFilter || undefined}
                    value={draftToDateFilter}
                    onChange={(event) =>
                      setDraftToDateFilter(normalizeDateParam(event.target.value))
                    }
                  />
                </div>
                <div className="containers-filter-actions">
                  <button type="submit" className="btn btn-primary">
                    Apply
                  </button>
                  <button
                    type="button"
                    className="btn btn-outline-secondary"
                    onClick={handleClearFilters}
                  >
                    Clear
                  </button>
                  <button
                    type="button"
                    className="btn btn-outline-primary containers-export-button"
                    onClick={() => exportContainers("xlsx")}
                    title="Export the applied filters to Excel"
                    disabled={loading || Boolean(exportingContainers)}
                  >
                    {exportingContainers === "xlsx" ? "Exporting…" : "Export XLSX"}
                  </button>
                  <button
                    type="button"
                    className="btn btn-outline-primary containers-export-button"
                    onClick={() => exportContainers("pdf")}
                    title="Export the applied filters as a PDF report"
                    disabled={loading || Boolean(exportingContainers)}
                  >
                    {exportingContainers === "pdf" ? "Exporting…" : "Export PDF"}
                  </button>
                </div>
              </div>
            </form>
            <form className="containers-weekly-report mt-3 pt-3 border-top" onSubmit={exportWeeklyReport}>
              <h3 className="h6 mb-0">Weekly ETA report</h3>
              <div className="dropdown">
                <label className="form-label" htmlFor="container-report-brands">Brand</label>
                <button
                  id="container-report-brands"
                  type="button"
                  className="form-select packed-goods-filter-trigger"
                  data-bs-toggle="dropdown"
                  data-bs-auto-close="outside"
                  aria-expanded="false"
                  title={reportBrands.join(", ") || "All Brands"}
                >
                  {reportBrands.length === 0 ? "All Brands" : `${reportBrands.length} selected`}
                </button>
                <ul className="dropdown-menu packed-goods-filter-menu shadow" aria-labelledby="container-report-brands">
                  <li>
                    <label className="packed-goods-filter-option">
                      <input type="checkbox" className="form-check-input" checked={reportBrands.length === 0} onChange={() => setReportBrands([])} />
                      <span className="packed-goods-filter-option-label">All Brands</span>
                    </label>
                  </li>
                  {filterOptions.weeklyReportBrands.map((brand) => (
                    <li key={brand}>
                      <label className="packed-goods-filter-option">
                        <input
                          type="checkbox"
                          className="form-check-input"
                          checked={reportBrands.includes(brand)}
                          onChange={(event) => {
                            const { checked } = event.target;
                            setReportBrands((current) => checked
                              ? [...current, brand]
                              : current.filter((selected) => selected !== brand));
                          }}
                        />
                        <span className="packed-goods-filter-option-label">{brand}</span>
                      </label>
                    </li>
                  ))}
                </ul>
              </div>
              <div>
                <label className="form-label" htmlFor="container-report-date">
                  ETA week (Monday to Sunday)
                </label>
                <input
                  id="container-report-date"
                  type="date"
                  className="form-control"
                  title="Choose any date in the ETA week to export"
                  value={reportDate}
                  onChange={(event) => setReportDate(event.target.value)}
                  required
                />
              </div>
              <button type="submit" className="btn btn-primary" disabled={exportingReport}>
                {exportingReport ? "Exporting…" : "Export Weekly PDF"}
              </button>
            </form>
          </div>
        </div>

        <div className="card om-card mb-3">
          <div className="card-body d-flex flex-wrap gap-2">
            <span className="om-summary-chip">Total Containers: {summary?.total ?? 0}</span>
            <span className="om-summary-chip">Date type: {DATE_TYPES.find((type) => type.value === dateTypeFilter)?.label}</span>
            <span className="om-summary-chip">
              From: {fromDateFilter ? formatDateDDMMYYYY(fromDateFilter, fromDateFilter) : "all"}
            </span>
            <span className="om-summary-chip">
              To: {toDateFilter ? formatDateDDMMYYYY(toDateFilter, toDateFilter) : "all"}
            </span>
            {CHECKED_STATUS_SUMMARY_FILTERS.map((statusFilter) => (
              <button
                key={statusFilter.value}
                type="button"
                className={`om-summary-chip om-summary-chip-button${
                  checkedStatusFilter === statusFilter.value ? " is-active" : ""
                }`}
                onClick={() => handleSummaryStatusFilter(statusFilter.value)}
                aria-pressed={checkedStatusFilter === statusFilter.value}
                title={`Filter containers by ${statusFilter.label}`}
              >
                {statusFilter.label}: {summary?.[statusFilter.summaryKey] ?? 0}
              </button>
            ))}
            <span className="om-summary-chip">Total CBM: {summary?.total_cbm ?? 0}</span>
            <span className="om-summary-chip">
              Showing: {rows.length} {rows.length === 1 ? "container" : "containers"}
            </span>
          </div>
        </div>

        {error && (
          <div className="alert alert-danger mb-3" role="alert">
            {error}
          </div>
        )}
        {success && (
          <div className="alert alert-success mb-3" role="status">
            {success}
          </div>
        )}

        {chainLookupUnavailable && (
          <div className="alert alert-warning mb-3" role="status">
            EUDR chain links are temporarily unavailable.
          </div>
        )}

        <div className="card om-card">
          <div className="card-body p-0">
            {loading ? (
              <div className="text-center py-4">Loading...</div>
            ) : (
              <div className="table-responsive">
                <table className="table table-striped table-hover align-middle om-table mb-0">
                  <thead className="table-primary">
                    <tr>
                      <th scope="col" className="px-1" style={{ width: "3rem" }}>
                        <span className="visually-hidden">Item details</span>
                      </th>
                      <th>
                        <SortHeaderButton
                          label="Container"
                          isActive={sortBy === "container"}
                          direction={sortOrder}
                          onClick={() => handleSortColumn("container", "asc")}
                        />
                      </th>
                      <th>
                        <SortHeaderButton
                          label="Brand"
                          isActive={sortBy === "brand"}
                          direction={sortOrder}
                          onClick={() => handleSortColumn("brand", "asc")}
                        />
                      </th>
                      <th>
                        <SortHeaderButton
                          label="Vendor"
                          isActive={sortBy === "vendor"}
                          direction={sortOrder}
                          onClick={() => handleSortColumn("vendor", "asc")}
                        />
                      </th>
                      <th>
                        <SortHeaderButton
                          label="Shipping Date"
                          isActive={sortBy === "shippingDate"}
                          direction={sortOrder}
                          onClick={() => handleSortColumn("shippingDate", "desc")}
                        />
                      </th>
                      <th>
                        <SortHeaderButton
                          label="ETD"
                          title="Estimated Time of Departure"
                          isActive={sortBy === "shippingEtd"}
                          direction={sortOrder}
                          onClick={() => handleSortColumn("shippingEtd", "asc")}
                        />
                      </th>
                      <th>
                        <SortHeaderButton
                          label="ETA"
                          title="Estimated Time of Arrival"
                          isActive={sortBy === "shippingEta"}
                          direction={sortOrder}
                          onClick={() => handleSortColumn("shippingEta", "asc")}
                        />
                      </th>
                      <th>
                        <SortHeaderButton
                          label="Checked Status"
                          isActive={sortBy === "checkedStatus"}
                          direction={sortOrder}
                          onClick={() => handleSortColumn("checkedStatus", "asc")}
                        />
                      </th>
                      <th scope="col">EUDR Required</th>
                      <th>
                        <SortHeaderButton
                          label="Item Count"
                          isActive={sortBy === "itemCount"}
                          direction={sortOrder}
                          onClick={() => handleSortColumn("itemCount", "desc")}
                        />
                      </th>
                      <th>
                        <SortHeaderButton
                          label="Total CBM"
                          isActive={sortBy === "totalCbm"}
                          direction={sortOrder}
                          onClick={() => handleSortColumn("totalCbm", "desc")}
                        />
                      </th>
                      {canUpdateContainers && <th>Action</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {sortedRows.length === 0 ? (
                      <tr>
                        <td colSpan={columnCount} className="text-center py-4">
                          No containers found
                        </td>
                      </tr>
                    ) : (
                      sortedRows.map((row) => {
                        const isExpanded = expandedContainer === row.container;
                        const detailsId = `container-items-${encodeURIComponent(row.container)}`;

                        return (
                          <Fragment key={row.container}>
                            <tr
                              className="table-clickable"
                              onClick={() => handleOpenShipments(row.container)}
                              title="Open shipments filtered by this container"
                            >
                              <td className="text-center px-1">
                                <button
                                  type="button"
                                  className="btn btn-outline-secondary btn-sm px-2 py-1"
                                  aria-label={`Item details for container ${row.container}`}
                                  aria-expanded={isExpanded}
                                  aria-controls={isExpanded ? detailsId : undefined}
                                  onClick={(event) => {
                                    event.stopPropagation();
                                    setExpandedContainer(isExpanded ? null : row.container);
                                  }}
                                >
                                  <span aria-hidden="true">{isExpanded ? "−" : "+"}</span>
                                </button>
                              </td>
                              <td>{row.container || "N/A"}</td>
                              <td>{row.brand || "N/A"}</td>
                              <td>{row.vendor || "N/A"}</td>
                              <td>{formatDateDDMMYYYY(row.shipping_date)}</td>
                              <td>{formatDateDDMMYYYY(row.shipping_ETD)}</td>
                              <td>{formatDateDDMMYYYY(row.shipping_ETA)}</td>
                              <td>
                                <span className={getCheckedStatusClassName(row.checked_status)}>
                                  {row.checked_status || "Checking Pending"}
                                </span>
                              </td>
                              <td><ContainerEudrStatus row={row} /></td>
                              <td>{row.item_count ?? 0}</td>
                              <td>{(Number(row.total_cbm) ?? 0).toFixed(2)}</td>
                              {canUpdateContainers && (
                                <td>
                                  <button
                                    type="button"
                                    className="btn btn-outline-primary btn-sm"
                                    onClick={(event) => {
                                      event.stopPropagation();
                                      handleOpenContainerUpdate(row);
                                    }}
                                  >
                                    Update Container
                                  </button>
                                </td>
                              )}
                            </tr>
                            {isExpanded && (
                              <tr id={detailsId}>
                                <td colSpan={columnCount} className="p-3">
                                  <ContainerDocumentLinks documents={row.documents} />
                                  <table
                                    className="table table-sm mb-0"
                                    aria-label={`Items for container ${row.container}`}
                                  >
                                    <thead className="table-primary">
                                      <tr>
                                        <th scope="col">PO Number</th>
                                        <th scope="col">Item Code</th>
                                        <th scope="col">HSN</th>
                                        <th scope="col">Description</th>
                                        <th scope="col">Shipped Quantity</th>
                                        <th scope="col">Current Status</th>
                                      </tr>
                                    </thead>
                                    <tbody>
                                      {row.item_details?.length ? (
                                        row.item_details.map((item) => (
                                          <tr key={item.shipment_id}>
                                            <td>{item.order_id || "—"}</td>
                                            <td>{item.item_code || "N/A"}</td>
                                            <td className="text-nowrap">
                                              {item.hs_code || "—"}
                                              {row.eudr_status !== "not_applicable" && item.eudr_match && (
                                                <span className="container-eudr-required fw-semibold small d-block">
                                                  EUDR match
                                                </span>
                                              )}
                                            </td>
                                            <td>{item.description || "N/A"}</td>
                                            <td>{item.quantity}</td>
                                            <td>{item.status}</td>
                                          </tr>
                                        ))
                                      ) : (
                                        <tr>
                                          <td colSpan={6} className="text-center">No items found</td>
                                        </tr>
                                      )}
                                    </tbody>
                                  </table>
                                </td>
                              </tr>
                            )}
                          </Fragment>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>

        {selectedContainer && (
          <>
            <div
              className="modal d-block om-modal-backdrop"
              tabIndex="-1"
              role="dialog"
              aria-modal="true"
              aria-labelledby="update-container-title"
            >
              <div className="modal-dialog modal-dialog-centered modal-dialog-scrollable" role="document">
                <form className="modal-content" onSubmit={handleUpdateContainer}>
                  <div className="modal-header">
                    <h3 id="update-container-title" className="modal-title fs-5">
                      Update Container
                    </h3>
                    <button
                      type="button"
                      className="btn-close"
                      aria-label="Close"
                      disabled={updatingContainer}
                      onClick={() => setSelectedContainer(null)}
                    />
                  </div>
                  <div className="modal-body">
                    <p className="text-secondary small">
                      Updates every order and sample shipment using {selectedContainer.container}.
                    </p>
                    {containerUpdateError && (
                      <div className="alert alert-danger" role="alert">{containerUpdateError}</div>
                    )}
                    <div className="mb-3">
                      <label className="form-label" htmlFor="update-container-number">
                        Container Number
                      </label>
                      <input
                        id="update-container-number"
                        type="text"
                        className="form-control"
                        value={containerUpdate.container}
                        required
                        pattern="[A-Za-z]{4}-[0-9]{6}-[0-9]{1}"
                        title="Use the format AAAA-111111-2"
                        onChange={(event) =>
                          setContainerUpdate((current) => ({
                            ...current,
                            container: event.target.value,
                          }))
                        }
                      />
                    </div>
                    <div className="mb-3">
                      <label className="form-label" htmlFor="update-container-invoice">
                        Invoice Number
                      </label>
                      <input
                        id="update-container-invoice"
                        type="text"
                        className="form-control"
                        value={containerUpdate.invoice_number}
                        onChange={(event) =>
                          setContainerUpdate((current) => ({
                            ...current,
                            invoice_number: event.target.value,
                          }))
                        }
                      />
                    </div>
                    <div className="row g-3">
                      <div className="col-md-4">
                        <label className="form-label" htmlFor="update-container-shipping-date">
                          Shipping Date
                        </label>
                        <input
                          id="update-container-shipping-date"
                          type="date"
                          className="form-control"
                          value={containerUpdate.stuffing_date}
                          onChange={(event) =>
                            setContainerUpdate((current) => ({
                              ...current,
                              stuffing_date: event.target.value,
                            }))
                          }
                        />
                      </div>
                      <div className="col-md-4">
                        <label
                          className="form-label"
                          htmlFor="update-container-etd"
                          title="Estimated Time of Departure"
                        >
                          ETD
                        </label>
                        <input
                          id="update-container-etd"
                          type="date"
                          className="form-control"
                          value={containerUpdate.shipping_ETD}
                          onChange={(event) =>
                            setContainerUpdate((current) => ({
                              ...current,
                              shipping_ETD: event.target.value,
                            }))
                          }
                        />
                      </div>
                      <div className="col-md-4">
                        <label
                          className="form-label"
                          htmlFor="update-container-eta"
                          title="Estimated Time of Arrival"
                        >
                          ETA
                        </label>
                        <input
                          id="update-container-eta"
                          type="date"
                          className="form-control"
                          value={containerUpdate.shipping_ETA}
                          onChange={(event) =>
                            setContainerUpdate((current) => ({
                              ...current,
                              shipping_ETA: event.target.value,
                            }))
                          }
                        />
                      </div>
                    </div>
                    <div className="mt-3">
                      <ContainerDocumentUpdateFields
                        documents={selectedContainer.documents}
                        selections={documentSelections}
                        disabled={updatingContainer}
                        onChange={(key, selection) => setDocumentSelections((current) => ({ ...current, [key]: selection }))}
                      />
                    </div>
                  </div>
                  <div className="modal-footer">
                    <button
                      type="button"
                      className="btn btn-outline-secondary"
                      disabled={updatingContainer}
                      onClick={() => setSelectedContainer(null)}
                    >
                      Cancel
                    </button>
                    <button type="submit" className="btn btn-primary" disabled={updatingContainer}>
                      {updatingContainer ? "Updating..." : "Update Container"}
                    </button>
                  </div>
                </form>
              </div>
            </div>
          </>
        )}
      </div>
    </>
  );
};

export default Containers;
