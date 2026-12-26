import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import api from "../api/axios";
import AlignQcModal from "../components/AlignQcModal";
import Navbar from "../components/Navbar";
import { COUNTRY_OPTIONS } from "../constants/countries";
import { useRememberSearchParams } from "../hooks/useRememberSearchParams";
import { formatDateDDMMYYYY } from "../utils/date";
import { areSearchParamsEquivalent } from "../utils/searchParams";
import "../App.css";

const DEFAULT_LIMIT = 20;
const LIMIT_OPTIONS = [10, 20, 50, 100];
const REQUEST_STATUS_OPTIONS = [
  { value: "all", label: "All open lines" },
  { value: "unaligned", label: "No open request" },
  { value: "open_request", label: "Open request" },
];

const parsePositiveInt = (value, fallback = 1) => {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};

const parseLimit = (value) => {
  const parsed = parsePositiveInt(value, DEFAULT_LIMIT);
  return LIMIT_OPTIONS.includes(parsed) ? parsed : DEFAULT_LIMIT;
};

const parseRequestStatus = (value) => {
  const normalized = String(value || "").trim().toLowerCase();
  return REQUEST_STATUS_OPTIONS.some((option) => option.value === normalized)
    ? normalized
    : "all";
};

const readQueryFromParams = (searchParams) => ({
  country: String(searchParams.get("country") || "").trim(),
  vendor: String(searchParams.get("vendor") || "").trim(),
  brand: String(searchParams.get("brand") || "").trim(),
  request_status: parseRequestStatus(searchParams.get("request_status")),
  order: String(searchParams.get("order") || "").trim(),
  item: String(searchParams.get("item") || "").trim(),
  page: parsePositiveInt(searchParams.get("page"), 1),
  limit: parseLimit(searchParams.get("limit")),
});

const buildSearchParams = (query) => {
  const next = new URLSearchParams();
  if (query.country) next.set("country", query.country);
  if (query.vendor) next.set("vendor", query.vendor);
  if (query.brand) next.set("brand", query.brand);
  if (query.request_status && query.request_status !== "all") {
    next.set("request_status", query.request_status);
  }
  if (query.order) next.set("order", query.order);
  if (query.item) next.set("item", query.item);
  if (query.page > 1) next.set("page", String(query.page));
  if (query.limit !== DEFAULT_LIMIT) next.set("limit", String(query.limit));
  return next;
};

const getStatusBadgeClass = (status) => {
  if (status === "Under Inspection") return "text-bg-warning";
  if (status === "Partial Shipped") return "text-bg-info";
  if (status === "Inspection Done") return "text-bg-success";
  return "text-bg-secondary";
};

