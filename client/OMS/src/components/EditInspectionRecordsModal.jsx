import { useEffect, useMemo, useRef, useState } from "react";
import api from "../api/axios";
import useBulkQcImageUpload from "../hooks/useBulkQcImageUpload";
import { createQcImageUploadIntent } from "../services/qcImages.service";
import {
  isValidDDMMYYYY,
  toDDMMYYYYInputValue,
  toISODateString,
} from "../utils/date";
import { formatNumberInputValue } from "../utils/measurementDisplay";
import "../App.css";

const normalizeLabels = (labels = []) =>
  [
    ...new Set(
      (Array.isArray(labels) ? labels : [])
        .map((label) => Number(label))
        .filter((label) => Number.isInteger(label) && label >= 0),
    ),
  ].sort((left, right) => left - right);

const MIN_REJECTION_IMAGE_COUNT = 2;
const MAX_REJECTION_IMAGE_COUNT = 10;

const getStoredRejectionImageCount = (record = {}) => {
  const images = Array.isArray(record?.rejected_images) ? record.rejected_images : [];
  return new Set(
    (record?.rejected_image ? [...images, record.rejected_image] : images)
      .map((image) => String(
        image?.key || image?.storage?.source_key || image?.preview?.key ||
          image?.thumbnail?.key || image?.thumbnail_key || image?.url || image?.link || "",
      ).trim())
      .filter(Boolean),
  ).size;
};

const toSafeNumberString = (value) => {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return "0";
  return String(parsed);
};

const normalizeLabelRanges = (ranges = []) =>
  (Array.isArray(ranges) ? ranges : [])
    .map((range) => ({
      start: Number(range?.start),
      end: Number(range?.end),
    }))
    .filter(
      (range) =>
        Number.isInteger(range.start) &&
        Number.isInteger(range.end) &&
        range.start >= 0 &&
        range.end >= 0 &&
        range.start <= range.end,
    )
    .sort((left, right) => {
      if (left.start !== right.start) return left.start - right.start;
      return left.end - right.end;
    });

const formatLabelRanges = (ranges = []) => {
  const normalizedRanges = normalizeLabelRanges(ranges);
  if (normalizedRanges.length === 0) return "None";
  return normalizedRanges
    .map((range) =>
      range.start === range.end
        ? String(range.start)
        : `${range.start}-${range.end}`,
    )
    .join(" | ");
};

const toTimestamp = (value) => {
  if (!value) return 0;
  const isoDate = toISODateString(value);
  if (!isoDate) return 0;
  const parsed = new Date(`${isoDate}T00:00:00Z`);
  return Number.isNaN(parsed.getTime()) ? 0 : parsed.getTime();
};

const getEffectiveRequestPassedQuantity = ({
  requestType = "",
  samplePassed = 0,
  requestedQuantity = 0,
}) => {
  const safeSamplePassed = Math.max(0, Number(samplePassed) || 0);
  if (String(requestType || "").trim().toUpperCase() !== "AQL") {
    return safeSamplePassed;
  }

  return safeSamplePassed > 0 ? Math.max(0, Number(requestedQuantity) || 0) : 0;
};

const getPreviewEffectivePassed = (qc = {}, rows = []) => {
  const requestHistoryQuantityById = new Map(
    (Array.isArray(qc?.request_history) ? qc.request_history : [])
      .map((entry) => [
        String(entry?._id || "").trim(),
        Number(entry?.quantity_requested),
      ])
      .filter(([requestHistoryId, quantity]) =>
        requestHistoryId && Number.isFinite(quantity),
      ),
  );
  const requestType = String(qc?.request_type || "").trim();
  const fallbackRequestedQuantity = Number(qc?.quantities?.quantity_requested || 0) || 0;
  const requestGroups = new Map();

  rows.forEach((row, index) => {
    const requestHistoryId = String(row?.request_history_id || "").trim();
    const requestedDate = toISODateString(row?.requested_date) || "";
    const inspectorId = String(row?.inspector || "").trim();
    const groupKey =
      requestHistoryId ||
      (requestedDate && inspectorId
        ? `date:${requestedDate}:inspector:${inspectorId}`
        : requestedDate || `row:${index}`);
    const group = requestGroups.get(groupKey) || {
      requestedQuantity: 0,
      samplePassed: 0,
    };
    const rowRequestedQuantity = Number(row?.vendor_requested || 0) || 0;
    const historyRequestedQuantity = requestHistoryId
      ? Number(requestHistoryQuantityById.get(requestHistoryId) || 0) || 0
      : 0;

    group.requestedQuantity = Math.max(
      group.requestedQuantity,
      rowRequestedQuantity,
      historyRequestedQuantity,
    );
    group.samplePassed += Number(row?.passed || 0) || 0;
    requestGroups.set(groupKey, group);
  });

  return Array.from(requestGroups.values()).reduce(
    (sum, group) =>
      sum +
      getEffectiveRequestPassedQuantity({
        requestType,
        samplePassed: group.samplePassed,
        requestedQuantity: group.requestedQuantity > 0
          ? group.requestedQuantity
          : fallbackRequestedQuantity,
      }),
    0,
  );
};

