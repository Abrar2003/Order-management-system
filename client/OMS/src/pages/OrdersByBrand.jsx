import { Fragment, useEffect, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import axios from "../api/axios";
import { usePermissions } from "../auth/PermissionContext";
import Navbar from "../components/Navbar";
import OrderEtdWithHistory from "../components/OrderEtdWithHistory";
import SortHeaderButton from "../components/SortHeaderButton";
import { downloadBlobResponse } from "../services/pdfExport.service";
import { formatDateDDMMYYYY } from "../utils/date";
import { formatCbm, formatPositiveCbm, resolvePreferredCbm } from "../utils/cbm";
import { useRememberSearchParams } from "../hooks/useRememberSearchParams";
import { areSearchParamsEquivalent } from "../utils/searchParams";
import "../App.css";

const DEFAULT_SORT_BY = "order_date";
const EMPTY_SUMMARY = { total_cbm: 0, total_po_cbm: 0 };

const parseSortBy = (value) => {
  const normalized = String(value || "").trim().toLowerCase();
  if (normalized === "order_id") return "order_id";
  if (normalized === "order_date") return "order_date";
  if (normalized === "etd") return "ETD";
  if (normalized === "totalcbm" || normalized === "total_cbm") return "totalCbm";
  return DEFAULT_SORT_BY;
};

const parseSortOrder = (value, sortBy = DEFAULT_SORT_BY) => {
  const normalized = String(value || "").trim().toLowerCase();
  if (normalized === "asc" || normalized === "desc") return normalized;
  return sortBy === "order_id" ? "asc" : "desc";
};

const calculateOrdersTotalCbm = (orders = []) =>
  orders.reduce(
    (sum, order) =>
      sum +
      resolvePreferredCbm(
        order?.total_cbm,
        order?.total_po_cbm,
        order?.top_po_cbm,
      ),
    0,
  );

const OrdersByBrand = () => {
  const { brand, vendor, status } = useParams();
  const { hasPermission } = usePermissions();
  const canExport = hasPermission("orders", "export");
  const effectiveStatus = status ?? "all";
  const ordersPath = `/orders/brand/${encodeURIComponent(brand)}/vendor/${encodeURIComponent(vendor)}/status/${encodeURIComponent(effectiveStatus)}`;
  const [searchParams, setSearchParams] = useSearchParams();
  useRememberSearchParams(searchParams, setSearchParams, "orders-by-brand");
  const initialSortBy = parseSortBy(searchParams.get("sort_by"));
  const initialSortOrder = parseSortOrder(
    searchParams.get("sort_order"),
    initialSortBy,
  );

  const navigate = useNavigate();
  const [orders, setOrders] = useState([]);
  const [expandedOrderId, setExpandedOrderId] = useState(null);
  const [summary, setSummary] = useState(EMPTY_SUMMARY);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [sortBy, setSortBy] = useState(initialSortBy);
  const [sortOrder, setSortOrder] = useState(initialSortOrder);
  const [syncedQuery, setSyncedQuery] = useState(null);
  const [exportSelection, setExportSelection] = useState(null);
  const [exportingFormat, setExportingFormat] = useState(null);
  const [exportError, setExportError] = useState("");

  const selectedIds = exportSelection?.path === ordersPath ? exportSelection.ids : null;
  const isSelecting = canExport && selectedIds !== null;
  const exporting = exportingFormat !== null;
  const selectedOrderIds = isSelecting
    ? orders.filter((order) => selectedIds.has(order.order_id)).map((order) => order.order_id)
    : [];

  const toggleOrderSelection = (orderId) => {
    const ids = new Set(selectedIds);
    if (ids.has(orderId)) ids.delete(orderId);
    else ids.add(orderId);
    setExportSelection({ path: ordersPath, ids });
  };

  const handleExport = async (format) => {
    setExportingFormat(format);
    setExportError("");
    try {
      const response = await axios.post(
        `${ordersPath}/export${format === "xls" ? "/xls" : ""}`,
        { order_ids: selectedOrderIds },
        { responseType: "blob" },
      );
      downloadBlobResponse(response, `orders-by-brand.${format}`);
      setExportSelection(null);
    } catch (err) {
      setExportError(
        err.response?.status === 409
          ? "Some selected orders are no longer in this list. Refresh and select them again."
          : "Failed to export selected orders.",
      );
    } finally {
      setExportingFormat(null);
    }
  };

  const handleSortColumn = (column, defaultDirection = "asc") => {
    if (sortBy === column) {
      setSortOrder((prev) => (prev === "asc" ? "desc" : "asc"));
      return;
    }
    setSortBy(column);
    setSortOrder(defaultDirection);
  };

  useEffect(() => {
    const controller = new AbortController();
    const fetchOrders = async () => {
      try {
        setLoading(true);
        setError("");
        const res = await axios.get(
          ordersPath,
          {
            signal: controller.signal,
            params: {
              isDelayed: effectiveStatus === "delayed" ? "true" : "false",
              sort_by: sortBy,
              sort_order: sortOrder,
            },
          },
        );
        if (controller.signal.aborted) return;
        const responseOrders = Array.isArray(res.data?.data) ? res.data.data : [];
        const responseSummary = res.data?.summary || {};
        const totalCbm =
          resolvePreferredCbm(
            responseSummary?.total_cbm,
            responseSummary?.total_po_cbm,
          ) || calculateOrdersTotalCbm(responseOrders);

        setOrders(responseOrders);
        setSummary({
          total_cbm: totalCbm,
          total_po_cbm: totalCbm,
        });
      } catch (err) {
        if (controller.signal.aborted) return;
        console.error(err);
        setOrders([]);
        setSummary(EMPTY_SUMMARY);
        setError("Failed to fetch orders");
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    };

    fetchOrders();
    return () => controller.abort();
  }, [effectiveStatus, ordersPath, sortBy, sortOrder]);

  useEffect(() => {
    const currentQuery = searchParams.toString();
    if (syncedQuery === currentQuery) return;

    const nextSortBy = parseSortBy(searchParams.get("sort_by"));
    const nextSortOrder = parseSortOrder(
      searchParams.get("sort_order"),
      nextSortBy,
    );

    setSortBy((prev) => (prev === nextSortBy ? prev : nextSortBy));
    setSortOrder((prev) => (prev === nextSortOrder ? prev : nextSortOrder));
    setSyncedQuery((prev) => (prev === currentQuery ? prev : currentQuery));
  }, [searchParams, syncedQuery]);

  useEffect(() => {
    const currentQuery = searchParams.toString();
    if (syncedQuery !== currentQuery) return;

    const next = new URLSearchParams();
    if (sortBy !== DEFAULT_SORT_BY) next.set("sort_by", sortBy);
    if (sortOrder !== parseSortOrder("", sortBy)) {
      next.set("sort_order", sortOrder);
    }

    if (!areSearchParamsEquivalent(next, searchParams)) {
      setSearchParams(next, { replace: true });
    }
  }, [searchParams, setSearchParams, sortBy, sortOrder, syncedQuery]);

  return (
    <>
      <Navbar />

      <div className="page-shell py-3">
        <div className="d-flex justify-content-between align-items-center mb-3">
          <button
            type="button"
            className="btn btn-outline-secondary btn-sm"
            onClick={() => navigate(`/?brand=${encodeURIComponent(brand)}`)}
          >
            Back
          </button>
          <h2 className="h4 mb-0">Orders by Brand</h2>
          <span className="d-none d-md-inline" />
        </div>

        {error && <div className="alert alert-danger">{error}</div>}
        {isSelecting && exportError && <div className="alert alert-danger" role="alert">{exportError}</div>}

        <div className="card om-card mb-3">
          <div className="card-body d-flex flex-wrap align-items-center gap-2">
            <span className="om-summary-chip">Brand: {brand}</span>
            <span className="om-summary-chip">Vendor: {vendor}</span>
            <span className="om-summary-chip">Status: {status ?? "all"}</span>
            <span className="om-summary-chip">
              Total CBM: {formatCbm(summary.total_cbm)}
            </span>
            {canExport && (
              <div className="d-flex flex-wrap gap-2 ms-auto">
                {isSelecting ? (
                  <>
                    <button
                      type="button"
                      className="btn btn-outline-secondary btn-sm"
                      disabled={exporting}
                      onClick={() => setExportSelection(null)}
                    >
                      Cancel
                    </button>
                    {[["pdf", "PDF"], ["xls", "XLS"]].map(([format, label]) => (
                      <button
                        key={format}
                        type="button"
                        className={`btn ${format === "pdf" ? "btn-primary" : "btn-outline-primary"} btn-sm`}
                        disabled={loading || exporting || selectedOrderIds.length === 0}
                        onClick={() => handleExport(format)}
                      >
                        {exportingFormat === format ? "Exporting…" : `Download ${label} (${selectedOrderIds.length})`}
                      </button>
                    ))}
                  </>
                ) : (
                  <button
                    type="button"
                    className="btn btn-outline-primary btn-sm"
                    disabled={loading || exporting || orders.length === 0}
                    onClick={() => {
                      setExportError("");
                      setExportSelection({ path: ordersPath, ids: new Set() });
                    }}
                  >
                    Export
                  </button>
                )}
              </div>
            )}
          </div>
        </div>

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
                        <span className="visually-hidden">
                          {isSelecting ? "Select orders to export" : "Item details"}
                        </span>
                      </th>
                      <th>
                        <SortHeaderButton
                          label="Order ID"
                          isActive={sortBy === "order_id"}
                          direction={sortOrder}
                          onClick={() => handleSortColumn("order_id", "asc")}
                        />
                      </th>
                      <th>Items</th>
                      <th>Status</th>
                      <th>
                        <SortHeaderButton
                          label="Total CBM"
                          isActive={sortBy === "totalCbm"}
                          direction={sortOrder}
                          onClick={() => handleSortColumn("totalCbm", "desc")}
                        />
                      </th>
                      <th>Pending CBM</th>
                      <th>
                        <SortHeaderButton
                          label="Order Date"
                          isActive={sortBy === "order_date"}
                          direction={sortOrder}
                          onClick={() => handleSortColumn("order_date", "desc")}
                        />
                      </th>
                      <th>
                        <SortHeaderButton
                          label="ETD"
                          isActive={sortBy === "ETD"}
                          direction={sortOrder}
                          onClick={() => handleSortColumn("ETD", "desc")}
                        />
                      </th>
                      <th>Revised ETD</th>
                    </tr>
                  </thead>
                  <tbody>
                    {orders.length === 0 && (
                      <tr>
                        <td colSpan="9" className="text-center py-4">
                          No orders found
                        </td>
                      </tr>
                    )}

                    {orders.map((order) => {
                      const orderKey = order._id || order.order_id;
                      const isExpanded = !isSelecting && expandedOrderId === orderKey;
                      const detailsId = `order-items-${encodeURIComponent(orderKey)}`;

                      return (
                        <Fragment key={orderKey}>
                          <tr
                            className={[!isSelecting && "table-clickable", order.ready_to_ship && "order-ready-to-ship-row"].filter(Boolean).join(" ")}
                            onClick={isSelecting ? undefined : () => navigate(`/orders?order_id=${order.order_id}`)}
                          >
                            <td className="text-center px-1">
                              {isSelecting ? (
                                <input
                                  type="checkbox"
                                  className="form-check-input m-0"
                                  aria-label={`Select order ${order.order_id}`}
                                  checked={selectedIds.has(order.order_id)}
                                  disabled={exporting}
                                  onChange={() => toggleOrderSelection(order.order_id)}
                                />
                              ) : (
                                <button
                                  type="button"
                                  className="btn btn-outline-secondary btn-sm px-2 py-1"
                                  aria-label={`Item details for order ${order.order_id}`}
                                  aria-expanded={isExpanded}
                                  aria-controls={isExpanded ? detailsId : undefined}
                                  onClick={(event) => {
                                    event.stopPropagation();
                                    setExpandedOrderId(isExpanded ? null : orderKey);
                                  }}
                                >
                                  <span aria-hidden="true">{isExpanded ? "−" : "+"}</span>
                                </button>
                              )}
                            </td>
                            <td>{order.order_id}</td>
                            <td>{order.items}</td>
                            <td>{order.ready_to_ship ? "Ready to Ship" : order.totalStatus || "N/A"}</td>
                            <td>
                              {formatCbm(
                                resolvePreferredCbm(
                                  order?.total_cbm,
                                  order?.total_po_cbm,
                                  order?.top_po_cbm,
                                ),
                              )}
                            </td>
                            <td>{formatCbm(order?.total_pending_cbm)}</td>
                            <td>{formatDateDDMMYYYY(order.order_date)}</td>
                            <td>{formatDateDDMMYYYY(order?.ETD)}</td>
                            <td>
                              <OrderEtdWithHistory
                                orderId={order?.order_id}
                                etd={order?.ETD}
                                revisedEtd={order?.revised_ETD}
                                fallback="N/A"
                                showOriginalWhenNoRevision={false}
                              />
                            </td>
                          </tr>
                          {isExpanded && (
                            <tr id={detailsId}>
                              <td colSpan="9" className="p-3">
                                <table
                                  className="table table-sm mb-0"
                                  aria-label={`Items for order ${order.order_id}`}
                                >
                                  <thead className="table-primary">
                                    <tr>
                                      <th scope="col">Item Code</th>
                                      <th scope="col">Description</th>
                                      <th scope="col">Quantity</th>
                                      <th scope="col">Item CBM</th>
                                      <th scope="col">Total CBM</th>
                                      <th scope="col">Current Status</th>
                                    </tr>
                                  </thead>
                                  <tbody>
                                    {order.item_details?.length ? (
                                      order.item_details.map((item, index) => (
                                        <tr key={index}>
                                          <td>{item.item_code || "N/A"}</td>
                                          <td>{item.description || "N/A"}</td>
                                          <td>{item.quantity}</td>
                                          <td>{formatPositiveCbm(item.item_cbm, "N/A")}</td>
                                          <td>{formatPositiveCbm(item.cbm, "N/A")}</td>
                                          <td>{item.status}</td>
                                        </tr>
                                      ))
                                    ) : (
                                      <tr>
                                        <td colSpan="6" className="text-center">No items found</td>
                                      </tr>
                                    )}
                                  </tbody>
                                </table>
                              </td>
                            </tr>
                          )}
                        </Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      </div>
    </>
  );
};

export default OrdersByBrand;
