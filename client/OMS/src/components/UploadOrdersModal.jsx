import { useEffect, useMemo, useRef, useState } from "react";
import api from "../api/axios";
import PreviousOrderCheckModal from "./PreviousOrderCheckModal";
import OrderReferenceFileInput from "./OrderReferenceFileInput";
import useOrderReferenceUpload from "../hooks/useOrderReferenceUpload";
import {
  applyUploadedRows,
  createManualOrders,
  getManualOrderPo,
  getManualOrderOptions,
  previewUploadOrders,
} from "../services/orders.service";
import { formatDateDDMMYYYY } from "../utils/date";
import "../App.css";

const createEmptyManualRow = (id) => ({
  id,
  item_code: "",
  description: "",
  quantity: "",
});

const createEmptyManualPo = () => ({
  order_id: "",
  brand: "",
  vendor: "",
  ETD: "",
  order_date: "",
});

const toTrimmedString = (value) => String(value ?? "").trim();

const normalizeCodeKey = (value) => toTrimmedString(value).toLowerCase();

const createManualRequestId = () => Array.from(crypto.getRandomValues(new Uint8Array(12)),
  (byte) => byte.toString(16).padStart(2, "0")).join("");

const sortUniqueStrings = (values = []) =>
  [...new Set((Array.isArray(values) ? values : []).map((value) => toTrimmedString(value)).filter(Boolean))]
    .sort((a, b) => a.localeCompare(b));

const getItemMasterDescription = (itemDoc = {}) =>
  toTrimmedString(itemDoc?.description || itemDoc?.name || "");

const getMissingManualPoFields = (po = {}) => {
  const missingFields = [];
  if (!toTrimmedString(po?.order_id)) missingFields.push("PO");
  if (!toTrimmedString(po?.brand)) missingFields.push("Brand");
  if (!toTrimmedString(po?.vendor)) missingFields.push("Vendor");
  if (!toTrimmedString(po?.order_date)) missingFields.push("Order Date");
  if (!toTrimmedString(po?.ETD)) missingFields.push("ETD");
  return missingFields;
};

const getMissingManualItemFields = (row = {}) => {
  const missingFields = [];
  if (!toTrimmedString(row?.item_code)) missingFields.push("Item Code");
  if (!toTrimmedString(row?.description)) missingFields.push("Description");
  if (!Number.isFinite(Number(row?.quantity)) || Number(row.quantity) <= 0) {
    missingFields.push("Quantity (> 0)");
  }
  return missingFields;
};

const formatMissingManualOrderFields = (entries = []) => [
  "Manual order submission was blocked. Complete the required fields:",
  ...entries.map(
    (entry) =>
      `Row ${entry.row_number}: ${entry.missing_fields.join(", ")}`,
  ),
].join("\n");

const buildItemMeta = ({
  itemCode = "",
  existingDescription = "",
} = {}) => {
  const normalizedCode = toTrimmedString(itemCode);
  const normalizedDescription = toTrimmedString(existingDescription);

  return {
    hasExistingDescription: Boolean(normalizedDescription),
    requiresDescription: Boolean(normalizedCode) && !normalizedDescription,
    autoDescription: normalizedDescription,
  };
};

const formatUploadChangeType = (value) => {
  const normalized = toTrimmedString(value).replace(/_/g, " ");
  if (!normalized) return "-";
  return normalized.charAt(0).toUpperCase() + normalized.slice(1);
};

const toUploadDateText = (value) => {
  const formatted = formatDateDDMMYYYY(value, "");
  return formatted || "-";
};

const isPreviousOrderCheckable = (row = {}) =>
  String(row?.change_type || "").trim().toLowerCase() === "new";

const formatPreviousOrderActionSummary = (action = {}) => {
  const previousOrderId = String(action?.previous_order_order_id || "").trim();
  if (!previousOrderId) return "";

  const strategy = String(action?.strategy || "").trim().toLowerCase();
  if (strategy === "replace_previous") {
    return action?.transfer_inspection_records
      ? `Replace ${previousOrderId} and transfer QC`
      : `Replace ${previousOrderId}`;
  }

  return `Keep both with ${previousOrderId}`;
};

const formatAdminReminderWarnings = (reminders = []) => {
  const groups = new Map();
  (Array.isArray(reminders) ? reminders : []).forEach((reminder) => {
    const label = `${reminder?.item_code || "Item"} · PO ${reminder?.order_id || "N/A"}`;
    groups.set(label, [...(groups.get(label) || []), reminder?.comment || ""]);
  });
  return [
    "Pending Admin reminders:",
    ...[...groups].flatMap(([label, comments]) => [label, ...comments.map((comment) => `  - ${comment}`)]),
  ].join("\n");
};

