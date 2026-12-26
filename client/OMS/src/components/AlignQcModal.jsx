import { useEffect, useId, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import axios from "../api/axios";
import {
  getTodayDDMMYYYY,
  isValidDDMMYYYY,
  toDDMMYYYYInputValue,
  toISODateString,
} from "../utils/date";
import { formatCbm } from "../utils/cbm";
import { getUserFromToken } from "../auth/auth.utils";
import { isAdminLikeRole, isManagerLikeRole, normalizeUserRole } from "../auth/permissions";
import "../App.css";

const normalizeRequestType = (value) =>
  String(value || "").trim().toUpperCase() === "AQL" ? "AQL" : "FULL";

const normalizeInspectionStatus = (value) =>
  String(value || "").trim().toLowerCase();

const formatAdminReminderWarnings = (reminders = []) => {
  const groups = new Map();
  (Array.isArray(reminders) ? reminders : []).forEach((reminder) => {
    const label = `${reminder?.item_code || "Item"} · PO ${reminder?.order_id || "N/A"}`;
    groups.set(label, [...(groups.get(label) || []), reminder?.comment || ""]);
  });
  return [
    "Pending Admin reminders:",
    ...[...groups].flatMap(([label, comments]) => [label, ...comments.map((comment) => `  - ${comment}`)]),
    "Press OK to acknowledge and continue, or Cancel to keep this request open.",
  ].join("\n");
};

const getInitialRequestDateValue = ({
  value = "",
} = {}) => {
  return toDDMMYYYYInputValue(value, "") || getTodayDDMMYYYY();
};

const AlignQCModal = ({
  order,
  onClose,
  onSuccess,
  initialInspector = "",
  initialQuantityRequested = "",
  initialRequestDate = "",
  initialRequestType = "FULL",
  openQuantity = null,
}) => {
  const navigate = useNavigate();
  const requestQuantityId = useId();
  const user = getUserFromToken();
  const normalizedRole = normalizeUserRole(user?.role);
  const isInspectionManager = normalizedRole === "inspection_manager";
  const isManager =
    !isAdminLikeRole(normalizedRole) &&
    isManagerLikeRole(normalizedRole) &&
    !isInspectionManager;
  const todayIso = toISODateString(new Date());
  const managerMinAllowedDateIso = (() => {
    const minDate = new Date();
    minDate.setDate(minDate.getDate() - 2);
    return toISODateString(minDate);
  })();
  const [inspectors, setInspectors] = useState([]);
  const [alignmentOptionsLoading, setAlignmentOptionsLoading] = useState(true);
  const [alignmentOptionsError, setAlignmentOptionsError] = useState("");
  const firstInspectionAlertedItemRef = useRef("");
  const [inspector, setInspector] = useState(
    initialInspector ? String(initialInspector) : "",
  );
  const [requestType, setRequestType] = useState(
    normalizeRequestType(initialRequestType),
  );
  const [request_date, setReqDate] = useState(
    getInitialRequestDateValue({
      value: initialRequestDate,
    }),
  );
  const [quantityRequested, setQuantityRequested] = useState(
    initialQuantityRequested !== undefined && initialQuantityRequested !== null
      ? String(initialQuantityRequested)
      : "",
  );
  const [selectedDateRequests, setSelectedDateRequests] = useState([]);
  const [selectedDateRequestsLoading, setSelectedDateRequestsLoading] = useState(false);
  const [selectedDateRequestsError, setSelectedDateRequestsError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const parsedOpenQuantity = Number(openQuantity);
  const fallbackOpenQuantity = Number(order?.quantity);
  const effectiveOpenQuantity = Number.isFinite(parsedOpenQuantity)
    ? parsedOpenQuantity
    : Number.isFinite(fallbackOpenQuantity)
      ? fallbackOpenQuantity
      : 0;
  const parsedRequestedQuantity = Number(quantityRequested);
  const requestedQuantityNumber = Number.isFinite(parsedRequestedQuantity)
    ? Math.max(0, parsedRequestedQuantity)
    : 0;

  useEffect(() => {
    const itemCode = String(order?.item?.item_code || "").trim();
    let cancelled = false;

    setAlignmentOptionsLoading(true);
    setAlignmentOptionsError("");
    axios
      .get("/qc/alignment-options", { params: { item_code: itemCode } })
      .then((res) => {
        if (cancelled) return;
        const options = res?.data || {};
        const eligibleInspectors = Array.isArray(options.inspectors)
          ? options.inspectors
          : [];
        setInspectors(eligibleInspectors);
        setInspector((current) =>
          eligibleInspectors.some(
            (qcInspector) => String(qcInspector?._id || "") === current,
          )
            ? current
            : "",
        );
        if (!options.can_align) {
          setAlignmentOptionsError(
            options.message || "QC alignment is not available.",
          );
        }
        if (
          options.first_inspection &&
          firstInspectionAlertedItemRef.current !== itemCode
        ) {
          firstInspectionAlertedItemRef.current = itemCode;
          window.alert(
            "First Time Inspection\nThis item has no passed quantity in any previous PO. Only approved inspectors can be assigned.",
          );
        }
      })
      .catch((err) => {
        if (cancelled) return;
        setInspectors([]);
        setAlignmentOptionsError(
          err?.response?.data?.message || "Failed to load QC alignment options.",
        );
      })
      .finally(() => {
        if (!cancelled) setAlignmentOptionsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [order?.item?.item_code]);

  useEffect(() => {
    setInspector(initialInspector ? String(initialInspector) : "");
    setRequestType(normalizeRequestType(initialRequestType));
    setReqDate(
      getInitialRequestDateValue({
        value: initialRequestDate,
      }),
    );
    setQuantityRequested(
      initialQuantityRequested !== undefined && initialQuantityRequested !== null
        ? String(initialQuantityRequested)
        : "",
    );
  }, [
    initialInspector,
    initialRequestDate,
    initialQuantityRequested,
    initialRequestType,
  ]);

  useEffect(() => {
    const requestDateIso = toISODateString(request_date);
    if (!requestDateIso || !isValidDDMMYYYY(request_date)) {
      setSelectedDateRequests([]);
      setSelectedDateRequestsError("");
      setSelectedDateRequestsLoading(false);
      return undefined;
    }

    let cancelled = false;

    const fetchSelectedDateRequests = async () => {
      try {
        setSelectedDateRequestsLoading(true);
        setSelectedDateRequestsError("");

        const response = await axios.get("/qc/daily-report", {
          params: { date: requestDateIso },
        });

        if (cancelled) return;

        setSelectedDateRequests(
          Array.isArray(response?.data?.aligned_requests)
            ? response.data.aligned_requests
            : [],
        );
      } catch (err) {
        if (cancelled) return;
        setSelectedDateRequests([]);
        setSelectedDateRequestsError(
          err?.response?.data?.message || "Failed to load requests for selected date.",
        );
      } finally {
        if (!cancelled) {
          setSelectedDateRequestsLoading(false);
        }
      }
    };

    fetchSelectedDateRequests();

    return () => {
      cancelled = true;
    };
  }, [request_date]);

  const handleSubmit = async () => {
    const requestDateIso = toISODateString(request_date);
    let shouldResetSubmitting = true;

    if (alignmentOptionsLoading || alignmentOptionsError) {
      alert(alignmentOptionsError || "QC alignment options are still loading.");
      return;
    }

    if (
      !inspector ||
      !request_date ||
      quantityRequested === ""
    ) {
      alert("Inspector, request date and quantity requested are required.");
      return;
    }
    if (!isValidDDMMYYYY(request_date) || !requestDateIso) {
      alert("Request date must be in DD/MM/YYYY format.");
      return;
    }
    if (
      isManager &&
      (
        requestDateIso < managerMinAllowedDateIso
        || requestDateIso > todayIso
      )
    ) {
      alert("Manager can align QC only for today and previous 2 days.");
      return;
    }
    if (Number.isNaN(requestedQuantityNumber) || requestedQuantityNumber < 0) {
      alert("Quantity values must be valid non-negative numbers.");
      return;
    }
    if (requestType === "AQL" && requestedQuantityNumber <= 0) {
      alert("Quantity requested must be greater than 0 for AQL.");
      return;
    }

    if (requestedQuantityNumber > effectiveOpenQuantity) {
      alert("Quantity requested cannot exceed pending quantity.");
      return;
    }

    const buildPayload = (ignoreUnworkedRequest = false, acknowledgedReminderIds = []) => ({
      order: order._id,
      item: order.item,
      inspector,
      request_type: requestType,
      request_date: requestDateIso,
      quantities: {
        client_demand: order.quantity,
        quantity_requested: requestedQuantityNumber,
      },
      ignore_unworked_request: ignoreUnworkedRequest,
      acknowledged_admin_reminder_ids: acknowledgedReminderIds,
    });

    const submitAlignmentRequest = async (ignoreUnworkedRequest = false, acknowledgedReminderIds = []) =>
      axios.post("/qc/align-qc", buildPayload(ignoreUnworkedRequest, acknowledgedReminderIds), {
      });

    try {
      setSubmitting(true);
      await submitAlignmentRequest(false);

      alert("QC alignment successful");
      shouldResetSubmitting = false;
      onSuccess();
    } catch (err) {
      console.error(err);
      const suggestionPayload = err?.response?.data;
      const pendingAdminReminders = Array.isArray(suggestionPayload?.reminders)
        ? suggestionPayload.reminders
        : [];
      if (suggestionPayload?.code === "PENDING_ADMIN_REMINDERS" && pendingAdminReminders.length > 0) {
        if (!window.confirm(formatAdminReminderWarnings(pendingAdminReminders))) return;
        try {
          await submitAlignmentRequest(
            false,
            pendingAdminReminders.map((reminder) => reminder?._id).filter(Boolean),
          );
          alert("QC alignment successful");
          shouldResetSubmitting = false;
          onSuccess();
          return;
        } catch (retryError) {
          console.error(retryError);
          alert(retryError?.response?.data?.message || "QC alignment failed");
          return;
        }
      }
      const shouldSuggestTransfer =
        err?.response?.status === 409 &&
        suggestionPayload?.suggest_transfer &&
        suggestionPayload?.data?.qc_id;

      if (shouldSuggestTransfer) {
        const latestRequestDate = suggestionPayload?.data?.latest_request?.request_date;
        const latestRequestQuantity =
          suggestionPayload?.data?.latest_request?.quantity_requested;
        const transferPrompt = [
          suggestionPayload?.message
            || "The last request for this item has not been worked upon yet.",
          latestRequestDate
            ? `Last request date: ${latestRequestDate}.`
            : "",
          Number.isFinite(Number(latestRequestQuantity))
            ? `Last request qty: ${Number(latestRequestQuantity)}.`
            : "",
          "Press OK to open QC Details and transfer that request.",
          "Press Cancel to create a new request anyway.",
        ]
          .filter(Boolean)
          .join("\n");

        const shouldOpenTransferFlow = window.confirm(transferPrompt);
        if (shouldOpenTransferFlow) {
          shouldResetSubmitting = false;
          onClose?.();
          navigate(`/qc/${encodeURIComponent(suggestionPayload.data.qc_id)}`);
          return;
        }

        try {
          await submitAlignmentRequest(true);
          alert("QC alignment successful");
          shouldResetSubmitting = false;
          onSuccess();
          return;
        } catch (retryError) {
          console.error(retryError);
          alert(
            retryError?.response?.data?.message || "QC alignment failed",
          );
          return;
        }
      }

      alert(err?.response?.data?.message || "QC alignment failed");
    } finally {
      if (shouldResetSubmitting) {
        setSubmitting(false);
      }
    }
  };

  return (
    <div className="modal d-block om-modal-backdrop" tabIndex="-1" role="dialog">
      <div className="modal-dialog modal-dialog-centered modal-dialog-scrollable" role="document">
        <div className="modal-content">
          <div className="modal-header">
            <h5 className="modal-title">Align QC Request</h5>
            <button
              type="button"
              className="btn-close"
              onClick={onClose}
              aria-label="Close"
              disabled={submitting}
            />
          </div>

          <div className="modal-body d-grid gap-3">
            <div className="row g-2">
              <div className="col-sm-6">
                <div className="small text-secondary">Order ID</div>
                <div className="fw-semibold">{order.order_id}</div>
              </div>
              <div className="col-sm-6">
                <div className="small text-secondary">Item</div>
                <div className="fw-semibold">{order.item.item_code}</div>
              </div>
              <div className="col-12">
                <div className="small text-secondary">Description</div>
                <div className="fw-semibold">{order.item.description}</div>
              </div>
              <div className="col-6">
                <div className="small text-secondary">Order Quantity</div>
                <div className="fw-semibold">{order.quantity}</div>
              </div>
              <div className="col-6">
                <div className="small text-secondary">Open Quantity</div>
                <div className="fw-semibold">{effectiveOpenQuantity}</div>
              </div>
            </div>

            <div>
              <label className="form-label">QC Inspector</label>
              <select
                className="form-select"
                value={inspector}
                onChange={(e) => setInspector(e.target.value)}
                disabled={submitting || alignmentOptionsLoading || Boolean(alignmentOptionsError)}
              >
                <option value="">
                  {alignmentOptionsLoading ? "Loading Inspectors..." : "Select Inspector"}
                </option>
                {inspectors.map((qcInspector) => (
                  <option key={qcInspector._id} value={qcInspector._id}>
                    {qcInspector.name}
                  </option>
                ))}
              </select>
              {alignmentOptionsError && (
                <div className="small text-danger mt-1">{alignmentOptionsError}</div>
              )}
            </div>

            <div>
              <label className="form-label d-block mb-2">QC Request Type</label>
              <div className="d-flex gap-3">
                <div className="form-check">
                  <input
                    id="qc-request-type-full"
                    className="form-check-input"
                    type="radio"
                    name="qc-request-type"
                    checked={requestType === "FULL"}
                    onChange={() => setRequestType("FULL")}
                    disabled={submitting}
                  />
                  <label className="form-check-label" htmlFor="qc-request-type-full">
                    FULL
                  </label>
                </div>
                <div className="form-check">
                  <input
                    id="qc-request-type-aql"
                    className="form-check-input"
                    type="radio"
                    name="qc-request-type"
                    checked={requestType === "AQL"}
                    onChange={() => setRequestType("AQL")}
                    disabled={submitting}
                  />
                  <label className="form-check-label" htmlFor="qc-request-type-aql">
                    AQL
                  </label>
                </div>
              </div>
            </div>

            <div>
              <label className="form-label">Request Date</label>
              <input
                type="date"
                lang="en-GB"
                className="form-control"
                value={toISODateString(request_date)}
                min={isManager ? managerMinAllowedDateIso : undefined}
                max={isManager ? todayIso : undefined}
                onChange={(e) => setReqDate(toDDMMYYYYInputValue(e.target.value, ""))}
                disabled={submitting}
              />
            </div>

            <div>
              <label className="form-label" htmlFor={requestQuantityId}>Quantity Requested</label>
              <input
                id={requestQuantityId}
                type="number"
                className="form-control"
                value={quantityRequested}
                onChange={(e) => {
                  const nextValue = e.target.value;
                  if (nextValue === "" || Number(nextValue) >= 0) {
                    setQuantityRequested(nextValue);
                  }
                }}
                min="0"
                max={effectiveOpenQuantity}
                step="any"
                disabled={submitting}
              />
              {requestType === "AQL" && (
                <div className="small text-secondary mt-1">
                  {quantityRequested === ""
                    ? "Enter requested quantity for this AQL request."
                    : "Any positive AQL pass will complete the full requested quantity. Label validation will still use the actual passed sample quantity."}
                </div>
              )}
            </div>

            <div>
              <div className="d-flex justify-content-between align-items-center gap-2 mb-2">
                <label className="form-label mb-0">Requests On Selected Date</label>
                <span className="small text-secondary">
                  {selectedDateRequests.length} request{selectedDateRequests.length === 1 ? "" : "s"}
                </span>
              </div>

              {selectedDateRequestsError ? (
                <div className="small text-danger">{selectedDateRequestsError}</div>
              ) : selectedDateRequestsLoading ? (
                <div className="small text-secondary">Loading requests...</div>
              ) : selectedDateRequests.length === 0 ? (
                <div className="small text-secondary">
                  No QC requests found on this date.
                </div>
              ) : (
                <div className="table-responsive align-qc-request-table-wrap">
                  <table className="table table-sm table-striped align-middle mb-0 align-qc-request-table">
                    <thead className="table-light">
                      <tr>
                        <th>PO</th>
                        <th>Item Code</th>
                        <th>Inspector</th>
                        <th>Requested Qty</th>
                        <th>Passed Qty</th>
                        <th>Inspected CBM</th>
                      </tr>
                    </thead>
                    <tbody>
                      {selectedDateRequests.map((request, index) => (
                        <tr
                          key={request?.qc_id || `${request?.order_id || "po"}-${request?.item_code || "item"}-${index}`}
                          className={
                            [
                              "goods not ready",
                              "shifted for later",
                            ].includes(
                              normalizeInspectionStatus(
                                request?.inspection_status,
                              ),
                            )
                              ? "weekly-summary-warning-row"
                              : normalizeInspectionStatus(request?.inspection_status) === "inspection done"
                                ? "om-report-success-row"
                                : ""
                          }
                        >
                          <td>{request?.order_id || "N/A"}</td>
                          <td>{request?.item_code || "N/A"}</td>
                          <td>{request?.inspector?.name || "Unassigned"}</td>
                          <td>{request?.quantity_requested ?? 0}</td>
                          <td>{request?.quantity_passed ?? 0}</td>
                          <td>{formatCbm(request?.inspected_cbm_total)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>

          <div className="modal-footer">
            <button
              type="button"
              className="btn btn-outline-secondary"
              onClick={onClose}
              disabled={submitting}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={handleSubmit}
              disabled={submitting || alignmentOptionsLoading || Boolean(alignmentOptionsError)}
            >
              {submitting ? "Submitting..." : "Align QC"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

export default AlignQCModal;
