import { useEffect, useState } from "react";
import api from "../api/axios";
import AlignQcModal from "../components/AlignQcModal";
import Navbar from "../components/Navbar";
import { COUNTRY_OPTIONS } from "../constants/countries";

const INITIAL_QUERY = { country: "", vendor: "", order: "", item: "", page: 1 };

function AlignmentRow({ order, inspectors, unavailableMessage, onAlign }) {
  const [inspector, setInspector] = useState("");
  const itemCode = order.item.item_code;

  return (
    <tr>
      <td className="text-nowrap">{order.order_id}</td>
      <th scope="row">
        {itemCode}
        {order.item.description && (
          <div className="small text-secondary fw-normal">{order.item.description}</div>
        )}
      </th>
      <td>{order.vendor || "—"}</td>
      <td>{order.brand || "—"}</td>
      <td className="text-end">{order.quantity.toLocaleString()}</td>
      <td className="text-end">{order.open_quantity.toLocaleString()}</td>
      <td>
        <select
          className="form-select form-select-sm"
          aria-label={`Inspector for ${itemCode} on PO ${order.order_id}`}
          value={inspector}
          onChange={(event) => setInspector(event.target.value)}
          disabled={!inspectors.length}
        >
          <option value="">Select inspector</option>
          {inspectors.map(({ _id, name }) => <option key={_id} value={_id}>{name}</option>)}
        </select>
        {!inspectors.length && <div className="small text-secondary mt-1">{unavailableMessage}</div>}
      </td>
      <td>
        <button type="button" className="btn btn-primary btn-sm" disabled={!inspector}
          onClick={() => onAlign({ order, inspector })}>
          Align
        </button>
      </td>
    </tr>
  );
}

export default function AlignInspectors() {
  const [query, setQuery] = useState(INITIAL_QUERY);
  const [results, setResults] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [alignment, setAlignment] = useState(null);

  useEffect(() => {
    const controller = new AbortController();

    async function loadOrders() {
      try {
        const { data } = await api.get("/qc/alignment-orders", { params: query, signal: controller.signal });
        if (controller.signal.aborted) return;
        if (query.page > data.pagination.totalPages) {
          setQuery({ ...query, page: data.pagination.totalPages });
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
  }, [query]);

  function load(nextQuery) {
    setLoading(true);
    setError("");
    setSuccess("");
    setQuery({ ...query, ...nextQuery });
  }

  function search(event) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    load({ order: form.get("order").trim(), item: form.get("item").trim(), page: 1 });
  }

  function handleAlignmentSuccess() {
    setAlignment(null);
    load({});
    setSuccess(`Inspector aligned for ${alignment.order.item.item_code} on PO ${alignment.order.order_id}.`);
  }

  const inspectors = results?.inspectors || [];
  const firstInspectors = inspectors.filter(({ _id }) => results.first_inspection_inspectors.includes(_id));
  const pagination = results?.pagination;

  return (
    <>
      <Navbar />
      <main className="page-shell py-3">
        <h1 className="h4 mb-3">Align Inspectors</h1>
        <form className="d-flex align-items-end flex-wrap gap-2 mb-3" onSubmit={search}
          onReset={() => load(INITIAL_QUERY)}>
          <div>
            <label className="form-label small mb-1" htmlFor="alignment-country">Country</label>
            <select id="alignment-country" className="form-select form-select-sm" value={query.country}
              onChange={(event) => { setResults(null); load({ country: event.target.value, vendor: "", page: 1 }); }}>
              <option value="">All countries</option>
              {COUNTRY_OPTIONS.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
            </select>
          </div>
          <div>
            <label className="form-label small mb-1" htmlFor="alignment-vendor">Vendor</label>
            <select id="alignment-vendor" className="form-select form-select-sm" value={query.vendor}
              disabled={!results} onChange={(event) => load({ vendor: event.target.value, page: 1 })}>
              <option value="">All vendors</option>
              {results?.vendors.map((vendor) => <option key={vendor} value={vendor}>{vendor}</option>)}
            </select>
          </div>
          <div>
            <label className="form-label small mb-1" htmlFor="alignment-po">PO</label>
            <input id="alignment-po" name="order" type="search" className="form-control form-control-sm" />
          </div>
          <div>
            <label className="form-label small mb-1" htmlFor="alignment-item">Item code or description</label>
            <input id="alignment-item" name="item" type="search" className="form-control form-control-sm" />
          </div>
          <button type="submit" className="btn btn-primary btn-sm">Search</button>
          <button type="reset" className="btn btn-outline-secondary btn-sm">Clear filters</button>
        </form>

        {success && <p className="alert alert-success" role="status">{success}</p>}
        {error && <p className="alert alert-danger" role="alert">{error}</p>}
        {loading && <p className="text-secondary" role="status">Loading PO lines…</p>}
        {!loading && !error && results && (
          <div className="card om-card">
            <div className="table-responsive">
              <table className="table table-hover align-middle om-table mb-0">
                <thead className="table-primary">
                  <tr>
                    <th scope="col">PO</th>
                    <th scope="col">Item Code</th>
                    <th scope="col">Vendor</th>
                    <th scope="col">Brand</th>
                    <th scope="col" className="text-end text-nowrap">Order Qty</th>
                    <th scope="col" className="text-end text-nowrap">Open Qty</th>
                    <th scope="col">Inspector</th>
                    <th scope="col">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {!results.data.length && (
                    <tr><td colSpan={8} className="text-center py-4 text-secondary">No matching PO lines open for inspection.</td></tr>
                  )}
                  {results.data.map((order) => (
                    <AlignmentRow key={order._id} order={order} onAlign={setAlignment}
                      inspectors={order.first_inspection ? firstInspectors : inspectors}
                      unavailableMessage={order.first_inspection ? results.first_inspection_message : "No QC inspectors available."} />
                  ))}
                </tbody>
              </table>
            </div>
            {pagination.totalRecords > 0 && (
              <nav aria-label="Inspector alignment pages" className="card-footer d-flex flex-wrap align-items-center justify-content-between gap-2 bg-transparent">
                <span className="small text-secondary">
                  Showing {(pagination.page - 1) * pagination.limit + 1}–{(pagination.page - 1) * pagination.limit + results.data.length} of {pagination.totalRecords}
                </span>
                <div className="d-flex align-items-center gap-2">
                  <button type="button" className="btn btn-outline-secondary btn-sm" disabled={pagination.page === 1}
                    onClick={() => load({ page: pagination.page - 1 })}>Previous</button>
                  <span className="small">Page {pagination.page} of {pagination.totalPages}</span>
                  <button type="button" className="btn btn-outline-secondary btn-sm" disabled={pagination.page === pagination.totalPages}
                    onClick={() => load({ page: pagination.page + 1 })}>Next</button>
                </div>
              </nav>
            )}
          </div>
        )}
      </main>
      {alignment && (
        <AlignQcModal
          order={alignment.order}
          initialInspector={alignment.inspector}
          initialQuantityRequested={alignment.order.open_quantity}
          initialRequestType={alignment.order.request_type}
          openQuantity={alignment.order.open_quantity}
          onClose={() => setAlignment(null)}
          onSuccess={handleAlignmentSuccess}
        />
      )}
    </>
  );
}
