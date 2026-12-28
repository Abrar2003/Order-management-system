import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import api from "../api/axios";
import Navbar from "../components/Navbar";
import SampleModal from "../components/SampleModal";
import ContainerDocumentFields from "../components/ContainerDocumentFields";
import ProductWoodFields from "../components/ProductWoodFields";
import { woodCft, woodForm, eudrShipmentPayload } from "../utils/woodMetadata";
import SortHeaderButton from "../components/SortHeaderButton";
import { getUserFromToken } from "../auth/auth.utils";
import { hasShipmentPrivilegeRole, isViewOnlyUser } from "../auth/permissions";
import { usePermissions } from "../auth/PermissionContext";
import {
  getTodayDDMMYYYY,
  isValidDDMMYYYY,
  toDDMMYYYYInputValue,
  toISODateString,
} from "../utils/date";
import { useRememberSearchParams } from "../hooks/useRememberSearchParams";
import { useShippingInspectors } from "../hooks/useShippingInspectors";
import {
  getNextClientSortState,
  sortClientRows,
} from "../utils/clientSort";
import { areSearchParamsEquivalent } from "../utils/searchParams";
import {
  CONTAINER_FORMAT_ERROR_MESSAGE,
  isValidContainerNumber,
} from "../utils/container";
import { normalizeTextOptions } from "../utils/optionText";
import { validateContainerDocuments, withContainerDocuments } from "../utils/containerDocuments";
import "../App.css";

const toSafeNumber = (value) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
};

const getShippedQuantity = (shipmentEntries) =>
  (Array.isArray(shipmentEntries) ? shipmentEntries : []).reduce(
    (sum, entry) => sum + toSafeNumber(entry?.quantity),
    0,
  );

const toErrorMessage = (err, fallback) =>
  err?.response?.data?.message || err?.message || fallback;

const shipmentRequestError = (error) => {
  const status = error?.response?.status;
  if (!status || status === 408 || status >= 500) {
    const reason = status
      ? "The server could not confirm the shipment."
      : "No response was received for this shipment.";
    return `${reason} Check the order or sample shipment history before trying again.`;
  }
  const message = error.response.data?.message;
  if (typeof message === "string" && message.trim()) return message;
  return "The server rejected this shipment. Review the shipment details and try again.";
};

const normalizeSearchParam = (value) => String(value || "").trim();

const normalizeFilterParam = (value, fallback = "all") => {
  const cleaned = String(value || "").trim();
  if (!cleaned) return fallback;
  return cleaned;
};