function AlignmentRow({ order, inspectors, unavailableMessage, onAlign }) {
  const [inspector, setInspector] = useState("");
  const [draftQuantity, setDraftQuantity] = useState(null);
  const itemCode = order.item?.item_code || "N/A";
  const openQuantity = Number(order.open_quantity);
  const requestQuantity = draftQuantity ?? String(openQuantity);
  const parsedQuantity = Number(requestQuantity);
  const validQuantity = requestQuantity !== "" && Number.isFinite(parsedQuantity)
    && parsedQuantity >= 0 && parsedQuantity <= openQuantity;
  const quantityErrorId = `alignment-quantity-error-${order._id}`;
  const selectedInspector = inspectors.some(({ _id }) => String(_id) === inspector)
    ? inspector
    : "";
  const latestRequest = order.latest_request;
  const hasOpenRequest = Boolean(order.has_open_request);
  const etdLabel = order.revised_ETD
    ? formatDateDDMMYYYY(order.revised_ETD, "N/A")
    : formatDateDDMMYYYY(order.ETD, "N/A");
  const delayDays = order.delay_days;
  const daysUntilEtd = order.days_until_etd;

  return (
    <tr>
      <td data-label="PO">
        <div className="d-flex flex-column gap-1">
          <Link
            to={`/orders?order_id=${encodeURIComponent(order.order_id)}`}
            className="fw-semibold text-nowrap"
          >
            {order.order_id}
          </Link>
          <span className={`badge align-self-start ${getStatusBadgeClass(order.status)}`}>
            {order.status || "Pending"}
          </span>
        </div>
      </td>
      <td data-label="Item Code">
        <div className="d-flex flex-column gap-1">
          <div className="d-flex flex-wrap align-items-center gap-2">
            <strong>{itemCode}</strong>
            {order.first_inspection && (
              <span
                className="badge text-bg-warning"
                title="No passed quantity in any previous PO. Only approved inspectors can be assigned."
              >
                First-time
              </span>
            )}
          </div>
          {order.item?.description && (
            <div className="small text-secondary">{order.item.description}</div>
          )}
        </div>
      </td>
      <td data-label="Vendor">
        <div>{order.vendor || "—"}</div>
        {order.vendor_country && (
          <div className="small text-secondary">{order.vendor_country}</div>
        )}
      </td>
      <td data-label="Brand">{order.brand || "—"}</td>
      <td data-label="Order Date" className="text-nowrap">
        {formatDateDDMMYYYY(order.order_date, "—")}
      </td>
      <td data-label="ETD" className="text-nowrap">
        <div>{etdLabel}</div>
        {order.revised_ETD && (
          <div className="small text-secondary">
            Revised{order.ETD ? ` (orig ${formatDateDDMMYYYY(order.ETD, "N/A")})` : ""}
          </div>
        )}
        {delayDays > 0 ? (
          <div className="small fw-semibold text-danger">{delayDays} {delayDays === 1 ? "day" : "days"} overdue</div>
        ) : Number.isInteger(daysUntilEtd) && (
          <div className="small text-secondary">
            {daysUntilEtd === 0 ? "Due today" : `${daysUntilEtd} ${daysUntilEtd === 1 ? "day" : "days"} left`}
          </div>
        )}
      </td>
      <td data-label="Quantities" className="text-nowrap">
        <div className="small text-secondary">Order: {Number(order.quantity || 0).toLocaleString()}</div>
        <div className="small text-secondary">Passed: {Number(order.passed_quantity || 0).toLocaleString()}</div>
        <div className="fw-semibold">Open: {Number(order.open_quantity || 0).toLocaleString()}</div>
      </td>
      <td data-label="Current QC">
        {latestRequest ? (
          <div className="d-flex flex-column gap-1">
            <span className={`badge align-self-start ${hasOpenRequest ? "text-bg-warning" : "text-bg-light"}`}>
              {hasOpenRequest ? "Open request" : "Previous request"}
            </span>
            <div className="small">
              {latestRequest.inspector_name || "Unassigned"}
              {latestRequest.request_date ? ` · ${formatDateDDMMYYYY(latestRequest.request_date, "")}` : ""}
            </div>
            <div className="small text-secondary">
              Qty {Number(latestRequest.quantity_requested || 0).toLocaleString()} · {latestRequest.request_type || "FULL"}
            </div>
            {order.qc_id && (
              <Link
                to={`/qc/${encodeURIComponent(order.qc_id)}`}
                className="small text-nowrap align-self-start"
              >
                View QC
              </Link>
            )}
          </div>
        ) : (
          <span className="small text-secondary">Not aligned yet</span>
        )}
      </td>
      <td data-label="Inspector">
        <select
          className="form-select form-select-sm"
          aria-label={`Inspector for ${itemCode} on PO ${order.order_id}`}
          value={selectedInspector}
          onChange={(event) => setInspector(event.target.value)}
          disabled={!inspectors.length}
        >
          <option value="">Select inspector</option>
          {inspectors.map(({ _id, name }) => (
            <option key={_id} value={String(_id)}>{name}</option>
          ))}
        </select>
        {!inspectors.length && (
          <div className="small text-secondary mt-1">{unavailableMessage}</div>
        )}
      </td>
      <td data-label="Request Qty">
        <input
          type="number"
          className={`form-control form-control-sm${validQuantity ? "" : " is-invalid"}`}
          style={{ minWidth: "6rem" }}
          aria-label={`Request quantity for ${itemCode} on PO ${order.order_id}`}
          aria-invalid={!validQuantity}
          aria-describedby={validQuantity ? undefined : quantityErrorId}
          min="0"
          max={openQuantity}
          step="any"
          value={requestQuantity}
          onChange={(event) => setDraftQuantity(event.target.value)}
        />
        {!validQuantity && (
          <div id={quantityErrorId} className="invalid-feedback">Enter a quantity from 0 to {openQuantity}.</div>
        )}
      </td>
      <td data-label="Action">
        <button
          type="button"
          className="btn btn-primary btn-sm text-nowrap"
          disabled={!selectedInspector || !validQuantity}
          title={hasOpenRequest ? "Raise a new request or transfer the existing one in the modal" : "Align inspector for this PO line"}
          onClick={() => onAlign({ order, inspector: selectedInspector, requestQuantity })}
        >
          {hasOpenRequest ? "New request" : "Align"}
        </button>
      </td>
    </tr>
  );
}

