import { useEffect, useMemo, useState } from "react";
import api from "../api/axios";
import { usePermissions } from "../auth/PermissionContext";
import { hasShipmentEditRole, isQcOnlyUserRole } from "../auth/permissions";
import Navbar from "../components/Navbar";
import ProductImageThumbnail from "../components/ProductImageThumbnail";
import { downloadBlobResponse } from "../services/pdfExport.service";
import { formatDateTimeIST } from "../utils/date";

const ENDPOINT = "/orders/goods-ready-to-ship";
const PAGE_SIZE = 25;
const EUDR_BADGES = {
  required: ["EUDR required", "text-bg-warning"],
  needs_hsn_review: ["HSN needed", "text-bg-danger"],
  not_required: ["EUDR not required", "text-bg-light"],
};

export default function GoodsReadyToShip() {
  const { hasPermission, role } = usePermissions();
  const isQcUser = isQcOnlyUserRole(role);
  const canEdit = !isQcUser && (hasPermission("shipments", "edit") || hasShipmentEditRole(role));
  const [rows, setRows] = useState([]);
  const [search, setSearch] = useState("");
  const [brandFilter, setBrandFilter] = useState("");
  const [vendorFilter, setVendorFilter] = useState("");
  const [eudrFilter, setEudrFilter] = useState("");
  const [readinessFilter, setReadinessFilter] = useState("");
  const [page, setPage] = useState(1);
  const [reload, setReload] = useState(0);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(null);
  const [exporting, setExporting] = useState("");
  const [loadError, setLoadError] = useState("");
  const [saveError, setSaveError] = useState("");
  const [exportError, setExportError] = useState("");

  useEffect(() => {
    const controller = new AbortController();

    async function load() {
      try {
        const { data } = await api.get(ENDPOINT, { signal: controller.signal });
        if (!controller.signal.aborted) setRows(data.data);
      } catch (error) {
        if (!controller.signal.aborted) {
          setLoadError(error.response?.data?.message || "Could not load goods ready to ship.");
        }
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }

    load();
    return () => controller.abort();
  }, [reload]);

  const { brands, vendors } = useMemo(() => ({
    brands: [...new Set([brandFilter, ...rows.map((row) => row.brand)].filter(Boolean))]
      .sort((a, b) => a.localeCompare(b)),
    vendors: [...new Set([vendorFilter, ...rows.map((row) => row.vendor)].filter(Boolean))]
      .sort((a, b) => a.localeCompare(b)),
  }), [rows, brandFilter, vendorFilter]);

  const query = search.trim().toLowerCase();
  const searchMatches = useMemo(() => rows.filter((row) =>
    [row.item_code, row.description, row.order_id, row.brand, row.vendor]
      .some((value) => String(value ?? "").toLowerCase().includes(query)),
  ), [rows, query]);

  const filtered = useMemo(() => {
    return searchMatches.filter((row) => {
      if (brandFilter && row.brand !== brandFilter) return false;
      if (vendorFilter && row.vendor !== vendorFilter) return false;
      if (eudrFilter && row.eudr_status !== eudrFilter) return false;
      const readiness = row.ready_to_ship ? "ready" : "not_ready";
      return !readinessFilter || readiness === readinessFilter;
    })
      .sort((a, b) => a.item_code.localeCompare(b.item_code, undefined, { numeric: true })
        || a.order_id.localeCompare(b.order_id, undefined, { numeric: true }));
  }, [searchMatches, brandFilter, vendorFilter, eudrFilter, readinessFilter]);
  const emptyMessage = isQcUser && query && searchMatches.length === 0
    ? "Not ready to ship"
    : "No matching fully packed orders available to ship.";
  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const currentPage = Math.min(page, totalPages);
  const first = (currentPage - 1) * PAGE_SIZE;
  const visibleRows = filtered.slice(first, first + PAGE_SIZE);
  const exportDisabled = loading || Boolean(loadError || saving || exporting) || filtered.length === 0;

  function refresh() {
    setLoading(true);
    setLoadError("");
    setReload((value) => value + 1);
  }

  async function exportReport(format) {
    setExporting(format);
    setExportError("");
    try {
      const response = await api.get(`${ENDPOINT}/export/${format}`, {
        params: {
          search: search.trim() || undefined,
          brand: brandFilter || undefined,
          vendor: vendorFilter || undefined,
          eudr_status: eudrFilter || undefined,
          readiness: readinessFilter || undefined,
        },
        responseType: "blob",
      });
      downloadBlobResponse(response, `goods-ready-to-ship-${new Date().toISOString().slice(0, 10)}.${format}`);
    } catch {
      setExportError(`Could not download the ${format === "pdf" ? "PDF" : "Excel"} export. Try again.`);
    } finally {
      setExporting("");
    }
  }

  async function setReady(row, ready) {
    if (ready && row.eudr_status === "required" && !window.confirm(
      `Confirm you checked the EUDR proofs for ${row.available_quantity} units of ${row.item_code} on PO ${row.order_id}.`,
    )) return;

    setSaving(row.id);
    setSaveError("");
    try {
      const { data } = await api.patch(`${ENDPOINT}/${row.id}`, {
        ready_to_ship: ready,
        readiness_revision: row.readiness_revision,
        item_code: row.item_code,
        hs_code: row.hs_code,
        qc_passed_quantity: row.qc_passed_quantity,
        available_quantity: row.available_quantity,
      });
      setRows((current) => current.flatMap((entry) => entry.id === row.id ? (data.data ? [data.data] : []) : [entry]));
    } catch (error) {
      setSaveError(error.response?.data?.message || "Could not save readiness. Refresh to check the current status.");
      if ([404, 409].includes(error.response?.status)) refresh();
    } finally {
      setSaving(null);
    }
  }

  return (
    <>
      <Navbar />
      <main className="page-shell py-3">
        <div className="d-flex flex-wrap justify-content-between align-items-center gap-2 mb-3">
          <h1 className="h4 mb-0">Goods Ready to Ship</h1>
          <div className="d-flex gap-2">
            <button type="button" className="btn btn-outline-primary btn-sm" disabled={exportDisabled}
              onClick={() => exportReport("xlsx")}>
              {exporting === "xlsx" ? "Exporting Excel…" : "Export Excel"}
            </button>
            <button type="button" className="btn btn-outline-primary btn-sm" disabled={exportDisabled}
              onClick={() => exportReport("pdf")}>
              {exporting === "pdf" ? "Exporting PDF…" : "Export PDF"}
            </button>
          </div>
        </div>
        <div className="d-flex align-items-end flex-wrap gap-2 mb-3">
          <div>
            <label className="form-label small mb-1" htmlFor="goods-ready-search">Find an item or PO</label>
            <input id="goods-ready-search" type="search" className="form-control form-control-sm" value={search}
              onChange={(event) => { setSearch(event.target.value); setPage(1); }} />
          </div>
          <div>
            <label className="form-label small mb-1" htmlFor="goods-ready-brand-filter">Brand</label>
            <select id="goods-ready-brand-filter" className="form-select form-select-sm" value={brandFilter}
              onChange={(event) => { setBrandFilter(event.target.value); setPage(1); }}>
              <option value="">All brands</option>
              {brands.map((brand) => <option key={brand} value={brand}>{brand}</option>)}
            </select>
          </div>
          <div>
            <label className="form-label small mb-1" htmlFor="goods-ready-vendor-filter">Vendor</label>
            <select id="goods-ready-vendor-filter" className="form-select form-select-sm" value={vendorFilter}
              onChange={(event) => { setVendorFilter(event.target.value); setPage(1); }}>
              <option value="">All vendors</option>
              {vendors.map((vendor) => <option key={vendor} value={vendor}>{vendor}</option>)}
            </select>
          </div>
          <div>
            <label className="form-label small mb-1" htmlFor="goods-ready-eudr-filter">EUDR Status</label>
            <select id="goods-ready-eudr-filter" className="form-select form-select-sm" value={eudrFilter}
              onChange={(event) => { setEudrFilter(event.target.value); setPage(1); }}>
              <option value="">All EUDR statuses</option>
              {Object.entries(EUDR_BADGES).map(([status, [label]]) => (
                <option key={status} value={status}>{label}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="form-label small mb-1" htmlFor="goods-ready-readiness-filter">Readiness</label>
            <select id="goods-ready-readiness-filter" className="form-select form-select-sm" value={readinessFilter}
              onChange={(event) => { setReadinessFilter(event.target.value); setPage(1); }}>
              <option value="">All readiness statuses</option>
              <option value="ready">Ready</option>
              <option value="not_ready">Not Ready</option>
            </select>
          </div>
          <button type="button" className="btn btn-outline-secondary btn-sm" disabled={loading || Boolean(saving)}
            onClick={() => { setSaveError(""); refresh(); }}>Refresh</button>
        </div>
        {loadError && <p className="alert alert-danger" role="alert">{loadError}</p>}
        {saveError && <p className="alert alert-danger" role="alert">{saveError}</p>}
        {exportError && <p className="alert alert-danger" role="alert">{exportError}</p>}
        {loading && <p className="text-secondary" role="status">Loading goods ready to ship…</p>}
        {!loading && !loadError && (
          <div className="card om-card">
            <div className="table-responsive overflow-x-auto">
              <table className="table table-hover align-middle om-table goods-ready-to-ship-table mb-0">
                <thead className="table-primary">
                  <tr>
                    <th scope="col">Item</th>
                    <th scope="col">PO</th>
                    <th scope="col">Brand</th>
                    <th scope="col">Vendor</th>
                    <th scope="col" className="text-end text-nowrap">QC Passed</th>
                    <th scope="col" className="text-end text-nowrap">Available to Ship</th>
                    <th scope="col">EUDR Status</th>
                    <th scope="col">Ready to Ship</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleRows.length === 0 && (
                    <tr><td colSpan={8} className="text-center py-4 text-secondary" role="status">{emptyMessage}</td></tr>
                  )}
                  {visibleRows.map((row) => {
                    const [eudrLabel, badgeClass] = EUDR_BADGES[row.eudr_status];
                    const isSaving = saving === row.id;

                    return (
                      <tr key={row.id}>
                        <th scope="row">
                          <div className="d-flex align-items-center gap-2">
                            <div className="flex-shrink-0">
                              <ProductImageThumbnail
                                src={row.product_image_url}
                                originalName={row.product_image_name}
                                alt={`${row.item_code} product image`}
                                size="sm"
                              />
                            </div>
                            <div>
                              <span className="text-nowrap">{row.item_code}</span>
                              {row.description && <div className="small text-secondary fw-normal">{row.description}</div>}
                            </div>
                          </div>
                        </th>
                        <td className="text-nowrap">{row.order_id}</td>
                        <td>{row.brand || "—"}</td>
                        <td>{row.vendor || "—"}</td>
                        <td className="text-end">{row.qc_passed_quantity.toLocaleString()}</td>
                        <td className="text-end fw-semibold">{row.available_quantity.toLocaleString()}</td>
                        <td>
                          <span className={`badge ${badgeClass}`}>{eudrLabel}</span>
                          {row.hs_code && <div className="small text-secondary mt-1">{row.hs_code}</div>}
                        </td>
                        <td>
                          <div className="form-check form-switch mb-0">
                            <input id={`ready-${row.id}`} className="form-check-input" type="checkbox" role="switch"
                              aria-label={`Ready to ship ${row.item_code} on PO ${row.order_id}`}
                              checked={row.ready_to_ship} disabled={!canEdit || Boolean(saving) || row.eudr_status === "needs_hsn_review"}
                              onChange={(event) => setReady(row, event.target.checked)} />
                            <label className="form-check-label text-nowrap" htmlFor={`ready-${row.id}`}>
                              {isSaving ? "Saving…" : row.ready_to_ship ? "Ready" : "Not ready"}
                            </label>
                          </div>
                          {row.ready_to_ship && <div className="small text-secondary">{row.confirmed_by} · {formatDateTimeIST(row.confirmed_at)}</div>}
                          {row.needs_reconfirmation && row.eudr_status !== "needs_hsn_review" && (
                            <div className="small text-secondary">Confirm updated line</div>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {filtered.length > 0 && (
              <div className="card-footer d-flex flex-wrap justify-content-between align-items-center gap-2 bg-transparent">
                <span className="small text-secondary">Showing {first + 1}–{first + visibleRows.length} of {filtered.length}</span>
                {totalPages > 1 && (
                  <div className="d-flex align-items-center gap-2">
                    <button type="button" className="btn btn-outline-secondary btn-sm" disabled={currentPage === 1}
                      onClick={() => setPage(currentPage - 1)}>Previous</button>
                    <button type="button" className="btn btn-outline-secondary btn-sm" disabled={currentPage === totalPages}
                      onClick={() => setPage(currentPage + 1)}>Next</button>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </main>
    </>
  );
}
