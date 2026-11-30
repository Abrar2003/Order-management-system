import PreviewImage from "../components/PreviewImage";
import { useEffect, useMemo, useState } from "react";
import axios from "../api/axios";
import Navbar from "../components/Navbar";
import HomeContainerArrivals from "../components/HomeContainerArrivals";
import OrderEtdWithHistory from "../components/OrderEtdWithHistory";
import POEtdCalendar from "../components/POEtdCalendar";
import SortHeaderButton from "../components/SortHeaderButton";
import { useNavigate, useSearchParams } from "react-router-dom";
import { usePermissions } from "../auth/PermissionContext";
import { COUNTRY_OPTIONS } from "../constants/countries";
import { useRememberSearchParams } from "../hooks/useRememberSearchParams";
import { areSearchParamsEquivalent } from "../utils/searchParams";
import { getOptionText } from "../utils/optionText";
import { hasOpenVendorOrders } from "../utils/vendorSummary";
import { formatCbm } from "../utils/cbm";
import "../App.css";

const DEFAULT_TODAY_ETD_SORT_BY = "ETD";
const DEFAULT_COUNTRY = "all";
const HOME_COUNTRY_OPTIONS = [{ value: DEFAULT_COUNTRY, label: "All Countries" }, ...COUNTRY_OPTIONS];
// Keep the selection across route changes until the browser reloads the app.
let lastSelectedCountry = DEFAULT_COUNTRY;

const parseTodayEtdSortBy = (value) => {
  const normalized = String(value || "")
    .trim()
    .toLowerCase();
  if (normalized === "order_id") return "order_id";
  if (normalized === "etd") return "ETD";
  return DEFAULT_TODAY_ETD_SORT_BY;
};

const parseTodayEtdSortOrder = (value, sortBy = DEFAULT_TODAY_ETD_SORT_BY) => {
  const normalized = String(value || "")
    .trim()
    .toLowerCase();
  if (normalized === "asc" || normalized === "desc") return normalized;
  return sortBy === "order_id" ? "asc" : "desc";
};

const getBrandName = (brandObj) =>
  String(brandObj?.name || brandObj?.brand || "").trim();
const getBrandKey = (value) =>
  String(value || "")
    .trim()
    .toLowerCase();
const getVendorSummaryName = (summary = {}) =>
  getOptionText(summary?.vendor) || "N/A";
const toNumber = (value) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
};