export default function AlignInspectors() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const restoringQuery = useRememberSearchParams(searchParams, setSearchParams, "align-inspectors");
  const [query, setQuery] = useState(() => readQueryFromParams(searchParams));
  const [draftOrder, setDraftOrder] = useState(() => readQueryFromParams(searchParams).order);
  const [draftItem, setDraftItem] = useState(() => readQueryFromParams(searchParams).item);
  const [syncedQuery, setSyncedQuery] = useState(null);
  const [results, setResults] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [alignment, setAlignment] = useState(null);
  const [reloadToken, setReloadToken] = useState(0);

  useEffect(() => {
    const currentQuery = searchParams.toString();
    if (syncedQuery === currentQuery) return;
    const nextQuery = readQueryFromParams(searchParams);
    setQuery(nextQuery);
    setDraftOrder(nextQuery.order);
    setDraftItem(nextQuery.item);
    setSyncedQuery(currentQuery);
  }, [searchParams, syncedQuery]);

  useEffect(() => {
    const currentQuery = searchParams.toString();
    if (restoringQuery.current || syncedQuery !== currentQuery) return;
    const nextParams = buildSearchParams(query);
    if (!areSearchParamsEquivalent(nextParams, searchParams)) {
      setSearchParams(nextParams, { replace: true });
    }
  }, [query, restoringQuery, searchParams, setSearchParams, syncedQuery]);

  useEffect(() => {
    if (restoringQuery.current || syncedQuery !== searchParams.toString()) return undefined;
    const controller = new AbortController();

    async function loadOrders() {
      try {
        setLoading(true);
        setError("");
        const { data } = await api.get("/qc/alignment-orders", {
          params: {
            ...(query.country ? { country: query.country } : {}),
            ...(query.vendor ? { vendor: query.vendor } : {}),
            ...(query.brand ? { brand: query.brand } : {}),
            ...(query.request_status !== "all" ? { request_status: query.request_status } : {}),
            ...(query.order ? { order: query.order } : {}),
            ...(query.item ? { item: query.item } : {}),
            page: query.page,
            limit: query.limit,
          },
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        if (query.page > data.pagination.totalPages) {
          setQuery((current) => ({ ...current, page: data.pagination.totalPages }));
          return;
        }
        setResults(data);
        setLoading(false);
      } catch (requestError) {
        if (controller.signal.aborted) return;
        setError(requestError.response?.data?.message || "Could not load PO lines for inspector alignment.");
        setLoading(false);
      }
    }

    loadOrders();
    return () => controller.abort();
  }, [query, reloadToken, restoringQuery]);

  function updateQuery(patch, { clearSuccess = true } = {}) {
    if (clearSuccess) setSuccess("");
    setQuery((current) => ({ ...current, ...patch }));
  }

  function handleSearch(event) {
    event.preventDefault();
    updateQuery({
      order: draftOrder.trim(),
      item: draftItem.trim(),
      page: 1,
    });
  }

  function handleClearFilters() {
    setDraftOrder("");
    setDraftItem("");
    setSuccess("");
    setQuery({
      country: "",
      vendor: "",
      brand: "",
      request_status: "all",
      order: "",
      item: "",
      page: 1,
      limit: DEFAULT_LIMIT,
    });
  }

  function handleAlignmentSuccess() {
    const alignedOrder = alignment?.order;
    setAlignment(null);
    if (alignedOrder) {
      setSuccess(`Inspector aligned for ${alignedOrder.item?.item_code || "item"} on PO ${alignedOrder.order_id}.`);
    }
    setReloadToken((value) => value + 1);
  }

  const rows = Array.isArray(results?.data) ? results.data : [];
  const inspectors = Array.isArray(results?.inspectors) ? results.inspectors : [];
  const firstInspectionInspectorIds = useMemo(
    () => new Set((results?.first_inspection_inspectors || []).map(String)),
    [results?.first_inspection_inspectors],
  );
  const firstInspectors = useMemo(
    () => inspectors.filter(({ _id }) => firstInspectionInspectorIds.has(String(_id))),
    [firstInspectionInspectorIds, inspectors],
  );
  const pagination = results?.pagination || {
    page: query.page,
    limit: query.limit,
    totalRecords: 0,
    totalPages: 1,
  };
  const visibleSummary = useMemo(() => ({
    unaligned: rows.filter((row) => !row.has_open_request).length,
    openRequests: rows.filter((row) => row.has_open_request).length,
    firstTime: rows.filter((row) => row.first_inspection).length,
  }), [rows]);

  return (
    <>
      <Navbar />
      <main className="page-shell py-3 oms-responsive-list-page">
        <div className="d-flex justify-content-between align-items-center mb-3 gap-3 flex-wrap oms-responsive-page-header">
          <button
            type="button"
            className="btn btn-outline-secondary btn-sm"
            onClick={() => navigate(-1)}
          >
            Back
          </button>
          <div className="text-center flex-grow-1">
            <h1 className="h4 mb-1">Align Inspectors</h1>
            <div className="text-secondary small">
              Open PO lines with remaining quantity ready for QC inspection alignment.
            </div>
          </div>
          <span className="d-none d-md-inline" />
        </div>

        <div className="card om-card mb-3">
          <div className="card-body">
            <form className="row g-2 align-items-end" onSubmit={handleSearch}>
              <div className="col-6 col-md-2">
                <label className="form-label" htmlFor="alignment-country">Country</label>
                <select
                  id="alignment-country"
                  className="form-select"
                  value={query.country}
                  onChange={(event) => updateQuery({ country: event.target.value, vendor: "", brand: "", page: 1 })}
                >
                  <option value="">All countries</option>
                  {COUNTRY_OPTIONS.map(({ value, label }) => (
                    <option key={value} value={value}>{label}</option>
                  ))}
                </select>
              </div>
              <div className="col-6 col-md-2">
                <label className="form-label" htmlFor="alignment-vendor">Vendor</label>
                <select
                  id="alignment-vendor"
                  className="form-select"
                  value={query.vendor}
                  disabled={!results}
                  onChange={(event) => updateQuery({ vendor: event.target.value, page: 1 })}
                >
                  <option value="">All vendors</option>
                  {(results?.vendors || []).map((vendor) => (
                    <option key={vendor} value={vendor}>{vendor}</option>
                  ))}
                </select>
              </div>
              <div className="col-6 col-md-2">
                <label className="form-label" htmlFor="alignment-brand">Brand</label>
                <select
                  id="alignment-brand"
                  className="form-select"
                  value={query.brand}
                  disabled={!results}
                  onChange={(event) => updateQuery({ brand: event.target.value, page: 1 })}
                >
                  <option value="">All brands</option>
                  {(results?.brands || []).map((brand) => (
                    <option key={brand} value={brand}>{brand}</option>
                  ))}
                </select>
              </div>
              <div className="col-6 col-md-2">
                <label className="form-label" htmlFor="alignment-request-status">Request Status</label>
                <select
                  id="alignment-request-status"
                  className="form-select"
                  value={query.request_status}
                  onChange={(event) => updateQuery({ request_status: event.target.value, page: 1 })}
                >
                  {REQUEST_STATUS_OPTIONS.map(({ value, label }) => (
                    <option key={value} value={value}>{label}</option>
                  ))}
                </select>
              </div>
              <div className="col-6 col-md-2">
                <label className="form-label" htmlFor="alignment-po">PO</label>
                <input
                  id="alignment-po"
                  name="order"
                  type="search"
                  className="form-control"
                  placeholder="Search PO"
                  value={draftOrder}
                  onChange={(event) => setDraftOrder(event.target.value)}
                />
              </div>
              <div className="col-6 col-md-2">
                <label className="form-label" htmlFor="alignment-item">Item code / desc</label>
                <input
                  id="alignment-item"
                  name="item"
                  type="search"
                  className="form-control"
                  placeholder="Search item"
                  value={draftItem}
                  onChange={(event) => setDraftItem(event.target.value)}
                />
              </div>
              <div className="col-12 d-flex flex-wrap justify-content-end gap-2 mt-2">
                <button type="submit" className="btn btn-primary" disabled={loading}>
                  Apply
                </button>
                <button type="button" className="btn btn-outline-secondary" onClick={handleClearFilters} disabled={loading}>
                  Clear filters
                </button>
              </div>
            </form>
          </div>
        </div>

        <div className="card om-card mb-3">
          <div className="card-body d-flex flex-wrap gap-2">
            <span className="om-summary-chip">Open lines: {pagination.totalRecords}</span>
            <span className="om-summary-chip">Showing: {rows.length}</span>
            <span className="om-summary-chip">No open request (page): {visibleSummary.unaligned}</span>
            <span className="om-summary-chip">Open requests (page): {visibleSummary.openRequests}</span>
            <span className="om-summary-chip">First-time (page): {visibleSummary.firstTime}</span>
            <span className="om-summary-chip">Page: {pagination.page}</span>
            <span className="om-summary-chip">Limit: {pagination.limit}</span>
          </div>
        </div>

        {success && <div className="alert alert-success mb-3" role="status">{success}</div>}
        {error && <div className="alert alert-danger mb-3" role="alert">{error}</div>}

        <div className="card om-card">
          <div className="card-body p-0">
            {loading ? (
              <div className="text-center py-4 text-secondary" role="status">Loading PO lines…</div>
            ) : !error && results && (
              <div className="table-responsive responsive-table-shell">
                <table className="table table-hover align-middle om-table responsive-card-table mb-0">
                  <thead className="table-primary">
                    <tr>
                      <th scope="col">PO</th>
                      <th scope="col">Item Code</th>
                      <th scope="col">Vendor</th>
                      <th scope="col">Brand</th>
                      <th scope="col" className="text-nowrap">Order Date</th>
                      <th scope="col">ETD</th>
                      <th scope="col">Quantities</th>
                      <th scope="col">Current QC</th>
                      <th scope="col">Inspector</th>
                      <th scope="col" className="text-nowrap">Request Qty</th>
                      <th scope="col">Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {!rows.length && (
                      <tr className="responsive-card-table-empty-row">
                        <td colSpan={11} className="text-center py-4 text-secondary">
                          No matching PO lines open for inspection.
                        </td>
                      </tr>
                    )}
                    {rows.map((order) => (
                      <AlignmentRow
                        key={order._id}
                        order={order}
                        onAlign={setAlignment}
                        inspectors={order.first_inspection ? firstInspectors : inspectors}
                        unavailableMessage={
                          order.first_inspection
                            ? results.first_inspection_message
                            : "No QC inspectors available."
                        }
                      />
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>

        {!loading && !error && pagination.totalRecords > 0 && (
          <>
            <div className="d-flex justify-content-center align-items-center gap-3 mt-3 oms-responsive-pagination">
              <button
                type="button"
                className="btn btn-outline-secondary btn-sm"
                disabled={pagination.page <= 1}
                onClick={() => updateQuery({ page: Math.max(1, pagination.page - 1) })}
              >
                Prev
              </button>
              <span className="small fw-semibold">
                Showing {(pagination.page - 1) * pagination.limit + 1}–{(pagination.page - 1) * pagination.limit + rows.length} of {pagination.totalRecords} · Page {pagination.page} of {pagination.totalPages}
              </span>
              <button
                type="button"
                className="btn btn-outline-secondary btn-sm"
                disabled={pagination.page >= pagination.totalPages}
                onClick={() => updateQuery({ page: Math.min(pagination.totalPages, pagination.page + 1) })}
              >
                Next
              </button>
            </div>

            <div className="d-flex justify-content-end mt-3 oms-responsive-limit-row">
              <div className="input-group om-limit-control">
                <span className="input-group-text">Limit</span>
                <select
                  className="form-select"
                  value={query.limit}
                  onChange={(event) => updateQuery({ limit: parseLimit(event.target.value), page: 1 })}
                >
                  {LIMIT_OPTIONS.map((option) => (
                    <option key={option} value={option}>{option}</option>
                  ))}
                </select>
              </div>
            </div>
          </>
        )}
      </main>
      {alignment && (
        <AlignQcModal
          order={alignment.order}
          initialInspector={alignment.inspector}
          initialQuantityRequested={alignment.requestQuantity}
          initialRequestType={alignment.order.request_type}
          openQuantity={alignment.order.open_quantity}
          onClose={() => setAlignment(null)}
          onSuccess={handleAlignmentSuccess}
        />
      )}
    </>
  );
}