const UploadOrdersModal = ({
  onClose,
  onSuccess,
  title = "Upload Orders",
  initialMode = "upload",
  allowedModes = ["upload", "manual"],
}) => {
  const normalizedAllowedModes = useMemo(() => {
    const safeModes = Array.isArray(allowedModes)
      ? allowedModes
        .map((modeValue) => String(modeValue || "").trim().toLowerCase())
        .filter((modeValue) => modeValue === "upload" || modeValue === "manual")
      : [];

    return safeModes.length > 0 ? [...new Set(safeModes)] : ["upload", "manual"];
  }, [allowedModes]);
  const resolvedInitialMode = useMemo(() => {
    const requestedMode = String(initialMode || "").trim().toLowerCase();
    if (normalizedAllowedModes.includes(requestedMode)) return requestedMode;
    return normalizedAllowedModes[0] || "upload";
  }, [initialMode, normalizedAllowedModes]);
  const [file, setFile] = useState(null);
  const [loading, setLoading] = useState(false);
  const [loadingReferenceData, setLoadingReferenceData] = useState(false);
  const [error, setError] = useState("");
  const [mode, setMode] = useState(resolvedInitialMode);
  const nextRowId = useRef(2);
  const [manualPo, setManualPo] = useState(createEmptyManualPo);
  const [manualRows, setManualRows] = useState([createEmptyManualRow(1)]);
  const [manualLookup, setManualLookup] = useState({ status: "idle", groups: [] });
  const [selectedManualGroup, setSelectedManualGroup] = useState(null);
  const [quantityAdditions, setQuantityAdditions] = useState({});
  const [lookupRefresh, setLookupRefresh] = useState(0);
  const refreshGroupRef = useRef(null);
  const lookupInputRef = useRef("");
  const manualRequestRef = useRef(null);
  const [referenceFiles, setReferenceFiles] = useState([]);
  const referenceUpload = useOrderReferenceUpload();
  const [brandOptions, setBrandOptions] = useState([]);
  const [vendorOptions, setVendorOptions] = useState([]);
  const [itemCodeOptions, setItemCodeOptions] = useState([]);
  const [itemMetaByRow, setItemMetaByRow] = useState({});
  const [uploadPreviewSummary, setUploadPreviewSummary] = useState(null);
  const [uploadPreviewRows, setUploadPreviewRows] = useState([]);
  const [checkedUploadRows, setCheckedUploadRows] = useState({});
  const [activePreviousOrderRow, setActivePreviousOrderRow] = useState(null);
  const [acknowledgedReminderIds, setAcknowledgedReminderIds] = useState([]);
  const itemLookupCacheRef = useRef(new Map());

  const selectableUploadRows = useMemo(
    () =>
      uploadPreviewRows.filter(
        (row) => String(row?.change_type || "").trim().toLowerCase() === "new",
      ),
    [uploadPreviewRows],
  );
  const selectedUploadCount = selectableUploadRows.filter(
    (row) => checkedUploadRows[row.row_id],
  ).length;
  const allUploadRowsSelected =
    selectableUploadRows.length > 0
    && selectedUploadCount === selectableUploadRows.length;

  const mergedBrandOptions = useMemo(
    () => sortUniqueStrings([...brandOptions, manualPo.brand]),
    [brandOptions, manualPo.brand],
  );
  const availableVendorOptions = useMemo(
    () => sortUniqueStrings(
      [...vendorOptions
        .filter((vendor) =>
          (Array.isArray(vendor?.brands) ? vendor.brands : []).some(
            (brand) => normalizeCodeKey(brand) === normalizeCodeKey(manualPo.brand),
          ),
        )
        .map((vendor) => vendor?.name), ...(selectedManualGroup ? [selectedManualGroup.vendor] : [])],
    ),
    [manualPo.brand, vendorOptions, selectedManualGroup],
  );
  const mergedItemCodeOptions = useMemo(
    () => sortUniqueStrings([...itemCodeOptions, ...manualRows.map((row) => row?.item_code),
      ...(selectedManualGroup?.items || []).map((row) => row.item_code)]),
    [itemCodeOptions, manualRows, selectedManualGroup],
  );
  const loadedManualRows = selectedManualGroup?.items || [];
  const manualLookupPending = manualLookup.status === "loading";
  const requiresGroupSelection = manualLookup.groups.length > 0 && !selectedManualGroup;
  const manualDetailsDisabled = manualLookupPending || manualLookup.status === "error" || requiresGroupSelection;
  const requiresReferenceFile = !selectedManualGroup?.has_reference_documents;
  const manualLookupOrderId = toTrimmedString(manualPo.order_id);

  useEffect(() => {
    const orderId = manualLookupOrderId;
    if (!orderId) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const response = await getManualOrderPo(orderId, controller.signal);
        if (controller.signal.aborted || lookupInputRef.current !== orderId) return;
        const groups = Array.isArray(response?.groups) ? response.groups : [];
        const previousGroup = refreshGroupRef.current;
        if (previousGroup && !groups.length) {
          setManualLookup({ status: "error", groups: [] });
          setError("The selected PO is no longer available. Retry the lookup or enter another PO.");
          return;
        }
        refreshGroupRef.current = null;
        const group = previousGroup
          ? groups.find((entry) => entry.id === previousGroup.id || (
            entry.order_id === previousGroup.order_id && normalizeCodeKey(entry.brand) === normalizeCodeKey(previousGroup.brand) &&
            normalizeCodeKey(entry.vendor) === normalizeCodeKey(previousGroup.vendor)))
          : groups.length === 1 ? groups[0] : null;
        setManualLookup({ status: groups.length ? "found" : "new", groups });
        setSelectedManualGroup(group || null);
        if (groups.length) {
          setManualPo((previous) => ({
            ...previous, brand: group?.brand || "", vendor: group?.vendor || "",
            order_date: group?.order_date || "", ETD: group?.ETD || "",
          }));
        }
      } catch (lookupError) {
        if (controller.signal.aborted || lookupInputRef.current !== orderId) return;
        setManualLookup({ status: "error", groups: [] });
        setError(lookupError?.response?.data?.message || "Failed to load the PO. Please retry.");
      }
    }, 350);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [manualLookupOrderId, lookupRefresh]);

  useEffect(() => {
    setMode(resolvedInitialMode);
    setError("");
  }, [resolvedInitialMode]);

  useEffect(() => {
    if (mode !== "manual") return;

    let cancelled = false;

    const fetchManualReferenceData = async () => {
      try {
        setLoadingReferenceData(true);

        const [manualOptions, itemsRes] = await Promise.all([
          getManualOrderOptions(),
          api.get("/items", {
            params: {
              page: 1,
              limit: 1,
            },
          }),
        ]);

        if (cancelled) return;

        const nextBrandOptions = sortUniqueStrings(
          Array.isArray(manualOptions?.brands) ? manualOptions.brands : [],
        );

        const nextItemCodeOptions = sortUniqueStrings(
          Array.isArray(itemsRes?.data?.filters?.item_codes)
            ? itemsRes.data.filters.item_codes
            : [],
        );

        setBrandOptions(nextBrandOptions);
        setVendorOptions(
          Array.isArray(manualOptions?.vendors) ? manualOptions.vendors : [],
        );
        setItemCodeOptions(nextItemCodeOptions);
      } catch (referenceError) {
        console.error("Failed to fetch manual order reference data:", referenceError);
      } finally {
        if (!cancelled) {
          setLoadingReferenceData(false);
        }
      }
    };

    fetchManualReferenceData();

    return () => {
      cancelled = true;
    };
  }, [mode]);

  const resetUploadPreview = () => {
    setUploadPreviewSummary(null);
    setUploadPreviewRows([]);
    setCheckedUploadRows({});
    setAcknowledgedReminderIds([]);
  };

  const toggleAllUploadRows = (checked) => {
    const nextState = {};
    selectableUploadRows.forEach((row) => {
      nextState[row.row_id] = checked;
    });
    setCheckedUploadRows(nextState);
  };

  const handleUploadPreview = async () => {
    if (!file) {
      setError("Please select an Excel file");
      return;
    }

    try {
      setLoading(true);
      setError("");
      resetUploadPreview();

      const response = await previewUploadOrders(file);
      const incomingRows = Array.isArray(response?.preview_rows)
        ? response.preview_rows
        : [];
      const normalizedRows = incomingRows.map((row, index) => {
        const fallbackId =
          `${toTrimmedString(row?.order_id)}__${toTrimmedString(row?.item_code)}__${index}`;
        return {
          ...row,
          row_id: toTrimmedString(row?.row_id) || fallbackId,
          change_type: toTrimmedString(row?.change_type).toLowerCase(),
          changed_fields: Array.isArray(row?.changed_fields)
            ? row.changed_fields
            : toTrimmedString(row?.changed_fields)
              .split(",")
              .map((entry) => entry.trim())
              .filter(Boolean),
        };
      });

      const nextCheckedRows = {};
      normalizedRows.forEach((row) => {
        if (row.change_type === "new") {
          nextCheckedRows[row.row_id] = true;
        }
      });

      setUploadPreviewSummary(response?.summary || null);
      setUploadPreviewRows(normalizedRows);
      setCheckedUploadRows(nextCheckedRows);
      const reminders = Array.isArray(response?.admin_reminder_warnings)
        ? response.admin_reminder_warnings
        : [];
      if (reminders.length > 0) {
        window.alert(formatAdminReminderWarnings(reminders));
        setAcknowledgedReminderIds(reminders.map((reminder) => reminder?._id).filter(Boolean));
      }
    } catch (err) {
      setError(err.response?.data?.message || "Failed to preview upload rows");
    } finally {
      setLoading(false);
    }
  };

  const handleApplyCheckedUploadRows = async () => {
    const rowsToApply = selectableUploadRows.filter((row) => checkedUploadRows[row.row_id]);
    if (rowsToApply.length === 0) {
      setError("Please check at least one row to update.");
      return;
    }

    try {
      setLoading(true);
      setError("");
      const applyRows = (acknowledgedIds = acknowledgedReminderIds) => applyUploadedRows({
        rows: rowsToApply,
        sourceFileName: file?.name || "",
        acknowledgedReminderIds: acknowledgedIds,
      });
      let response;
      try {
        response = await applyRows();
      } catch (applyError) {
        const reminders = Array.isArray(applyError?.response?.data?.reminders)
          ? applyError.response.data.reminders
          : [];
        if (applyError?.response?.data?.code !== "PENDING_ADMIN_REMINDERS" || reminders.length === 0) {
          throw applyError;
        }
        window.alert(formatAdminReminderWarnings(reminders));
        const reminderIds = reminders.map((reminder) => reminder?._id).filter(Boolean);
        setAcknowledgedReminderIds(reminderIds);
        response = await applyRows(reminderIds);
      }
      const warnings = Array.isArray(response?.warnings) ? response.warnings : [];
      if (warnings.length > 0) {
        window.alert(["Upload completed with warnings:", ...warnings].join("\n"));
      }
      onSuccess?.();
      onClose?.();
    } catch (err) {
      setError(err.response?.data?.message || err?.message || "Failed to update checked rows.");
    } finally {
      setLoading(false);
    }
  };

  const handlePreviousOrderActionSave = (nextAction) => {
    if (!activePreviousOrderRow?.row_id) return;

    setUploadPreviewRows((prevRows) =>
      prevRows.map((row) =>
        row.row_id !== activePreviousOrderRow.row_id
          ? row
          : {
            ...row,
            previous_order_action: nextAction,
          },
      ),
    );
    setActivePreviousOrderRow(null);
  };

  const handleManualPoChange = (field, value) => {
    if (field === "order_id") {
      const orderId = toTrimmedString(value);
      if (orderId !== lookupInputRef.current) {
        const wasExistingPo = selectedManualGroup || refreshGroupRef.current || manualLookup.groups.length;
        if (wasExistingPo) {
          const hasChanges = Object.keys(quantityAdditions).length ||
            manualRows.some((row) => row.item_code || row.description || row.quantity) || referenceFiles.length;
          if (hasChanges && !window.confirm("Change PO and discard unsaved additions?")) return;
          setManualRows([createEmptyManualRow(nextRowId.current++)]);
          setItemMetaByRow({});
          setQuantityAdditions({});
          setReferenceFiles([]);
        }
        setSelectedManualGroup(null);
        setManualLookup({ status: orderId ? "loading" : "idle", groups: [] });
        setError("");
        lookupInputRef.current = orderId;
        refreshGroupRef.current = null;
        setManualPo((previous) => ({
          ...(wasExistingPo ? createEmptyManualPo() : previous),
          order_id: value,
        }));
        return;
      }
    }
    setManualPo((previousPo) => ({
      ...previousPo,
      [field]: value,
      ...(field === "brand" ? { vendor: "" } : {}),
    }));
  };

  const selectManualGroup = (id) => {
    const group = manualLookup.groups.find((entry) => entry.id === id);
    if (group?.id === selectedManualGroup?.id) return;
    if (selectedManualGroup && (Object.keys(quantityAdditions).length ||
        manualRows.some((row) => row.item_code || row.description || row.quantity) || referenceFiles.length) &&
        !window.confirm("Change brand/vendor and discard unsaved additions?")) return;
    setSelectedManualGroup(group || null);
    setQuantityAdditions({});
    setManualRows([createEmptyManualRow(nextRowId.current++)]);
    setItemMetaByRow({});
    setReferenceFiles([]);
    setManualPo((previous) => ({
      ...previous, brand: group?.brand || "", vendor: group?.vendor || "",
      order_date: group?.order_date || "", ETD: group?.ETD || "",
    }));
    setError("");
  };

  const handleManualRowChange = (rowId, field, value) => {
    setManualRows((prevRows) =>
      prevRows.map((row) =>
        row.id !== rowId
          ? row
          : (() => {
            if (field !== "item_code") {
              return {
                ...row,
                [field]: value,
              };
            }

            const previousMeta = itemMetaByRow[rowId] || buildItemMeta({ itemCode: row.item_code });
            const previousAutoDescription = toTrimmedString(previousMeta?.autoDescription);
            const currentDescription = toTrimmedString(row.description);
            const shouldClearDescription =
              Boolean(previousAutoDescription) && currentDescription === previousAutoDescription;

            return {
              ...row,
              item_code: value,
              targetRowId: "",
              existingQuantityRowId: "",
              description: shouldClearDescription ? "" : row.description,
            };
          })(),
      ),
    );

    if (field === "item_code") {
      setItemMetaByRow((prev) => ({
        ...prev,
        [rowId]: buildItemMeta({ itemCode: value }),
      }));
    }
  };

  const addManualRow = () => {
    const row = createEmptyManualRow(nextRowId.current++);
    setManualRows((prevRows) => [...prevRows, row]);
  };

  const removeManualRow = (rowId) => {
    setManualRows((prevRows) => {
      if (prevRows.length === 1) return prevRows;
      return prevRows.filter((row) => row.id !== rowId);
    });

    setItemMetaByRow((prev) => {
      if (!Object.prototype.hasOwnProperty.call(prev, rowId)) return prev;
      const next = { ...prev };
      delete next[rowId];
      return next;
    });
  };

  const lookupItemByCode = async (itemCodeInput) => {
    const normalizedItemCode = toTrimmedString(itemCodeInput);
    const itemCodeKey = normalizeCodeKey(normalizedItemCode);
    if (!normalizedItemCode) return null;

    if (itemLookupCacheRef.current.has(itemCodeKey)) {
      return itemLookupCacheRef.current.get(itemCodeKey);
    }

    const response = await api.get("/items", {
      params: {
        search: normalizedItemCode,
        page: 1,
        limit: 50,
      },
    });

    const items = Array.isArray(response?.data?.data) ? response.data.data : [];
    const exactMatch =
      items.find((itemDoc) => normalizeCodeKey(itemDoc?.code) === itemCodeKey) || null;

    const resolvedItem = exactMatch
      ? {
        code: toTrimmedString(exactMatch.code),
        description: getItemMasterDescription(exactMatch),
      }
      : null;

    itemLookupCacheRef.current.set(itemCodeKey, resolvedItem);
    return resolvedItem;
  };

  const resolveRowsWithItemDescriptions = async (rowsInput = []) => {
    const sourceRows = Array.isArray(rowsInput) ? rowsInput : [];
    const resolvedEntries = await Promise.all(
      sourceRows.map(async (row) => {
        const itemCode = toTrimmedString(row?.item_code);
        if (!itemCode) {
          return {
            row: {
              ...row,
              item_code: "",
              description: toTrimmedString(row?.description),
            },
            meta: buildItemMeta({ itemCode: "" }),
          };
        }

        let existingDescription = "";
        try {
          const matchedItem = await lookupItemByCode(itemCode);
          existingDescription = toTrimmedString(matchedItem?.description);
        } catch (lookupError) {
          console.error("Item lookup failed:", lookupError);
        }

        const fallbackDescription = toTrimmedString(row?.description);

        return {
          row: {
            ...row,
            item_code: itemCode,
            description: existingDescription || fallbackDescription,
          },
          meta: buildItemMeta({
            itemCode,
            existingDescription,
          }),
        };
      }),
    );

    const nextMetaByRow = {};
    for (let i = 0; i < resolvedEntries.length; i += 1) {
      const entry = resolvedEntries[i];
      if (entry?.row?.id === undefined || entry?.row?.id === null) continue;
      nextMetaByRow[entry.row.id] = entry.meta;
    }

    return {
      rows: resolvedEntries.map((entry) => entry.row),
      metaByRow: nextMetaByRow,
    };
  };

  const reconcileManualDuplicates = (rowsInput, additionsInput, onlyRowId = null) => {
    let rows = [...rowsInput];
    const additions = { ...additionsInput };
    let changed = false;
    for (const row of rowsInput) {
      if (onlyRowId !== null && row.id !== onlyRowId) continue;
      const itemKey = normalizeCodeKey(row.item_code);
      const quantity = Number(row.quantity);
      if (!itemKey || !Number.isFinite(quantity) || quantity <= 0) continue;
      const existing = loadedManualRows.filter((entry) => normalizeCodeKey(entry.item_code) === itemKey);
      if (row.existingQuantityRowId && !existing.some((entry) => entry.id === row.existingQuantityRowId)) {
        return { rows, additions, changed, error: `${row.item_code}'s saved row is no longer available. Remove or re-enter this item before saving.` };
      }
      const savedTarget = existing.length === 1 ? existing[0] : existing.find((entry) => entry.id === row.targetRowId);
      if (existing.length > 1 && !savedTarget) {
        return { rows, additions, changed, error: `${row.item_code} has multiple saved rows. Select the row to increase.` };
      }
      const currentIndex = rows.findIndex((entry) => entry.id === row.id);
      const earlier = rows.slice(0, currentIndex).find((entry) => normalizeCodeKey(entry.item_code) === itemKey);
      const target = savedTarget || earlier;
      if (!target) continue;
      const currentQuantity = Number(target.quantity) + (existing.length ? Number(additions[target.id] || 0) : 0);
      if (!Number.isFinite(currentQuantity) || currentQuantity < 0 || (!existing.length && currentQuantity === 0)) continue;
      const newTotal = currentQuantity + quantity;
      if (!Number.isFinite(newTotal) || newTotal <= currentQuantity) {
        return { rows, additions, changed, error: `The combined quantity for ${row.item_code} is invalid.` };
      }
      const confirmed = window.confirm(`${target.item_code} is already in this PO.\n\nCurrent quantity: ${currentQuantity}\nAdditional quantity: ${quantity}\nNew total: ${newTotal}\n\nAdd this quantity?`);
      if (confirmed && existing.length) additions[target.id] = Number(additions[target.id] || 0) + quantity;
      if (confirmed && earlier && !existing.length) {
        rows = rows.map((entry) => entry.id === earlier.id ? {
          ...entry, quantity: newTotal, description: entry.description || row.description,
        } : entry);
      }
      rows = rows.filter((entry) => entry.id !== row.id);
      changed = true;
    }
    if (!rows.length) rows = [createEmptyManualRow(nextRowId.current++)];
    return { rows, additions, changed, error: "" };
  };

  const applyReconciledManualRows = (result) => {
    if (result.changed) {
      setManualRows(result.rows);
      setQuantityAdditions(result.additions);
      setItemMetaByRow((previous) => Object.fromEntries(
        Object.entries(previous).filter(([id]) => result.rows.some((row) => String(row.id) === id)),
      ));
    }
    if (result.error) setError(result.error);
  };

  const handleManualQuantityBlur = (rowId) => {
    applyReconciledManualRows(reconcileManualDuplicates(manualRows, quantityAdditions, rowId));
  };

  const handleManualItemCodeBlur = async (rowId) => {
    const targetRow = manualRows.find((row) => row.id === rowId);
    if (!targetRow) return;

    const duplicateResult = reconcileManualDuplicates(manualRows, quantityAdditions, rowId);
    applyReconciledManualRows(duplicateResult);
    if (duplicateResult.changed || duplicateResult.error) return;

    const sourceCodeKey = normalizeCodeKey(targetRow.item_code);
    if (!sourceCodeKey) {
      setItemMetaByRow((prev) => ({
        ...prev,
        [rowId]: buildItemMeta({ itemCode: "" }),
      }));
      return;
    }

    const savedRow = loadedManualRows.find((row) => row.id === targetRow.targetRowId) ||
      loadedManualRows.find((row) => normalizeCodeKey(row.item_code) === sourceCodeKey);
    if (savedRow) {
      setManualRows((previous) => previous.map((row) => row.id === rowId ? {
        ...row, description: savedRow.description,
      } : row));
      setItemMetaByRow((previous) => ({
        ...previous, [rowId]: buildItemMeta({ itemCode: targetRow.item_code, existingDescription: savedRow.description }),
      }));
      return;
    }

    const { rows: resolvedRows, metaByRow } = await resolveRowsWithItemDescriptions([targetRow]);
    const resolvedRow = resolvedRows[0] || targetRow;
    const resolvedMeta = metaByRow[rowId] || buildItemMeta({ itemCode: targetRow.item_code });

    setManualRows((prevRows) =>
      prevRows.map((row) => {
        if (row.id !== rowId) return row;
        if (normalizeCodeKey(row.item_code) !== sourceCodeKey) return row;
        return {
          ...row,
          item_code: resolvedRow.item_code,
          description: resolvedRow.description,
        };
      }),
    );

    setItemMetaByRow((prev) => ({
      ...prev,
      [rowId]: resolvedMeta,
    }));
  };

  const getManualPayloadItems = (rowsInput = manualRows) =>
    (Array.isArray(rowsInput) ? rowsInput : [])
      .map((row, index) => ({
        row_number: index + 1,
        item_code: toTrimmedString(row.item_code),
        description: toTrimmedString(row.description),
        quantity: row.quantity === "" ? null : Number(row.quantity),
      }))
      .filter((row) =>
        Object.entries(row).some(([key, value]) => {
          if (key === "row_number") return false;
          if (value === null || value === undefined) return false;
          if (typeof value === "number") return Number.isFinite(value) && value !== 0;
          return String(value).trim() !== "";
        }),
      );

  const handleManualAdd = async () => {
    if (manualDetailsDisabled) return;
    const reconciled = reconcileManualDuplicates(manualRows, quantityAdditions);
    applyReconciledManualRows(reconciled);
    if (reconciled.error) return;
    const hasNewItems = getManualPayloadItems(reconciled.rows).length > 0;
    const confirmedAdditions = loadedManualRows.filter((row) => reconciled.additions[row.id] > 0)
      .map((row) => ({ id: row.id, expected_quantity: Number(row.quantity), quantity: reconciled.additions[row.id] }));
    const missingPoFields = getMissingManualPoFields(manualPo).filter((field) =>
      hasNewItems || !selectedManualGroup || (field !== "Order Date" && field !== "ETD"));
    if (missingPoFields.length > 0) {
      setError(`Complete the required PO fields: ${missingPoFields.join(", ")}`);
      return;
    }
    if (requiresReferenceFile && referenceFiles.length === 0) {
      setError("Select at least one Order Reference Document.");
      return;
    }

    try {
      setLoading(true);
      setError("");
      const { rows: resolvedRows, metaByRow } =
        await resolveRowsWithItemDescriptions(reconciled.rows);
      setManualRows(resolvedRows);
      setItemMetaByRow((prev) => ({ ...prev, ...metaByRow }));

      const payloadItems = getManualPayloadItems(resolvedRows);

      if (payloadItems.length === 0 && confirmedAdditions.length === 0) {
        setError("Please add at least one item row.");
        return;
      }

      const missingRequiredEntries = payloadItems
        .map((row) => ({
          row_number: row.row_number,
          missing_fields: getMissingManualItemFields(row),
        }))
        .filter((entry) => entry.missing_fields.length > 0);
      if (missingRequiredEntries.length > 0) {
        setError(formatMissingManualOrderFields(missingRequiredEntries));
        return;
      }

      const target = {
        order_id: selectedManualGroup?.order_id || toTrimmedString(manualPo.order_id),
        brand: toTrimmedString(manualPo.brand),
        vendor: toTrimmedString(manualPo.vendor),
      };
      const payload = {
        po: {
          ...target,
          order_date: toTrimmedString(manualPo.order_date),
          ETD: toTrimmedString(manualPo.ETD),
        },
        items: payloadItems,
        ...(selectedManualGroup ? { existingGroupId: selectedManualGroup.id, quantityAdditions: confirmedAdditions } : {}),
      };
      if (selectedManualGroup) {
        const fingerprint = JSON.stringify([payload, referenceFiles.map((file) => [file.name, file.size, file.lastModified])]);
        if (manualRequestRef.current?.fingerprint !== fingerprint) {
          manualRequestRef.current = { fingerprint, id: createManualRequestId() };
        }
        payload.requestId = manualRequestRef.current.id;
      }
      const commit = async (referenceUploadId) => {
        const request = { ...payload, referenceUploadId };
        try {
          return await createManualOrders(request);
        } catch (manualError) {
          const reminders = manualError?.response?.data?.reminders;
          if (manualError?.response?.data?.code !== "PENDING_ADMIN_REMINDERS" || !reminders?.length) {
            throw manualError;
          }
          window.alert(formatAdminReminderWarnings(reminders));
          return createManualOrders({
            ...request,
            acknowledgedReminderIds: reminders.map((reminder) => reminder?._id).filter(Boolean),
          });
        }
      };
      const response = referenceFiles.length
        ? await referenceUpload.submit({ po: target }, referenceFiles, commit)
        : await commit();
      if (selectedManualGroup) {
        window.alert(`Saved ${Number(response?.inserted_count || 0)} new item(s) and increased ${Number(response?.updated_count || 0)} existing item(s).`);
      }
      onSuccess?.();
      onClose?.();
    } catch (err) {
      if (err?.response?.data?.code === "MANUAL_PO_CHANGED" && err?.response?.status === 409 && selectedManualGroup) {
        const pendingRows = loadedManualRows.filter((row) => reconciled.additions[row.id] > 0)
          .map((row) => ({
            ...createEmptyManualRow(nextRowId.current++), item_code: row.item_code,
            description: row.description, quantity: reconciled.additions[row.id],
            targetRowId: row.id, existingQuantityRowId: row.id,
          }));
        setManualRows((previous) => [...previous.filter((row) => row.item_code || row.description || row.quantity), ...pendingRows]);
        setQuantityAdditions({});
        setManualLookup({ status: "loading", groups: [] });
        refreshGroupRef.current = selectedManualGroup;
        setSelectedManualGroup(null);
        setLookupRefresh((previous) => previous + 1);
        manualRequestRef.current = null;
      }
      const missingEntries = Array.isArray(
        err?.response?.data?.missing_required_fields,
      )
        ? err.response.data.missing_required_fields
        : [];
      setError(
        missingEntries.length > 0
          ? formatMissingManualOrderFields(missingEntries)
          : err?.response?.data?.message || err.message || "Manual add failed",
      );
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="modal d-block om-modal-backdrop" tabIndex="-1" role="dialog">
      <div className="modal-dialog modal-dialog-centered modal-xl" role="document">
        <div className="modal-content">
          <div className="modal-header">
            <h5 className="modal-title">{title}</h5>
            <button type="button" className="btn-close" onClick={onClose} disabled={mode === "manual" && loading} aria-label="Close" />
          </div>

          <div className="modal-body d-grid gap-3">
            {normalizedAllowedModes.length > 1 && (
              <div className="btn-group w-100" role="group" aria-label="Upload mode">
                {normalizedAllowedModes.includes("upload") && (
                  <button
                    type="button"
                    className={`btn ${mode === "upload" ? "btn-primary" : "btn-outline-primary"}`}
                    disabled={mode === "manual" && loading}
                    onClick={() => {
                      setMode("upload");
                      setError("");
                    }}
                  >
                    Update Orders by Excel
                  </button>
                )}
                {normalizedAllowedModes.includes("manual") && (
                  <button
                    type="button"
                    className={`btn ${mode === "manual" ? "btn-primary" : "btn-outline-primary"}`}
                    disabled={mode === "manual" && loading}
                    onClick={() => {
                      setMode("manual");
                      setError("");
                    }}
                  >
                    Update Orders Manually
                  </button>
                )}
              </div>
            )}

            {mode === "upload" ? (
              <div className="d-grid gap-3">
                <input
                  className="form-control"
                  type="file"
                  accept=".xlsx,.xls,.xlsm"
                  onChange={(e) => {
                    setFile(e.target.files?.[0] || null);
                    setError("");
                    resetUploadPreview();
                  }}
                />

                {uploadPreviewSummary && (
                  <div className="card">
                    <div className="card-body d-grid gap-1">
                      <div className="small">Extracted: {Number(uploadPreviewSummary.extracted_rows || 0)}</div>
                      <div className="small">Valid Unique: {Number(uploadPreviewSummary.valid_unique_rows || 0)}</div>
                      <div className="small">Changed: {Number(uploadPreviewSummary.changed_rows || 0)}</div>
                      <div className="small">New: {Number(uploadPreviewSummary.new_rows || 0)}</div>
                      <div className="small">Modified: {Number(uploadPreviewSummary.modified_rows || 0)}</div>
                      <div className="small">Closed: {Number(uploadPreviewSummary.closed_rows || 0)}</div>
                      <div className="small">Selectable New Rows: {Number(uploadPreviewSummary.selectable_rows || 0)}</div>
                      <div className="small">Invalid: {Number(uploadPreviewSummary.invalid_rows || 0)}</div>
                      <div className="small">Duplicate In File: {Number(uploadPreviewSummary.duplicate_in_file_rows || 0)}</div>
                      <div className="small">Existing Unchanged: {Number(uploadPreviewSummary.already_exists_rows || 0)}</div>
                    </div>
                  </div>
                )}

                {uploadPreviewRows.length > 0 && (
                  <div className="card">
                    <div className="card-header d-flex justify-content-between align-items-center">
                      <strong>Upload Comparison Preview</strong>
                      <span className="small text-muted">
                        Selected: {selectedUploadCount} / {selectableUploadRows.length}
                      </span>
                    </div>
                    <div className="card-body p-0">
                      <div className="table-responsive" style={{ maxHeight: "320px" }}>
                        <table className="table table-sm table-hover align-middle mb-0">
                          <thead className="table-light">
                            <tr>
                              <th style={{ width: "42px" }}>
                                <input
                                  type="checkbox"
                                  className="form-check-input"
                                  checked={allUploadRowsSelected}
                                  onChange={(e) => toggleAllUploadRows(Boolean(e.target.checked))}
                                  disabled={loading || selectableUploadRows.length === 0}
                                />
                              </th>
                              <th>Type</th>
                              <th>Order ID</th>
                              <th>Item</th>
                              <th>Description</th>
                              <th>Brand</th>
                              <th>Vendor</th>
                              <th>Qty</th>
                              <th>ETD</th>
                              <th>Order Date</th>
                              <th>Existing Status</th>
                              <th>Changed Fields</th>
                              <th>Actions</th>
                            </tr>
                          </thead>
                          <tbody>
                            {uploadPreviewRows.map((row) => {
                              const isSelectable =
                                String(row?.change_type || "").trim().toLowerCase() === "new";
                              return (
                                <tr key={row.row_id}>
                                  <td>
                                    <input
                                      type="checkbox"
                                      className="form-check-input"
                                      checked={Boolean(checkedUploadRows[row.row_id])}
                                      disabled={!isSelectable || loading}
                                      onChange={(e) =>
                                        setCheckedUploadRows((prev) => ({
                                          ...prev,
                                          [row.row_id]: Boolean(e.target.checked),
                                        }))
                                      }
                                    />
                                  </td>
                                  <td>{formatUploadChangeType(row.change_type)}</td>
                                  <td>{row.order_id || "-"}</td>
                                  <td>{row.item_code || "-"}</td>
                                  <td>{row.description || "-"}</td>
                                  <td>{row.brand || "-"}</td>
                                  <td>{row.vendor || "-"}</td>
                                  <td>{row.quantity || "-"}</td>
                                  <td>{toUploadDateText(row.ETD)}</td>
                                  <td>{toUploadDateText(row.order_date)}</td>
                                  <td>{row.existing_order_status || "-"}</td>
                                  <td>
                                    {Array.isArray(row.changed_fields) && row.changed_fields.length > 0
                                      ? row.changed_fields.join(", ")
                                      : "-"}
                                  </td>
                                  <td>
                                    {isPreviousOrderCheckable(row) ? (
                                      <div className="d-grid gap-1">
                                        <button
                                          type="button"
                                          className="btn btn-outline-primary btn-sm"
                                          onClick={() => setActivePreviousOrderRow(row)}
                                          disabled={loading}
                                        >
                                          Check Prev Orders
                                        </button>
                                        {formatPreviousOrderActionSummary(
                                          row?.previous_order_action,
                                        ) && (
                                          <div className="small text-muted">
                                            {formatPreviousOrderActionSummary(
                                              row?.previous_order_action,
                                            )}
                                          </div>
                                        )}
                                      </div>
                                    ) : (
                                      "-"
                                    )}
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <fieldset className="d-grid gap-2" disabled={loading}>
                <div className="card">
                  <div className="card-header">
                    <strong>PO Details</strong>
                  </div>
                  <div className="card-body">
                    <div className="row g-2">
                      <div className="col-lg col-md-6">
                        <label className="form-label">PO Number</label>
                        <input
                          type="text"
                          className="form-control"
                          value={manualPo.order_id}
                          required
                          onChange={(event) =>
                            handleManualPoChange("order_id", event.target.value)
                          }
                        />
                        {manualLookupPending && <small className="text-muted" role="status">Looking up PO…</small>}
                        {manualLookup.status === "error" && (
                          <button type="button" className="btn btn-link btn-sm p-0" onClick={() => {
                            setManualLookup({ status: "loading", groups: [] });
                            setError("");
                            setLookupRefresh((previous) => previous + 1);
                          }}>Retry lookup</button>
                        )}
                      </div>
                      <div className="col-lg col-md-6">
                        <label className="form-label">Brand</label>
                        <select
                          className="form-select"
                          value={manualPo.brand}
                          required
                          disabled={Boolean(selectedManualGroup) || manualDetailsDisabled}
                          onChange={(event) =>
                            handleManualPoChange("brand", event.target.value)
                          }
                        >
                          <option value="">Select brand</option>
                          {mergedBrandOptions.map((brand) => (
                            <option key={brand} value={brand}>
                              {brand}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="col-lg col-md-6">
                        <label className="form-label">Vendor</label>
                        <select
                          className="form-select"
                          value={manualPo.vendor}
                          required
                          disabled={!manualPo.brand || loadingReferenceData || Boolean(selectedManualGroup) || manualDetailsDisabled}
                          onChange={(event) =>
                            handleManualPoChange("vendor", event.target.value)
                          }
                        >
                          <option value="">
                            {manualPo.brand ? "Select vendor" : "Select brand first"}
                          </option>
                          {availableVendorOptions.map((vendor) => (
                            <option key={vendor} value={vendor}>
                              {vendor}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="col-lg col-md-6">
                        <label className="form-label">Order Date</label>
                        <input
                          type="date"
                          className="form-control"
                          value={manualPo.order_date}
                          required
                          disabled={manualDetailsDisabled}
                          onChange={(event) =>
                            handleManualPoChange("order_date", event.target.value)
                          }
                        />
                      </div>
                      <div className="col-lg col-md-6">
                        <label className="form-label">ETD</label>
                        <input
                          type="date"
                          className="form-control"
                          value={manualPo.ETD}
                          required
                          disabled={manualDetailsDisabled}
                          onChange={(event) =>
                            handleManualPoChange("ETD", event.target.value)
                          }
                        />
                      </div>
                    </div>
                    {(manualLookup.groups.length > 1 || requiresGroupSelection) && (
                      <div className="mt-3">
                        <label className="form-label" htmlFor="manual-po-group">Select the PO's brand and vendor</label>
                        <select id="manual-po-group" className="form-select" value={selectedManualGroup?.id || ""}
                          onChange={(event) => selectManualGroup(event.target.value)}>
                          <option value="">Select brand and vendor</option>
                          {manualLookup.groups.map((group) => (
                            <option key={group.id} value={group.id}>{group.brand} / {group.vendor} ({group.order_id})</option>
                          ))}
                        </select>
                      </div>
                    )}
                    {selectedManualGroup && (
                      <div className="small text-success mt-2" role="status">
                        Loaded {loadedManualRows.length} existing item(s). Order date and ETD apply to new rows only.
                      </div>
                    )}
                    <div className="mt-3">
                      <OrderReferenceFileInput files={referenceFiles} onChange={setReferenceFiles} required={requiresReferenceFile} disabled={manualDetailsDisabled} />
                      {!requiresReferenceFile && <div className="small text-muted mt-1">Existing PO reference documents will be reused.</div>}
                      {referenceUpload.progress && <div className="small mt-2" role="status">{referenceUpload.progress}</div>}
                    </div>
                  </div>
                </div>
                <div className="d-flex justify-content-between align-items-center">
                  <small className="text-muted">
                    Add the items for this PO. Existing item codes auto-fill description;
                    new item codes require description.
                  </small>
                  <button
                    type="button"
                    className="btn btn-outline-primary btn-sm"
                    onClick={addManualRow}
                    disabled={manualDetailsDisabled}
                  >
                    + Add Row
                  </button>
                </div>
                <div className="table-responsive">
                  <table className="table table-sm align-middle mb-0">
                    <thead className="table-light">
                      <tr>
                        <th>#</th>
                        <th>Item Code</th>
                        <th>Description</th>
                        <th>Qty</th>
                        <th>Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      {loadedManualRows.map((row, index) => (
                        <tr key={`saved-${row.id}`} className="table-light">
                          <td>{index + 1}</td>
                          <td>{row.item_code}</td>
                          <td>{row.description}
                            {(row.order_date !== selectedManualGroup?.order_date || row.ETD !== selectedManualGroup?.ETD) && (
                              <div className="small text-muted">Order date {toUploadDateText(row.order_date)} · ETD {toUploadDateText(row.ETD)}</div>
                            )}
                          </td>
                          <td>{Number(row.quantity) + Number(quantityAdditions[row.id] || 0)}
                            {quantityAdditions[row.id] > 0 && <div className="small text-success">+{quantityAdditions[row.id]} to add</div>}
                          </td>
                          <td><small className="text-muted">Existing</small></td>
                        </tr>
                      ))}
                      {manualRows.map((row, index) => {
                        const itemMeta =
                          itemMetaByRow[row.id] || buildItemMeta({ itemCode: row.item_code });
                        const matchingSavedRows = loadedManualRows.filter((saved) =>
                          normalizeCodeKey(saved.item_code) === normalizeCodeKey(row.item_code));

                        return (
                          <tr key={row.id}>
                            <td>{loadedManualRows.length + index + 1}</td>
                            <td>
                              <input
                                type="text"
                                className="form-control form-control-sm"
                                value={row.item_code}
                                list="manual-item-code-options"
                                disabled={manualDetailsDisabled}
                                onChange={(e) => handleManualRowChange(row.id, "item_code", e.target.value)}
                                onBlur={() => {
                                  handleManualItemCodeBlur(row.id);
                                }}
                              />
                              {matchingSavedRows.length > 1 && (
                                <select className="form-select form-select-sm mt-1" aria-label="Select existing item row"
                                  value={row.targetRowId || ""} disabled={manualDetailsDisabled} onChange={(event) => {
                                    handleManualRowChange(row.id, "targetRowId", event.target.value);
                                    setError("");
                                  }} onBlur={() => handleManualQuantityBlur(row.id)}>
                                  <option value="">Select saved row</option>
                                  {matchingSavedRows.map((saved) => (
                                    <option key={saved.id} value={saved.id}>
                                      Row {loadedManualRows.indexOf(saved) + 1} · {saved.description} · Qty {Number(saved.quantity) + Number(quantityAdditions[saved.id] || 0)}
                                    </option>
                                  ))}
                                </select>
                              )}
                            </td>
                            <td>
                              <input
                                type="text"
                                className="form-control form-control-sm"
                                value={row.description}
                                disabled={manualDetailsDisabled}
                                readOnly={itemMeta.hasExistingDescription}
                                required={itemMeta.requiresDescription}
                                placeholder={
                                  itemMeta.hasExistingDescription
                                    ? "Auto-filled from item master"
                                    : "Enter description"
                                }
                                onChange={(e) => handleManualRowChange(row.id, "description", e.target.value)}
                              />
                              {itemMeta.hasExistingDescription && (
                                <div className="small text-success mt-1">
                                  Auto-filled from existing item code.
                                </div>
                              )}
                              {!itemMeta.hasExistingDescription && itemMeta.requiresDescription && (
                                <div className="small text-warning mt-1">
                                  New item code: description is required.
                                </div>
                              )}
                            </td>
                            <td>
                              <input
                                type="number"
                                min="1"
                                step="1"
                                className="form-control form-control-sm"
                                value={row.quantity}
                                disabled={manualDetailsDisabled}
                                onChange={(e) => handleManualRowChange(row.id, "quantity", e.target.value)}
                                onBlur={() => handleManualQuantityBlur(row.id)}
                              />
                            </td>
                            <td>
                              <button
                                type="button"
                                className="btn btn-outline-danger btn-sm"
                                onClick={() => removeManualRow(row.id)}
                                disabled={manualRows.length === 1 || manualDetailsDisabled}
                              >
                                Remove
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                <datalist id="manual-item-code-options">
                  {mergedItemCodeOptions.map((itemCode) => (
                    <option key={itemCode} value={itemCode} />
                  ))}
                </datalist>
                {loadingReferenceData && (
                  <small className="text-muted">Loading PO and item options...</small>
                )}
              </fieldset>
            )}

            {error && (
              <div
                className="alert alert-danger py-2 mb-0"
                style={{ whiteSpace: "pre-line" }}
              >
                {error}
              </div>
            )}
          </div>

          <div className="modal-footer">
            <button type="button" className="btn btn-outline-secondary" onClick={onClose} disabled={mode === "manual" && loading}>
              Cancel
            </button>
            {mode === "manual" ? (
              <button type="button" className="btn btn-primary" onClick={handleManualAdd} disabled={loading || manualDetailsDisabled || (selectedManualGroup && !Object.keys(quantityAdditions).length && getManualPayloadItems().length === 0)}>
                {loading ? "Saving..." : "Save Orders"}
              </button>
            ) : (
              <>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={handleUploadPreview}
                  disabled={loading}
                >
                  {loading ? "Processing..." : "Extract & Preview"}
                </button>
                <button
                  type="button"
                  className="btn btn-success"
                  onClick={handleApplyCheckedUploadRows}
                  disabled={loading || selectedUploadCount === 0}
                >
                  {loading ? "Updating..." : "Update Checked in DB"}
                </button>
              </>
            )}
          </div>
        </div>
      </div>
      {activePreviousOrderRow && (
        <PreviousOrderCheckModal
          row={activePreviousOrderRow}
          action={activePreviousOrderRow?.previous_order_action}
          onClose={() => setActivePreviousOrderRow(null)}
          onApply={handlePreviousOrderActionSave}
        />
      )}
    </div>
  );
};

export default UploadOrdersModal;