const buildInitialRows = (qc) =>
  (Array.isArray(qc?.inspection_record) ? [...qc.inspection_record] : [])
    .sort((a, b) => {
      const aTime = toTimestamp(a?.inspection_date) || toTimestamp(a?.createdAt);
      const bTime = toTimestamp(b?.inspection_date) || toTimestamp(b?.createdAt);
      return bTime - aTime;
    })
    .map((record) => ({
      _id: String(record?._id || ""),
      requested_date: toDDMMYYYYInputValue(record?.requested_date || qc?.request_date, ""),
      inspection_date: toDDMMYYYYInputValue(
        record?.inspection_date || qc?.last_inspected_date || qc?.request_date,
        "",
      ),
      inspector: String(record?.inspector?._id || record?.inspector || ""),
      request_history_id: String(record?.request_history_id || ""),
      vendor_requested: toSafeNumberString(record?.vendor_requested),
      vendor_offered: toSafeNumberString(record?.vendor_offered),
      checked: toSafeNumberString(record?.checked),
      passed: toSafeNumberString(record?.passed),
      rejected: toSafeNumberString(record?.rejected),
      original_rejected: Number(record?.rejected) || 0,
      stored_rejection_image_count: getStoredRejectionImageCount(record),
      new_rejection_images: [],
      rejection_remark: "",
      pending_after: toSafeNumberString(record?.pending_after),
      cbm_total: formatNumberInputValue(record?.cbm?.total, { allowZero: true }) || "0.00",
      remarks: String(record?.remarks || ""),
      kd: Boolean(record?.kd),
      labels_added: normalizeLabels(record?.labels_added),
      label_ranges: normalizeLabelRanges(record?.label_ranges),
      original_labels_added: normalizeLabels(record?.labels_added),
      original_label_ranges: normalizeLabelRanges(record?.label_ranges),
      labels_removed: false,
    }));

const parseNonNegativeNumber = (value, fieldName, rowIndex) => {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new Error(`Row ${rowIndex + 1}: ${fieldName} must be a valid non-negative number`);
  }
  return parsed;
};

const parseWholePieceNumber = (value, fieldName, rowIndex) => {
  const parsed = parseNonNegativeNumber(value, fieldName, rowIndex);
  if (!Number.isInteger(parsed)) {
    throw new Error(`Row ${rowIndex + 1}: ${fieldName} must be a whole number`);
  }
  return parsed;
};