const Container = () => {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  useRememberSearchParams(searchParams, setSearchParams, "bulk-shipping");
  const user = getUserFromToken();
  const { hasPermission } = usePermissions();
  const isViewOnly = isViewOnlyUser(user);
  const canFinalizeShipping =
    hasPermission("shipments", "edit") || hasShipmentPrivilegeRole(user?.role);

  const [containerNumber, setContainerNumber] = useState(() =>
    normalizeSearchParam(searchParams.get("container_number")),
  );
  const [invoiceNumber, setInvoiceNumber] = useState(() =>
    normalizeSearchParam(searchParams.get("invoice_number")),
  );
  const [documentFiles, setDocumentFiles] = useState({});
  const [documentInputVersion, setDocumentInputVersion] = useState(0);
  const [pendingDocumentUpload, setPendingDocumentUpload] = useState(null);
  const [documentUploadError, setDocumentUploadError] = useState("");
  const [shippingDate, setShippingDate] = useState(() =>
    toDDMMYYYYInputValue(searchParams.get("shipping_date"), getTodayDDMMYYYY()),
  );
  const [shippingEtd, setShippingEtd] = useState("");
  const [shippingEta, setShippingEta] = useState("");
  const [vendor, setVendor] = useState(() =>
    normalizeSearchParam(searchParams.get("vendor")),
  );
  const [stuffedById, setStuffedById] = useState("");
  const [vendors, setVendors] = useState([]);
  const [rows, setRows] = useState([]);
  const [sampleRows, setSampleRows] = useState([]);
  const [showSampleModal, setShowSampleModal] = useState(false);
  const [orderIdFilter, setOrderIdFilter] = useState(() =>
    normalizeSearchParam(searchParams.get("order_id")),
  );
  const [draftOrderIdFilter, setDraftOrderIdFilter] = useState(() =>
    normalizeSearchParam(searchParams.get("order_id")),
  );
  const [brandFilter, setBrandFilter] = useState(() =>
    normalizeSearchParam(searchParams.get("brand")),
  );
  const [draftBrandFilter, setDraftBrandFilter] = useState(brandFilter);
  const [statusFilter, setStatusFilter] = useState(() =>
    normalizeFilterParam(searchParams.get("status"), "all"),
  );
  const [draftStatusFilter, setDraftStatusFilter] = useState(() =>
    normalizeFilterParam(searchParams.get("status"), "all"),
  );
  const [loadingVendors, setLoadingVendors] = useState(true);
  const [loadingRows, setLoadingRows] = useState(false);
  const [saving, setSaving] = useState(false);
  const [eudrNeeded, setEudrNeeded] = useState(false);
  const [woodDrafts, setWoodDrafts] = useState({});
  const [error, setError] = useState("");
  const [failedShipments, setFailedShipments] = useState([]);
  const [success, setSuccess] = useState("");
  const [syncedQuery, setSyncedQuery] = useState(null);
  const [sortBy, setSortBy] = useState("orderId");
  const [sortOrder, setSortOrder] = useState("asc");
  const {
    inspectors,
    inspectorById,
    loadingInspectors,
    inspectorError,
  } = useShippingInspectors();

  const fetchVendors = useCallback(async () => {
    try {
      setLoadingVendors(true);
      const res = await api.get("/orders/brands-and-vendors");
      setVendors(normalizeTextOptions(res?.data?.vendors));
    } catch (err) {
      setVendors([]);
      setError(toErrorMessage(err, "Failed to load vendors."));
    } finally {
      setLoadingVendors(false);
    }
  }, []);

  const fetchVendorRows = useCallback(async (selectedVendor) => {
    setWoodDrafts({});
    if (!selectedVendor) {
      setRows([]);
      return;
    }

    try {
      setLoadingRows(true);
      setError("");

      const qcRows = [];
      let page = 1;
      let totalPages = 1;

      do {
        const res = await api.get("/qc/list", {
          params: {
            vendor: selectedVendor,
            page,
            limit: 100,
            sort: "-request_date",
            include_timber_cft: "1",
          },
        });

        const currentRows = Array.isArray(res?.data?.data) ? res.data.data : [];
        qcRows.push(...currentRows);
        totalPages = Math.max(1, Number(res?.data?.pagination?.totalPages || 1));
        page += 1;
      } while (page <= totalPages);

      const seen = new Set();
      const nextRows = [];

      qcRows.forEach((qc, index) => {
        const order = qc?.order && typeof qc.order === "object" ? qc.order : null;
        const orderDocumentId = String(order?._id || qc?.order || "").trim();
        if (!orderDocumentId) return;

        const status = String(order?.status || "").trim();

        const orderQuantity = toSafeNumber(
          qc?.quantities?.client_demand ?? order?.quantity,
        );
        const passed = toSafeNumber(qc?.quantities?.qc_passed);
        const pending = toSafeNumber(
          qc?.quantities?.pending ?? Math.max(0, orderQuantity - passed),
        );
        const shippedAlready = getShippedQuantity(order?.shipment);
        const remainingOrderQuantity = Math.max(0, orderQuantity - shippedAlready);
        const maxQuantity = Math.max(
          0,
          Math.min(remainingOrderQuantity, passed - shippedAlready),
        );

        if (maxQuantity <= 0) return;

        const key = `${orderDocumentId}__${qc?.item?.item_code || index}`;
        if (seen.has(key)) return;
        seen.add(key);

        nextRows.push({
          id: key,
          orderDocumentId,
          orderId: qc?.order_meta?.order_id || order?.order_id || "N/A",
          brand: normalizeSearchParam(order?.brand || qc?.order_meta?.brand),
          itemCode: qc?.item?.item_code || order?.item?.item_code || "N/A",
          timberCft: qc?.item?.timber_cft ?? null,
          wood: woodForm(qc?.item || {}),
          itemDescription:
            qc?.item?.description || order?.item?.description || "N/A",
          orderQuantity,
          passed,
          pending,
          status,
          maxQuantity,
          usePassed: false,
          quantityInput: "",
        });
      });

      nextRows.sort((a, b) => {
        const orderCmp = String(a.orderId).localeCompare(String(b.orderId));
        if (orderCmp !== 0) return orderCmp;
        return String(a.itemCode).localeCompare(String(b.itemCode));
      });

      setRows(nextRows);
    } catch (err) {
      setRows([]);
      setError(toErrorMessage(err, "Failed to load open orders for vendor."));
    } finally {
      setLoadingRows(false);
    }
  }, []);

  useEffect(() => {
    fetchVendors();
  }, [fetchVendors]);

  useEffect(() => {
    fetchVendorRows(vendor);
  }, [vendor, fetchVendorRows]);

  useEffect(() => {
    const currentQuery = searchParams.toString();
    if (syncedQuery === currentQuery) return;

    const nextContainerNumber = normalizeSearchParam(
      searchParams.get("container_number"),
    );
    const nextInvoiceNumber = normalizeSearchParam(
      searchParams.get("invoice_number"),
    );
    const nextShippingDate = toDDMMYYYYInputValue(
      searchParams.get("shipping_date"),
      getTodayDDMMYYYY(),
    );
    const nextVendor = normalizeSearchParam(searchParams.get("vendor"));
    const nextOrderIdFilter = normalizeSearchParam(searchParams.get("order_id"));
    const nextBrandFilter = normalizeSearchParam(searchParams.get("brand"));
    const nextStatusFilter = normalizeFilterParam(searchParams.get("status"), "all");

    setContainerNumber((prev) => (prev === nextContainerNumber ? prev : nextContainerNumber));
    setInvoiceNumber((prev) => (prev === nextInvoiceNumber ? prev : nextInvoiceNumber));
    setShippingDate((prev) => (prev === nextShippingDate ? prev : nextShippingDate));
    setVendor((prev) => (prev === nextVendor ? prev : nextVendor));
    setOrderIdFilter((prev) => (prev === nextOrderIdFilter ? prev : nextOrderIdFilter));
    setDraftOrderIdFilter((prev) => (prev === nextOrderIdFilter ? prev : nextOrderIdFilter));
    setBrandFilter((prev) => (prev === nextBrandFilter ? prev : nextBrandFilter));
    setDraftBrandFilter((prev) => (prev === nextBrandFilter ? prev : nextBrandFilter));
    setStatusFilter((prev) => (prev === nextStatusFilter ? prev : nextStatusFilter));
    setDraftStatusFilter((prev) => (prev === nextStatusFilter ? prev : nextStatusFilter));
    setSyncedQuery((prev) => (prev === currentQuery ? prev : currentQuery));
  }, [searchParams, syncedQuery]);

  useEffect(() => {
    const currentQuery = searchParams.toString();
    if (syncedQuery !== currentQuery) return;

    const next = new URLSearchParams();
    const containerValue = normalizeSearchParam(containerNumber);
    const invoiceValue = normalizeSearchParam(invoiceNumber);
    const vendorValue = normalizeSearchParam(vendor);
    const orderIdValue = normalizeSearchParam(orderIdFilter);
    const shippingDateIso = toISODateString(shippingDate);

    if (containerValue) next.set("container_number", containerValue);
    if (invoiceValue) next.set("invoice_number", invoiceValue);
    if (shippingDateIso) next.set("shipping_date", shippingDateIso);
    if (vendorValue) next.set("vendor", vendorValue);
    if (orderIdValue) next.set("order_id", orderIdValue);
    if (brandFilter) next.set("brand", brandFilter);
    if (statusFilter && statusFilter !== "all") next.set("status", statusFilter);

    if (!areSearchParamsEquivalent(next, searchParams)) {
      setSearchParams(next, { replace: true });
    }
  }, [
    brandFilter,
    containerNumber,
    invoiceNumber,
    orderIdFilter,
    searchParams,
    setSearchParams,
    shippingDate,
    statusFilter,
    syncedQuery,
    vendor,
  ]);

  const orderIdOptions = useMemo(
    () =>
      [...new Set(
        [...rows, ...sampleRows]
          .map((row) => String(row.orderId || "").trim())
          .filter(Boolean),
      )]
        .sort((a, b) => a.localeCompare(b)),
    [rows, sampleRows],
  );

  const statusOptions = useMemo(
    () =>
      [...new Set(
        [...rows, ...sampleRows]
          .map((row) => String(row.status || "").trim())
          .filter(Boolean),
      )]
        .sort((a, b) => a.localeCompare(b)),
    [rows, sampleRows],
  );

  const combinedRows = useMemo(() => [...rows, ...sampleRows], [rows, sampleRows]);
  const brandOptions = useMemo(
    () => normalizeTextOptions(combinedRows.map((row) => row.brand)),
    [combinedRows],
  );

  const filteredRows = useMemo(() => {
    const normalizedOrderId = String(orderIdFilter || "").trim().toLowerCase();
    const normalizedStatus = String(statusFilter || "all").trim();

    return combinedRows.filter((row) => {
      const matchesOrderId = normalizedOrderId
        ? String(row.orderId || "").toLowerCase().includes(normalizedOrderId)
        : true;
      const matchesStatus =
        normalizedStatus === "all"
          ? true
          : String(row.status || "").trim() === normalizedStatus;

      const matchesBrand = !brandFilter || row.brand === brandFilter;

      return matchesOrderId && matchesBrand && matchesStatus;
    });
  }, [brandFilter, combinedRows, orderIdFilter, statusFilter]);

  const selectedRows = useMemo(
    () =>
      combinedRows
        .map((row) => ({ ...row, quantity: Number(row.quantityInput) }))
        .filter((row) => Number.isFinite(row.quantity) && row.quantity > 0),
    [combinedRows],
  );

  const selectedOutsideFilters = useMemo(() => {
    const filteredIds = new Set(filteredRows.map((row) => row.id));
    return selectedRows.filter((row) => !filteredIds.has(row.id));
  }, [filteredRows, selectedRows]);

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

  const handleApplyFilters = useCallback((event) => {
    event?.preventDefault();
    setOrderIdFilter(normalizeSearchParam(draftOrderIdFilter));
    setBrandFilter(draftBrandFilter);
    setStatusFilter(normalizeFilterParam(draftStatusFilter, "all"));
  }, [draftBrandFilter, draftOrderIdFilter, draftStatusFilter]);

  const handleClearFilters = useCallback(() => {
    setDraftOrderIdFilter("");
    setDraftBrandFilter("");
    setDraftStatusFilter("all");
    setOrderIdFilter("");
    setBrandFilter("");
    setStatusFilter("all");
  }, []);

  const sortedRows = useMemo(() => {
    const sorted = sortClientRows([...filteredRows, ...selectedOutsideFilters], {
      sortBy,
      sortOrder,
      getSortValue: (row, column) => {
        if (column === "orderId") return row?.orderId;
        if (column === "itemCode") return row?.itemCode;
        if (column === "itemDescription") return row?.itemDescription;
        if (column === "orderQuantity") return Number(row?.orderQuantity || 0);
        if (column === "passed") return Number(row?.passed || 0);
        if (column === "pending") return Number(row?.pending || 0);
        if (column === "status") return row?.status;
        return "";
      },
    });

    if (!orderIdFilter && !brandFilter) return sorted;

    const selectedIds = new Set(selectedRows.map((row) => row.id));
    return [
      ...sorted.filter((row) => selectedIds.has(row.id)),
      ...sorted.filter((row) => !selectedIds.has(row.id)),
    ];
  }, [brandFilter, filteredRows, orderIdFilter, selectedOutsideFilters, selectedRows, sortBy, sortOrder]);

  const handleUsePassedToggle = (rowId, checked) => {
    const updateRows = (prevRows) =>
      prevRows.map((row) => {
        if (row.id !== rowId) return row;
        if (row.lineType === "sample") {
          return row;
        }

        if (checked) {
          return {
            ...row,
            usePassed: true,
            quantityInput: String(row.maxQuantity),
          };
        }

        return {
          ...row,
          usePassed: false,
          quantityInput: "",
        };
      });

    setRows(updateRows);
    setSampleRows(updateRows);
  };

  const handleQuantityChange = (rowId, rawValue) => {
    const updateRows = (prevRows) =>
      prevRows.map((row) => {
        if (row.id !== rowId || row.usePassed) return row;

        if (rawValue === "") {
          return { ...row, quantityInput: "" };
        }

        const parsed = Number.parseInt(rawValue, 10);
        if (!Number.isFinite(parsed)) return row;

        const clamped = Math.max(0, Math.min(row.maxQuantity, parsed));
        return { ...row, quantityInput: String(clamped) };
      });

    setRows(updateRows);
    setSampleRows(updateRows);
  };

  const previewRows = selectedRows.map(row => ({ ...row,
    timberCft: eudrNeeded ? woodCft(woodDrafts[row.itemCode] || row.wood || woodForm()) : row.timberCft,
  }));
  const selectedTimberMilliCft = previewRows.reduce((sum, row) => row.timberCft == null || !Number.isFinite(row.timberCft) ? sum : sum + Math.round(row.timberCft * 1000 * row.quantity), 0);
  const selectedMissingTimberCft = previewRows.filter(row => row.timberCft == null || !Number.isFinite(row.timberCft)).length;
  const selectedItems = new Map(selectedRows.map(row => [row.itemCode, row]));
  const shippingEstimates = {
    shipping_ETD: shippingEtd || undefined,
    shipping_ETA: shippingEta || undefined,
  };

  const clearContainerDocuments = () => {
    setDocumentFiles({});
    setDocumentInputVersion((version) => version + 1);
    setPendingDocumentUpload(null);
    setDocumentUploadError("");
  };

  const uploadContainerDocuments = async (upload) => {
    setDocumentUploadError("");
    try {
      await api.post("/orders/containers/documents", withContainerDocuments({
        current_container: upload.container,
        shipment_ids: JSON.stringify(upload.shipmentIds),
      }, documentFiles));
      clearContainerDocuments();
      return true;
    } catch (err) {
      setPendingDocumentUpload(upload);
      setDocumentUploadError(err?.response?.data?.message || "Could not save the container documents.");
      return false;
    }
  };

  const retryContainerDocuments = async () => {
    setSaving(true);
    try {
      if (await uploadContainerDocuments(pendingDocumentUpload)) {
        setSuccess(`Documents saved for container ${pendingDocumentUpload.container}.`);
      }
    } finally {
      setSaving(false);
    }
  };

  const handleBulkFinalize = async () => {
    setError("");
    setFailedShipments([]);
    setSuccess("");

    if (!canFinalizeShipping) {
      setError("You are not allowed to finalize shipments.");
      return;
    }

    const container = String(containerNumber || "").trim();
    if (!container) {
      setError("Container number is required.");
      return;
    }
    if (!isValidContainerNumber(container)) {
      setError(CONTAINER_FORMAT_ERROR_MESSAGE);
      return;
    }

    const invoiceNumberValue = String(invoiceNumber || "").trim();
    const stuffedBy = inspectorById.get(String(stuffedById || "").trim());

    if (!shippingDate) {
      setError("Shipping date is required.");
      return;
    }
    const shippingDateIso = toISODateString(shippingDate);
    if (!shippingDateIso || !isValidDDMMYYYY(shippingDate)) {
      setError("Shipping date must be in DD/MM/YYYY format.");
      return;
    }

    if (!vendor) {
      setError("Please select a vendor.");
      return;
    }
    if (!stuffedBy) {
      setError("Please select the inspector who was present during stuffing.");
      return;
    }

    if (selectedRows.length === 0) {
      setError("Select at least one row by checking it or entering quantity.");
      return;
    }

    const documentError = validateContainerDocuments(documentFiles);
    if (documentError) {
      setError(documentError);
      return;
    }
    const hasDocuments = Object.values(documentFiles).some(Boolean);

    setSaving(true);
    try {
      const failures = [];
      const shipmentIds = [];
      let succeededCount = 0;
      let attemptedRequest = false;
      // Save sequentially because different POs may update the same item's wood metadata.
      for (const row of selectedRows) {
        if (row.quantity > row.maxQuantity) {
          failures.push({ row, message: `Quantity ${row.quantity} exceeds the available quantity of ${row.maxQuantity}.` });
          continue;
        }

        let eudrPayload;
        try {
          const wood = woodDrafts[row.itemCode] || selectedItems.get(row.itemCode).wood || woodForm();
          eudrPayload = eudrShipmentPayload(eudrNeeded, wood);
        } catch (error) {
          failures.push({ row, message: error.message });
          continue;
        }

        attemptedRequest = true;
        try {
          const { data } = await api.patch(row.lineType === "sample"
            ? `/samples/${row.orderDocumentId}/finalize-shipment`
            : `/orders/finalize-order/${row.orderDocumentId}`, {
            ...eudrPayload,
            stuffing_date: shippingDateIso,
            ...shippingEstimates,
            container,
            invoice_number: invoiceNumberValue,
            stuffed_by: stuffedBy,
            quantity: row.quantity,
            remarks: row.lineType === "sample" ? row.itemDescription || "Bulk container shipment" : "Bulk container shipment",
          });
          succeededCount += 1;
          if (data.shipment_id) shipmentIds.push(data.shipment_id);
        } catch (error) {
          failures.push({ row, message: shipmentRequestError(error) });
        }
      }

      setFailedShipments(failures);
      if (succeededCount > 0) {
        setSuccess(
          `${succeededCount} shipment${succeededCount > 1 ? "s" : ""} added to container ${container}.`,
        );
        if (hasDocuments) {
          await uploadContainerDocuments({ container, shipmentIds });
        }
      }

      if (attemptedRequest) {
        setSampleRows([]);
        await fetchVendorRows(vendor);
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <Navbar />

      <div className="page-shell py-3">
        <div className="d-flex justify-content-between align-items-center mb-3">
          <button
            type="button"
            className="btn btn-outline-secondary btn-sm"
            onClick={() => navigate(-1)}
          >
            Back
          </button>
          <h2 className="h4 mb-0">Bulk Shipping</h2>
          <div className="d-flex gap-2">
            {canFinalizeShipping && !isViewOnly && (
              <button
                type="button"
                className="btn btn-outline-secondary btn-sm"
                onClick={() => setShowSampleModal(true)}
              >
                Add Sample
              </button>
            )}
            <button
              type="button"
              className="btn btn-outline-secondary btn-sm"
              onClick={() => fetchVendorRows(vendor)}
              disabled={!vendor || loadingRows}
            >
              {loadingRows ? "Loading..." : "Refresh"}
            </button>
          </div>
        </div>

        {!canFinalizeShipping && (
          <div className="alert alert-warning mb-3">
            You can view this page, but only admin/manager/dev can finalize
            shipments.
          </div>
        )}

        <div className="card om-card mb-3">
          <div className="card-body">
            <div className="row g-2 align-items-end">
              {!isViewOnly && (
                <div className="col-sm-6 col-lg-3">
                  <label className="form-label">Container Number</label>
                  <input
                    type="text"
                    className="form-control"
                    value={containerNumber}
                    onChange={(e) => setContainerNumber(e.target.value)}
                    placeholder="e.g. AAAA-111111-2"
                  />
                </div>
              )}

              {!isViewOnly && (
                <div className="col-sm-6 col-lg-3">
                  <label className="form-label">Invoice Number (Optional)</label>
                  <input
                    type="text"
                    className="form-control"
                    value={invoiceNumber}
                    onChange={(e) => setInvoiceNumber(e.target.value)}
                    placeholder="Enter invoice number"
                  />
                </div>
              )}

              {!isViewOnly && (
                <div className="col-sm-6 col-lg-3">
                  <label className="form-label">Stuffed By</label>
                  <select
                    className="form-select"
                    value={stuffedById}
                    onChange={(e) => setStuffedById(e.target.value)}
                    disabled={loadingInspectors}
                  >
                    <option value="">
                      {loadingInspectors ? "Loading inspectors..." : "Select inspector"}
                    </option>
                    {inspectors.map((inspector) => (
                      <option key={inspector.id} value={inspector.id}>
                        {inspector.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="col-sm-6 col-lg-3">
                <label className="form-label">Vendor</label>
                <select
                  className="form-select"
                  value={vendor}
                  onChange={(e) => {
                    setVendor(e.target.value);
                    handleClearFilters();
                    setError("");
                    setSuccess("");
                  }}
                  disabled={loadingVendors}
                >
                  <option value="">Select Vendor</option>
                  {vendors.map((entry) => (
                    <option key={entry} value={entry}>
                      {entry}
                    </option>
                  ))}
                </select>
              </div>

              {!isViewOnly && (
                <>
                  <div className="col-sm-6 col-lg-3">
                    <label className="form-label" htmlFor="bulk-shipping-date">Shipping Date</label>
                    <input
                      id="bulk-shipping-date"
                      type="date"
                      lang="en-GB"
                      className="form-control"
                      value={toISODateString(shippingDate)}
                      onChange={(e) =>
                        setShippingDate(toDDMMYYYYInputValue(e.target.value, ""))
                      }
                    />
                  </div>
                  <div className="col-sm-6 col-lg-3">
                    <label className="form-label" htmlFor="bulk-shipping-etd">ETD (Optional)</label>
                    <input
                      id="bulk-shipping-etd"
                      type="date"
                      lang="en-GB"
                      className="form-control"
                      value={shippingEtd}
                      onChange={(e) => setShippingEtd(e.target.value)}
                    />
                  </div>
                  <div className="col-sm-6 col-lg-3">
                    <label className="form-label" htmlFor="bulk-shipping-eta">ETA (Optional)</label>
                    <input
                      id="bulk-shipping-eta"
                      type="date"
                      lang="en-GB"
                      className="form-control"
                      value={shippingEta}
                      onChange={(e) => setShippingEta(e.target.value)}
                    />
                  </div>
                </>
              )}

              {!isViewOnly && (
                <div className="col-sm-6 col-lg-3 d-grid">
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={handleBulkFinalize}
                    disabled={
                      saving
                      || Boolean(pendingDocumentUpload)
                      || loadingRows
                      || loadingInspectors
                      || selectedRows.length === 0
                      || !canFinalizeShipping
                    }
                  >
                    {saving ? "Saving..." : "Finalize Bulk"}
                  </button>
                </div>
              )}
            </div>
            {!isViewOnly && canFinalizeShipping && (
              <div className="mt-3">
                <ContainerDocumentFields
                  key={documentInputVersion}
                  idPrefix="bulk-container"
                  disabled={saving || Boolean(pendingDocumentUpload)}
                  onChange={(key, file) => setDocumentFiles((current) => ({ ...current, [key]: file }))}
                />
                {pendingDocumentUpload && (
                  <div className="alert alert-warning mt-3 mb-0" role="alert">
                    <div>Shipments were saved for {pendingDocumentUpload.container}. {documentUploadError}</div>
                    <div className="d-flex gap-2 mt-2">
                      <button type="button" className="btn btn-sm btn-primary" onClick={retryContainerDocuments} disabled={saving}>
                        Retry File Upload
                      </button>
                      <button type="button" className="btn btn-sm btn-outline-secondary" onClick={clearContainerDocuments} disabled={saving}>
                        Skip Files
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
            {inspectorError && !isViewOnly && (
              <div className="alert alert-warning mt-3 mb-0">{inspectorError}</div>
            )}
          </div>
        </div>

        <div className="card om-card mb-3">
          <div className="card-body">
            <div className="d-flex flex-wrap gap-2 mb-2">
              <span className="om-summary-chip">Vendor: {vendor || "N/A"}</span>
              <span className="om-summary-chip">Total Rows: {combinedRows.length}</span>
              <span className="om-summary-chip">
                Filtered Rows: {filteredRows.length}
              </span>
              {!isViewOnly && (
                <span className="om-summary-chip">
                  Selected: {selectedRows.length}
                  {selectedOutsideFilters.length > 0 && ` (${selectedOutsideFilters.length} outside filters)`}
                </span>
              )}
              {!isViewOnly && <span className="om-summary-chip">Selected stuffed CFT: {(selectedTimberMilliCft / 1000).toFixed(3)}</span>}
            </div>
            {!isViewOnly && selectedMissingTimberCft > 0 && <div className="alert alert-warning py-2">{selectedMissingTimberCft} selected line(s) have no Timber_CFT and are excluded from this preview.</div>}
            {!isViewOnly && canFinalizeShipping && <>
              <label className="form-check mb-3"><input type="checkbox" className="form-check-input" checked={eudrNeeded} onChange={e => setEudrNeeded(e.target.checked)} disabled={saving} />EUDR needed</label>
              {eudrNeeded && <p className="small text-secondary">Select items below, then fill CFT per item, wood type and HSN for each selected item. These details will be saved to the items.</p>}
              {eudrNeeded && [...selectedItems.values()].map(row => <div className="mb-3" key={row.itemCode}>
                <h6>{row.itemCode} — {row.itemDescription}</h6>
                <ProductWoodFields value={woodDrafts[row.itemCode] || row.wood || woodForm()} onChange={value => setWoodDrafts(prev => ({ ...prev, [row.itemCode]: value }))} disabled={saving} />
              </div>)}
            </>}

            <form className="row g-2 align-items-end" onSubmit={handleApplyFilters}>
              <div className="col-sm-6 col-lg-3">
                <label className="form-label" htmlFor="bulk-shipping-po">Filter by PO</label>
                <input
                  id="bulk-shipping-po"
                  type="text"
                  className="form-control"
                  value={draftOrderIdFilter}
                  list="bulk-container-order-id-options"
                  onChange={(e) => setDraftOrderIdFilter(e.target.value)}
                  placeholder="Type PO number"
                />
                <datalist id="bulk-container-order-id-options">
                  {orderIdOptions.map((orderId) => (
                    <option key={orderId} value={orderId} />
                  ))}
                </datalist>
              </div>
              <div className="col-sm-6 col-lg-3">
                <label className="form-label" htmlFor="bulk-shipping-brand">Filter by Brand</label>
                <select
                  id="bulk-shipping-brand"
                  className="form-select"
                  value={draftBrandFilter}
                  onChange={(e) => setDraftBrandFilter(e.target.value)}
                >
                  <option value="">All Brands</option>
                  {brandOptions.map((brand) => (
                    <option key={brand} value={brand}>
                      {brand}
                    </option>
                  ))}
                </select>
              </div>
              <div className="col-sm-6 col-lg-3">
                <label className="form-label" htmlFor="bulk-shipping-status">Filter by Status</label>
                <select
                  id="bulk-shipping-status"
                  className="form-select"
                  value={draftStatusFilter}
                  onChange={(e) => setDraftStatusFilter(e.target.value)}
                >
                  <option value="all">All Status</option>
                  {statusOptions.map((status) => (
                    <option key={status} value={status}>
                      {status}
                    </option>
                  ))}
                </select>
              </div>
              <div className="col-sm-6 col-lg-3 d-flex flex-wrap gap-2">
                <button type="submit" className="btn btn-primary">
                  Apply
                </button>
                <button
                  type="button"
                  className="btn btn-outline-secondary"
                  onClick={handleClearFilters}
                >
                  Clear Filters
                </button>
              </div>
            </form>
          </div>
        </div>

        {error && <div className="alert alert-danger mb-3" role="alert">{error}</div>}
        {success && <div className="alert alert-success mb-3" role="status">{success}</div>}
        {failedShipments.length > 0 && (
          <div className="alert alert-danger mb-3" role="alert">
            <strong>{failedShipments.length} shipment{failedShipments.length === 1 ? "" : "s"} could not be finalized.</strong>
            <ul className="mb-0 mt-1">
              {failedShipments.map(({ row, message }) => (
                <li key={row.id}><strong>{row.orderId} / {row.itemCode}</strong> — {message}</li>
              ))}
            </ul>
          </div>
        )}

        <div className="card om-card">
          <div className="card-body p-0">
            {!vendor ? (
              <div className="text-center py-4">Select a vendor to load orders.</div>
            ) : loadingRows ? (
              <div className="text-center py-4">Loading...</div>
            ) : (
              <div className="table-responsive">
                <table className="table table-striped table-hover align-middle om-table mb-0">
                  <thead className="table-primary">
                    <tr>
                      <th>
                        <SortHeaderButton
                          label="Order ID"
                          isActive={sortBy === "orderId"}
                          direction={sortOrder}
                          onClick={() => handleSortColumn("orderId", "asc")}
                        />
                      </th>
                      <th>
                        <SortHeaderButton
                          label="Item Code"
                          isActive={sortBy === "itemCode"}
                          direction={sortOrder}
                          onClick={() => handleSortColumn("itemCode", "asc")}
                        />
                      </th>
                      <th>
                        <SortHeaderButton
                          label="Item Description"
                          isActive={sortBy === "itemDescription"}
                          direction={sortOrder}
                          onClick={() => handleSortColumn("itemDescription", "asc")}
                        />
                      </th>
                      <th>
                        <SortHeaderButton
                          label="Order Quantity"
                          isActive={sortBy === "orderQuantity"}
                          direction={sortOrder}
                          onClick={() => handleSortColumn("orderQuantity", "desc")}
                        />
                      </th>
                      <th>
                        <SortHeaderButton
                          label="Passed"
                          isActive={sortBy === "passed"}
                          direction={sortOrder}
                          onClick={() => handleSortColumn("passed", "desc")}
                        />
                      </th>
                      <th>
                        <SortHeaderButton
                          label="Pending"
                          isActive={sortBy === "pending"}
                          direction={sortOrder}
                          onClick={() => handleSortColumn("pending", "desc")}
                        />
                      </th>
                      <th>
                        <SortHeaderButton
                          label="Status"
                          isActive={sortBy === "status"}
                          direction={sortOrder}
                          onClick={() => handleSortColumn("status", "asc")}
                        />
                      </th>
                      {!isViewOnly && <th>Check</th>}
                      {!isViewOnly && <th>Quantity</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {sortedRows.length === 0 && (
                      <tr>
                        <td colSpan={isViewOnly ? "7" : "9"} className="text-center py-4">
                          No rows match the current filters.
                        </td>
                      </tr>
                    )}

                    {sortedRows.map((row) => (
                      <tr key={row.id}>
                        <td>{row.orderId}</td>
                        <td>{row.itemCode}</td>
                        <td>{row.itemDescription}</td>
                        <td>{row.orderQuantity}</td>
                        <td>{row.passed}</td>
                        <td>{row.pending}</td>
                        <td>{row.status}</td>
                        {!isViewOnly && (
                          <td>
                            <input
                              type="checkbox"
                              checked={row.usePassed}
                              onChange={(e) =>
                                handleUsePassedToggle(row.id, e.target.checked)
                              }
                              disabled={row.maxQuantity <= 0 || row.lineType === "sample"}
                            />
                          </td>
                        )}
                        {!isViewOnly && (
                          <td>
                            <input
                              type="number"
                              className="form-control form-control-sm"
                              value={row.quantityInput}
                              onChange={(e) =>
                                handleQuantityChange(row.id, e.target.value)
                              }
                              min="0"
                              max={row.maxQuantity}
                              disabled={row.usePassed || row.maxQuantity <= 0}
                              placeholder="0"
                            />
                            <div className="small text-secondary mt-1">
                              Max: {row.maxQuantity}
                            </div>
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      </div>
      {showSampleModal && (
        <SampleModal
          mode="ship"
          vendorOptions={vendors}
          shippingContext={{
            eudr_needed: eudrNeeded,
            stuffing_date: toISODateString(shippingDate),
            ...shippingEstimates,
            container: String(containerNumber || "").trim(),
            invoice_number: String(invoiceNumber || "").trim(),
            stuffed_by: inspectorById.get(String(stuffedById || "").trim()) || null,
          }}
          onClose={() => setShowSampleModal(false)}
          onShipped={async (sample) => {
            setShowSampleModal(false);
            setSuccess(
              `Sample ${String(sample?.code || "").trim() || ""} added to container ${String(containerNumber || "").trim() || "N/A"}.`,
            );
            await fetchVendorRows(vendor);
          }}
        />
      )}
    </>
  );
};

export default Container;