const Home = () => {
  const { hasPermission } = usePermissions();
  const [brands, setBrands] = useState([]);
  const [vendorSummary, setVendorSummary] = useState([]);
  const [vendorScope, setVendorScope] = useState("active");
  const [todayEtdOrders, setTodayEtdOrders] = useState([]);
  const [todayEtdLoading, setTodayEtdLoading] = useState(false);
  const [todayEtdError, setTodayEtdError] = useState("");
  const [searchParams, setSearchParams] = useSearchParams();
  useRememberSearchParams(searchParams, setSearchParams, "home");
  const [selectedCountry, setSelectedCountry] = useState(lastSelectedCountry);
  const initialTodayEtdSortBy = parseTodayEtdSortBy(
    searchParams.get("today_sort_by"),
  );
  const initialTodayEtdSortOrder = parseTodayEtdSortOrder(
    searchParams.get("today_sort_order"),
    initialTodayEtdSortBy,
  );
  const [todayEtdSortBy, setTodayEtdSortBy] = useState(initialTodayEtdSortBy);
  const [todayEtdSortOrder, setTodayEtdSortOrder] = useState(
    initialTodayEtdSortOrder,
  );
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(false);
  const [syncedQuery, setSyncedQuery] = useState(null);

  const navigate = useNavigate();
  const selectedBrandParam = String(searchParams.get("brand") || "").trim();
  const selectedBrand = useMemo(() => {
    const availableBrandNames = brands
      .map((brand) => getBrandName(brand))
      .filter(Boolean);
    if (availableBrandNames.length === 0) return "";

    if (
      selectedBrandParam &&
      availableBrandNames.includes(selectedBrandParam)
    ) {
      return selectedBrandParam;
    }
    return availableBrandNames[0];
  }, [brands, selectedBrandParam]);

  const { brandLogosById, brandLogosByName } = useMemo(() => {
    const toDataUrl = (logoObj) => {
      if (typeof logoObj?.url === "string" && logoObj.url.trim()) {
        return logoObj.url.trim();
      }

      const raw = logoObj?.data?.data || logoObj?.data;
      if (!raw || !Array.isArray(raw)) return null;

      let binary = "";
      raw.forEach((byte) => {
        binary += String.fromCharCode(byte);
      });
      const base64 = window.btoa(binary);
      return `data:${logoObj?.contentType || "image/webp"};base64,${base64}`;
    };

    const logoById = new Map();
    const logoByName = new Map();
    brands.forEach((brand) => {
      const logoUrl = toDataUrl(brand.logo);
      const brandName = getBrandName(brand);
      logoById.set(brand._id, logoUrl);
      if (brandName) {
        logoByName.set(getBrandKey(brandName), logoUrl);
      }
    });
    return {
      brandLogosById: logoById,
      brandLogosByName: logoByName,
    };
  }, [brands]);

  const visibleVendorSummary = useMemo(
    () =>
      vendorScope === "all"
        ? vendorSummary
        : vendorSummary.filter(hasOpenVendorOrders),
    [vendorScope, vendorSummary],
  );

  const vendorTotals = useMemo(
    () =>
      visibleVendorSummary.reduce(
        (acc, summary) => {
          acc.totalOrders += toNumber(summary?.totalOrders);
          acc.totalPending += toNumber(summary?.totalPending);
          acc.totalPacked += toNumber(summary?.totalPacked);
          acc.totalOnTime += toNumber(summary?.totalOnTime);
          acc.totalDelayedOrders += toNumber(summary?.totalDelayedOrders);
          acc.totalShipped += toNumber(summary?.totalShipped);
          acc.totalPartialShipped += toNumber(summary?.totalPartialShipped);
          acc.totalShippingPendingCbm += toNumber(
            summary?.totalShippingPendingCbm,
          );
          acc.totalPackingPendingCbm += toNumber(
            summary?.totalPackingPendingCbm,
          );
          return acc;
        },
        {
          totalOrders: 0,
          totalPending: 0,
          totalPacked: 0,
          totalOnTime: 0,
          totalDelayedOrders: 0,
          totalPartialShipped: 0,
          totalShipped: 0,
          totalShippingPendingCbm: 0,
          totalPackingPendingCbm: 0,
        },
      ),
    [visibleVendorSummary],
  );

  const sortedVendorSummary = useMemo(
    () =>
      [...visibleVendorSummary].sort((a, b) =>
        getVendorSummaryName(a).localeCompare(
          getVendorSummaryName(b),
          undefined,
          {
            sensitivity: "base",
            numeric: true,
          },
        ),
      ),
    [visibleVendorSummary],
  );

  const todayEtdTotals = useMemo(
    () =>
      todayEtdOrders.reduce(
        (acc, order) => {
          acc.itemCount += toNumber(order?.itemCount);
          acc.shippedCount += toNumber(order?.shippedCount);
          acc.inspectionDoneCount += toNumber(order?.inspectionDoneCount);
          acc.pendingCount += toNumber(order?.pendingCount);
          acc.underInspectionCount += toNumber(order?.underInspectionCount);
          return acc;
        },
        {
          itemCount: 0,
          shippedCount: 0,
          inspectionDoneCount: 0,
          pendingCount: 0,
          underInspectionCount: 0,
        },
      ),
    [todayEtdOrders],
  );

  const handleTodayEtdSort = (column, defaultDirection = "asc") => {
    if (todayEtdSortBy === column) {
      setTodayEtdSortOrder((prev) => (prev === "asc" ? "desc" : "asc"));
      return;
    }
    setTodayEtdSortBy(column);
    setTodayEtdSortOrder(defaultDirection);
  };

  useEffect(() => {
    const fetchBrands = async () => {
      try {
        const res = await axios.get("/brands/", {});

        if (res.data.data && res.data.data.length > 0) {
          setBrands(res.data.data);
        }
      } catch (err) {
        console.error("Error fetching brands:", err);
      }
    };

    fetchBrands();
  }, []);

  useEffect(() => {
    const nextTodayEtdSortBy = parseTodayEtdSortBy(
      searchParams.get("today_sort_by"),
    );
    const nextTodayEtdSortOrder = parseTodayEtdSortOrder(
      searchParams.get("today_sort_order"),
      nextTodayEtdSortBy,
    );
    const currentQuery = searchParams.toString();

    setTodayEtdSortBy((prev) =>
      prev === nextTodayEtdSortBy ? prev : nextTodayEtdSortBy,
    );
    setTodayEtdSortOrder((prev) =>
      prev === nextTodayEtdSortOrder ? prev : nextTodayEtdSortOrder,
    );
    setSyncedQuery((prev) => (prev === currentQuery ? prev : currentQuery));
  }, [searchParams]);

  useEffect(() => {
    if (!selectedBrand) return;
    const currentQuery = searchParams.toString();
    if (syncedQuery !== currentQuery) return;

    const next = new URLSearchParams();
    if (selectedBrand) next.set("brand", selectedBrand);
    if (todayEtdSortBy !== DEFAULT_TODAY_ETD_SORT_BY) {
      next.set("today_sort_by", todayEtdSortBy);
    }
    if (todayEtdSortOrder !== parseTodayEtdSortOrder("", todayEtdSortBy)) {
      next.set("today_sort_order", todayEtdSortOrder);
    }

    if (!areSearchParamsEquivalent(next, searchParams)) {
      setSearchParams(next, { replace: true });
    }
  }, [
    searchParams,
    selectedBrand,
    setSearchParams,
    todayEtdSortBy,
    todayEtdSortOrder,
    syncedQuery,
  ]);

  useEffect(() => {
    if (!selectedBrand) return;
    let isMounted = true;

    const fetchVendorSummary = async () => {
      try {
        setLoading(true);
        const res = await axios.get(
          `/orders/${encodeURIComponent(selectedBrand)}/vendor-summary`,
          { params: { country: selectedCountry } },
        );

        if (!isMounted) return;
        setVendorSummary(res.data.data);
        setTotalPages(1);
      } catch (err) {
        if (!isMounted) return;
        console.error(err);
        setVendorSummary([]);
      } finally {
        if (isMounted) setLoading(false);
      }
    };

    fetchVendorSummary();

    return () => {
      isMounted = false;
    };
  }, [selectedBrand, selectedCountry, page]);

  useEffect(() => {
    if (!selectedBrand) {
      setTodayEtdOrders([]);
      setTodayEtdError("");
      return;
    }

    let isMounted = true;

    const fetchTodayEtdOrders = async () => {
      try {
        setTodayEtdLoading(true);
        setTodayEtdError("");
        const now = new Date();
        const offsetMs = now.getTimezoneOffset() * 60000;
        const todayLocalIso = new Date(now.getTime() - offsetMs)
          .toISOString()
          .slice(0, 10);

        const response = await axios.get("/orders/today-etd-orders", {
          params: {
            brand: selectedBrand,
            country: selectedCountry,
            sort_by: todayEtdSortBy,
            sort_order: todayEtdSortOrder,
            date: todayLocalIso,
            tz_offset_minutes: now.getTimezoneOffset(),
          },
        });

        if (!isMounted) return;
        setTodayEtdOrders(
          Array.isArray(response?.data?.data) ? response.data.data : [],
        );
      } catch (err) {
        if (!isMounted) return;
        console.error("Error fetching today's ETD orders:", err);
        setTodayEtdOrders([]);
        setTodayEtdError("Failed to load today's ETD orders.");
      } finally {
        if (isMounted) {
          setTodayEtdLoading(false);
        }
      }
    };

    fetchTodayEtdOrders();

    return () => {
      isMounted = false;
    };
  }, [selectedBrand, selectedCountry, todayEtdSortBy, todayEtdSortOrder]);

  return (
    <>
      <Navbar />

      <div className="page-shell py-3 home-page">
        <div className="card om-card mb-3 home-brand-card">
          <div className="card-body d-flex flex-wrap gap-2 align-items-center home-brand-list">
            <span className="fw-semibold me-1">Brands:</span>
            {brands.map((brand) => {
              const brandName = getBrandName(brand);
              return (
                <button
                  key={brand._id}
                  type="button"
                  className={`btn brand-logo-btn ${selectedBrand === brandName ? "btn-primary" : "btn-outline-secondary"}`}
                  onClick={() => {
                    setPage(1);
                    const next = new URLSearchParams(searchParams);
                    next.set("brand", brandName);
                    if (!areSearchParamsEquivalent(next, searchParams)) {
                      setSearchParams(next, { replace: true });
                    }
                  }}
                  title={brandName}
                >
                  {brandLogosById.get(brand._id) ? (
                    <img
                      src={brandLogosById.get(brand._id)}
                      alt={brandName}
                      className="brand-logo-img"
                    />
                  ) : (
                    <span className="small fw-semibold">{brandName}</span>
                  )}
                </button>
              );
            })}
            <div className="home-country-filter d-flex flex-wrap gap-2 align-items-center ms-md-auto">
              <span className="fw-semibold me-1">Country:</span>
              <div className="btn-group btn-group-sm" role="group" aria-label="Country">
                {HOME_COUNTRY_OPTIONS.map(({ value, label }) => (
                  <button
                    key={value}
                    type="button"
                    className={`btn ${selectedCountry === value ? "btn-primary" : "btn-outline-primary"}`}
                    aria-pressed={selectedCountry === value}
                    onClick={() => {
                      if (selectedCountry === value) return;
                      setPage(1);
                      lastSelectedCountry = value;
                      setSelectedCountry(value);
                    }}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>

        <div className="card om-card">
          <div className="card-body">
            <div className="d-flex flex-wrap align-items-center justify-content-between gap-2 mb-3">
              <h3 className="h5 mb-0">Orders for {selectedBrand}</h3>
              <div
                className="btn-group btn-group-sm"
                role="group"
                aria-label="Vendor order filter"
              >
                {[
                  ["active", "Active"],
                  ["all", "All"],
                ].map(([scope, label]) => (
                  <button
                    key={scope}
                    type="button"
                    className={`btn ${vendorScope === scope ? "btn-primary" : "btn-outline-primary"}`}
                    aria-pressed={vendorScope === scope}
                    onClick={() => setVendorScope(scope)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            {loading ? (
              <div className="text-center py-4">Loading...</div>
            ) : (
              <div className="table-responsive home-table-wrap">
                <table className="table table-striped table-hover align-middle om-table mb-0 home-orders-by-brand-table">
                  <thead className="table-primary">
                    <tr>
                      <th>Vendor</th>
                      <th>Total Orders</th>
                      <th>Pending</th>
                      <th>On Time</th>
                      <th>Delayed</th>
                      <th>Packed</th>
                      <th>Partial Shipped</th>
                      <th>Shipped</th>
                      <th className="home-pending-cbm-column">Total Pending CBM</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sortedVendorSummary.map((summary) => {
                      const vendorName = getVendorSummaryName(summary);
                      const brandPath = encodeURIComponent(selectedBrand);
                      const vendorPath = encodeURIComponent(vendorName);
                      return (
                        <tr key={vendorName}>
                          <td>{vendorName}</td>
                          <td
                            className="table-clickable"
                            onClick={() =>
                              navigate(`/orders/${brandPath}/${vendorPath}/all`)
                            }
                          >
                            {summary.totalOrders}
                          </td>
                          <td
                            className="table-clickable"
                            onClick={() =>
                              navigate(
                                `/orders/${brandPath}/${vendorPath}/Pending`,
                              )
                            }
                          >
                            {toNumber(summary.totalPending)}
                          </td>
                          <td
                            className="table-clickable"
                            onClick={() =>
                              navigate(
                                `/orders/${brandPath}/${vendorPath}/on-time`,
                              )
                            }
                          >
                            {summary.totalOnTime ?? 0}
                          </td>
                          <td
                            className="table-clickable"
                            onClick={() =>
                              navigate(
                                `/orders/${brandPath}/${vendorPath}/delayed`,
                              )
                            }
                          >
                            {summary.totalDelayedOrders}
                          </td>
                          <td
                            className="table-clickable"
                            onClick={() =>
                              navigate(
                                `/orders/${brandPath}/${vendorPath}/Packed`,
                              )
                            }
                          >
                            {toNumber(summary.totalPacked)}
                          </td>
                          <td
                            className="table-clickable"
                            onClick={() =>
                              navigate(
                                `/orders/${brandPath}/${vendorPath}/Partial%20Shipped`,
                              )
                            }
                          >
                            {summary.totalPartialShipped ?? 0}
                          </td>
                          <td
                            className="table-clickable"
                            onClick={() =>
                              navigate(
                                `/orders/${brandPath}/${vendorPath}/Shipped`,
                              )
                            }
                          >
                            {summary.totalShipped ?? 0}
                          </td>
                          <td className="home-pending-cbm-column">
                            Shipping: {formatCbm(summary.totalShippingPendingCbm)}
                            <br />
                            Packing: {formatCbm(summary.totalPackingPendingCbm)}
                          </td>
                        </tr>
                      );
                    })}

                    {visibleVendorSummary.length === 0 && (
                      <tr>
                        <td colSpan="9" className="text-center py-4">
                          No {vendorScope === "active" ? "active " : ""}vendors
                          found for {selectedBrand}
                          {selectedCountry === "all" ? "" : ` in ${selectedCountry}`}
                        </td>
                      </tr>
                    )}
                  </tbody>
                  {visibleVendorSummary.length > 0 && (
                    <tfoot>
                      <tr className="table-light fw-semibold">
                        <td>Total</td>
                        <td>{vendorTotals.totalOrders}</td>
                        <td>{vendorTotals.totalPending}</td>
                        <td>{vendorTotals.totalOnTime}</td>
                        <td>{vendorTotals.totalDelayedOrders}</td>
                        <td>{vendorTotals.totalPacked}</td>
                        <td>{vendorTotals.totalPartialShipped}</td>
                        <td>{vendorTotals.totalShipped}</td>
                        <td className="home-pending-cbm-column">
                          Shipping: {formatCbm(vendorTotals.totalShippingPendingCbm)}
                          <br />
                          Packing: {formatCbm(vendorTotals.totalPackingPendingCbm)}
                        </td>
                      </tr>
                    </tfoot>
                  )}
                </table>
              </div>
            )}
          </div>
        </div>

        {visibleVendorSummary.length > 0 && (
          <div className="d-flex justify-content-center align-items-center gap-3 mt-3">
            <button
              type="button"
              className="btn btn-outline-secondary btn-sm"
              disabled={page === 1}
              onClick={() => setPage((prev) => prev - 1)}
            >
              Prev
            </button>
            <span className="small fw-semibold">
              Page {page} of {totalPages}
            </span>
            <button
              type="button"
              className="btn btn-outline-secondary btn-sm"
              disabled={page === totalPages}
              onClick={() => setPage((prev) => prev + 1)}
            >
              Next
            </button>
          </div>
        )}

        <div className="card om-card mt-3">
          <div className="card-body p-0">
            <h3 className="h5 m-3">Orders With Today&apos;s ETD</h3>

            {todayEtdLoading ? (
              <div className="text-center py-4">Loading...</div>
            ) : (
              <div className="table-responsive home-table-wrap">
                <table className="table table-striped table-hover align-middle om-table mb-0 home-today-etd-table">
                  <thead className="table-primary">
                    <tr>
                      <th>Brand</th>
                      <th>Vendor</th>
                      <th>
                        <SortHeaderButton
                          label="Order Number"
                          isActive={todayEtdSortBy === "order_id"}
                          direction={todayEtdSortOrder}
                          onClick={() => handleTodayEtdSort("order_id", "asc")}
                        />
                      </th>
                      <th>
                        <SortHeaderButton
                          label="ETD"
                          isActive={todayEtdSortBy === "ETD"}
                          direction={todayEtdSortOrder}
                          onClick={() => handleTodayEtdSort("ETD", "desc")}
                        />
                      </th>
                      <th>Item Count</th>
                      <th>Status</th>
                      <th>Shipped</th>
                      <th>Inspection Done</th>
                      <th>Pending</th>
                      <th>Under Inspection</th>
                    </tr>
                  </thead>
                  <tbody>
                    {todayEtdOrders.map((order) => {
                      const brandLogo = brandLogosByName.get(
                        getBrandKey(order?.brand),
                      );
                      return (
                        <tr
                          key={`${order?.order_id || "order"}-${order?.ETD || ""}`}
                          className="table-clickable"
                          onClick={() =>
                            navigate(
                              `/orders?order_id=${encodeURIComponent(order?.order_id || "")}`,
                            )
                          }
                        >
                          <td>
                            {brandLogo ? (
                              <PreviewImage
                                src={brandLogo}
                                alt={order?.brand || selectedBrand || "brand"}
                                className="home-order-brand-logo"
                              />
                            ) : (
                              <span className="small fw-semibold">
                                {order?.brand || "N/A"}
                              </span>
                            )}
                          </td>
                          <td>{getOptionText(order?.vendor) || "N/A"}</td>
                          <td>{order?.order_id || "N/A"}</td>
                          <td>
                            <OrderEtdWithHistory
                              orderId={order?.order_id}
                              etd={order?.ETD}
                              revisedEtd={
                                order?.effective_ETD || order?.revised_ETD
                              }
                            />
                          </td>
                          <td>{Number(order?.itemCount || 0)}</td>
                          <td>{order?.status || "N/A"}</td>
                          <td>{Number(order?.shippedCount || 0)}</td>
                          <td>{Number(order?.inspectionDoneCount || 0)}</td>
                          <td>{Number(order?.pendingCount || 0)}</td>
                          <td>{Number(order?.underInspectionCount || 0)}</td>
                        </tr>
                      );
                    })}

                    {todayEtdOrders.length === 0 && (
                      <tr>
                        <td colSpan="10" className="text-center py-4">
                          {todayEtdError || "No orders found with today's ETD."}
                        </td>
                      </tr>
                    )}
                  </tbody>
                  {todayEtdOrders.length > 0 && (
                    <tfoot>
                      <tr className="table-light fw-semibold">
                        <td>Total</td>
                        <td>-</td>
                        <td>{todayEtdOrders.length} Orders</td>
                        <td>-</td>
                        <td>{todayEtdTotals.itemCount}</td>
                        <td>-</td>
                        <td>{todayEtdTotals.shippedCount}</td>
                        <td>{todayEtdTotals.inspectionDoneCount}</td>
                        <td>{todayEtdTotals.pendingCount}</td>
                        <td>{todayEtdTotals.underInspectionCount}</td>
                      </tr>
                    </tfoot>
                  )}
                </table>
              </div>
            )}
          </div>
        </div>

        <div className="card om-card mt-3">
          <div className="card-body">
            <h3 className="h5 mb-1">PO ETD Calendar</h3>
            <p className="text-muted small mb-3">Upcoming purchase order ETDs</p>
            <POEtdCalendar brand={selectedBrand} country={selectedCountry} />
          </div>
        </div>

        {hasPermission("containers", "view") && (
          <HomeContainerArrivals brand={selectedBrand} />
        )}
      </div>
    </>
  );
};

export default Home;