const EditInspectionRecordsModal = ({
  qc,
  onClose,
  onSuccess,
  canChangeInspector = false,
}) => {
  const [rows, setRows] = useState(() => buildInitialRows(qc));
  const [inspectors, setInspectors] = useState([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const saveRequestKeyRef = useRef("");
  const {
    state: rejectionUploadState,
    startUpload: startRejectionImageUpload,
    reset: resetRejectionImageUpload,
  } = useBulkQcImageUpload({
    qcId: qc?._id,
    maxFiles: MAX_REJECTION_IMAGE_COUNT,
  });

  useEffect(() => {
    setRows(buildInitialRows(qc));
  }, [qc]);

  useEffect(() => {
    const fetchInspectors = async () => {
      try {
        const res = await api.get("/auth/?role=QC");
        setInspectors(Array.isArray(res.data) ? res.data : []);
      } catch {
        setInspectors([]);
      }
    };
    fetchInspectors();
  }, []);

  const totals = useMemo(
    () => {
      const nextTotals = rows.reduce(
        (acc, row) => {
          acc.vendor_requested += Number(row.vendor_requested || 0) || 0;
          acc.vendor_offered += Number(row.vendor_offered || 0) || 0;
          acc.checked += Number(row.checked || 0) || 0;
          acc.passed += Number(row.passed || 0) || 0;
          acc.rejected += Number(row.rejected || 0) || 0;
          return acc;
        },
        {
          vendor_requested: 0,
          vendor_offered: 0,
          checked: 0,
          passed: 0,
          rejected: 0,
          pending_after: 0,
        },
      );
      const clientDemand = Number(qc?.quantities?.client_demand || 0) || 0;
      nextTotals.pending_after = Math.max(
        0,
        clientDemand - getPreviewEffectivePassed(qc, rows),
      );
      return nextTotals;
    },
    [qc, rows],
  );

  const updateRow = (index, field, value) => {
    setRows((prev) =>
      prev.map((row, rowIndex) =>
        rowIndex === index
          ? {
              ...row,
              [field]: value,
            }
          : row,
      ),
    );
  };

  const toggleRemoveLabels = (index) => {
    setRows((prev) =>
      prev.map((row, rowIndex) => {
        if (rowIndex !== index) return row;
        if (row.labels_removed) {
          return {
            ...row,
            labels_added: [...row.original_labels_added],
            label_ranges: [...row.original_label_ranges],
            labels_removed: false,
          };
        }

        return {
          ...row,
          labels_added: [],
          label_ranges: [],
          labels_removed: true,
        };
      }),
    );
  };

  const handleSubmit = async () => {
    setError("");

    try {
      const payload = rows.map((row, rowIndex) => {
        if (!row._id) {
          throw new Error(`Row ${rowIndex + 1}: record id is missing`);
        }

        const requestedDate = String(row.requested_date || "").trim();
        const requestedDateIso = toISODateString(requestedDate);
        if (!requestedDateIso || !isValidDDMMYYYY(requestedDate)) {
          throw new Error(`Row ${rowIndex + 1}: requested date must be in DD/MM/YYYY format`);
        }

        const inspectionDate = String(row.inspection_date || "").trim();
        const inspectionDateIso = toISODateString(inspectionDate);
        if (!inspectionDateIso || !isValidDDMMYYYY(inspectionDate)) {
          throw new Error(`Row ${rowIndex + 1}: inspection date must be in DD/MM/YYYY format`);
        }

        const inspector = String(row.inspector || "").trim();
        if (!inspector) {
          throw new Error(`Row ${rowIndex + 1}: inspector is required`);
        }

        const vendorRequested = parseNonNegativeNumber(
          row.vendor_requested,
          "requested quantity",
          rowIndex,
        );
        const vendorOffered = parseNonNegativeNumber(
          row.vendor_offered,
          "offered quantity",
          rowIndex,
        );
        const checked = parseWholePieceNumber(row.checked, "checked quantity", rowIndex);
        const passed = parseWholePieceNumber(row.passed, "passed quantity", rowIndex);
        const rejected = parseWholePieceNumber(row.rejected, "rejected quantity", rowIndex);
        const cbmTotal = parseNonNegativeNumber(row.cbm_total, "cbm", rowIndex);
        const labelsAdded = normalizeLabels(row.labels_added);
        const remarks = String(row.remarks || "").trim();
        const newRejectionImages = Array.isArray(row.new_rejection_images)
          ? row.new_rejection_images
          : [];
        const rejectionRemark = String(row.rejection_remark || "").trim();
        const rejectionImageCount = row.stored_rejection_image_count + newRejectionImages.length;
        const rejectionIncreased = rejected > row.original_rejected;

        if ([vendorOffered, checked, passed, rejected].some((value) => value > vendorRequested)) {
          throw new Error(`Row ${rowIndex + 1}: inspection quantities cannot exceed requested quantity (${vendorRequested})`);
        }
        if (checked > vendorOffered) {
          throw new Error(`Row ${rowIndex + 1}: checked quantity cannot exceed offered quantity`);
        }
        if (passed + rejected > checked) {
          throw new Error(`Row ${rowIndex + 1}: passed and rejected quantities cannot exceed checked quantity`);
        }
        if ((passed > 0 || rejected > 0 || labelsAdded.length > 0) && checked <= 0) {
          throw new Error(`Row ${rowIndex + 1}: checked quantity must be greater than 0`);
        }
        if (rejected > 0 && newRejectionImages.length > 0 && !rejectionRemark) {
          throw new Error(`Row ${rowIndex + 1}: a rejection remark is required for rejection images`);
        }
        if (rejectionIncreased && rejectionImageCount < MIN_REJECTION_IMAGE_COUNT) {
          throw new Error(`Row ${rowIndex + 1}: at least ${MIN_REJECTION_IMAGE_COUNT} rejection images are required`);
        }
        if (
          rejected > 0 && (rejectionIncreased || newRejectionImages.length > 0) &&
          rejectionImageCount > MAX_REJECTION_IMAGE_COUNT
        ) {
          throw new Error(`Row ${rowIndex + 1}: up to ${MAX_REJECTION_IMAGE_COUNT} rejection images are allowed`);
        }

        return {
          _id: row._id,
          requested_date: requestedDateIso,
          inspection_date: inspectionDateIso,
          inspector,
          vendor_requested: vendorRequested,
          vendor_offered: vendorOffered,
          checked,
          passed,
          rejected,
          cbm: {
            total: cbmTotal,
          },
          label_ranges: normalizeLabelRanges(row.label_ranges),
          labels_added: labelsAdded,
          kd: Boolean(row.kd),
          remarks,
        };
      });

      setSaving(true);
      const uploadIntentIdByRecord = new Map();
      for (const row of rows) {
        const files = Array.isArray(row.new_rejection_images)
          ? row.new_rejection_images
          : [];
        if (files.length === 0 || Number(row.rejected || 0) <= 0) continue;

        resetRejectionImageUpload();
        const intentResponse = await createQcImageUploadIntent({
          qcId: qc?._id,
          operation: "rejection",
          imageType: "rejected_images",
          inspectionId: row._id,
          requestHistoryId: row.request_history_id,
          comment: String(row.rejection_remark || "").trim(),
        });
        const uploadIntentId = intentResponse?.data?.data?.intent_id;
        const uploadResult = await startRejectionImageUpload({
          imageType: "rejected_images",
          inspectionId: row._id,
          uploadIntentId,
          comment: String(row.rejection_remark || "").trim(),
          files,
        });
        if (
          Number(uploadResult?.failedCount || 0) > 0 ||
          Number(uploadResult?.uploadedCount || 0) !== files.length
        ) {
          throw new Error("Some rejection images could not be uploaded. Please retry.");
        }
        uploadIntentIdByRecord.set(String(row._id), uploadIntentId);
      }
      const requestKey = saveRequestKeyRef.current || (
        globalThis.crypto?.randomUUID?.()
        || `${Date.now()}-${Math.random().toString(36).slice(2)}`
      );
      saveRequestKeyRef.current = requestKey;
      await api.patch(`/qc/${qc?._id}/inspection-records`, {
        records: payload.map((row) => ({
          ...row,
          image_upload_intent_id: uploadIntentIdByRecord.get(String(row._id)) || undefined,
        })),
      }, {
        headers: { "Idempotency-Key": requestKey },
      });
      saveRequestKeyRef.current = "";
      onSuccess?.();
      onClose?.();
    } catch (err) {
      setError(err?.response?.data?.message || err?.message || "Failed to update inspection records.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="modal d-block om-modal-backdrop" tabIndex="-1" role="dialog">
      <div className="modal-dialog modal-dialog-centered modal-xl edit-inspection-records-dialog" role="document">
        <div className="modal-content">
          <div className="modal-header">
            <h5 className="modal-title">Edit Inspection Records And Labels</h5>
            <button type="button" className="btn-close" onClick={onClose} aria-label="Close" />
          </div>

          <div className="modal-body d-grid gap-3 edit-inspection-records-body">
            <div className="alert alert-info mb-0" role="alert">
              Removing labels from a QC record here will free them for reuse after save.
            </div>
            {saving && rejectionUploadState.isUploading && (
              <div className="alert alert-secondary mb-0 py-2">
                Uploading rejection evidence directly to storage: {rejectionUploadState.progressPercent}%
              </div>
            )}
            {rows.length > 0 && (
              <div className="edit-inspection-totals" aria-label="Inspection record totals">
                <div>
                  <span>Requested</span>
                  <strong>{totals.vendor_requested}</strong>
                </div>
                <div>
                  <span>Offered</span>
                  <strong>{totals.vendor_offered}</strong>
                </div>
                <div>
                  <span>Inspected</span>
                  <strong>{totals.checked}</strong>
                </div>
                <div>
                  <span>Passed</span>
                  <strong>{totals.passed}</strong>
                </div>
                <div>
                  <span>Rejected</span>
                  <strong>{totals.rejected}</strong>
                </div>
                <div>
                  <span>Pending</span>
                  <strong>{totals.pending_after}</strong>
                </div>
              </div>
            )}

            <div className="edit-inspection-record-list">
              {rows.length === 0 && (
                <div className="text-center text-secondary py-3">
                  No inspection records found
                </div>
              )}

              {rows.map((row, index) => (
                <section
                  key={row._id || `inspection-row-${index}`}
                  className="edit-inspection-record-card"
                >
                  <div className="edit-inspection-record-card-head">
                    <div>
                      <div className="small text-secondary">Record</div>
                      <h6 className="mb-0">Inspection #{index + 1}</h6>
                    </div>
                    <div className="edit-inspection-card-meta">
                      <span>Passed {row.passed || 0}</span>
                      <span>Rejected {row.rejected || 0}</span>
                      <span>Pending {row.pending_after || 0}</span>
                    </div>
                  </div>

                  <div className="edit-inspection-form-grid">
                    <label className="edit-inspection-field">
                      <span>Request Date</span>
                      <input
                        type="date"
                        lang="en-GB"
                        className="form-control form-control-sm"
                        value={toISODateString(row.requested_date)}
                        onChange={(e) =>
                          updateRow(
                            index,
                            "requested_date",
                            toDDMMYYYYInputValue(e.target.value, ""),
                          )
                        }
                      />
                    </label>

                    <label className="edit-inspection-field">
                      <span>Inspection Date</span>
                      <input
                        type="date"
                        lang="en-GB"
                        className="form-control form-control-sm"
                        value={toISODateString(row.inspection_date)}
                        onChange={(e) =>
                          updateRow(
                            index,
                            "inspection_date",
                            toDDMMYYYYInputValue(e.target.value, ""),
                          )
                        }
                      />
                    </label>

                    <label className="edit-inspection-field edit-inspection-field-wide">
                      <span>Inspector</span>
                      <select
                        className="form-select form-select-sm"
                        value={row.inspector}
                        onChange={(e) => updateRow(index, "inspector", e.target.value)}
                        disabled={!canChangeInspector}
                      >
                        <option value="">Select inspector</option>
                        {inspectors.map((inspector) => (
                          <option key={inspector._id} value={inspector._id}>
                            {inspector.name}
                          </option>
                        ))}
                      </select>
                    </label>

                    <label className="edit-inspection-field">
                      <span>Requested</span>
                      <input
                        type="number"
                        min="0"
                        className="form-control form-control-sm"
                        value={row.vendor_requested}
                        onChange={(e) => updateRow(index, "vendor_requested", e.target.value)}
                      />
                    </label>

                    <label className="edit-inspection-field">
                      <span>Offered</span>
                      <input
                        type="number"
                        min="0"
                        className="form-control form-control-sm"
                        value={row.vendor_offered}
                        onChange={(e) => updateRow(index, "vendor_offered", e.target.value)}
                      />
                    </label>

                    <label className="edit-inspection-field">
                      <span>Inspected</span>
                      <input
                        type="number"
                        min="0"
                        step="1"
                        className="form-control form-control-sm"
                        value={row.checked}
                        onChange={(e) => updateRow(index, "checked", e.target.value)}
                      />
                    </label>

                    <label className="edit-inspection-field">
                      <span>Passed</span>
                      <input
                        type="number"
                        min="0"
                        step="1"
                        className="form-control form-control-sm"
                        value={row.passed}
                        onChange={(e) => updateRow(index, "passed", e.target.value)}
                      />
                    </label>

                    <label className="edit-inspection-field">
                      <span>Rejected</span>
                      <input
                        type="number"
                        min="0"
                        step="1"
                        className="form-control form-control-sm"
                        value={row.rejected}
                        onChange={(e) => updateRow(index, "rejected", e.target.value)}
                      />
                    </label>

                    <label className="edit-inspection-field">
                      <span>Pending</span>
                      <input
                        type="number"
                        min="0"
                        className="form-control form-control-sm"
                        value={row.pending_after}
                        disabled
                        readOnly
                      />
                    </label>

                    <label className="edit-inspection-field">
                      <span>CBM</span>
                      <input
                        type="number"
                        min="0"
                        step="any"
                        className="form-control form-control-sm"
                        value={row.cbm_total}
                        onChange={(e) => updateRow(index, "cbm_total", e.target.value)}
                      />
                    </label>

                    <div className="edit-inspection-field">
                      <span>K/D</span>
                      <div className="btn-group btn-group-sm w-100" role="group" aria-label="K/D">
                        <button
                          type="button"
                          className={`btn ${row.kd ? "btn-primary" : "btn-outline-secondary"}`}
                          onClick={() => updateRow(index, "kd", true)}
                        >
                          Yes
                        </button>
                        <button
                          type="button"
                          className={`btn ${!row.kd ? "btn-primary" : "btn-outline-secondary"}`}
                          onClick={() => updateRow(index, "kd", false)}
                        >
                          No
                        </button>
                      </div>
                    </div>

                    <div className="edit-inspection-label-panel">
                      <div>
                        <span className="edit-inspection-label-title">Labels</span>
                        <div className="small">
                          Count: {Array.isArray(row.labels_added) ? row.labels_added.length : 0}
                        </div>
                        <div className="small text-muted">
                          Ranges: {formatLabelRanges(row.label_ranges)}
                        </div>
                      </div>
                      <button
                        type="button"
                        className={`btn btn-sm ${row.labels_removed ? "btn-outline-secondary" : "btn-outline-danger"}`}
                        onClick={() => toggleRemoveLabels(index)}
                        disabled={
                          !row.labels_removed &&
                          (!Array.isArray(row.original_labels_added) ||
                            row.original_labels_added.length === 0)
                        }
                      >
                        {row.labels_removed ? "Restore Labels" : "Remove Labels"}
                      </button>
                    </div>

                    <label className="edit-inspection-field edit-inspection-field-remarks">
                      <span>QC Remarks</span>
                      <input
                        type="text"
                        className="form-control form-control-sm"
                        value={row.remarks}
                        onChange={(e) => updateRow(index, "remarks", e.target.value)}
                      />
                    </label>

                    {Number(row.rejected || 0) > 0 && (
                      <>
                        <label className="edit-inspection-field edit-inspection-field-wide">
                          <span>
                            Rejection Remark
                            {row.new_rejection_images.length > 0 ? " *" : ""}
                          </span>
                          <input
                            type="text"
                            className="form-control form-control-sm"
                            value={row.rejection_remark}
                            onChange={(e) => updateRow(index, "rejection_remark", e.target.value)}
                            required={row.new_rejection_images.length > 0}
                          />
                        </label>
                        <label className="edit-inspection-field edit-inspection-field-wide">
                          <span>Rejection Images</span>
                          <input
                            type="file"
                            accept="image/jpeg,image/png,image/webp,image/heic,image/heif"
                            multiple
                            className="form-control form-control-sm"
                            onChange={(e) =>
                              updateRow(index, "new_rejection_images", Array.from(e.target.files || []))
                            }
                          />
                          <small className="text-muted">
                            {Number(row.rejected) > row.original_rejected &&
                            row.stored_rejection_image_count < MIN_REJECTION_IMAGE_COUNT
                              ? `At least ${MIN_REJECTION_IMAGE_COUNT} images required. `
                              : "Optional. "}
                            {row.stored_rejection_image_count} already uploaded.
                          </small>
                        </label>
                      </>
                    )}
                  </div>
                </section>
              ))}
            </div>

            {error && <div className="alert alert-danger mb-0">{error}</div>}
          </div>

          <div className="modal-footer">
            <button type="button" className="btn btn-outline-secondary" onClick={onClose} disabled={saving}>
              Cancel
            </button>
            <button type="button" className="btn btn-primary" onClick={handleSubmit} disabled={saving}>
              {saving ? "Saving..." : "Save Changes"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

export default EditInspectionRecordsModal;
