import PreviewImage from "../components/PreviewImage";
import ItemDiscussions from "../components/ItemDiscussions";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useParams, useNavigate, useLocation } from "react-router-dom";
import api from "../api/axios";
import { confirmFileDeletion } from "../utils/fileDeletePassword";
import Navbar from "../components/Navbar";
import UpdateQcModal from "../components/UpdateQcModal";
import DropTestModal from "../components/DropTestModal";
import ShippingModal from "../components/ShippingModal";
import EditOrderModal from "../components/EditOrderModal";
import EditInspectionRecordsModal from "../components/EditInspectionRecordsModal";
import GoodsNotReadyModal from "../components/GoodsNotReadyModal";
import ShiftForLaterModal from "../components/ShiftForLaterModal";
import RejectAllModal from "../components/RejectAllModal";
import FilePreviewModal from "../components/FilePreviewModal";
import QcItemComplaintsSection from "../components/complaints/QcItemComplaintsSection";
import SortHeaderButton from "../components/SortHeaderButton";
import TransferQcRequestModal from "../components/TransferQcRequestModal";
import TransferInspectionModal from "../components/TransferInspectionModal";
import { getUserFromToken } from "../auth/auth.utils";
import {
  hasShipmentPrivilegeRole,
  isManagerLikeRole,
  isStrictAdminRole,
  isViewOnlyUser,
  normalizeUserRole,
} from "../auth/permissions";
import {
  buildItemFileUploadRequest,
  getItemFileValues,
  getPrimaryStoredItemFile,
  getStoredItemFileUrl,
  ITEM_FILE_OPTIONS,
  isItemFileOptionAvailableForItem,
  shouldOpenFilePreviewExternally,
  SHIPPING_MARKS_SUB_OPTIONS,
} from "../constants/itemFiles";
import {
  getNextClientSortState,
  sortClientRows,
} from "../utils/clientSort";
import {
  formatDateDDMMYYYY,
  toISODateString,
} from "../utils/date";
import { formatEan13BarcodeDisplay, toEan13BarcodeValue } from "../utils/barcode";
import { formatPositiveCbm } from "../utils/cbm";
import { resolveInspectionRecordCbm } from "../utils/inspectionCbm";
import { formatFixedNumber, formatLbhValue } from "../utils/measurementDisplay";
import { getOptionText } from "../utils/optionText";
import {
  canTransferLatestRequestToday,
  getQcUserUpdateRequestAvailability,
  hasInspectionRecordActivity,
  isPendingRequestHistoryStatus,
  getCurrentQcRequest,
  resolveLatestInspectionRecordForRequestEntry,
} from "../utils/qcRequests";
import { isLabelExemptUser } from "../utils/qcUpdateAccess";
import useBulkQcImageUpload from "../hooks/useBulkQcImageUpload";
import {
  getDerivedOrderStatus,
  hasShipmentRecords as getHasShipmentRecords,
  hasShippableQuantity,
} from "../utils/orderStatus";
import {
  downloadSelectedQcImages,
  HARDWARE_INSPECTION_IMAGE_LIMIT,
  MAX_QC_IMAGE_UPLOAD_FILES_PER_REQUEST,
  QC_IMAGE_UPLOAD_LIMIT_PER_INSPECTION_RECORD,
  SUPPORTED_QC_IMAGE_EXTENSIONS,
  SUPPORTED_QC_IMAGE_MIME_TYPES,
} from "../services/qcImages.service";
import Barcode from "react-barcode";
import "../App.css";

const normalizeLabels = (labels) => {
  if (!Array.isArray(labels)) return [];
  const numericLabels = labels
    .map((label) => Number(label))
    .filter((label) => Number.isFinite(label));
  return [...new Set(numericLabels)].sort((a, b) => a - b);
};

const getLatestShipmentRemainingQuantity = (shipmentEntries = []) => {
  const entries = Array.isArray(shipmentEntries) ? shipmentEntries : [];
  let latestRemaining = null;

  entries.forEach((entry) => {
    if (entry?.pending === null || entry?.pending === undefined) return;
    const parsedPending = Number(entry.pending);
    if (!Number.isFinite(parsedPending)) return;
    latestRemaining = Math.max(0, parsedPending);
  });

  return latestRemaining;
};

const toTimestamp = (value) => {
  if (!value) return 0;
  const asString = String(value).trim();
  if (!asString) return 0;

  if (/^\d{4}-\d{2}-\d{2}$/.test(asString)) {
    const parsed = new Date(`${asString}T00:00:00Z`);
    return Number.isNaN(parsed.getTime()) ? 0 : parsed.getTime();
  }

  if (/^\d{2}[/-]\d{2}[/-]\d{4}$/.test(asString)) {
    const [day, month, year] = asString.split(/[/-]/).map(Number);
    const parsed = new Date(Date.UTC(year, month - 1, day));
    return Number.isNaN(parsed.getTime()) ? 0 : parsed.getTime();
  }

  const parsed = new Date(asString);
  return Number.isNaN(parsed.getTime()) ? 0 : parsed.getTime();
};

const normalizeMeasurementEntries = (entries = [], weightKey = "") =>
  (Array.isArray(entries) ? entries : [])
    .map((entry) => {
      const L = Number(entry?.L || 0);
      const B = Number(entry?.B || 0);
      const H = Number(entry?.H || 0);
      const weight = Number(weightKey ? entry?.[weightKey] : 0);
      return {
        remark: String(entry?.remark || entry?.type || "").trim().toLowerCase(),
        L: Number.isFinite(L) ? L : 0,
        B: Number.isFinite(B) ? B : 0,
        H: Number.isFinite(H) ? H : 0,
        weight: Number.isFinite(weight) ? weight : 0,
      };
    })
    .filter((entry) => entry.L > 0 && entry.B > 0 && entry.H > 0)
    .slice(0, 3);
const formatMeasurementRemark = (remark = "") => {
  const normalized = String(remark || "").trim().toLowerCase();
  if (!normalized) return "";
  if (normalized === "top") return "Top";
  if (normalized === "base") return "Base";
  return normalized.replace(/([a-z]+)(\d+)/i, (_, prefix, number) =>
    `${prefix.charAt(0).toUpperCase()}${prefix.slice(1)} ${number}`,
  );
};
const formatMeasurementEntries = (
  entries = [],
  { weightLabel = "", fallback = "Not Set" } = {},
) => {
  const normalizedEntries = Array.isArray(entries) ? entries : [];
  if (normalizedEntries.length === 0) return fallback;
  return normalizedEntries
    .map((entry) => {
      const parts = [];
      const remarkLabel = formatMeasurementRemark(entry?.remark);
      if (remarkLabel) parts.push(remarkLabel);
      parts.push(formatLbhValue(entry));
      if (weightLabel && Number(entry?.weight || 0) > 0) {
        parts.push(`${weightLabel}: ${formatFixedNumber(entry.weight)}`);
      }
      return parts.join(" | ");
    })
    .join(" / ");
};
const sumMeasurementWeights = (entries = []) =>
  entries.reduce((sum, entry) => sum + (Number(entry?.weight || 0) || 0), 0);

const toSafeNumber = (value, fallback = 0) => {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return parsed;
};
const getWeightValue = (weight = {}, key = "") => {
  const normalizedKey = String(key || "").trim();
  if (!normalizedKey) return 0;

  const rawValue = weight?.[normalizedKey] ?? 0;
  const parsed = Number(rawValue);
  return Number.isFinite(parsed) ? parsed : 0;
};

const getQcPendingAlignmentInfo = (qc = {}) => {
  const pendingQty = Math.max(
    0,
    toSafeNumber(
      qc?.quantities?.pending ??
        ((toSafeNumber(qc?.quantities?.client_demand, 0))
          - (toSafeNumber(qc?.quantities?.qc_passed, 0))),
      0,
    ),
  );
  const requestedQty = Math.max(
    0,
    toSafeNumber(qc?.quantities?.quantity_requested, 0),
  );
  const hasRequestHistory =
    Array.isArray(qc?.request_history) && qc.request_history.length > 0;
  const hasRequest = hasRequestHistory || requestedQty > 0;
  const isAligned = hasRequest && (pendingQty <= 0 || requestedQty >= pendingQty);

  if (!hasRequest) {
    return {
      hasRequest,
      isAligned,
      pendingQty,
      requestedQty,
      tooltip: "QC request is not aligned yet.",
    };
  }

  if (pendingQty <= 0) {
    return {
      hasRequest,
      isAligned,
      pendingQty,
      requestedQty,
      tooltip: "No pending quantity.",
    };
  }

  if (isAligned) {
    return {
      hasRequest,
      isAligned,
      pendingQty,
      requestedQty,
      tooltip: `QC aligned for pending quantity (requested ${requestedQty}, pending ${pendingQty}).`,
    };
  }

  return {
    hasRequest,
    isAligned,
    pendingQty,
    requestedQty,
    tooltip: `QC request is partial (requested ${requestedQty}, pending ${pendingQty}). Update is allowed; realign if needed.`,
  };
};

const InfoBox = ({ label, value, compact = false }) => (
  <div className={compact ? "qc-info-compact-item" : "col-md-3 col-lg-3"}>
    <div className="qc-info-label">{label}</div>
    <div className="qc-info-value" title={value ?? ""}>
      {value}
    </div>
  </div>
);

const CLAIM_WARNING_THRESHOLD = 3;
const CLAIM_WARNING_DELAY_SECONDS = 3;

const formatClaimPercentage = (value) => {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return "0";
  return parsed.toFixed(2).replace(/\.?0+$/, "");
};

const getTenureClaimPercentage = (tenure = {}) => { const delivered = Number(tenure?.delivered_quantity) || 0; return delivered > 0 ? ((Number(tenure?.rejected_quantity) || 0) / delivered) * 100 : 0; };

const formatInspectionStatusLabel = (value) => {
  const normalized = String(value || "").trim().toLowerCase();
  if (normalized === "inspection done") return "Inspection Done";
  if (normalized === "goods not ready") return "Goods Not Ready";
  if (normalized === "shifted for later") return "Shifted for Later";
  if (normalized === "transfered" || normalized === "transferred") {
    return "Transferred";
  }
  if (normalized === "rejected") return "Rejected";
  return "Pending";
};

const QC_IMAGE_PICKER_ACCEPT = "image/*";

const RELATED_FILE_OPTIONS = Object.freeze([
  ...ITEM_FILE_OPTIONS.map((option) => ({
    ...option,
    scope: "item_master",
  })),
  {
    value: "qc_images",
    label: "QC Images",
    buttonLabel: "QC images",
    scope: "qc",
    previewMode: "image",
    // Android's photo picker can hide gallery folders when given a long exact
    // extension/MIME accept list. Use a broad picker hint and validate below.
    accept: QC_IMAGE_PICKER_ACCEPT,
    extensions: SUPPORTED_QC_IMAGE_EXTENSIONS,
    mimeTypes: SUPPORTED_QC_IMAGE_MIME_TYPES,
    invalidMessage:
      "Only JPG, JPEG, PNG, WebP, HEIC, HEIF, or AVIF files are allowed for QC images.",
    supportsBulk: true,
  },
  {
    value: "hardware_inspection",
    label: "Hardware Inspection",
    buttonLabel: "hardware inspection images",
    scope: "qc",
    previewMode: "image",
    accept: QC_IMAGE_PICKER_ACCEPT,
    extensions: SUPPORTED_QC_IMAGE_EXTENSIONS,
    mimeTypes: SUPPORTED_QC_IMAGE_MIME_TYPES,
    invalidMessage:
      "Only JPG, JPEG, PNG, WebP, HEIC, HEIF, or AVIF files are allowed for hardware inspection images.",
    supportsBulk: true,
  },
]);

const RELATED_FILE_OPTIONS_BY_VALUE = Object.freeze(
  [
    ...RELATED_FILE_OPTIONS,
    ...SHIPPING_MARKS_SUB_OPTIONS.map((option) => ({
      ...option,
      scope: "item_master",
    })),
  ].reduce((acc, option) => {
    acc[option.value] = option;
    return acc;
  }, {}),
);

const ITEM_MASTER_FILE_OPTIONS = Object.freeze(
  [
    ...RELATED_FILE_OPTIONS.filter(
      (option) => option.scope === "item_master" && option.value !== "shipping_marks",
    ),
    ...SHIPPING_MARKS_SUB_OPTIONS.map((option) => ({
      ...option,
      scope: "item_master",
    })),
  ],
);

const hasStoredFile = (file = {}) =>
  Array.isArray(file)
    ? file.some((entry) => hasStoredFile(entry))
    : Boolean(
        String(
          file?.key || file?.url || file?.link || file?.public_id || "",
        ).trim(),
      );

const QC_APPROVAL_FILE_TYPES = new Set(["cad_file", "assembly_file", "mounting_file"]);

const isPendingQcFileApproval = (item = {}, entry = {}) => {
  const fileType = String(entry?.fileType || entry?.value || "").trim().toLowerCase();
  if (!QC_APPROVAL_FILE_TYPES.has(fileType) || String(item?.country_of_origin || "").trim().toLowerCase() !== "india") return false;
  if (fileType === "assembly_file" && item?.kd !== true) return false;
  if (fileType === "mounting_file" && item?.mounting_file_needed !== true) return false;

  const fileKey = String(entry?.file?.key || entry?.file?.public_id || entry?.file?.link || "").trim();
  const approvedKey = String(item?.file_approvals?.[fileType]?.file_key || "").trim();
  return Boolean(fileKey) && fileKey !== approvedKey;
};

const getSelectedFileSignature = (file) =>
  [
    String(file?.name || "").trim().toLowerCase(),
    Number(file?.size || 0),
    Number(file?.lastModified || 0),
    String(file?.type || "").trim().toLowerCase(),
  ].join("__");

const getQcImageSelectionValue = (image) =>
  image?.gallery_source === "goods_not_ready" ||
  image?.gallery_source === "previous_goods_not_ready" ||
  image?.gallery_source === "rejected" ||
  image?.gallery_source === "previous_rejected"
    ? ""
    : [
        image?.gallery_parent_qc_id || "",
        image?.gallery_image_field || image?.gallery_source || "qc_images",
        image?._id || image?.key || "",
      ]
        .map((value) => String(value || "").trim())
        .filter(Boolean)
        .join("__");

const isMongoObjectIdLike = (value) => /^[a-f0-9]{24}$/i.test(String(value || "").trim());

const hasQcImageComment = (image = {}) =>
  String(image?.comment || "").trim().length > 0;

const isRejectionImage = (image = {}) =>
  image?.gallery_source === "rejected" ||
  image?.gallery_source === "previous_rejected";

const getQcImageUploaderName = (image = {}) =>
  String(
    image?.uploaded_by?.name ||
      image?.uploaded_by_name ||
      image?.inspector?.name ||
      image?.created_by?.name ||
      "",
  ).trim() || "Unknown Inspector";

const getInspectionRecordInspectorName = (record = {}) =>
  String(record?.inspector?.name || record?.inspector_name || "").trim();

const getInspectionRecordDateLabel = (record = {}) => {
  const value =
    record?.inspection_date ||
    record?.requested_date ||
    record?.request_date ||
    record?.createdAt ||
    "";
  return value ? formatDateDDMMYYYY(value) : "Date Not Set";
};

const getQcImageUploadedDateLabel = (image = {}) => {
  const value =
    image?.uploadedAt ||
    image?.uploaded_at ||
    image?.created_at ||
    image?.createdAt ||
    image?.updatedAt ||
    "";
  return value ? formatDateDDMMYYYY(value) : "Date Not Set";
};

const getQcImageGroupKey = (image = {}) =>
  image?.gallery_group_key ||
  `${getQcImageUploadedDateLabel(image)}__${getQcImageUploaderName(image)}`;

const getQcImageGalleryItemKey = (image = {}, index = 0) =>
  [
    image?.gallery_parent_qc_id || "",
    image?.gallery_image_field || image?.gallery_source || "qc_images",
    image?._id || image?.key || image?.url || image?.originalName || index,
  ]
    .map((value) => String(value || "").trim())
    .filter(Boolean)
    .join("__");

const isHeicOrHeifImage = (image = {}) => {
  const contentType = String(
    image?.storage?.source_content_type ||
      image?.contentType ||
      "",
  ).trim().toLowerCase();
  const key = String(
    image?.storage?.source_key ||
      image?.key ||
      image?.originalName ||
      "",
  ).trim().toLowerCase();
  return (
    contentType === "image/heic" ||
    contentType === "image/heif" ||
    key.endsWith(".heic") ||
    key.endsWith(".heif")
  );
};

const getQcImageProcessingStatus = (image = {}) =>
  String(image?.processing?.status || image?.processing_status || "").trim().toLowerCase();

const getQcImageSourceUrl = (image = {}) =>
  String(image?.storage?.source_url || "").trim();

const getQcImageCanonicalUrl = (image = {}) =>
  String(image?.preview?.url || image?.url || image?.link || "").trim();

const getQcImagePreviewUrl = (image = {}) => {
  const canonicalUrl = getQcImageCanonicalUrl(image);
  const sourceUrl = getQcImageSourceUrl(image);
  const hasDirectSource = Boolean(image?.storage?.source_key || sourceUrl);
  const processingStatus = getQcImageProcessingStatus(image);

  if (!hasDirectSource) return canonicalUrl;
  if (processingStatus === "ready" && canonicalUrl) return canonicalUrl;
  if (sourceUrl && !isHeicOrHeifImage(image)) return sourceUrl;
  return "";
};

const getQcImageThumbnailUrl = (image = {}) => {
  const processingStatus = getQcImageProcessingStatus(image);
  const thumbnailUrl =
    String(image?.thumbnail?.url || image?.thumbnail_url || image?.thumbnailUrl || "").trim();
  if (
    thumbnailUrl &&
    (
      processingStatus === "ready" ||
      String(image?.thumbnail_status || image?.thumbnailStatus || "").trim().toLowerCase() === "completed"
    )
  ) {
    return thumbnailUrl;
  }
  return getQcImagePreviewUrl(image);
};

const getQcImageUnavailableLabel = (image = {}) =>
  isHeicOrHeifImage(image) && getQcImageProcessingStatus(image) !== "ready"
    ? "Processing overnight"
    : "Preview unavailable";

const getDownloadFileName = (response, fallbackName) => {
  const disposition = String(response?.headers?.["content-disposition"] || "");
  const match = disposition.match(/filename\*?=(?:UTF-8''|\"?)([^\";]+)/i);
  return match?.[1] ? decodeURIComponent(match[1].trim()) : fallbackName;
};

const downloadBlobResponse = (response, fallbackName, fallbackType) => {
  const responseType = response?.headers?.["content-type"] || fallbackType;
  const blob = response.data instanceof Blob
    ? response.data
    : response.data instanceof ArrayBuffer
      ? new Blob([response.data], { type: responseType })
      : new Blob([response.data], { type: responseType });
  const fileName = getDownloadFileName(response, fallbackName);
  const url = window.URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => {
    window.URL.revokeObjectURL(url);
  }, 1000);
};

const resolveBlobErrorMessage = async (error, fallbackMessage) => {
  const responseData = error?.response?.data;

  if (responseData instanceof Blob) {
    try {
      const parsed = JSON.parse(await responseData.text());
      const message = String(parsed?.message || "").trim();
      if (message) return message;
    } catch (_parseError) {
      // Fall through to the standard error message lookup.
    }
  }

  return error?.response?.data?.message || error?.message || fallbackMessage;
};

const buildSelectedFileBatchKey = ({
  qcId = "",
  fileType = "",
  inspectionId = "",
  uploadMode = "",
  comment = "",
  files = [],
} = {}) =>
  [
    String(qcId || "").trim(),
    String(fileType || "").trim().toLowerCase(),
    String(inspectionId || "").trim(),
    String(uploadMode || "").trim().toLowerCase(),
    String(comment || "").trim(),
    ...(
      Array.isArray(files)
        ? files.map((file) => getSelectedFileSignature(file)).sort()
        : []
    ),
  ].join("::");

const getNestedValue = (obj, path) => {
  if (!obj || !path) return null;
  return path.split(".").reduce((acc, part) => acc && acc[part], obj);
};

const QcDetails = ({ galleryQcId, onCloseGallery } = {}) => {
  const { id: routeId } = useParams();
  const galleryOnly = Boolean(galleryQcId);
  const id = galleryQcId || routeId;
  const activeQcId = useRef(id);
  const [loadedQc, setQc] = useState(null);
  const qc = String(loadedQc?._id) === String(id) ? loadedQc : null;
  const [claimWarningOpen, setClaimWarningOpen] = useState(false);
  const [claimWarningIsAutomatic, setClaimWarningIsAutomatic] = useState(false);
  const [claimWarningSeconds, setClaimWarningSeconds] = useState(
    CLAIM_WARNING_DELAY_SECONDS,
  );
  const [reminderPopupOpen, setReminderPopupOpen] = useState(false);
  const [resolvingReminderId, setResolvingReminderId] = useState("");
  const [loading, setLoading] = useState(true);
  const [relatedFileType, setRelatedFileType] = useState(() => {
    const initialRole = String(getUserFromToken()?.role || "").trim().toLowerCase();
    return initialRole === "qc" ? "qc_images" : "product_image";
  });
  const [subFileType, setSubFileType] = useState("shipping_marks");
  const [qcImageUploadMode, setQcImageUploadMode] = useState("single");
  const [selectedQcImageInspectionId, setSelectedQcImageInspectionId] = useState("");
  const [qcSingleImageComment, setQcSingleImageComment] = useState("");
  const [uploadingRelatedFile, setUploadingRelatedFile] = useState(false);
  const [deletingRelatedFile, setDeletingRelatedFile] = useState(false);
  const [relatedFileUploadProgress, setRelatedFileUploadProgress] = useState(0);
  const [openingRelatedFileType, setOpeningRelatedFileType] = useState("");
  const [downloadingRelatedFileType, setDownloadingRelatedFileType] = useState("");
  const [approvingItemFileType, setApprovingItemFileType] = useState("");
  const [submittingItemFileCommentType, setSubmittingItemFileCommentType] = useState("");
  const [itemFileApprovalComments, setItemFileApprovalComments] = useState({});
  const [selectedItemMasterFileValue, setSelectedItemMasterFileValue] = useState("");
  const [previewFile, setPreviewFile] = useState(null);
  const [showUpdateModal, setShowUpdateModal] = useState(false);
  const [showTestsModal, setShowTestsModal] = useState(false);
  const [activeTestTemplate, setActiveTestTemplate] = useState(null);
  const [qcTests, setQcTests] = useState(null);
  const [loadingTests, setLoadingTests] = useState(false);
  const testRequirement = qcTests?.requirement;
  const dropTestResult = testRequirement?.result;
  const dropTestStatus = loadingTests ? "Loading…" : !testRequirement ? "Unavailable" :
    dropTestResult === "pass" ? "Pass" : dropTestResult === "fail" ? "Fail" :
      testRequirement.missing_test_ids?.length ? "Pending" : "Not Required";
  const dropTestWaiverText = testRequirement?.waiver
    ? `Item passed on ${formatDateDDMMYYYY(testRequirement.waiver.passed_on)}. Waiver expires on ${formatDateDDMMYYYY(testRequirement.waiver.expires_on)}.`
    : "";
  const [showShippingModal, setShowShippingModal] = useState(false);
  const [showEditShippingModal, setShowEditShippingModal] = useState(false);
  const [showEditInspectionModal, setShowEditInspectionModal] = useState(false);
  const [showGoodsNotReadyModal, setShowGoodsNotReadyModal] = useState(false);
  const [showShiftForLaterModal, setShowShiftForLaterModal] = useState(false);
  const [showRejectAllModal, setShowRejectAllModal] = useState(false);
  const [showTransferRequestModal, setShowTransferRequestModal] = useState(false);
  const [transferInspectionRecord, setTransferInspectionRecord] = useState(null);
  const [inspectionRecordToUpdate, setInspectionRecordToUpdate] = useState(null);
  const [showQcImageGallery, setShowQcImageGallery] = useState(galleryOnly);
  const [previousQcImages, setPreviousQcImages] = useState(null);
  const [previousQcImagesError, setPreviousQcImagesError] = useState(false);
  const [showQcImageCarousel, setShowQcImageCarousel] = useState(false);
  const [qcImageCarouselZoom, setQcImageCarouselZoom] = useState(1);
  const [qcImageCarouselBaseSize, setQcImageCarouselBaseSize] = useState(null);
  const [showOnlyCommentedQcImages, setShowOnlyCommentedQcImages] = useState(false);
  const [showQcImageUploadQueue, setShowQcImageUploadQueue] = useState(false);
  const [activeQcImageIndex, setActiveQcImageIndex] = useState(0);
  const [selectedQcImageIds, setSelectedQcImageIds] = useState([]);
  const [downloadingQcImages, setDownloadingQcImages] = useState(false);
  const [timelineSortBy, setTimelineSortBy] = useState("inspectionDate");
  const [timelineSortOrder, setTimelineSortOrder] = useState("desc");
  const [shippingSortBy, setShippingSortBy] = useState("stuffingDate");
  const [shippingSortOrder, setShippingSortOrder] = useState("desc");
  const [deletingQcImages, setDeletingQcImages] = useState(false);
  const [deletingInspectionId, setDeletingInspectionId] = useState("");
  const [approvingInspectionId, setApprovingInspectionId] = useState("");
  const [updatingShippingMark, setUpdatingShippingMark] = useState(false);

  const navigate = useNavigate();
  const location = useLocation();
  const user = getUserFromToken();
  const isViewOnly = isViewOnlyUser(user);
  const normalizedRole = normalizeUserRole(user?.role);
  const currentUserId = String(user?.id || user?._id || "").trim();
  const isQcUser = normalizedRole === "qc";
  const isArchivedOrder = qc?.order?.archived === true;
  const isVendorReadOnly = isArchivedOrder || Boolean(qc?.read_only);
  const isAdmin = isManagerLikeRole(normalizedRole);
  const isStrictAdmin = isStrictAdminRole(normalizedRole);
  const isCurrentUserLabelExempt = isLabelExemptUser(currentUserId);
  const qcInspectionRecordCount = Array.isArray(qc?.inspection_record)
    ? qc.inspection_record.length
    : 0;
  const sortedUploadInspectionRecords = useMemo(
    () =>
      (Array.isArray(qc?.inspection_record) ? [...qc.inspection_record] : [])
        .sort((left, right) => {
          const leftTime =
            toTimestamp(left?.inspection_date) ||
            toTimestamp(left?.createdAt);
          const rightTime =
            toTimestamp(right?.inspection_date) ||
            toTimestamp(right?.createdAt);
          return rightTime - leftTime;
        }),
    [qc?.inspection_record],
  );
  const selectedUploadInspectionRecord = sortedUploadInspectionRecords.find(
    (record) =>
      String(record?._id || "").trim() ===
      String(selectedQcImageInspectionId || "").trim(),
  ) || sortedUploadInspectionRecords[0] || null;
  const latestAssignedUploadInspectionRecord =
    sortedUploadInspectionRecords.find((record) => {
      const inspectorId = String(
        record?.inspector?._id || record?.inspector || "",
      ).trim();
      return Boolean(currentUserId) && inspectorId === currentUserId;
    }) || null;
  const activeUploadInspectionRecord = isAdmin
    ? selectedUploadInspectionRecord
    : latestAssignedUploadInspectionRecord;
  const activeUploadInspectionId = String(
    activeUploadInspectionRecord?._id || "",
  ).trim();
  const qcImageCurrentTotalCount = Array.isArray(
    activeUploadInspectionRecord?.qc_images,
  )
    ? activeUploadInspectionRecord.qc_images.length
    : 0;
  const hardwareInspectionCurrentTotalCount = Array.isArray(
    activeUploadInspectionRecord?.hardware_inspection,
  )
    ? activeUploadInspectionRecord.hardware_inspection.length
    : 0;
  const qcImageUploadTotalLimit = activeUploadInspectionRecord
    ? QC_IMAGE_UPLOAD_LIMIT_PER_INSPECTION_RECORD
    : 0;
  const qcImageUploadRemainingSlots = Math.max(
    0,
    qcImageUploadTotalLimit - qcImageCurrentTotalCount,
  );
  const hardwareInspectionRemainingSlots = Math.max(
    0,
    activeUploadInspectionRecord
      ? HARDWARE_INSPECTION_IMAGE_LIMIT - hardwareInspectionCurrentTotalCount
      : 0,
  );
  const activeQcScopedImageUploadRemainingSlots =
    relatedFileType === "hardware_inspection"
      ? hardwareInspectionRemainingSlots
      : qcImageUploadRemainingSlots;
  const relatedFileInputRef = useRef(null);
  const firstInspectionAlertedRequestRef = useRef("");
  const qcDetailsRequestRef = useRef(null);
  const qcTestsRequestRef = useRef(null);
  const relatedFileUploadInFlightRef = useRef(false);
  const relatedFileUploadBatchKeyRef = useRef("");
  const reminderPopupShownForQcRef = useRef("");
  const qcImageGalleryBodyRef = useRef(null);
  const qcImageGalleryThumbNodesRef = useRef(new Map());
  const [visibleGalleryThumbKeys, setVisibleGalleryThumbKeys] = useState(() => new Set());
  const [loadedGalleryThumbKeys, setLoadedGalleryThumbKeys] = useState(() => new Set());
  const [fallbackGalleryThumbKeys, setFallbackGalleryThumbKeys] = useState(() => new Set());
  const {
    state: qcImageUploadState,
    canRetryFailedFiles: canRetryQcImageUpload,
    selectFiles: selectQcImageFiles,
    startUpload: startQcImageUpload,
    retryFailedFiles: retryFailedQcImageFiles,
    reset: resetQcImageUpload,
  } = useBulkQcImageUpload({
    qcId: id,
    maxFiles: activeQcScopedImageUploadRemainingSlots,
  });
  const canEditInspectionRecords = isAdmin && !isArchivedOrder;
  const canTransferInspectionRecords = canEditInspectionRecords;
  const canDeleteInspectionRecords = isStrictAdmin && !isArchivedOrder;
  const canApproveInspectionRecords = canEditInspectionRecords;
  const canFinalizeShipping = !isArchivedOrder && hasShipmentPrivilegeRole(normalizedRole);
  const derivedOrderStatus = useMemo(
    () => isArchivedOrder ? "Archived" : getDerivedOrderStatus({ order: qc?.order || {}, qc }),
    [isArchivedOrder, qc],
  );
  const hasShippingRecords = getHasShipmentRecords(qc?.order || {});
  const canFinalizeMoreShipping = hasShippableQuantity({
    order: qc?.order || {},
    qc,
  });
  const canShowEditShippingButton =
    isAdmin && !isArchivedOrder && hasShippingRecords;
  const canToggleShippingMark = isAdmin && !isArchivedOrder;
  const shippingMarkUpdated = Boolean(qc?.shipping_mark_updated);

  const pendingAlignmentInfo = useMemo(
    () => getQcPendingAlignmentInfo(qc),
    [qc],
  );
  const canShowTransferRequest = !isVendorReadOnly && canTransferLatestRequestToday(qc);
  const canUpdateQcByRole =
    isAdmin ||
    normalizedRole === "qc";
  const latestRequestEntry = useMemo(
    () => getCurrentQcRequest(qc),
    [qc],
  );
  const itemReminders = useMemo(
    () => (Array.isArray(qc?.item_reminders) ? qc.item_reminders : []),
    [qc?.item_reminders],
  );
  const qcUserRequestAvailability = useMemo(
    () => getQcUserUpdateRequestAvailability(qc, { currentUserId }),
    [qc, currentUserId],
  );
  const alignedInspectorId = String(
    latestRequestEntry?.inspector?._id ||
      latestRequestEntry?.inspector ||
      qc?.inspector?._id ||
      qc?.inspector ||
      "",
  ).trim();
  useEffect(() => {
    const requestId = String(latestRequestEntry?._id || "").trim();
    if (
      galleryOnly ||
      isArchivedOrder ||
      !isQcUser ||
      !latestRequestEntry?.is_first_inspection ||
      !requestId ||
      alignedInspectorId !== currentUserId ||
      firstInspectionAlertedRequestRef.current === requestId
    ) {
      return;
    }

    firstInspectionAlertedRequestRef.current = requestId;
    window.alert(
      "First Time Inspection\nThis item has no passed quantity in any previous PO.",
    );
  }, [alignedInspectorId, currentUserId, galleryOnly, isArchivedOrder, isQcUser, latestRequestEntry]);
  const isLabelExemptAlignedInspectionEditor =
    isCurrentUserLabelExempt &&
    Boolean(currentUserId) &&
    Boolean(alignedInspectorId) &&
    alignedInspectorId === currentUserId;
  const isTransferredInspectionRecord = useCallback((record = {}) => {
    const normalizedStatus = String(record?.status || "")
      .trim()
      .toLowerCase();
    return normalizedStatus === "transfered" || normalizedStatus === "transferred";
  }, []);
  const canUpdateInspectionRecord = useCallback(
    (record = {}) => {
      if (isVendorReadOnly || isTransferredInspectionRecord(record)) return false;
      if (isAdmin) return true;
      if (!isCurrentUserLabelExempt || !currentUserId) return false;

      const recordInspectorId = String(
        record?.inspector?._id || record?.inspector || "",
      ).trim();
      if (isQcUser) {
        return Boolean(recordInspectorId) && recordInspectorId === currentUserId;
      }
      if (isLabelExemptAlignedInspectionEditor) return true;
      return Boolean(recordInspectorId) && recordInspectorId === currentUserId;
    },
    [
      currentUserId,
      isAdmin,
      isCurrentUserLabelExempt,
      isLabelExemptAlignedInspectionEditor,
      isQcUser,
      isTransferredInspectionRecord,
      isVendorReadOnly,
    ],
  );
  const showInspectionActions = !isVendorReadOnly || isArchivedOrder;
  const isQcAlignedRecord = !isQcUser || (
    Boolean(currentUserId) &&
    Boolean(alignedInspectorId) &&
    alignedInspectorId === currentUserId
  );
  const canUpdateQc = qc?.current_request_actions?.can_update ?? (
    !isVendorReadOnly &&
    canUpdateQcByRole &&
    pendingAlignmentInfo.hasRequest &&
    isQcAlignedRecord &&
    (!isQcUser || qcUserRequestAvailability.isAvailable)
  );
  const canRunQcTests = qc?.current_request_actions?.can_run_tests ?? (!isVendorReadOnly && isQcUser && isQcAlignedRecord);
  const qcUpdateDisabledReason = qc?.current_request_actions?.update_disabled_reason ?? (!canUpdateQc
    ? !pendingAlignmentInfo.hasRequest
      ? "QC is not requested yet. Align QC request before updating."
      : isQcUser && !qcUserRequestAvailability.isAvailable
      ? qcUserRequestAvailability.reason
      : !isQcAlignedRecord
      ? "Only the inspector assigned to this QC request can update it."
      : "Only admin, manager, or aligned QC can update this record."
    : "");
  const latestRequestInspection = useMemo(
    () =>
      resolveLatestInspectionRecordForRequestEntry(
        qc?.inspection_record,
        latestRequestEntry,
      ),
    [qc?.inspection_record, latestRequestEntry],
  );
  const latestRequestHasActivity = hasInspectionRecordActivity({
    checked: latestRequestInspection?.checked,
    passed: latestRequestInspection?.passed,
    rejected: latestRequestInspection?.rejected,
    vendorOffered: latestRequestInspection?.vendor_offered,
    labelsAdded: latestRequestInspection?.labels_added,
    labelRanges: latestRequestInspection?.label_ranges,
    goodsNotReady: latestRequestInspection?.goods_not_ready,
    status: latestRequestInspection?.status,
  });
  const canShiftForLater =
    canUpdateQc &&
    isPendingRequestHistoryStatus(latestRequestEntry?.status) &&
    !latestRequestHasActivity;
  const shiftForLaterDisabledReason = !canUpdateQc
    ? qcUpdateDisabledReason
    : !isPendingRequestHistoryStatus(latestRequestEntry?.status)
      ? "Only an open QC request can be shifted for later."
      : latestRequestHasActivity
        ? "Requests with inspection activity cannot be shifted for later."
        : "";
  const availableRelatedFileOptions = useMemo(
    () =>
      isQcUser
        ? RELATED_FILE_OPTIONS.filter((option) => option.scope === "qc")
        : RELATED_FILE_OPTIONS.filter((option) =>
            option.scope !== "item_master" ||
            isItemFileOptionAvailableForItem(option, qc?.item_master),
          ),
    [isQcUser, qc?.item_master],
  );
  const activeRelatedFileConfig = useMemo(
    () => {
      let baseConfig;
      if (relatedFileType === "shipping_marks") {
        const subOpt = SHIPPING_MARKS_SUB_OPTIONS.find(opt => opt.value === subFileType) || SHIPPING_MARKS_SUB_OPTIONS[0];
        baseConfig = {
          ...subOpt,
          scope: "item_master",
        };
      } else {
        baseConfig =
          availableRelatedFileOptions.find((option) => option.value === relatedFileType)
          || availableRelatedFileOptions[0]
          || RELATED_FILE_OPTIONS[0];
      }
      if (baseConfig?.scope === "item_master" && baseConfig?.field) {
        const fileObj = getPrimaryStoredItemFile(qc?.item_master, baseConfig);
        const isImage = fileObj?.contentType?.startsWith("image/") || /\.(jpg|jpeg|png)$/i.test(fileObj?.originalName || "");
        if (isImage) {
          return {
            ...baseConfig,
            previewMode: "image",
          };
        }
      }
      return baseConfig;
    },
    [availableRelatedFileOptions, relatedFileType, subFileType, qc?.item_master],
  );
  const canUploadQcImages = !isVendorReadOnly && (isAdmin || isQcUser || isViewOnly);
  const canUploadItemMasterFiles = !isArchivedOrder && ((isAdmin && canUpdateQc) || isViewOnly);
  const isQcImageUploadType = activeRelatedFileConfig?.scope === "qc";
  const activeQcScopedImageUploadTotalLimit =
    activeRelatedFileConfig?.value === "hardware_inspection"
      ? activeUploadInspectionRecord
        ? HARDWARE_INSPECTION_IMAGE_LIMIT
        : 0
      : qcImageUploadTotalLimit;
  const activeQcScopedImageCurrentTotalCount =
    activeRelatedFileConfig?.value === "hardware_inspection"
      ? hardwareInspectionCurrentTotalCount
      : qcImageCurrentTotalCount;
  const canUploadMoreQcImages =
    !isQcImageUploadType || activeQcScopedImageUploadRemainingSlots > 0;
  const canUploadRelatedFile =
    activeRelatedFileConfig?.scope === "qc"
      ? canUploadQcImages
      : canUploadItemMasterFiles;
  const canManageQcImages = isAdmin && !isArchivedOrder;
  const canUploadActiveRelatedFile =
    canUploadRelatedFile &&
    (
      (
        activeRelatedFileConfig?.scope === "qc" &&
        qcInspectionRecordCount > 0 &&
        canUploadMoreQcImages
      ) ||
      Boolean(qc?.item_master?._id)
    );
  const isRelatedUploadBusy = uploadingRelatedFile || qcImageUploadState.isUploading;
  const activeRelatedUploadProgress = isQcImageUploadType
    ? qcImageUploadState.progressPercent
    : relatedFileUploadProgress;
  const hasQueuedQcImageFiles = qcImageUploadState.selectedFiles.length > 0;
  const showQcImageUploadPanel =
    isQcImageUploadType &&
    (
      hasQueuedQcImageFiles ||
      qcImageUploadState.batchStatuses.length > 0 ||
      Boolean(qcImageUploadState.summary) ||
      Boolean(qcImageUploadState.selectionMessage)
    );

  useEffect(() => {
    if (!showQcImageUploadPanel) {
      setShowQcImageUploadQueue(false);
    }
  }, [showQcImageUploadPanel]);

  useEffect(() => {
    if (!isAdmin) {
      if (selectedQcImageInspectionId) {
        setSelectedQcImageInspectionId("");
      }
      return;
    }

    const firstInspectionId = String(
      sortedUploadInspectionRecords[0]?._id || "",
    ).trim();
    const selectedExists = sortedUploadInspectionRecords.some(
      (record) =>
        String(record?._id || "").trim() ===
        String(selectedQcImageInspectionId || "").trim(),
    );

    if (firstInspectionId && !selectedExists) {
      setSelectedQcImageInspectionId(firstInspectionId);
    }
  }, [
    isAdmin,
    selectedQcImageInspectionId,
    sortedUploadInspectionRecords,
  ]);

  const relatedFileUploadDisabledReason = !canUploadActiveRelatedFile
    ? activeRelatedFileConfig?.scope === "item_master" && !qc?.item_master?._id
      ? "Item master not found for this QC."
      : activeRelatedFileConfig?.scope === "item_master" && !isAdmin
      ? "Only admin or manager can upload item related files."
      : activeRelatedFileConfig?.scope === "qc" && qcInspectionRecordCount <= 0
      ? "QC image uploads are available after at least one inspection record exists."
      : activeRelatedFileConfig?.scope === "qc" && !activeUploadInspectionRecord
      ? isQcUser
        ? "No assigned inspection record was found for this QC user."
        : "Select an inspection record before uploading QC images."
      : activeRelatedFileConfig?.scope === "qc" && !canUploadMoreQcImages
      ? `${activeRelatedFileConfig?.label || "QC image"} upload limit reached (${activeQcScopedImageCurrentTotalCount}/${activeQcScopedImageUploadTotalLimit}).`
      : activeRelatedFileConfig?.scope === "qc"
      ? "Only admin, manager, or QC can upload QC images."
      : "Only admin or manager can upload item related files."
    : "";

  const sortedLabels = useMemo(() => normalizeLabels(qc?.labels), [qc?.labels]);
  const backTarget = useMemo(() => {
    const fromQcList = String(location.state?.fromQcList || "").trim();
    if (
      fromQcList &&
      fromQcList.startsWith("/qc") &&
      !fromQcList.startsWith("/qc/")
    ) {
      return fromQcList;
    }

    const orderId = String(
      qc?.order?.order_id || qc?.order_meta?.order_id || "",
    ).trim();
    if (orderId) {
      const params = new URLSearchParams();
      params.set("order", orderId);
      return `/qc?${params.toString()}`;
    }

    const itemCode = String(qc?.item?.item_code || "").trim();
    if (itemCode) {
      const params = new URLSearchParams();
      params.set("search", itemCode);
      return `/qc?${params.toString()}`;
    }

    return "/qc";
  }, [
    location.state,
    qc?.item?.item_code,
    qc?.order?.order_id,
    qc?.order_meta?.order_id,
  ]);

  const handleBackNavigation = useCallback(() => {
    navigate(backTarget, { replace: true });
  }, [backTarget, navigate]);

  const labelRange = sortedLabels.length
    ? `${sortedLabels[0]} - ${sortedLabels[sortedLabels.length - 1]}`
    : "None";
  const labelRangesText = useMemo(() => {
    const ranges = [];
    const seen = new Set();

    (qc?.inspection_record || []).forEach((record) => {
      (record?.label_ranges || []).forEach((range) => {
        const start = Number(range?.start);
        const end = Number(range?.end);
        if (!Number.isFinite(start) || !Number.isFinite(end)) return;

        const key = `${start}-${end}`;
        if (seen.has(key)) return;
        seen.add(key);
        ranges.push(key);
      });
    });

    return ranges.length > 0 ? ranges.join(" | ") : "None";
  }, [qc?.inspection_record]);
  const barcodeValue =
    (qc?.master_barcode || qc?.barcode) > 0
      ? String(qc?.master_barcode || qc?.barcode)
      : "";
  const ean13BarcodeValue = toEan13BarcodeValue(barcodeValue);
  const displayedBarcodeValue = formatEan13BarcodeDisplay(barcodeValue);
  const innerBarcodeValue =
    qc?.inner_barcode > 0 ? String(qc.inner_barcode) : "";
  const displayedInnerBarcodeValue = formatEan13BarcodeDisplay(innerBarcodeValue);

  const cbmData = useMemo(() => {
    if (!qc) return { top: "", bottom: "", total: "" };
    const cbmValue = qc.cbm;
    if (typeof cbmValue === "number" || typeof cbmValue === "string") {
      return { top: "", bottom: "", total: toSafeNumber(cbmValue, 0) };
    }
    return {
      top: toSafeNumber(cbmValue?.top ?? cbmValue?.box1, 0),
      bottom: toSafeNumber(cbmValue?.bottom ?? cbmValue?.box2, 0),
      total: toSafeNumber(cbmValue?.total, 0),
    };
  }, [qc]);
  const itemMasterDetails = useMemo(() => {
    const itemMaster = qc?.item_master || {};
    const fallbackBrand = Array.isArray(itemMaster?.brands)
      ? itemMaster.brands.find((brand) => String(brand || "").trim())
      : "";
    const brandName = String(itemMaster?.brand_name || fallbackBrand || "").trim();
    const pisCbm =
      itemMaster?.cbm?.total
      ?? itemMaster?.cbm?.calculated_pis_total
      ?? 0;
    const calculatedPisCbm =
      itemMaster?.cbm?.calculated_pis_total
      ?? itemMaster?.cbm?.total
      ?? 0;
    const pisItemSizeEntries = normalizeMeasurementEntries(
      itemMaster?.pis_item_sizes,
      "net_weight",
    );
    const pisBoxSizeEntries = normalizeMeasurementEntries(
      itemMaster?.pis_box_sizes,
      "gross_weight",
    );
    const netWeight = Number(
      (pisItemSizeEntries.length > 0
        ? sumMeasurementWeights(pisItemSizeEntries)
        : 0)
      || 0,
    );
    const grossWeight = Number(
      (pisBoxSizeEntries.length > 0
        ? sumMeasurementWeights(pisBoxSizeEntries)
        : 0)
      || 0,
    );

    return {
      code: String(itemMaster?.code || qc?.item?.item_code || "N/A").trim() || "N/A",
      description:
        String(itemMaster?.description || itemMaster?.name || "N/A").trim() || "N/A",
      brandName: brandName || "N/A",
      weightNet: formatFixedNumber(Number.isFinite(netWeight) ? netWeight : 0),
      weightGross: formatFixedNumber(Number.isFinite(grossWeight) ? grossWeight : 0),
      itemLbh:
        pisItemSizeEntries.length > 0
          ? formatMeasurementEntries(pisItemSizeEntries, { weightLabel: "Net" })
          : "Not Set",
      boxLbh:
        pisBoxSizeEntries.length > 0
          ? formatMeasurementEntries(pisBoxSizeEntries, { weightLabel: "Gross" })
          : "Not Set",
      pisCbm: formatPositiveCbm(pisCbm, "Not Set"),
      calculatedPisCbm: formatPositiveCbm(calculatedPisCbm, "Not Set"),
      claimPercentage: Math.max(
        0,
        Number(itemMaster?.claim_percentage || 0) || 0,
      ),
    };
  }, [qc]);
  const claimPercentage = itemMasterDetails.claimPercentage;
  const claimTenures = Array.isArray(qc?.item_master?.claim_tenures) ? qc.item_master.claim_tenures : [];

  useEffect(() => {
    if (galleryOnly || claimPercentage <= CLAIM_WARNING_THRESHOLD || !qc?._id) {
      setClaimWarningOpen(false);
      return undefined;
    }

    const acknowledgementKey =
      `qc-claim-warning:${String(qc._id)}:${formatClaimPercentage(claimPercentage)}`;
    if (globalThis.sessionStorage?.getItem(acknowledgementKey) === "true") {
      setClaimWarningOpen(false);
      return undefined;
    }

    setClaimWarningSeconds(CLAIM_WARNING_DELAY_SECONDS);
    setClaimWarningOpen(true);
    const timerId = globalThis.setInterval(() => {
      setClaimWarningSeconds((current) => {
        if (current <= 1) {
          globalThis.clearInterval(timerId);
          return 0;
        }
        return current - 1;
      });
    }, 1000);

    return () => globalThis.clearInterval(timerId);
  }, [claimPercentage, galleryOnly, qc?._id]);

  const acknowledgeClaimWarning = useCallback(() => {
    if ((claimWarningIsAutomatic && claimWarningSeconds > 0) || !qc?._id) return;
    const acknowledgementKey =
      `qc-claim-warning:${String(qc._id)}:${formatClaimPercentage(claimPercentage)}`;
    globalThis.sessionStorage?.setItem(acknowledgementKey, "true");
    setClaimWarningOpen(false);
  }, [claimPercentage, claimWarningSeconds, qc?._id]);

  useEffect(() => {
    const qcId = String(qc?._id || "").trim();
    const isAlignedQcUser =
      isQcUser && Boolean(currentUserId) && alignedInspectorId === currentUserId;
    const claimAcknowledgementKey =
      `qc-claim-warning:${qcId}:${formatClaimPercentage(claimPercentage)}`;
    const claimNeedsAcknowledgement =
      claimPercentage > CLAIM_WARNING_THRESHOLD &&
      globalThis.sessionStorage?.getItem(claimAcknowledgementKey) !== "true";

    if (galleryOnly || isArchivedOrder || !qcId || !isAlignedQcUser || itemReminders.length === 0) {
      setReminderPopupOpen(false);
      return;
    }
    if (
      claimWarningOpen ||
      claimNeedsAcknowledgement ||
      reminderPopupShownForQcRef.current === qcId
    ) {
      return;
    }

    reminderPopupShownForQcRef.current = qcId;
    setReminderPopupOpen(true);
  }, [
    alignedInspectorId,
    claimPercentage,
    claimWarningOpen,
    currentUserId,
    galleryOnly,
    isArchivedOrder,
    isQcUser,
    itemReminders.length,
    qc?._id,
  ]);

  const finishRows = useMemo(() => {
    const finishEntries = Array.isArray(qc?.item_master?.finish)
      ? qc.item_master.finish
      : [];

    return finishEntries
      .map((entry, index) => ({
        key: String(entry?.finish_id || entry?.unique_code || `finish-${index}`),
        uniqueCode: String(entry?.unique_code || "").trim() || "N/A",
        vendor: getOptionText(entry?.vendor) || "N/A",
        vendorCode: String(entry?.vendor_code || "").trim() || "N/A",
        color: String(entry?.color || "").trim() || "N/A",
        colorCode: String(entry?.color_code || "").trim() || "N/A",
        frontImageUrl: String(entry?.front_image?.url || entry?.front_image?.link || "").trim(),
        backImageUrl: String(entry?.back_image?.url || entry?.back_image?.link || "").trim(),
      }))
      .sort((left, right) => left.uniqueCode.localeCompare(right.uniqueCode));
  }, [qc?.item_master?.finish]);
  const productImageUrl = getStoredItemFileUrl(qc?.item_master?.image);
  const itemMasterFiles = useMemo(
    () =>
      ITEM_MASTER_FILE_OPTIONS.filter((option) =>
        isItemFileOptionAvailableForItem(option, qc?.item_master),
      ).flatMap((option) => {
        const files = getItemFileValues(qc?.item_master, option);
        if (files.length === 0) {
          return [{ ...option, file: null }];
        }
        return files.map((file, index) => ({
          ...option,
          value: files.length > 1 ? `${option.value}-${index}` : option.value,
          fileType: option.value,
          label: files.length > 1 ? `${option.label} ${index + 1}` : option.label,
          buttonLabel: files.length > 1 ? `${option.buttonLabel} ${index + 1}` : option.buttonLabel,
          file,
        }));
      }),
    [qc?.item_master],
  );
  const downloadableItemMasterFiles = useMemo(
    () => itemMasterFiles.filter((entry) => hasStoredFile(entry.file)),
    [itemMasterFiles],
  );
  const selectedItemMasterFile = useMemo(
    () => downloadableItemMasterFiles.find((entry) => entry.value === selectedItemMasterFileValue) || null,
    [downloadableItemMasterFiles, selectedItemMasterFileValue],
  );

  useEffect(() => {
    setSelectedItemMasterFileValue((current) =>
      downloadableItemMasterFiles.some((entry) => entry.value === current)
        ? current
        : downloadableItemMasterFiles[0]?.value || "",
    );
  }, [downloadableItemMasterFiles]);
  const qcImages = useMemo(
    () => {
      const orderId =
        String(qc?.order?.order_id || qc?.order_meta?.order_id || "").trim() ||
        "Current PO";
      const inspectionRecords = Array.isArray(qc?.inspection_record)
        ? qc.inspection_record
        : [];
      const fallbackInspectionRecord = inspectionRecords[0] || null;
      const resolveCurrentInspectionGroup = (image = {}) => {
        const imageDateLabel = getQcImageUploadedDateLabel(image);
        const uploaderName = getQcImageUploaderName(image).toLowerCase();
        const matchedRecord =
          inspectionRecords.find((record) => {
            const recordDateLabel = getInspectionRecordDateLabel(record);
            const inspectorName = getInspectionRecordInspectorName(record).toLowerCase();
            return (
              recordDateLabel === imageDateLabel &&
              (!inspectorName || !uploaderName || inspectorName === uploaderName)
            );
          }) || fallbackInspectionRecord;
        const recordId = String(matchedRecord?._id || "").trim();
        const title = matchedRecord
          ? `Inspection ${getInspectionRecordDateLabel(matchedRecord)}`
          : "Current QC Images";
        const subtitleParts = [
          `PO ${orderId}`,
          getInspectionRecordInspectorName(matchedRecord) ||
            getQcImageUploaderName(image),
        ].filter(Boolean);

        return {
          key: recordId ? `current-inspection-${recordId}` : "current-qc-images",
          title,
          subtitle: subtitleParts.join(" | "),
          inspectionRecordId: recordId,
        };
      };
      const currentQcImages = Array.isArray(qc?.qc_images)
        ? qc.qc_images.map((image) => {
            const group = resolveCurrentInspectionGroup(image);
            return {
              ...image,
              gallery_source: "qc",
              gallery_source_label: "QC Image",
              gallery_parent_qc_id: String(qc?._id || id || "").trim(),
              gallery_image_field: "qc_images",
              gallery_group_key: group.key,
              gallery_group_title: group.title,
              gallery_group_subtitle: group.subtitle,
              gallery_inspection_record_id: group.inspectionRecordId,
              gallery_can_delete: true,
            };
          })
        : [];
      const currentHardwareImages = Array.isArray(qc?.hardware_inspection)
        ? qc.hardware_inspection.map((image) => {
            const group = resolveCurrentInspectionGroup(image);
            return {
              ...image,
              gallery_source: "hardware_inspection",
              gallery_source_label: "Hardware",
              gallery_parent_qc_id: String(qc?._id || id || "").trim(),
              gallery_image_field: "hardware_inspection",
              gallery_group_key: group.key,
              gallery_group_title: group.title,
              gallery_group_subtitle: group.subtitle,
              gallery_inspection_record_id: group.inspectionRecordId,
              gallery_can_delete: true,
            };
          })
        : [];
      const decorateCurrentInspectionImage = (record, image, field, label) => {
        const recordId = String(record?._id || "").trim();
        const subtitleParts = [
          `PO ${orderId}`,
          getInspectionRecordInspectorName(record) ||
            getQcImageUploaderName(image),
        ].filter(Boolean);

        return {
          ...image,
          gallery_source:
            field === "hardware_inspection"
              ? "hardware_inspection"
              : field === "goods_not_ready_images"
              ? "goods_not_ready"
              : field === "rejected_image" || field === "rejected_images"
              ? "rejected"
              : "qc",
          gallery_source_label: label,
          gallery_parent_qc_id: String(qc?._id || id || "").trim(),
          gallery_image_field: field,
          gallery_group_key: recordId
            ? `current-inspection-${recordId}`
            : "current-inspection-images",
          gallery_group_title: record
            ? `Inspection ${getInspectionRecordDateLabel(record)}`
            : "Current QC Images",
          gallery_group_subtitle: subtitleParts.join(" | "),
          gallery_inspection_record_id: recordId,
          gallery_can_delete:
            field !== "goods_not_ready_images" &&
            field !== "rejected_image" &&
            field !== "rejected_images",
        };
      };
      const currentInspectionImages = inspectionRecords.flatMap((record) => [
        ...(Array.isArray(record?.qc_images)
          ? record.qc_images.map((image) =>
              decorateCurrentInspectionImage(
                record,
                image,
                "qc_images",
                "QC Image",
              ),
            )
          : []),
        ...(Array.isArray(record?.hardware_inspection)
          ? record.hardware_inspection.map((image) =>
              decorateCurrentInspectionImage(
                record,
                image,
                "hardware_inspection",
                "Hardware",
              ),
            )
          : []),
        ...(Array.isArray(record?.goods_not_ready_images)
          ? record.goods_not_ready_images.map((image) =>
              decorateCurrentInspectionImage(
                record,
                image,
                "goods_not_ready_images",
                "Goods Not Ready",
              ),
            )
          : []),
        ...(Array.isArray(record?.rejected_images)
          ? record.rejected_images.map((image) =>
              decorateCurrentInspectionImage(
                record,
                image,
                "rejected_images",
                "Rejected",
              ),
            )
          : []),
        ...(hasStoredFile(record?.rejected_image)
          ? [
              decorateCurrentInspectionImage(
                record,
                record.rejected_image,
                "rejected_image",
                "Rejected",
              ),
            ]
          : []),
      ]);
      const previousPoImages = (galleryOnly
        ? qc?.previous_inspected_po_images || []
        : previousQcImages || []
      ).flatMap((record) => {
        const previousOrderId = String(record?.order_id || "").trim() || "Previous PO";
        const historySource = String(record?.history_source || "qc").trim();
        const inspectionId = String(record?.inspection_id || "").trim();
        const historyDate =
          record?.inspection_date || record?.last_inspected_date || "";
        const groupKey =
          historySource === "inspection" && inspectionId
            ? `previous-inspection-${inspectionId}`
            : `previous-qc-${String(record?.qc_id || previousOrderId)}`;
        const groupTitle =
          historySource === "inspection"
            ? `Previous PO ${previousOrderId} | Inspection ${historyDate ? formatDateDDMMYYYY(historyDate) : "Date Not Set"}`
            : `Previous PO ${previousOrderId}`;
        const groupSubtitle = [
          historySource === "qc" && historyDate
            ? `Last inspected ${formatDateDDMMYYYY(historyDate)}`
            : "",
          record?.archived ? "Archived" : "",
          getOptionText(record?.vendor),
          getInspectionRecordInspectorName(record),
        ].filter(Boolean).join(" | ");
        const decoratePreviousImage = (image, field, label) => ({
          ...image,
          gallery_source:
            field === "hardware_inspection"
              ? "previous_hardware_inspection"
              : field === "goods_not_ready_images"
              ? "previous_goods_not_ready"
              : field === "rejected_image" || field === "rejected_images"
              ? "previous_rejected"
              : "previous_qc",
          gallery_source_label: label,
          gallery_parent_qc_id: String(record?.qc_id || "").trim(),
          gallery_image_field: field,
          gallery_group_key: groupKey,
          gallery_group_title: groupTitle,
          gallery_group_subtitle: groupSubtitle,
          gallery_group_sort_time: toTimestamp(historyDate),
          gallery_is_previous: true,
          gallery_can_delete: false,
        });

        return [
          ...(Array.isArray(record?.qc_images)
            ? record.qc_images.map((image) =>
                decoratePreviousImage(image, "qc_images", "Previous QC"),
              )
            : []),
          ...(Array.isArray(record?.hardware_inspection)
            ? record.hardware_inspection.map((image) =>
                decoratePreviousImage(
                  image,
                  "hardware_inspection",
                  "Previous Hardware",
                ),
              )
            : []),
          ...(Array.isArray(record?.goods_not_ready_images)
            ? record.goods_not_ready_images.map((image) =>
                decoratePreviousImage(
                  image,
                  "goods_not_ready_images",
                  "Previous Goods Not Ready",
                ),
              )
            : []),
          ...(Array.isArray(record?.rejected_images)
            ? record.rejected_images.map((image) =>
                decoratePreviousImage(
                  image,
                  "rejected_images",
                  "Previous Rejected",
                ),
              )
            : []),
          ...(hasStoredFile(record?.rejected_image)
            ? [
                decoratePreviousImage(
                  record.rejected_image,
                  "rejected_image",
                  "Previous Rejected",
                ),
              ]
            : []),
        ];
      });
      const goodsNotReadyImages = Array.isArray(qc?.goods_not_ready_images)
        ? qc.goods_not_ready_images.map((image) => ({
            ...image,
            gallery_source: "goods_not_ready",
            gallery_source_label: "Goods Not Ready",
            gallery_group_key: "goods-not-ready",
            gallery_group_title: "Goods Not Ready",
            gallery_group_subtitle: `PO ${orderId}`,
            gallery_can_delete: false,
          }))
        : [];

      return [
        ...currentQcImages,
        ...currentHardwareImages,
        ...currentInspectionImages,
        ...previousPoImages,
        ...goodsNotReadyImages,
      ].sort(
        (left, right) =>
          toTimestamp(right?.uploadedAt || right?.createdAt) -
          toTimestamp(left?.uploadedAt || left?.createdAt),
      );
    },
    [
      galleryOnly,
      id,
      previousQcImages,
      qc?._id,
      qc?.goods_not_ready_images,
      qc?.hardware_inspection,
      qc?.inspection_record,
      qc?.order?.order_id,
      qc?.order_meta?.order_id,
      qc?.previous_inspected_po_images,
      qc?.qc_images,
    ],
  );
  const visibleQcImages = useMemo(
    () =>
      qcImages
        .map((image, index) => ({ image, index }))
        .filter((entry) =>
          showOnlyCommentedQcImages ? hasQcImageComment(entry.image) : true,
        ),
    [qcImages, showOnlyCommentedQcImages],
  );
  const visibleQcImageGalleryKeys = useMemo(
    () =>
      visibleQcImages.map(({ image, index }) =>
        getQcImageGalleryItemKey(image, index),
      ),
    [visibleQcImages],
  );
  const qcImageGroups = useMemo(() => {
    const groups = new Map();

    visibleQcImages.forEach((entry) => {
      const groupKey = getQcImageGroupKey(entry.image);
      const entrySortTime =
        Number(entry.image?.gallery_group_sort_time || 0) ||
        toTimestamp(entry.image?.uploadedAt || entry.image?.createdAt);
      const group = groups.get(groupKey) || {
        key: groupKey,
        title:
          entry.image?.gallery_group_title ||
          getQcImageUploadedDateLabel(entry.image),
        subtitle:
          entry.image?.gallery_group_subtitle ||
          getQcImageUploaderName(entry.image),
        images: [],
        selectableIds: [],
        sortTime: entrySortTime,
      };

      group.sortTime = Math.max(group.sortTime, entrySortTime);
      group.images.push(entry);
      const selectionValue = getQcImageSelectionValue(entry.image);
      if (selectionValue) {
        group.selectableIds.push(selectionValue);
      }
      groups.set(groupKey, group);
    });

    return [...groups.values()].sort(
      (left, right) => right.sortTime - left.sortTime,
    );
  }, [visibleQcImages]);
  const commentedQcImageCount = useMemo(
    () => qcImages.filter(hasQcImageComment).length,
    [qcImages],
  );
  const activeRelatedStoredFile = useMemo(
    () => (
      activeRelatedFileConfig?.scope === "item_master" && activeRelatedFileConfig?.field
        ? getPrimaryStoredItemFile(qc?.item_master, activeRelatedFileConfig)
        : null
    ),
    [activeRelatedFileConfig, qc?.item_master],
  );
  const canDeleteActiveRelatedFile = useMemo(
    () => (
      activeRelatedFileConfig?.scope === "item_master"
      && isAdmin
      && !isArchivedOrder
      && hasStoredFile(activeRelatedStoredFile)
    ),
    [activeRelatedFileConfig, activeRelatedStoredFile, isAdmin, isArchivedOrder],
  );
  const relatedFileDeleteDisabledReason = useMemo(() => {
    if (activeRelatedFileConfig?.scope === "qc") {
      return "Only admin or manager can delete QC images in the gallery.";
    }
    if (!isAdmin) {
      return "Only admin or manager can delete related files.";
    }
    if (!canUploadActiveRelatedFile) {
      return relatedFileUploadDisabledReason || "Only admin or manager can delete related files.";
    }
    if (!hasStoredFile(activeRelatedStoredFile)) {
      return `${activeRelatedFileConfig?.label || "Selected file"} is not uploaded yet.`;
    }
    return "";
  }, [
    activeRelatedFileConfig,
    activeRelatedStoredFile,
    canUploadActiveRelatedFile,
    relatedFileUploadDisabledReason,
  ]);
  const activeQcImage = qcImages[activeQcImageIndex] || null;
  const selectableQcImageIds = useMemo(
    () => visibleQcImages.map(({ image }) => getQcImageSelectionValue(image)).filter(Boolean),
    [visibleQcImages],
  );
  const selectedQcImages = useMemo(
    () => qcImages.filter((image) => selectedQcImageIds.includes(getQcImageSelectionValue(image))),
    [qcImages, selectedQcImageIds],
  );
  const selectedDeletableQcImages = useMemo(
    () =>
      selectedQcImages.filter(
        (image) =>
          image?.gallery_can_delete !== false &&
          image?.gallery_source !== "goods_not_ready" &&
          !image?.gallery_is_previous,
      ),
    [selectedQcImages],
  );
  const selectedHasNonDeletableQcImages =
    selectedQcImages.length !== selectedDeletableQcImages.length;
  const allSelectableQcImagesSelected = useMemo(
    () =>
      selectableQcImageIds.length > 0 &&
      selectableQcImageIds.every((selectionValue) =>
        selectedQcImageIds.includes(selectionValue),
      ),
    [selectableQcImageIds, selectedQcImageIds],
  );
  const registerQcGalleryThumbNode = useCallback((itemKey, node) => {
    if (!itemKey) return;
    if (node) {
      qcImageGalleryThumbNodesRef.current.set(itemKey, node);
    } else {
      qcImageGalleryThumbNodesRef.current.delete(itemKey);
    }
  }, []);
  const markGalleryThumbLoaded = useCallback((itemKey) => {
    if (!itemKey) return;
    setLoadedGalleryThumbKeys((current) => {
      if (current.has(itemKey)) return current;
      const next = new Set(current);
      next.add(itemKey);
      return next;
    });
  }, []);
  const handleGalleryThumbError = useCallback((itemKey, imageUrl, previewUrl) => {
    if (!itemKey) return;
    if (previewUrl && imageUrl !== previewUrl) {
      setFallbackGalleryThumbKeys((current) => {
        if (current.has(itemKey)) return current;
        const next = new Set(current);
        next.add(itemKey);
        return next;
      });
      setLoadedGalleryThumbKeys((current) => {
        if (!current.has(itemKey)) return current;
        const next = new Set(current);
        next.delete(itemKey);
        return next;
      });
      return;
    }
    markGalleryThumbLoaded(itemKey);
  }, [markGalleryThumbLoaded]);

  useEffect(() => {
    if (showQcImageGallery) return;
    qcImageGalleryThumbNodesRef.current.clear();
    setVisibleGalleryThumbKeys(new Set());
    setLoadedGalleryThumbKeys(new Set());
    setFallbackGalleryThumbKeys(new Set());
  }, [showQcImageGallery]);

  useEffect(() => {
    const activeKeys = new Set(visibleQcImageGalleryKeys);
    setVisibleGalleryThumbKeys((current) =>
      new Set([...current].filter((key) => activeKeys.has(key))),
    );
    setLoadedGalleryThumbKeys((current) =>
      new Set([...current].filter((key) => activeKeys.has(key))),
    );
    setFallbackGalleryThumbKeys((current) =>
      new Set([...current].filter((key) => activeKeys.has(key))),
    );
  }, [visibleQcImageGalleryKeys]);

  useEffect(() => {
    if (!showQcImageGallery || visibleQcImageGalleryKeys.length === 0) {
      return undefined;
    }

    const root = qcImageGalleryBodyRef.current;
    const observerSupported = typeof globalThis.IntersectionObserver === "function";
    if (!root || !observerSupported) {
      setVisibleGalleryThumbKeys(new Set(visibleQcImageGalleryKeys));
      return undefined;
    }

    const observer = new globalThis.IntersectionObserver(
      (entries) => {
        const newlyVisibleKeys = entries
          .filter((entry) => entry.isIntersecting || entry.intersectionRatio > 0)
          .map((entry) => entry.target?.dataset?.galleryThumbKey)
          .filter(Boolean);

        if (newlyVisibleKeys.length === 0) return;

        setVisibleGalleryThumbKeys((current) => {
          let changed = false;
          const next = new Set(current);
          newlyVisibleKeys.forEach((key) => {
            if (!next.has(key)) {
              next.add(key);
              changed = true;
            }
          });
          return changed ? next : current;
        });

        newlyVisibleKeys.forEach((key) => {
          const node = qcImageGalleryThumbNodesRef.current.get(key);
          if (node) observer.unobserve(node);
        });
      },
      {
        root,
        rootMargin: "700px 0px",
        threshold: 0.01,
      },
    );

    visibleQcImageGalleryKeys.forEach((key) => {
      if (visibleGalleryThumbKeys.has(key)) return;
      const node = qcImageGalleryThumbNodesRef.current.get(key);
      if (node) observer.observe(node);
    });

    return () => observer.disconnect();
  }, [showQcImageGallery, visibleGalleryThumbKeys, visibleQcImageGalleryKeys]);

  const requestInspectionTimeline = useMemo(() => {
    const requestHistory = Array.isArray(qc?.request_history)
      ? qc.request_history
      : [];
    const inspectionHistory = Array.isArray(qc?.inspection_record)
      ? qc.inspection_record
      : [];

    const requestById = new Map(requestHistory.map((request) => [String(request._id), request]));
    const matchedRequestIds = new Set();
    const resolveRequestForInspection = (record) => {
      if (record?.request_history_id) {
        return requestById.get(String(record.request_history_id)) || null;
      }
      const matches = requestHistory.filter((request) =>
        resolveLatestInspectionRecordForRequestEntry(inspectionHistory, request) === record,
      );
      return matches.length === 1 ? matches[0] : null;
    };

    const inspectionRows = inspectionHistory.map((record, index) => {
      const linkedRequest = resolveRequestForInspection(record);
      if (linkedRequest) matchedRequestIds.add(String(linkedRequest._id));
      const inspectionCbm = resolveInspectionRecordCbm(record, qc);
      const cbmValue = formatPositiveCbm(inspectionCbm, "Not Set");

      return {
        key: `inspection-${record?._id || index}`,
        recordId: record?._id || null,
        inspectionRecord: record,
        rowType: "Inspection",
        isCurrentRequest: Boolean(linkedRequest?._id) && String(linkedRequest._id) === String(latestRequestEntry?._id),
        sortTime:
          toTimestamp(record?.inspection_date) ||
          toTimestamp(record?.createdAt),
        requestDate: record?.requested_date || linkedRequest?.request_date || "",
        inspectionDate: record?.inspection_date || record?.createdAt || "",
        inspectorName: record?.inspector?.name || linkedRequest?.inspector?.name || "N/A",
        requestedQty:record?.vendor_requested ??
          linkedRequest?.quantity_requested ??  0,
        offeredQty: record?.vendor_offered ?? 0,
        inspectedQty: record?.checked ?? 0,
        passedQty: record?.passed ?? 0,
        requestType: record?.request_type || linkedRequest?.request_type || qc?.request_type || "FULL",
        aqlPassedQty: record?.aql_passed ?? 0,
        rejectedQty: record?.rejected ?? 0,
        cbmTotal: cbmValue,
        pendingAfter: record?.pending_after ?? 0,
        status: record?.status || linkedRequest?.status || "pending",
        remarks: record?.remarks || "None",
      };
    });

    const unmatchedRequests = isAdmin ? requestHistory
      .filter((request) => !matchedRequestIds.has(String(request._id)))
      .map((request) => ({
        key: `request-${request._id}`,
        rowType: "Request",
        isCurrentRequest: String(request._id) === String(latestRequestEntry?._id),
        sortTime: toTimestamp(request.request_date) || toTimestamp(request.createdAt),
        requestDate: request.request_date,
        inspectorName: request.inspector?.name || "N/A",
        requestedQty: request.quantity_requested ?? 0,
        offeredQty: "—",
        inspectedQty: "—",
        passedQty: "—",
        rejectedQty: "—",
        aqlPassedQty: "—",
        cbmTotal: "—",
        pendingAfter: "—",
        requestType: request.request_type || "FULL",
        status: request.status,
        remarks: "Inspection record missing",
      })) : [];

    return [...inspectionRows, ...unmatchedRequests].sort(
      (a, b) => (b.sortTime || 0) - (a.sortTime || 0),
    );
  }, [isAdmin, latestRequestEntry?._id, qc?.request_history, qc?.inspection_record, qc?.request_type]);


  const showAqlPassed = requestInspectionTimeline.some((row) => row.requestType === "AQL");

  const handleTimelineSortColumn = useCallback(
    (column, defaultDirection = "asc") => {
      const nextSortState = getNextClientSortState(
        timelineSortBy,
        timelineSortOrder,
        column,
        defaultDirection,
      );
      setTimelineSortBy(nextSortState.sortBy);
      setTimelineSortOrder(nextSortState.sortOrder);
    },
    [timelineSortBy, timelineSortOrder],
  );

  const sortedRequestInspectionTimeline = useMemo(
    () =>
      sortClientRows(requestInspectionTimeline, {
        sortBy: timelineSortBy,
        sortOrder: timelineSortOrder,
        getSortValue: (row, column) => {
          if (column === "requestDate") return toTimestamp(row?.requestDate);
          if (column === "inspectionDate") return toTimestamp(row?.inspectionDate);
          if (column === "inspector") return row?.inspectorName;
          if (column === "requested") return Number(row?.requestedQty || 0);
          if (column === "offered") return Number(row?.offeredQty || 0);
          if (column === "inspected") return Number(row?.inspectedQty || 0);
          if (column === "passed") return Number(row?.passedQty || 0);
          if (column === "aqlPassed") return row.requestType === "AQL" ? Number(row.aqlPassedQty) : -1;
          if (column === "rejected") return Number(row?.rejectedQty || 0);
          if (column === "cbm") return row?.cbmTotal;
          if (column === "pending") return Number(row?.pendingAfter || 0);
          if (column === "remarks") return row?.remarks;
          return "";
        },
      }),
    [requestInspectionTimeline, timelineSortBy, timelineSortOrder],
  );

  const handleShippingSortColumn = useCallback(
    (column, defaultDirection = "asc") => {
      const nextSortState = getNextClientSortState(
        shippingSortBy,
        shippingSortOrder,
        column,
        defaultDirection,
      );
      setShippingSortBy(nextSortState.sortBy);
      setShippingSortOrder(nextSortState.sortOrder);
    },
    [shippingSortBy, shippingSortOrder],
  );

  const sortedShippingRecords = useMemo(
    () =>
      sortClientRows(Array.isArray(qc?.order?.shipment) ? qc.order.shipment : [], {
        sortBy: shippingSortBy,
        sortOrder: shippingSortOrder,
        getSortValue: (record, column) => {
          if (column === "stuffingDate") {
            return toTimestamp(record?.stuffing_date || record?.createdAt);
          }
          if (column === "container") return record?.container;
          if (column === "invoice") return record?.invoice_number;
          if (column === "quantity") return Number(record?.quantity || 0);
          if (column === "remaining") return Number(record?.pending || 0);
          if (column === "remarks") return record?.remaining_remarks;
          return "";
        },
      }),
    [qc?.order?.shipment, shippingSortBy, shippingSortOrder],
  );
  const sourceShippingRemainingQuantity = useMemo(
    () => getLatestShipmentRemainingQuantity(qc?.order?.shipment),
    [qc?.order?.shipment],
  );

  const fetchQcDetails = useCallback(async () => {
    if (activeQcId.current !== id) return;
    qcDetailsRequestRef.current?.abort();
    const request = new AbortController();
    qcDetailsRequestRef.current = request;
    try {
      const res = await api.get(`/qc/${encodeURIComponent(id)}`, {
        params: galleryOnly ? undefined : { view: "details" },
        signal: request.signal,
      });
      if (!request.signal.aborted) setQc(res.data.data);
    } catch (err) {
      if (request.signal.aborted) return;
      console.error(err);
      if ([403, 404].includes(err?.response?.status)) setQc(null);
      if (!galleryOnly) alert("Failed to load QC details");
    } finally {
      if (!request.signal.aborted) setLoading(false);
    }
  }, [galleryOnly, id]);

  useEffect(() => {
    if (galleryOnly || !showQcImageGallery) return;
    const request = new AbortController();
    setPreviousQcImages(null);
    setPreviousQcImagesError(false);
    api.get(`/qc/${encodeURIComponent(id)}`, {
      params: { view: "previous_images" },
      signal: request.signal,
    }).then(({ data }) => {
      if (!request.signal.aborted) setPreviousQcImages(data.data || []);
    }).catch(() => {
      if (!request.signal.aborted) setPreviousQcImagesError(true);
    });
    return () => request.abort();
  }, [galleryOnly, id, showQcImageGallery]);

  const fetchQcTests = useCallback(async () => {
    if (activeQcId.current !== id) return;
    qcTestsRequestRef.current?.abort();
    const request = new AbortController();
    qcTestsRequestRef.current = request;
    try {
      setLoadingTests(true);
      const response = await api.get(`/tests/qc/${id}`, { signal: request.signal });
      if (!request.signal.aborted) setQcTests(response.data?.data || null);
    } catch (error) {
      if (request.signal.aborted) return;
      console.error(error);
      setQcTests(null);
    } finally {
      if (!request.signal.aborted) setLoadingTests(false);
    }
  }, [id]);

  const submitDropTest = useCallback(async (body) => {
    const response = await api.post(`/tests/qc/${id}/${activeTestTemplate._id}/runs`, body);
    setActiveTestTemplate(null);
    await Promise.all([fetchQcDetails(), fetchQcTests()]);
    if (response.data?.data?.released) alert("Drop Test saved and the pending inspection was completed.");
  }, [activeTestTemplate, fetchQcDetails, fetchQcTests, id]);

  const resolveReminder = useCallback(async (reminderId) => {
    if (!reminderId || resolvingReminderId) return;
    try {
      setResolvingReminderId(reminderId);
      await api.patch(`/qc/reminders/${encodeURIComponent(reminderId)}/resolve`, { qc_id: id });
      await fetchQcDetails();
    } catch (error) {
      alert(error?.response?.data?.message || "Failed to resolve reminder.");
    } finally {
      setResolvingReminderId("");
    }
  }, [fetchQcDetails, id, resolvingReminderId]);

  const handleShippingMarkUpdatedToggle = useCallback(async () => {
    if (!canToggleShippingMark || updatingShippingMark) return;
    const nextShippingMarkUpdated = !shippingMarkUpdated;
    if (!window.confirm(
      `Mark shipping mark as ${nextShippingMarkUpdated ? "updated" : "not updated"}?`,
    )) return;

    try {
      setUpdatingShippingMark(true);
      await api.patch(`/qc/${id}/shipping-mark-updated`, {
        shipping_mark_updated: nextShippingMarkUpdated,
      });
      await fetchQcDetails();
    } catch (err) {
      alert(err?.response?.data?.message || "Failed to update shipping mark status.");
    } finally {
      setUpdatingShippingMark(false);
    }
  }, [canToggleShippingMark, fetchQcDetails, id, shippingMarkUpdated, updatingShippingMark]);

  const handleOpenRelatedFilePicker = useCallback(() => {
    if (
      !canUploadActiveRelatedFile ||
      isRelatedUploadBusy ||
      relatedFileUploadInFlightRef.current
    ) {
      return;
    }
    relatedFileInputRef.current?.click();
  }, [canUploadActiveRelatedFile, isRelatedUploadBusy]);

  const handleOpenRelatedFile = useCallback(async (fileTypeOrEntry) => {
    const directEntry =
      fileTypeOrEntry && typeof fileTypeOrEntry === "object" ? fileTypeOrEntry : null;
    const fileType = directEntry?.fileType || directEntry?.value || fileTypeOrEntry;
    const fileConfig =
      RELATED_FILE_OPTIONS_BY_VALUE[String(fileType || "").trim().toLowerCase()];
    if (!fileConfig || fileConfig.scope !== "item_master" || !qc?.item_master?._id) return;

    const currentFile = hasStoredFile(directEntry?.file)
      ? directEntry.file
      : getPrimaryStoredItemFile(qc?.item_master, fileConfig);
    if (!hasStoredFile(currentFile)) {
      alert(`${fileConfig.label} is not uploaded yet.`);
      return;
    }

    try {
      setOpeningRelatedFileType(directEntry?.value || fileConfig.value);
      let responseFile = currentFile;
      let fileUrl = String(currentFile?.url || currentFile?.link || "").trim();
      if (!fileUrl) {
        const response = await api.get(
          `/items/${encodeURIComponent(qc.item_master._id)}/files/${encodeURIComponent(fileConfig.value)}/url`,
          { params: isQcUser ? { qc_id: id } : {} },
        );
        responseFile = response?.data?.data?.file || currentFile;
        fileUrl = String(response?.data?.data?.url || "").trim();
      }
      if (!fileUrl) throw new Error(`${fileConfig.label} URL is not available.`);

      if (fileConfig.previewMode === "pdf" || fileConfig.previewMode === "image" || fileConfig.previewMode === "office") {
        if (shouldOpenFilePreviewExternally(fileConfig.previewMode)) {
          window.open(fileUrl, "_blank", "noopener,noreferrer");
          return;
        }

        setPreviewFile({
          title: fileConfig.label,
          url: fileUrl,
          originalName:
            String(responseFile?.originalName || currentFile?.originalName || "").trim(),
          previewMode: fileConfig.previewMode,
        });
      } else {
        window.open(fileUrl, "_blank", "noopener,noreferrer");
      }
    } catch (error) {
      console.error(error);
      alert(
        error?.response?.data?.message
          || error?.message
          || `Failed to open ${fileConfig.label}.`,
      );
    } finally {
      setOpeningRelatedFileType("");
    }
  }, [qc?.item_master, isQcUser, id]);

  const handleApproveItemMasterFile = useCallback(async (entry) => {
    const itemId = String(qc?.item_master?._id || "").trim();
    const fileType = String(entry?.fileType || entry?.value || "").trim().toLowerCase();
    if (!itemId || !isQcUser || !isPendingQcFileApproval(qc?.item_master, entry)) return;

    try {
      setApprovingItemFileType(fileType);
      const response = await api.post(
        `/items/${encodeURIComponent(itemId)}/file-approvals/${encodeURIComponent(fileType)}/approve`,
        { comment: String(itemFileApprovalComments[fileType] || "").trim() },
      );
      setItemFileApprovalComments((current) => ({ ...current, [fileType]: "" }));
      await fetchQcDetails();
      alert(response?.data?.message || `${entry.label} approved.`);
    } catch (error) {
      alert(error?.response?.data?.message || error?.message || `Failed to approve ${entry?.label || "file"}.`);
    } finally {
      setApprovingItemFileType("");
    }
  }, [fetchQcDetails, isQcUser, itemFileApprovalComments, qc?.item_master]);

  const handleSubmitItemMasterFileComment = useCallback(async (entry) => {
    const itemId = String(qc?.item_master?._id || "").trim();
    const fileType = String(entry?.fileType || entry?.value || "").trim().toLowerCase();
    const comment = String(itemFileApprovalComments[fileType] || "").trim();
    if (!itemId || !isQcUser || !isPendingQcFileApproval(qc?.item_master, entry)) return;
    if (!comment) {
      alert("Enter a comment before submitting it.");
      return;
    }

    try {
      setSubmittingItemFileCommentType(fileType);
      const response = await api.post(
        `/items/${encodeURIComponent(itemId)}/file-approvals/${encodeURIComponent(fileType)}/comment`,
        { comment },
      );
      setItemFileApprovalComments((current) => ({ ...current, [fileType]: "" }));
      await fetchQcDetails();
      alert(response?.data?.message || "Comment sent.");
    } catch (error) {
      alert(error?.response?.data?.message || error?.message || "Failed to submit comment.");
    } finally {
      setSubmittingItemFileCommentType("");
    }
  }, [fetchQcDetails, isQcUser, itemFileApprovalComments, qc?.item_master]);

  const handleDownloadRelatedFile = useCallback(async (fileTypeOrEntry) => {
    const directEntry =
      fileTypeOrEntry && typeof fileTypeOrEntry === "object" ? fileTypeOrEntry : null;
    const fileType = directEntry?.fileType || directEntry?.value || fileTypeOrEntry;
    const fileConfig =
      RELATED_FILE_OPTIONS_BY_VALUE[String(fileType || "").trim().toLowerCase()];
    if (!fileConfig || fileConfig.scope !== "item_master" || !qc?.item_master?._id) return;

    const currentFile = hasStoredFile(directEntry?.file)
      ? directEntry.file
      : getPrimaryStoredItemFile(qc.item_master, fileConfig);
    if (!hasStoredFile(currentFile)) {
      alert(`${fileConfig.label} is not uploaded yet.`);
      return;
    }

    try {
      setDownloadingRelatedFileType(directEntry?.value || fileConfig.value);
      const response = await api.get(
        `/items/${encodeURIComponent(qc.item_master._id)}/files/${encodeURIComponent(fileConfig.value)}/url`,
        {
          params: {
            download: true,
            ...(isQcUser ? { qc_id: id } : {}),
            file_key: String(currentFile?.key || currentFile?.public_id || "").trim(),
          },
        },
      );
      const fileUrl = String(response?.data?.data?.url || "").trim();
      if (!fileUrl) throw new Error(`${fileConfig.label} download URL is not available.`);
      window.location.assign(fileUrl);
    } catch (error) {
      console.error(error);
      alert(
        error?.response?.data?.message
          || error?.message
          || `Failed to download ${fileConfig.label}.`,
      );
    } finally {
      setDownloadingRelatedFileType("");
    }
  }, [qc?.item_master, isQcUser, id]);

  const handleRelatedFileUploadProgress = useCallback((progressEvent) => {
    const total = Number(progressEvent?.total || 0);
    const loaded = Number(progressEvent?.loaded || 0);

    if (total > 0 && loaded >= 0) {
      const percent = Math.round((loaded / total) * 100);
      setRelatedFileUploadProgress(Math.max(0, Math.min(percent, 95)));
      return;
    }

    setRelatedFileUploadProgress((current) => (current > 0 ? current : 10));
  }, []);

  const handleDeleteRelatedFile = useCallback(async () => {
    if (deletingRelatedFile) return;

    if (!isAdmin) {
      alert("Only admin or manager can delete related files.");
      return;
    }

    if (activeRelatedFileConfig?.scope === "qc") {
      alert("Only admin or manager can delete QC images in the gallery.");
      return;
    }

    if (!qc?.item_master?._id) {
      alert("Item master record not found for this QC.");
      return;
    }

    if (!hasStoredFile(activeRelatedStoredFile)) {
      alert(`${activeRelatedFileConfig?.label || "Selected file"} is not uploaded yet.`);
      return;
    }

    if (!confirmFileDeletion(activeRelatedFileConfig?.label || "selected file")) return;

    try {
      setDeletingRelatedFile(true);
      const response = await api.delete(
        `/items/${encodeURIComponent(qc.item_master._id)}/files/${encodeURIComponent(activeRelatedFileConfig.value)}`,
      );

      alert(
        response?.data?.message ||
          `${activeRelatedFileConfig?.label || "Selected file"} deleted successfully.`,
      );
      await fetchQcDetails();
    } catch (error) {
      console.error(error);
      alert(
        error?.response?.data?.message ||
          error?.message ||
          `Failed to delete ${activeRelatedFileConfig?.label || "selected file"}.`,
      );
    } finally {
      setDeletingRelatedFile(false);
    }
  }, [
    activeRelatedFileConfig,
    activeRelatedStoredFile,
    deletingRelatedFile,
    fetchQcDetails,
    isAdmin,
    qc?.item_master?._id,
  ]);

  const handleRelatedFileChange = useCallback(async (event) => {
    const inputElement = event.target;
    const rawSelectedFiles = Array.from(inputElement?.files || []);
    if (rawSelectedFiles.length === 0) return;

    if (relatedFileUploadInFlightRef.current) {
      if (inputElement) inputElement.value = "";
      return;
    }

    const fileConfig = activeRelatedFileConfig || RELATED_FILE_OPTIONS[0];
    const selectedFiles = Array.from(
      new Map(
        rawSelectedFiles.map((file) => [getSelectedFileSignature(file), file]),
      ).values(),
    );
    const batchKey = buildSelectedFileBatchKey({
      qcId: id,
      fileType: fileConfig.value,
      inspectionId: isAdmin ? activeUploadInspectionId : "",
      uploadMode: qcImageUploadMode,
      comment: qcImageUploadMode === "single" ? qcSingleImageComment : "",
      files: selectedFiles,
    });

    try {
      if (
        relatedFileUploadInFlightRef.current ||
        relatedFileUploadBatchKeyRef.current === batchKey
      ) {
        if (inputElement) inputElement.value = "";
        return;
      }

      relatedFileUploadInFlightRef.current = true;
      relatedFileUploadBatchKeyRef.current = batchKey;
      setUploadingRelatedFile(true);
      setRelatedFileUploadProgress(0);

      for (const selectedFile of selectedFiles) {
        const normalizedName = String(selectedFile.name || "").toLowerCase();
        const normalizedType = String(selectedFile.type || "").toLowerCase();

        const hasAllowedExtension = fileConfig.extensions.some((extension) =>
          normalizedName.endsWith(extension)
        );

        const hasAllowedMimeType =
          !normalizedType || fileConfig.mimeTypes.includes(normalizedType);

        if (!hasAllowedExtension || !hasAllowedMimeType) {
          throw new Error(fileConfig.invalidMessage);
        }
      }

      let response;

      if (fileConfig.scope === "qc") {
        relatedFileUploadInFlightRef.current = false;
        relatedFileUploadBatchKeyRef.current = "";
        setUploadingRelatedFile(false);
        setRelatedFileUploadProgress(0);
        setShowQcImageUploadQueue(true);
        selectQcImageFiles(selectedFiles, {
          uploadMode: qcImageUploadMode,
          imageType: fileConfig.value,
        });
        return;
      } else {
        if (!qc?.item_master?._id) {
          throw new Error("Item master record not found for this QC.");
        }

        const uploadRequest = buildItemFileUploadRequest({
          itemId: qc.item_master._id,
          fileType: fileConfig.value,
          files: fileConfig.supportsMultiple ? selectedFiles : selectedFiles.slice(0, 1),
        });

        response = await api.post(
          uploadRequest.path,
          uploadRequest.formData,
          {
            onUploadProgress: handleRelatedFileUploadProgress,
          },
        );
      }

      setRelatedFileUploadProgress(100);
      alert(
        response?.data?.message || `${fileConfig.label} uploaded successfully.`,
      );

      await fetchQcDetails();
    } catch (error) {
      console.error(error);
      alert(
        error?.response?.data?.message ||
          error?.message ||
          `Failed to upload ${fileConfig.label}.`,
      );
    } finally {
      relatedFileUploadInFlightRef.current = false;
      relatedFileUploadBatchKeyRef.current = "";
      setUploadingRelatedFile(false);
      setRelatedFileUploadProgress(0);
      if (inputElement) inputElement.value = "";
    }
  }, [
    fetchQcDetails,
    handleRelatedFileUploadProgress,
    id,
    activeUploadInspectionId,
    isAdmin,
    qc?.item_master?._id,
    qcImageUploadMode,
    activeRelatedFileConfig,
    relatedFileType,
    selectQcImageFiles,
  ]);

  const handleStartQcImageUpload = useCallback(async () => {
    const result = await startQcImageUpload({
      uploadMode: qcImageUploadMode,
      imageType: activeRelatedFileConfig?.value || "qc_images",
      inspectionId: isAdmin ? activeUploadInspectionId : "",
      comment: qcImageUploadMode === "single" ? qcSingleImageComment : "",
    });

    if (result?.uploadedCount > 0 || result?.duplicateCount > 0) {
      if (qcImageUploadMode === "single") {
        setQcSingleImageComment("");
      }
      await fetchQcDetails();
    }
  }, [
    fetchQcDetails,
    activeRelatedFileConfig?.value,
    activeUploadInspectionId,
    qcImageUploadMode,
    qcSingleImageComment,
    isAdmin,
    startQcImageUpload,
  ]);

  const handleRetryQcImageUpload = useCallback(async () => {
    const result = await retryFailedQcImageFiles({
      uploadMode: qcImageUploadMode,
      imageType: activeRelatedFileConfig?.value || "qc_images",
      inspectionId: isAdmin ? activeUploadInspectionId : "",
      comment: qcImageUploadMode === "single" ? qcSingleImageComment : "",
    });

    if (result?.uploadedCount > 0 || result?.duplicateCount > 0) {
      if (qcImageUploadMode === "single") {
        setQcSingleImageComment("");
      }
      await fetchQcDetails();
    }
  }, [
    fetchQcDetails,
    activeRelatedFileConfig?.value,
    activeUploadInspectionId,
    qcImageUploadMode,
    qcSingleImageComment,
    isAdmin,
    retryFailedQcImageFiles,
  ]);

  const handleResetQcImageUpload = useCallback(() => {
    resetQcImageUpload();
    if (relatedFileInputRef.current) {
      relatedFileInputRef.current.value = "";
    }
  }, [resetQcImageUpload]);

  useEffect(() => {
    if (isQcImageUploadType) return;
    handleResetQcImageUpload();
  }, [handleResetQcImageUpload, isQcImageUploadType]);

  useEffect(() => {
    if (!isQcImageUploadType) return;
    handleResetQcImageUpload();
  }, [
    activeUploadInspectionId,
    activeRelatedFileConfig?.value,
    handleResetQcImageUpload,
    isQcImageUploadType,
    qcImageUploadMode,
  ]);

  const handleDeleteInspectionRecord = useCallback(
    async (recordId) => {
      if (!canDeleteInspectionRecords || !recordId || deletingInspectionId) return;

      const confirmed = window.confirm(
        "Are you sure you want to delete this inspection record?",
      );
      if (!confirmed) return;

      try {
        setDeletingInspectionId(String(recordId));
        const { data: deletion } = await api.delete(`/qc/${id}/inspection-record/${recordId}`);
        if (activeQcId.current !== id) return;
        qcDetailsRequestRef.current?.abort();
        qcTestsRequestRef.current?.abort();
        if (deletion.qc_deleted) {
          setQc(null);
          handleBackNavigation();
          alert(deletion.message || "Last inspection record deleted.");
          return;
        }

        setQc((current) => {
          if (String(current?._id) !== String(id)) return current;
          return {
            ...current,
            inspection_record: current.inspection_record.filter((record) =>
              String(record._id) !== (deletion.deleted_inspection_record_id || String(recordId)),
            ),
            request_history: current.request_history.filter((request) =>
              String(request._id) !== deletion.deleted_request_history_id,
            ),
            latest_request_history_id: deletion.latest_request_history_id,
            current_request_actions: null,
          };
        });
        await Promise.all([fetchQcDetails(), fetchQcTests()]);
      } catch (err) {
        console.error(err);
        alert(
          err?.response?.data?.message
            || "Failed to delete inspection record.",
        );
      } finally {
        setDeletingInspectionId("");
      }
    },
    [canDeleteInspectionRecords, deletingInspectionId, fetchQcDetails, fetchQcTests, handleBackNavigation, id],
  );

  const handleApproveInspectionRecord = useCallback(async (recordId) => {
    if (!canApproveInspectionRecords || !recordId) return;
    try {
      setApprovingInspectionId(String(recordId));
      await api.patch(`/qc/${id}/inspection-record/${recordId}/approve`);
      await fetchQcDetails();
    } catch (err) {
      alert(err?.response?.data?.message || "Failed to approve inspection record.");
    } finally {
      setApprovingInspectionId("");
    }
  }, [canApproveInspectionRecords, fetchQcDetails, id]);

  const handleOpenQcImageGallery = useCallback(() => {
    setActiveQcImageIndex(0);
    setShowQcImageCarousel(false);
    setShowQcImageGallery(true);
  }, []);

  const handleCloseQcImageGallery = useCallback(() => {
    if (onCloseGallery) {
      onCloseGallery();
      return;
    }
    setShowQcImageCarousel(false);
    setShowQcImageGallery(false);
    setPreviousQcImages(null);
    setPreviousQcImagesError(false);
  }, [onCloseGallery]);

  const handleOpenQcImageCarousel = useCallback((index = 0) => {
    if (qcImages.length === 0) return;
    const nextIndex = Math.min(
      Math.max(Number(index) || 0, 0),
      qcImages.length - 1,
    );
    setQcImageCarouselZoom(1);
    setQcImageCarouselBaseSize(null);
    setActiveQcImageIndex(nextIndex);
    setShowQcImageCarousel(true);
  }, [qcImages.length]);

  const handleMoveQcImageCarousel = useCallback((direction) => {
    if (visibleQcImages.length === 0) return;

    setQcImageCarouselZoom(1);
    setQcImageCarouselBaseSize(null);
    setActiveQcImageIndex((currentIndex) => {
      const currentVisibleIndex = visibleQcImages.findIndex(
        (entry) => entry.index === currentIndex,
      );
      const safeCurrentVisibleIndex = currentVisibleIndex >= 0 ? currentVisibleIndex : 0;
      const nextVisibleIndex =
        (safeCurrentVisibleIndex + direction + visibleQcImages.length) %
        visibleQcImages.length;

      return visibleQcImages[nextVisibleIndex]?.index ?? currentIndex;
    });
  }, [visibleQcImages]);

  const handleToggleQcImageSelection = useCallback((image) => {
    const selectionValue = getQcImageSelectionValue(image);
    if (!selectionValue) return;

    setSelectedQcImageIds((previous) =>
      previous.includes(selectionValue)
        ? previous.filter((entry) => entry !== selectionValue)
        : [...previous, selectionValue],
    );
  }, []);

  const handleToggleSelectAllQcImages = useCallback(() => {
    if (
      selectableQcImageIds.length === 0 ||
      deletingQcImages ||
      downloadingQcImages
    ) {
      return;
    }

    setSelectedQcImageIds((previous) =>
      selectableQcImageIds.every((selectionValue) =>
        previous.includes(selectionValue),
      )
        ? []
        : selectableQcImageIds,
    );
  }, [deletingQcImages, downloadingQcImages, selectableQcImageIds]);

  const handleToggleQcImageGroupSelection = useCallback((group) => {
    const groupSelectableIds = Array.isArray(group?.selectableIds)
      ? group.selectableIds.filter(Boolean)
      : [];
    if (
      groupSelectableIds.length === 0 ||
      deletingQcImages ||
      downloadingQcImages
    ) {
      return;
    }

    setSelectedQcImageIds((previous) => {
      const existing = new Set(previous);
      const allSelected = groupSelectableIds.every((selectionValue) =>
        existing.has(selectionValue),
      );

      if (allSelected) {
        groupSelectableIds.forEach((selectionValue) => {
          existing.delete(selectionValue);
        });
      } else {
        groupSelectableIds.forEach((selectionValue) => {
          existing.add(selectionValue);
        });
      }

      return [...existing];
    });
  }, [deletingQcImages, downloadingQcImages]);

  const handleDownloadSelectedQcImages = useCallback(async () => {
    if (downloadingQcImages || selectedQcImages.length === 0) return;

    const imageIds = selectedQcImages
      .map((image) => String(image?._id || "").trim())
      .filter((value) => isMongoObjectIdLike(value));
    const imageKeys = selectedQcImages
      .map((image) => String(image?.key || "").trim())
      .filter(Boolean);

    if (imageIds.length === 0 && imageKeys.length === 0) {
      alert("Selected QC images are missing download references.");
      return;
    }

    try {
      setDownloadingQcImages(true);
      const response = await downloadSelectedQcImages({
        qcId: id,
        imageIds,
        imageKeys,
      });
      const fallbackName = `qc-images-${String(qc?.order_id || id || "download").trim() || "download"}.zip`;
      downloadBlobResponse(response, fallbackName, "application/zip");
    } catch (error) {
      alert(
        await resolveBlobErrorMessage(
          error,
          "Failed to download selected QC images.",
        ),
      );
    } finally {
      setDownloadingQcImages(false);
    }
  }, [downloadingQcImages, id, qc?.order_id, selectedQcImages]);

  const handleDeleteSelectedQcImages = useCallback(async () => {
    if (deletingQcImages || selectedQcImages.length === 0) return;

    if (selectedHasNonDeletableQcImages) {
      alert("One or more selected images cannot be deleted from this gallery.");
      return;
    }

    if (!confirmFileDeletion(`${selectedDeletableQcImages.length} selected image${selectedDeletableQcImages.length === 1 ? "" : "s"}`)) return;

    const imageIds = selectedDeletableQcImages
      .map((image) => String(image?._id || "").trim())
      .filter((value) => isMongoObjectIdLike(value));
    const imageKeys = selectedDeletableQcImages
      .filter((image) => !isMongoObjectIdLike(String(image?._id || "").trim()))
      .map((image) => String(image?.key || "").trim())
      .filter(Boolean);

    try {
      setDeletingQcImages(true);
      const response = await api.delete(`/qc/${encodeURIComponent(id)}/images`, {
        data: {
          image_ids: imageIds,
          image_keys: imageKeys,
        },
      });

      alert(response?.data?.message || "Selected QC images deleted successfully.");
      setSelectedQcImageIds([]);
      await fetchQcDetails();
    } catch (error) {
      console.error(error);
      alert(
        error?.response?.data?.message ||
          error?.message ||
          "Failed to delete selected QC images.",
      );
    } finally {
      setDeletingQcImages(false);
    }
  }, [
    deletingQcImages,
    fetchQcDetails,
    id,
    selectedDeletableQcImages,
    selectedHasNonDeletableQcImages,
    selectedQcImages.length,
  ]);

  useEffect(() => {
    if (qcImages.length === 0) {
      setShowQcImageCarousel(false);
      setActiveQcImageIndex(0);
      setSelectedQcImageIds([]);
      return;
    }

    if (activeQcImageIndex > qcImages.length - 1) {
      setActiveQcImageIndex(0);
    }
  }, [activeQcImageIndex, qcImages.length]);

  useEffect(() => {
    if (!showQcImageGallery) return;
    if (visibleQcImages.length === 0) {
      setShowQcImageCarousel(false);
      return;
    }

    const activeIsVisible = visibleQcImages.some(
      (entry) => entry.index === activeQcImageIndex,
    );
    if (!activeIsVisible) {
      setActiveQcImageIndex(visibleQcImages[0].index);
    }
  }, [activeQcImageIndex, showQcImageGallery, visibleQcImages]);

  useEffect(() => {
    setSelectedQcImageIds((previous) =>
      previous.filter((selectionValue) =>
        qcImages.some((image) => getQcImageSelectionValue(image) === selectionValue)
      ),
    );
  }, [qcImages]);

  useEffect(() => {
    if (showQcImageGallery) return;
    setSelectedQcImageIds([]);
    setShowOnlyCommentedQcImages(false);
    setShowQcImageCarousel(false);
  }, [showQcImageGallery]);

  useEffect(() => {
    if (!showQcImageGallery) return undefined;

    const previousOverflow = document.body.style.overflow;
    const handleKeyDown = (event) => {
      if (event.key === "Escape") {
        if (showQcImageCarousel) {
          setShowQcImageCarousel(false);
          return;
        }
        handleCloseQcImageGallery();
      }
      if (showQcImageCarousel && event.key === "ArrowLeft") {
        handleMoveQcImageCarousel(-1);
      }
      if (showQcImageCarousel && event.key === "ArrowRight") {
        handleMoveQcImageCarousel(1);
      }
    };

    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", handleKeyDown);

    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [handleCloseQcImageGallery, handleMoveQcImageCarousel, showQcImageCarousel, showQcImageGallery]);

  useEffect(() => {
    activeQcId.current = id;
    setLoading(true);
    fetchQcDetails();
    return () => {
      activeQcId.current = null;
      qcDetailsRequestRef.current?.abort();
    };
  }, [id, fetchQcDetails]);

  useEffect(() => {
    if (!galleryOnly) fetchQcTests();
    return () => qcTestsRequestRef.current?.abort();
  }, [fetchQcTests, galleryOnly]);

  useEffect(() => {
    if (
      availableRelatedFileOptions.some((option) => option.value === relatedFileType)
    ) {
      return;
    }

    setRelatedFileType(
      String(availableRelatedFileOptions[0]?.value || RELATED_FILE_OPTIONS[0]?.value || "qc_images"),
    );
  }, [availableRelatedFileOptions, relatedFileType]);

  if (!galleryOnly && loading) {
    return (
      <>
        <Navbar />
        <div className="page-shell py-5 text-center">Loading...</div>
      </>
    );
  }

  if (!galleryOnly && !qc) {
    return (
      <>
        <Navbar />
        <div className="page-shell py-5 text-center">No QC found</div>
      </>
    );
  }

  return (
    <>
      {!galleryOnly && <>
      <Navbar />

      <div className="page-shell py-3 qc-details-page">
        <input
          ref={relatedFileInputRef}
          type="file"
          className="d-none"
          disabled={!canUploadActiveRelatedFile || isRelatedUploadBusy}
          accept={activeRelatedFileConfig.accept}
          multiple={
            (
              activeRelatedFileConfig?.scope === "qc" &&
              activeRelatedFileConfig?.supportsBulk &&
              qcImageUploadMode === "bulk"
            ) ||
            (
              activeRelatedFileConfig?.scope === "item_master" &&
              activeRelatedFileConfig?.supportsMultiple
            )
          }
          onChange={handleRelatedFileChange}
        />

        <div className="d-flex justify-content-between align-items-center flex-wrap gap-2 mb-3 qc-details-header">
          <button
            type="button"
            className="btn btn-outline-secondary btn-sm"
            onClick={handleBackNavigation}
          >
            Back
          </button>
          <h2 className="h4 mb-0">QC Details</h2>
          <div className="d-flex flex-column align-items-end gap-2 qc-details-actions">
            <div className="d-flex align-items-center flex-wrap justify-content-end gap-2 qc-details-toolbar">
              {!isVendorReadOnly && (
                <>
                  <select
                    className="form-select form-select-sm qc-details-toolbar-select"
                    value={relatedFileType}
                    onChange={(e) => setRelatedFileType(String(e.target.value || "product_image"))}
                    disabled={
                      !canUploadRelatedFile ||
                      isRelatedUploadBusy ||
                      deletingRelatedFile ||
                      availableRelatedFileOptions.length <= 1
                    }
                    title={relatedFileUploadDisabledReason}
                  >
                    {availableRelatedFileOptions.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>

                  {relatedFileType === "shipping_marks" && (
                    <select
                      className="form-select form-select-sm qc-details-toolbar-select"
                      value={subFileType}
                      onChange={(e) => setSubFileType(String(e.target.value || "shipping_marks"))}
                      disabled={isRelatedUploadBusy || deletingRelatedFile}
                    >
                      {SHIPPING_MARKS_SUB_OPTIONS.map((subOpt) => (
                        <option key={subOpt.value} value={subOpt.value}>
                          {subOpt.label}
                        </option>
                      ))}
                    </select>
                  )}

                  {activeRelatedFileConfig?.scope === "qc" && (
                    <>
                      {isAdmin && sortedUploadInspectionRecords.length > 0 && (
                        <select
                          className="form-select form-select-sm qc-details-toolbar-select"
                          value={activeUploadInspectionId}
                          onChange={(e) =>
                            setSelectedQcImageInspectionId(String(e.target.value || ""))
                          }
                          disabled={isRelatedUploadBusy || deletingRelatedFile}
                          title="Select inspection for this upload"
                        >
                          {sortedUploadInspectionRecords.map((record) => {
                            const recordId = String(record?._id || "").trim();
                            const inspectorName =
                              getInspectionRecordInspectorName(record) ||
                              "Unassigned";
                            return (
                              <option key={recordId} value={recordId}>
                                {`Inspection ${getInspectionRecordDateLabel(record)} - ${inspectorName}`}
                              </option>
                            );
                          })}
                        </select>
                      )}

                      <select
                        className="form-select form-select-sm qc-details-toolbar-select qc-details-mode-select"
                        value={qcImageUploadMode}
                        onChange={(e) => setQcImageUploadMode(String(e.target.value || "single"))}
                        disabled={!canUploadActiveRelatedFile || isRelatedUploadBusy || deletingRelatedFile}
                      >
                        <option value="single">Single Image</option>
                        <option value="bulk">Bulk Images</option>
                      </select>

                      {qcImageUploadMode === "single" && (
                        <input
                          type="text"
                          className="form-control form-control-sm qc-details-comment-input"
                          value={qcSingleImageComment}
                          onChange={(e) => setQcSingleImageComment(String(e.target.value || ""))}
                          placeholder="Comment (optional)"
                          disabled={!canUploadActiveRelatedFile || isRelatedUploadBusy || deletingRelatedFile}
                        />
                      )}
                    </>
                  )}

                  <button
                    type="button"
                    className="btn btn-outline-primary btn-sm"
                    onClick={handleOpenRelatedFilePicker}
                    disabled={!canUploadActiveRelatedFile || isRelatedUploadBusy || deletingRelatedFile}
                    title={relatedFileUploadDisabledReason}
                  >
                      {isRelatedUploadBusy
                        ? "Uploading..."
                      : activeRelatedFileConfig?.scope === "qc"
                      ? hasQueuedQcImageFiles
                        ? "Change Selection"
                        : `Select ${activeRelatedFileConfig?.label || "QC Images"}`
                      : "Upload Related File"}
                  </button>

                  {isQcImageUploadType && hasQueuedQcImageFiles && (
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={handleStartQcImageUpload}
                      disabled={!canUploadActiveRelatedFile || isRelatedUploadBusy || deletingRelatedFile}
                    >
                      {qcImageUploadState.isUploading ? "Uploading..." : "Start Upload"}
                    </button>
                  )}

                  {isQcImageUploadType && canRetryQcImageUpload && !qcImageUploadState.isUploading && (
                    <button
                      type="button"
                      className="btn btn-outline-warning btn-sm"
                      onClick={handleRetryQcImageUpload}
                      disabled={!canUploadActiveRelatedFile || deletingRelatedFile}
                    >
                      Retry Failed Uploads
                    </button>
                  )}

                  {isQcImageUploadType && showQcImageUploadPanel && !qcImageUploadState.isUploading && (
                    <button
                      type="button"
                      className="btn btn-outline-secondary btn-sm"
                      onClick={handleResetQcImageUpload}
                      disabled={deletingRelatedFile}
                    >
                      Clear
                    </button>
                  )}

                  {isAdmin && (
                    <button
                      type="button"
                      className="btn btn-outline-danger btn-sm"
                      onClick={handleDeleteRelatedFile}
                      disabled={!canDeleteActiveRelatedFile || isRelatedUploadBusy || deletingRelatedFile}
                      title={relatedFileDeleteDisabledReason}
                    >
                      {deletingRelatedFile ? "Deleting..." : "Delete File"}
                    </button>
                  )}
                </>
              )}

              {qc?.item_master?._id && (
                <button type="button" className="btn btn-outline-primary btn-sm" onClick={() => navigate(`/product-database-details/${encodeURIComponent(qc.item_master._id)}?qc_id=${encodeURIComponent(qc._id)}`)}>
                  Product Database
                </button>
              )}

              <button
                type="button"
                className="btn btn-outline-primary btn-sm"
                onClick={() =>
                  navigate(`/qc/${encodeURIComponent(id)}/inspection-report`, {
                    state: { fromQcDetails: location.pathname + location.search },
                  })
                }
              >
                Export PDF
              </button>
            </div>

            {isRelatedUploadBusy && (
              <div
                className="d-flex flex-column align-items-end qc-details-upload-progress"
              >
                <div
                  className="progress w-100"
                  role="progressbar"
                  aria-label="Related file upload progress"
                  aria-valuenow={Math.max(0, Math.min(100, activeRelatedUploadProgress))}
                  aria-valuemin="0"
                  aria-valuemax="100"
                  style={{ height: "6px" }}
                >
                  <div
                    className="progress-bar progress-bar-striped progress-bar-animated"
                    style={{
                      width: `${Math.max(3, Math.min(100, activeRelatedUploadProgress))}%`,
                    }}
                  />
                </div>
                <small className="text-muted mt-1">
                  Upload progress: {Math.max(0, Math.min(100, activeRelatedUploadProgress))}%
                </small>
              </div>
            )}
          </div>
        </div>

        {showQcImageUploadPanel && (
          <div className="card om-card mb-3">
            <div className="card-body d-grid gap-3">
              <div className="d-flex justify-content-between align-items-start flex-wrap gap-3">
                <div>
                  <h3 className="h6 mb-1">QC Image Upload</h3>
                  <div className="small text-muted">
                    {qcImageUploadState.summary?.totalSelectedCount || qcImageUploadState.selectedFiles.length || 0} selected
                    {" | "}
                    {qcImageUploadMode === "single" ? "Single mode" : "Bulk mode"}
                    {" | "}
                    {activeUploadInspectionRecord
                      ? `Target Inspection ${getInspectionRecordDateLabel(activeUploadInspectionRecord)}`
                      : "No upload target"}
                    {" | "}
                    Limit {activeQcScopedImageUploadTotalLimit}
                    {" | "}
                    Uploaded {activeQcScopedImageCurrentTotalCount}
                    {" | "}
                    Remaining {activeQcScopedImageUploadRemainingSlots}
                    {" | "}
                    Up to {MAX_QC_IMAGE_UPLOAD_FILES_PER_REQUEST} per request
                  </div>
                </div>
                <div className="text-end small text-muted">
                  <div>
                    Batch {Math.max(0, qcImageUploadState.currentBatchIndex)} of {Math.max(0, qcImageUploadState.totalBatches)}
                  </div>
                  <div>
                    Uploaded {qcImageUploadState.uploadedCount}
                    {" | "}
                    Duplicates {qcImageUploadState.duplicateCount}
                    {" | "}
                    Failed {qcImageUploadState.failedCount}
                  </div>
                </div>
              </div>

              {qcImageUploadState.selectionMessage && (
                <div className="alert alert-secondary mb-0 py-2">
                  {qcImageUploadState.selectionMessage}
                </div>
              )}

              <div>
                <div
                  className="progress"
                  role="progressbar"
                  aria-label="QC image upload progress"
                  aria-valuenow={Math.max(0, Math.min(100, qcImageUploadState.progressPercent))}
                  aria-valuemin="0"
                  aria-valuemax="100"
                  style={{ height: "8px" }}
                >
                  <div
                    className={`progress-bar ${qcImageUploadState.isUploading ? "progress-bar-striped progress-bar-animated" : ""}`}
                    style={{
                      width: `${Math.max(3, Math.min(100, qcImageUploadState.progressPercent || 0))}%`,
                    }}
                  />
                </div>
                <div className="d-flex justify-content-between align-items-center mt-1 small text-muted flex-wrap gap-2">
                  <span>Overall progress: {Math.max(0, Math.min(100, qcImageUploadState.progressPercent))}%</span>
                  <span>
                    {qcImageUploadState.isUploading
                      ? `Uploading batch ${Math.max(1, qcImageUploadState.currentBatchIndex)} of ${Math.max(1, qcImageUploadState.totalBatches)}`
                      : "Ready for upload or retry"}
                  </span>
                </div>
              </div>

              {qcImageUploadState.batchStatuses.length > 0 && (
                <div className="qc-image-upload-queue">
                  <button
                    type="button"
                    className="qc-image-upload-queue-toggle"
                    onClick={() => setShowQcImageUploadQueue((isOpen) => !isOpen)}
                    aria-expanded={showQcImageUploadQueue}
                    aria-controls="qc-image-upload-queue-table"
                  >
                    <span className="qc-image-upload-queue-title">
                      <span className="qc-image-upload-queue-icon" aria-hidden="true">
                        {showQcImageUploadQueue ? "-" : "+"}
                      </span>
                      <span className="fw-semibold">
                        {showQcImageUploadQueue ? "Hide image queue" : "Show image queue"}
                      </span>
                    </span>
                    <span className="text-muted small">
                      {qcImageUploadState.fileStatuses.length} image{qcImageUploadState.fileStatuses.length === 1 ? "" : "s"}
                      {" | "}
                      {qcImageUploadState.uploadedCount} uploaded
                      {" | "}
                      {qcImageUploadState.failedCount} failed
                    </span>
                  </button>
                  {showQcImageUploadQueue && (
                    <div
                      id="qc-image-upload-queue-table"
                      className="table-responsive qc-details-table-wrap mt-2"
                    >
                      <table className="table table-sm align-middle mb-0 qc-details-batch-table qc-image-upload-file-table">
                        <thead>
                          <tr>
                            <th>Image</th>
                            <th>Status</th>
                            <th>Attempt</th>
                            <th>Progress</th>
                            <th>Message</th>
                          </tr>
                        </thead>
                        <tbody>
                          {qcImageUploadState.fileStatuses.map((fileStatus) => (
                            <tr key={fileStatus.fileId}>
                              <td className="text-break">
                                <div className="d-flex align-items-center gap-2">
                                  {fileStatus.previewUrl && (
                                    <PreviewImage
                                      src={fileStatus.previewUrl}
                                      alt={fileStatus.fileName}
                                      className="qc-image-upload-file-preview"
                                      decoding="async"
                                      onError={(event) => {
                                        event.currentTarget.style.display = "none";
                                      }}
                                    />
                                  )}
                                  <span>{fileStatus.fileName}</span>
                                </div>
                              </td>
                              <td>
                                <span
                                  className={`badge text-uppercase ${
                                    fileStatus.status === "uploaded"
                                      ? "bg-success"
                                      : fileStatus.status === "failed"
                                        ? "bg-danger"
                                        : fileStatus.status === "uploading"
                                          ? "bg-primary"
                                          : fileStatus.status === "retrying"
                                            ? "bg-warning text-dark"
                                            : "bg-secondary"
                                  }`}
                                >
                                  {fileStatus.status}
                                </span>
                              </td>
                              <td>{Math.max(0, Number(fileStatus.attempts || 0))}</td>
                              <td>{Math.max(0, Math.min(100, fileStatus.progressPercent || 0))}%</td>
                              <td className="small text-break">
                                {fileStatus.errorMessage || fileStatus.message || "-"}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}

              {qcImageUploadState.batchStatuses.length > 0 && (
                <div className="table-responsive qc-details-table-wrap">
                  <table className="table table-sm align-middle mb-0 qc-details-batch-table">
                    <thead>
                      <tr>
                        <th>Batch</th>
                        <th>Status</th>
                        <th>Files</th>
                        <th>Progress</th>
                        <th>Result</th>
                      </tr>
                    </thead>
                    <tbody>
                      {qcImageUploadState.batchStatuses.map((batchStatus) => (
                        <tr key={batchStatus.batchId}>
                          <td>Batch {batchStatus.batchNumber}</td>
                          <td>
                            <span
                              className={`badge text-uppercase ${
                                batchStatus.status === "success"
                                  ? "bg-success"
                                  : batchStatus.status === "partial"
                                    ? "bg-warning text-dark"
                                    : batchStatus.status === "failed"
                                      ? "bg-danger"
                                      : batchStatus.status === "uploading"
                                        ? "bg-primary"
                                        : "bg-secondary"
                              }`}
                            >
                              {batchStatus.status}
                            </span>
                          </td>
                          <td>{batchStatus.fileCount}</td>
                          <td>{Math.max(0, Math.min(100, batchStatus.progressPercent || 0))}%</td>
                          <td className="small">
                            {batchStatus.uploadedCount} uploaded
                            {" | "}
                            {batchStatus.duplicateCount} duplicates
                            {" | "}
                            {batchStatus.failedCount} failed
                            {batchStatus.attempts > 1 && ` | retry ${batchStatus.attempts - 1}`}
                            {batchStatus.errorMessage && ` | ${batchStatus.errorMessage}`}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {qcImageUploadState.summary && (
                <div className="alert alert-info mb-0">
                  <div className="fw-semibold mb-1">Final Summary</div>
                  <div>{qcImageUploadState.summary.message}</div>
                  <div className="small mt-2">
                    Total selected: {qcImageUploadState.summary.totalSelectedCount}
                    {" | "}
                    Uploaded: {qcImageUploadState.summary.uploadedCount}
                    {" | "}
                    Duplicates skipped: {qcImageUploadState.summary.duplicateCount}
                    {" | "}
                    Failed: {qcImageUploadState.summary.failedCount}
                    {" | "}
                    Optimized: {qcImageUploadState.summary.optimizedCount}
                    {" | "}
                    Bytes saved: {qcImageUploadState.summary.bytesSaved}
                  </div>
                </div>
              )}

              {qcImageUploadState.failedFiles.length > 0 && (
                <div>
                  <div className="fw-semibold small mb-2">Failed Files</div>
                  <div className="border rounded p-2 bg-light" style={{ maxHeight: "180px", overflowY: "auto" }}>
                    <ul className="mb-0 small ps-3">
                      {qcImageUploadState.failedFiles.map((failure, index) => (
                        <li key={`${failure?.originalName || "failed-file"}-${index}`}>
                          <strong>{failure?.originalName || "Unknown file"}</strong>
                          {`: ${failure?.reason || "Upload failed"}`}
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        <div className="card om-card qc-details-main-card">
          <div className="card-body d-grid gap-4">
            <section>
              <div className="qc-order-heading mb-3">
                <div>
                  <h3 className="h6 mb-3">{`Order Information | ${qc.order.order_id} | ${qc.order.brand} | ${getOptionText(qc?.order?.vendor || qc?.order_meta?.vendor) || "N/A"} |  Request Date: ${formatDateDDMMYYYY(qc.request_date)}`}</h3>
                  <h3 className="h6 mb-0">{`Status: ${derivedOrderStatus} | Inspector: ${latestRequestEntry?.inspector?.name || qc?.inspector?.name || "Unassigned"}${qc.request_type === "AQL" ? " | AQL" : ""}`}</h3>
                </div>
                <div className="qc-order-status-tags">
                  <button
                    type="button"
                    className={`qc-order-status-tag border-0${dropTestResult === "pass" ? " is-updated" : dropTestResult === "fail" ? " is-failed" : ""}`}
                    onClick={() => setShowTestsModal(true)}
                    title={dropTestWaiverText || "View Drop Test status and history"}
                  >
                    <span>Drop Test</span>
                    <strong>{dropTestStatus}</strong>
                  </button>
                  <button
                    type="button"
                    className={`qc-order-status-tag border-0${shippingMarkUpdated ? " is-updated" : ""}`}
                    onClick={handleShippingMarkUpdatedToggle}
                    disabled={!canToggleShippingMark || updatingShippingMark}
                    title={canToggleShippingMark ? "Toggle shipping mark status" : "Shipping mark status"}
                  >
                    <span>Shipping mark</span>
                    <strong>{shippingMarkUpdated ? "Updated" : "Not Updated"}</strong>
                  </button>
                  <button type="button" className="qc-claim-percentage-corner-tag border-0" onClick={() => { setClaimWarningIsAutomatic(false); setClaimWarningSeconds(0); setClaimWarningOpen(true); }} title="View claim tenure details">
                    <span>Claim percentage</span>
                    <strong>{formatClaimPercentage(claimPercentage)}%</strong>
                  </button>
                </div>
              </div>
              <div className="qc-order-inline-grid">
                <InfoBox compact label="Item Code" value={qc.item.item_code} />
                <InfoBox
                  compact
                  label="Description"
                  value={qc.item.description}
                />
                <InfoBox
                  compact
                  label="Order Quantity"
                  value={qc.quantities.client_demand}
                />
                <InfoBox
                  compact
                  label="Passed"
                  value={qc.quantities.qc_passed}
                />
                <InfoBox
                  compact
                  label="Rejected"
                  value={qc.quantities.qc_rejected}
                />
                <InfoBox
                  compact
                  label="Pending"
                  value={qc.quantities.pending}
                />
              </div>
            </section>

            <section>
              <h3 className="h6 mb-3">Item Master Details</h3>
              <div className="row g-3">  
                <InfoBox label="Net Weight" value={itemMasterDetails.weightNet} />
                <InfoBox
                  label="Gross Weight"
                  value={itemMasterDetails.weightGross}
                />
                <InfoBox label="Item LBH" value={itemMasterDetails.itemLbh} />
                <InfoBox label="Box LBH" value={itemMasterDetails.boxLbh} />
                <InfoBox
                  label="PIS CBM"
                  value={itemMasterDetails.pisCbm}
                />
                <InfoBox
                  label="Calculated PIS CBM"
                  value={itemMasterDetails.calculatedPisCbm}
                />
              </div>
              <div className="d-flex flex-wrap gap-2 mt-3 qc-details-file-actions">
                {itemMasterFiles.map((entry) => {
                  const hasFile = hasStoredFile(entry.file);
                  const isOpening = openingRelatedFileType === entry.value;
                  const isPendingApproval = !isVendorReadOnly && isQcUser && isPendingQcFileApproval(qc?.item_master, entry);
                  const fileType = String(entry.fileType || entry.value || "").trim().toLowerCase();
                  const isApproving = approvingItemFileType === fileType;
                  const isSubmittingComment = submittingItemFileCommentType === fileType;
                  const approvalComment = qc?.item_master?.file_approvals?.[fileType]?.comment;

                  return (
                    <div key={entry.value} className="d-flex flex-column gap-1">
                      <button
                        type="button"
                        className="btn btn-outline-secondary btn-sm rounded-pill"
                        onClick={() => handleOpenRelatedFile(entry)}
                        disabled={!hasFile || isOpening || Boolean(downloadingRelatedFileType)}
                        title={
                          hasFile
                            ? entry.file?.originalName || `Open ${entry.label}`
                            : `${entry.label} is not uploaded yet.`
                        }
                      >
                        {isOpening ? "Opening..." : entry.buttonLabel}
                      </button>
                      {isPendingApproval && (
                        <>
                          <textarea
                            className="form-control form-control-sm"
                            rows="2"
                            maxLength="2000"
                            disabled={isSubmittingComment}
                            value={itemFileApprovalComments[fileType] || ""}
                            onChange={(event) => setItemFileApprovalComments((current) => ({
                              ...current,
                              [fileType]: event.target.value,
                            }))}
                            placeholder="Describe the needed update or add an approval note"
                            aria-label={`${entry.label} approval comment`}
                          />
                          <button
                            type="button"
                            className="btn btn-outline-warning btn-sm rounded-pill"
                            onClick={() => handleSubmitItemMasterFileComment(entry)}
                            disabled={!String(itemFileApprovalComments[fileType] || "").trim() || isSubmittingComment}
                          >
                            {isSubmittingComment ? "Sending..." : "Submit Comment"}
                          </button>
                          <button
                            type="button"
                            className="btn btn-outline-success btn-sm rounded-pill"
                            onClick={() => handleApproveItemMasterFile(entry)}
                            disabled={isApproving || isSubmittingComment}
                          >
                            {isApproving ? "Approving..." : `Approve ${entry.label}`}
                          </button>
                        </>
                      )}
                      {approvalComment && (
                        <small className="text-secondary">QC comment: {approvalComment}</small>
                      )}
                    </div>
                  );
                })}
                <select
                  className="form-select form-select-sm qc-details-file-select"
                  value={selectedItemMasterFileValue}
                  onChange={(event) => setSelectedItemMasterFileValue(event.target.value)}
                  disabled={downloadableItemMasterFiles.length === 0 || Boolean(downloadingRelatedFileType)}
                >
                  {downloadableItemMasterFiles.map((entry) => (
                    <option key={entry.value} value={entry.value}>
                      {entry.label}: {entry.file?.originalName || "Uploaded file"}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="btn btn-outline-success btn-sm rounded-pill"
                  onClick={() => handleDownloadRelatedFile(selectedItemMasterFile)}
                  disabled={!selectedItemMasterFile || Boolean(downloadingRelatedFileType)}
                >
                  {downloadingRelatedFileType ? "Preparing..." : "Download File"}
                </button>
                <button
                  type="button"
                  className="btn btn-outline-secondary btn-sm rounded-pill"
                  onClick={handleOpenQcImageGallery}
                >
                  QC images
                </button>
              </div>
              {downloadableItemMasterFiles.length === 0 && (
                <div className="small text-muted mt-2">
                  No related item files uploaded yet.
                </div>
              )}
            </section>

            <section>
              <div className="d-flex justify-content-between align-items-center mb-3">
                <h3 className="h6 mb-0">Finish Details</h3>
                <span className="small text-secondary">
                  {finishRows.length} {finishRows.length === 1 ? "finish" : "finishes"}
                </span>
              </div>
              {finishRows.length === 0 ? (
                <div className="text-secondary small">
                  No finish details available for this item.
                </div>
              ) : (
                <div className="row g-3">
                  {finishRows.map((finish) => (
                    <div key={finish.key} className="col-md-6 col-xl-4">
                      <div className="card h-100 border-0 shadow-sm">
                        <div className="card-body d-grid gap-3">
                          <div className="row g-2">
                            {[["Front", finish.frontImageUrl], ["Back", finish.backImageUrl]].map(([label, imageUrl]) => (
                              <div key={label} className="col-6">
                                <div className="small text-secondary mb-1">{label}</div>
                                {imageUrl ? (
                                  <button
                                    type="button"
                                    className="finish-image-trigger w-100"
                                    onClick={() => setPreviewFile({
                                      title: `${finish.uniqueCode} ${label} Finish`,
                                      url: imageUrl,
                                      originalName: `${finish.uniqueCode}-${label.toLowerCase()}-finish`,
                                      previewMode: "image",
                                      modalClassName: "finish-image-preview-modal",
                                    })}
                                  >
                                    <img src={imageUrl} alt={`${finish.uniqueCode} ${label.toLowerCase()} finish`} className="img-fluid rounded border" loading="lazy" decoding="async" style={{ width: "100%", height: "180px", objectFit: "contain", backgroundColor: "#f8f9fa" }} />
                                  </button>
                                ) : (
                                  <div className="border rounded d-flex align-items-center justify-content-center text-secondary small" style={{ height: "180px", backgroundColor: "#f8f9fa" }}>{label} image not available</div>
                                )}
                              </div>
                            ))}
                          </div>

                          <div className="d-grid gap-2">
                            <div>
                              <div className="qc-info-label">Unique Code</div>
                              <div className="qc-info-value">{finish.uniqueCode}</div>
                            </div>
                            <div>
                              <div className="qc-info-label">Vendor</div>
                              <div className="qc-info-value">
                                {finish.vendor} ({finish.vendorCode})
                              </div>
                            </div>
                            <div>
                              <div className="qc-info-label">Color</div>
                              <div className="qc-info-value">
                                {finish.color} ({finish.colorCode})
                              </div>
                            </div>
                          </div>
                        </div>
                      </div>
                    </div>
                  ))}
                  <div className="col-md-6 col-xl-4">
                    <div className="card h-100 border-0 shadow-sm">
                      <div className="card-body d-grid gap-2">
                        <div className="small text-secondary">Product Image</div>
                        {productImageUrl ? (
                          <button
                            type="button"
                            className="finish-image-trigger w-100"
                            onClick={() => setPreviewFile({
                              title: `${itemMasterDetails.code} Product Image`,
                              url: productImageUrl,
                              originalName: `${itemMasterDetails.code}-product-image`,
                              previewMode: "image",
                              modalClassName: "finish-image-preview-modal",
                            })}
                          >
                            <img src={productImageUrl} alt={`${itemMasterDetails.description} product`} className="img-fluid rounded border" loading="lazy" decoding="async" style={{ width: "100%", height: "180px", objectFit: "contain", backgroundColor: "#f8f9fa" }} />
                          </button>
                        ) : (
                          <div className="border rounded d-flex align-items-center justify-content-center text-secondary small" style={{ height: "180px", backgroundColor: "#f8f9fa" }}>Product image not available</div>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </section>

            <section>
              <div className="d-flex flex-wrap align-items-center justify-content-between gap-2 mb-3">
                <h3 className="h6 mb-0">QC Images</h3>
                <button
                  type="button"
                  className="btn btn-outline-secondary btn-sm rounded-pill"
                  onClick={handleOpenQcImageGallery}
                >
                  Open QC Image Gallery
                </button>
              </div>
              {qcImages.length > 0 ? (
                <div className="small text-muted">
                  {`${qcImages.length} QC image${qcImages.length === 1 ? "" : "s"} uploaded. Click the gallery button to browse them in grid view.`}
                </div>
              ) : (
                <div className="small text-muted">
                  Open the gallery to check for photos from previous POs.
                </div>
              )}
            </section>

            {!isArchivedOrder && <ItemDiscussions key={`${qc?.item_master?._id}:${id}`} itemId={qc?.item_master?._id} qcId={id} />}
            <QcItemComplaintsSection
              enabled={!isVendorReadOnly && !isViewOnly && (isAdmin || isQcUser)}
              itemCode={qc?.item?.item_code}
            />

            <section>
              <div className="d-flex justify-content-between align-items-center mb-3">
                <h3 className="h6 mb-0">Request And Inspection Records</h3>
                {canEditInspectionRecords && (
                  <button
                    type="button"
                    className="btn btn-outline-primary btn-sm"
                    onClick={() => setShowEditInspectionModal(true)}
                    disabled={!Array.isArray(qc?.inspection_record) || qc.inspection_record.length === 0}
                  >
                    Edit Records / Labels
                  </button>
                )}
              </div>
              {sortedRequestInspectionTimeline.length > 0 ? (
                <div className="table-responsive qc-details-table-wrap">
                  <table className="table table-sm table-striped align-middle mb-0 qc-details-record-table">
                    <thead>
                      <tr>
                        <th>
                          <SortHeaderButton
                            label="Request Date"
                            isActive={timelineSortBy === "requestDate"}
                            direction={timelineSortOrder}
                            onClick={() => handleTimelineSortColumn("requestDate", "desc")}
                          />
                        </th>
                        <th>
                          <SortHeaderButton
                            label="Inspection Date"
                            isActive={timelineSortBy === "inspectionDate"}
                            direction={timelineSortOrder}
                            onClick={() => handleTimelineSortColumn("inspectionDate", "desc")}
                          />
                        </th>
                        <th>
                          <SortHeaderButton
                            label="Inspector"
                            isActive={timelineSortBy === "inspector"}
                            direction={timelineSortOrder}
                            onClick={() => handleTimelineSortColumn("inspector", "asc")}
                          />
                        </th>
                        <th>
                          <SortHeaderButton
                            label="Requested"
                            isActive={timelineSortBy === "requested"}
                            direction={timelineSortOrder}
                            onClick={() => handleTimelineSortColumn("requested", "desc")}
                          />
                        </th>
                        <th>
                          <SortHeaderButton
                            label="Offered"
                            isActive={timelineSortBy === "offered"}
                            direction={timelineSortOrder}
                            onClick={() => handleTimelineSortColumn("offered", "desc")}
                          />
                        </th>
                        <th>
                          <SortHeaderButton
                            label="Inspected"
                            isActive={timelineSortBy === "inspected"}
                            direction={timelineSortOrder}
                            onClick={() => handleTimelineSortColumn("inspected", "desc")}
                          />
                        </th>
                        <th>
                          <SortHeaderButton
                            label="Passed"
                            isActive={timelineSortBy === "passed"}
                            direction={timelineSortOrder}
                            onClick={() => handleTimelineSortColumn("passed", "desc")}
                          />
                        </th>
                        {showAqlPassed && <th className="qc-record-aql-passed">
                          <SortHeaderButton label="AQL passed" isActive={timelineSortBy === "aqlPassed"}
                            direction={timelineSortOrder} onClick={() => handleTimelineSortColumn("aqlPassed", "desc")} />
                        </th>}
                        <th>
                          <SortHeaderButton
                            label="Rejected"
                            isActive={timelineSortBy === "rejected"}
                            direction={timelineSortOrder}
                            onClick={() => handleTimelineSortColumn("rejected", "desc")}
                          />
                        </th>
                        <th>
                          <SortHeaderButton
                            label="CBM"
                            isActive={timelineSortBy === "cbm"}
                            direction={timelineSortOrder}
                            onClick={() => handleTimelineSortColumn("cbm", "desc")}
                          />
                        </th>
                        <th>
                          <SortHeaderButton
                            label="Pending"
                            isActive={timelineSortBy === "pending"}
                            direction={timelineSortOrder}
                            onClick={() => handleTimelineSortColumn("pending", "desc")}
                          />
                        </th>
                        <th className="qc-record-status">Status</th>
                        <th className="qc-record-remarks">
                          <SortHeaderButton
                            label="Remarks"
                            isActive={timelineSortBy === "remarks"}
                            direction={timelineSortOrder}
                            onClick={() => handleTimelineSortColumn("remarks", "asc")}
                          />
                        </th>
                        {showInspectionActions && <th className="text-center">Action</th>}
                      </tr>
                    </thead>
                    <tbody>
                      {sortedRequestInspectionTimeline.map((row) => (
                        <tr key={row.key}>
                          <td data-label="Request Date">{formatDateDDMMYYYY(row.requestDate)}</td>
                          <td data-label="Inspection Date">{formatDateDDMMYYYY(row.inspectionDate)}</td>
                          <td data-label="Inspector">
                            {row.inspectorName}
                            {row.isCurrentRequest && <small className="text-muted d-block">Current request</small>}
                          </td>
                          <td data-label="Requested">{row.requestedQty}</td>
                          <td data-label="Offered">{row.offeredQty}</td>
                          <td data-label="Inspected">{row.inspectedQty}</td>
                          <td data-label="Passed">{row.passedQty}</td>
                          {showAqlPassed && <td data-label="AQL passed">{row.requestType === "AQL" ? row.aqlPassedQty : "—"}</td>}
                          <td data-label="Rejected">{row.rejectedQty}</td>
                          <td data-label="CBM">{row.cbmTotal}</td>
                          <td data-label="Pending">{row.pendingAfter}</td>
                          <td className="qc-record-status" data-label="Status"><span>{formatInspectionStatusLabel(row.status)}
                            {row.requestType === "AQL" && <span className="badge text-bg-info ms-1">AQL</span>}
                          </span></td>
                          <td className="qc-record-remarks" data-label="Remarks">{row.remarks}</td>
                          {showInspectionActions && (
                            <td className="text-center">
                              {row.rowType === "Inspection" && row.recordId ? (
	                                <div className="dropdown d-inline-block">
                                    <button
                                      type="button"
                                      className="btn btn-outline-secondary btn-sm px-2 lh-1"
                                      data-bs-toggle="dropdown"
                                      data-bs-popper-config='{"strategy":"fixed"}'
                                      aria-expanded="false"
                                      aria-label="Open inspection actions"
                                      title="Inspection actions"
                                    >
                                      <span aria-hidden="true" className="fs-5">⋮</span>
                                    </button>
                                    <ul className="dropdown-menu dropdown-menu-end shadow">
                                      <li>
                                        <button
                                          type="button"
                                          className="dropdown-item"
                                          onClick={() =>
                                            navigate(
                                              `/qc/${encodeURIComponent(id)}/inspection-report?inspection_record_id=${encodeURIComponent(row.recordId)}`,
                                              {
                                                state: {
                                                  fromQcDetails: location.pathname + location.search,
                                                },
                                              },
                                            )
                                          }
                                        >
                                          View Detailed Report
                                        </button>
                                      </li>
                                      {canUpdateInspectionRecord(row.inspectionRecord) && (
                                        <li>
                                          <button
                                            type="button"
                                            className="dropdown-item"
                                            onClick={() => setInspectionRecordToUpdate(row.inspectionRecord)}
                                          >
                                            Update
                                          </button>
                                        </li>
                                      )}
                                      {canApproveInspectionRecords && !row.inspectionRecord?.is_approved && (
                                        <li>
                                          <button
                                            type="button"
                                            className="dropdown-item"
                                            disabled={approvingInspectionId === String(row.recordId)}
                                            onClick={() => handleApproveInspectionRecord(row.recordId)}
                                          >
                                            {approvingInspectionId === String(row.recordId) ? "Approving..." : "Approve"}
                                          </button>
                                        </li>
                                      )}
                                      {canTransferInspectionRecords && (
                                        <li>
                                          <button
                                            type="button"
                                            className="dropdown-item"
                                            disabled={
                                              Number(row?.passedQty || 0) <= 0 ||
                                              isTransferredInspectionRecord(row.inspectionRecord)
                                            }
                                            title={
                                              isTransferredInspectionRecord(row.inspectionRecord)
                                                ? "Transferred inspection rows cannot be transferred again."
                                                : Number(row?.passedQty || 0) <= 0
                                                ? "Only inspection rows with passed quantity can be transferred."
                                                : "Transfer this inspection record"
                                            }
                                            onClick={() => setTransferInspectionRecord(row.inspectionRecord)}
                                          >
                                            Transfer
                                          </button>
                                        </li>
                                      )}
                                      {canDeleteInspectionRecords && (
                                        <>
                                          <li><hr className="dropdown-divider" /></li>
                                          <li>
                                            <button
                                              type="button"
                                              className="dropdown-item text-danger"
                                              disabled={Boolean(deletingInspectionId)}
                                              onClick={() => handleDeleteInspectionRecord(row.recordId)}
                                            >
                                              {deletingInspectionId === String(row.recordId)
                                                ? "Deleting..."
                                                : "Delete"}
                                            </button>
                                          </li>
                                        </>
                                      )}
                                    </ul>
                                </div>
                              ) : (
                                <span className="text-secondary small">N/A</span>
                              )}
                            </td>
                          )}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="text-secondary small">
                  No request or inspection records yet.
                </div>
              )}
            </section>



            <section>
              <div className="d-flex justify-content-between align-items-center mb-3">
                <h3 className="h6 mb-0">Shipping Details</h3>
                {canShowEditShippingButton && (
                  <button
                    type="button"
                    className="btn btn-outline-primary btn-sm"
                    onClick={() => setShowEditShippingModal(true)}
                  >
                    Edit Shipping
                  </button>
                )}
              </div>
              {!hasShippingRecords ? (
                <div className="alert alert-success py-2 mb-0">
                  Shipping Pending
                </div>
              ) : (
                <div className="table-responsive qc-details-table-wrap">
                  <table className="table table-sm table-striped align-middle mb-0 qc-details-shipping-table">
                    <thead>
                      <tr>
                        <th>
                          <SortHeaderButton
                            label="Stuffing Date"
                            isActive={shippingSortBy === "stuffingDate"}
                            direction={shippingSortOrder}
                            onClick={() => handleShippingSortColumn("stuffingDate", "desc")}
                          />
                        </th>
                        <th>
                          <SortHeaderButton
                            label="Container Number"
                            isActive={shippingSortBy === "container"}
                            direction={shippingSortOrder}
                            onClick={() => handleShippingSortColumn("container", "asc")}
                          />
                        </th>
                        <th>
                          <SortHeaderButton
                            label="Invoice Number"
                            isActive={shippingSortBy === "invoice"}
                            direction={shippingSortOrder}
                            onClick={() => handleShippingSortColumn("invoice", "asc")}
                          />
                        </th>
                        <th>
                          <SortHeaderButton
                            label="Quantity"
                            isActive={shippingSortBy === "quantity"}
                            direction={shippingSortOrder}
                            onClick={() => handleShippingSortColumn("quantity", "desc")}
                          />
                        </th>
                        <th>
                          <SortHeaderButton
                            label="Remaining"
                            isActive={shippingSortBy === "remaining"}
                            direction={shippingSortOrder}
                            onClick={() => handleShippingSortColumn("remaining", "desc")}
                          />
                        </th>
                        <th>
                          <SortHeaderButton
                            label="Remaining Remarks"
                            isActive={shippingSortBy === "remarks"}
                            direction={shippingSortOrder}
                            onClick={() => handleShippingSortColumn("remarks", "asc")}
                          />
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {sortedShippingRecords.map((record) => (
                        <tr key={record._id}>
                          <td>
                            {formatDateDDMMYYYY(
                              record?.stuffing_date || record?.createdAt,
                            )}
                          </td>
                          <td>{record?.container || "N/A"}</td>
                          <td>{record?.invoice_number || "N/A"}</td>
                          <td>{record?.quantity ?? 0}</td>
                          <td>{ record?.pending ?? 0}</td>
                          <td>{ record?.remaining_remarks ?? "None"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            <section>
              <h3 className="h6 mb-3">QC Notes</h3>
              <div className="row g-3">
                <InfoBox label="Labels" value={labelRange} />
                <InfoBox label="Label Ranges" value={labelRangesText} />
                <InfoBox label="Remarks" value={qc.remarks || "None"} />
              </div>
              {qc?.rejected_image?.url && (
                <div className="mt-3">
                  <button
                    type="button"
                    className="btn btn-outline-danger btn-sm"
                    onClick={() =>
                      window.open(
                        qc.rejected_image.url,
                        "_blank",
                        "noopener,noreferrer",
                      )
                    }
                  >
                    View Rejected Image
                  </button>
                </div>
              )}
            </section>

            <section>
              <h3 className="h6 mb-3">QC Attributes</h3>
              <div className="row g-3 mb-3">
                <InfoBox
                  label="CBM Total"
                  value={formatPositiveCbm(cbmData.total, "Not Set")}
                />
                <InfoBox
                  label="Packed Size"
                  value={qc.packed_size ? "Yes" : "No"}
                />
                <InfoBox
                  label="Finishing"
                  value={qc.finishing ? "Yes" : "No"}
                />
                <InfoBox label="Branding" value={qc.branding ? "Yes" : "No"} />
              </div>

              <div className="row g-3">
                <div className="col-lg-6">
                  <div className="qc-info-label">Master Barcode</div>
                  <div className="qc-info-value">
                    {barcodeValue ? displayedBarcodeValue : "Not Set"}
                  </div>
                </div>
                {ean13BarcodeValue && (
                  <div className="col-lg-6">
                    <div className="qc-barcode-wrapper">
                      <Barcode value={ean13BarcodeValue} format="EAN13" />
                    </div>
                  </div>
                )}
                {innerBarcodeValue && (
                  <div className="col-lg-6">
                    <div className="qc-info-label">Inner Carton Barcode</div>
                    <div className="qc-info-value">{displayedInnerBarcodeValue}</div>
                  </div>
                )}
              </div>
            </section>

            <section>
              <div className="d-flex justify-content-between align-items-center gap-2 mb-2">
                <h3 className="h6 mb-0">Tests</h3>
                <button type="button" className="btn btn-sm btn-outline-primary" onClick={() => setShowTestsModal(true)}>
                  View tests
                </button>
              </div>
              {loadingTests ? <div className="text-secondary small">Loading test status…</div> : dropTestWaiverText ? (
                <div className="alert alert-success py-2 mb-0">{dropTestWaiverText}</div>
              ) : qcTests?.requirement?.required ? (
                <div className={`alert py-2 mb-0 ${qcTests.requirement.missing_test_ids?.length ? "alert-warning" : "alert-success"}`}>
                  Claim percentage is {formatClaimPercentage(qcTests.requirement.claim_percentage)}%. {qcTests.requirement.missing_test_ids?.length ? `${qcTests.requirement.missing_test_ids.length} required test${qcTests.requirement.missing_test_ids.length === 1 ? "" : "s"} pending.` : "All required tests are complete."}
                </div>
              ) : <div className="text-secondary small">{testRequirement ? "No test is required for a claim percentage of 3% or lower." : "Test status is unavailable."}</div>}
            </section>

            {!isViewOnly && !isVendorReadOnly && (
              <div className="d-flex justify-content-end flex-wrap gap-2 qc-details-action-row">
                {canFinalizeShipping &&
                  canFinalizeMoreShipping && (
                    <button
                      type="button"
                      className="btn btn-outline-secondary"
                      onClick={() => setShowShippingModal(true)}
                    >
                      Finalize Shipping
                    </button>
                  )}

                {isAdmin && canShowTransferRequest && (
                  <button
                    type="button"
                    className="btn btn-outline-warning"
                    onClick={() => setShowTransferRequestModal(true)}
                  >
                    Transfer Request
                  </button>
                )}

                <button
                  type="button"
                  className="btn btn-outline-warning"
                  onClick={() => setShowShiftForLaterModal(true)}
                  disabled={!canShiftForLater}
                  title={!canShiftForLater ? shiftForLaterDisabledReason : ""}
                >
                  Shift for Later
                </button>

                <button
                  type="button"
                  className="btn btn-outline-danger"
                  onClick={() => setShowGoodsNotReadyModal(true)}
                  disabled={!canUpdateQc}
                  title={!canUpdateQc ? qcUpdateDisabledReason : ""}
                >
                  Goods Not Ready
                </button>

                <button
                  type="button"
                  className="btn btn-danger"
                  onClick={() => setShowRejectAllModal(true)}
                  disabled={!canUpdateQc}
                  title={!canUpdateQc ? qcUpdateDisabledReason : ""}
                >
                  Reject All
                </button>

                <button
                  type="button"
                  className="btn btn-outline-primary"
                  onClick={() => setShowTestsModal(true)}
                  disabled={!canRunQcTests}
                  title={!canRunQcTests ? qc?.current_request_actions?.run_tests_disabled_reason || "Only the assigned QC inspector can run tests." : ""}
                >
                  Test
                </button>

                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => setShowUpdateModal(true)}
                  disabled={!canUpdateQc}
                  title={!canUpdateQc ? qcUpdateDisabledReason : ""}
                >
                  Update QC Record
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {showUpdateModal && !isViewOnly && canUpdateQc && (
	        <UpdateQcModal
	          qc={qc}
	          isAdmin={isAdmin}
          onClose={() => setShowUpdateModal(false)}
          onUpdated={() => {
            setShowUpdateModal(false);
            fetchQcDetails();
          }}
	        />
      )}

      {showTestsModal && (
        <div className="modal d-block om-modal-backdrop" tabIndex="-1" role="dialog" aria-modal="true">
          <div className="modal-dialog modal-lg modal-dialog-centered modal-dialog-scrollable">
            <div className="modal-content">
              <div className="modal-header"><h5 className="modal-title">Test dashboard</h5><button type="button" className="btn-close" onClick={() => setShowTestsModal(false)} /></div>
              <div className="modal-body">
                {dropTestWaiverText && <div className="alert alert-success">{dropTestWaiverText}</div>}
                {qcTests?.requirement?.required && <div className={`alert ${qcTests.requirement.missing_test_ids?.length ? "alert-warning" : "alert-success"}`}>{qcTests.requirement.missing_test_ids?.length ? "Required tests are pending; this inspection remains pending until each active test is submitted." : "Required tests are complete."}</div>}
                <h6>Active tests</h6>
                {(qcTests?.templates || []).map((template) => {
                  const status = testRequirement?.tests?.find((entry) => entry.test_id === template._id);
                  const coveredByWaiver = template.type === "drop" && Boolean(testRequirement?.waiver);
                  const requestStatus = status?.completed ? "Completed for this request"
                    : coveredByWaiver ? "Covered by a prior pass"
                    : testRequirement?.required ? "Required for this request" : "Optional for this request";
                  return (
                    <div className="border rounded p-3 mb-2 d-flex justify-content-between gap-3 align-items-center" key={template._id}>
                      <div>
                        <strong>{template.name}</strong> <span className="text-muted">v{template.version}</span>
                        <div className="small text-muted">{requestStatus}</div>
                      </div>
                      <button className="btn btn-sm btn-primary" disabled={!canRunQcTests} onClick={() => { setActiveTestTemplate(template); setShowTestsModal(false); }}>
                        {status?.completed || coveredByWaiver ? "Retest" : "Run test"}
                      </button>
                    </div>
                  );
                })}
                <h6 className="mt-4">Prior runs</h6>
                {!qcTests?.runs?.length ? (
                  <div className="text-secondary small">No test runs submitted.</div>
                ) : qcTests.runs.map((run) => {
                  const evidence = [...(run.images || []), ...(run.videos || [])];
                  return (
                    <div className="border rounded p-3 mb-2" key={run._id || "drop-test-waiver"}>
                      <div className="d-flex justify-content-between gap-2">
                        <strong>{run.test_name}{run.test_version && ` v${run.test_version}`}</strong>
                        <span className={`badge text-bg-${run.result === "pass" ? "success" : "danger"}`}>{String(run.result || "").toUpperCase()}</span>
                      </div>
                      {run.from_another_order && <div className="small text-muted">Passed {formatDateDDMMYYYY(testRequirement.waiver.passed_on)} on another PO</div>}
                      {run.details_unavailable ? (
                        <div className="small text-muted">Run details require access to the original QC record.</div>
                      ) : (
                        <div className="small text-muted">{run.request_date || "Legacy request"} · {run.gross_packed_weight_kg} kg · Drops 1–5: {run.drops_1_to_5_mm} mm · Drop 6: {run.drop_6_mm} mm</div>
                      )}
                      {evidence.length > 0 && <div className="small mt-2">Evidence: {evidence.map((media) => <span className="me-2" key={media._id}><a href={media.url} target="_blank" rel="noreferrer">{media.original_name || "Open file"}</a>{media.download_url && <a className="ms-1" href={media.download_url}>Download</a>}</span>)}</div>}
                    </div>
                  );
                })}
              </div>
              <div className="modal-footer"><button type="button" className="btn btn-outline-secondary" onClick={() => setShowTestsModal(false)}>Close</button></div>
            </div>
          </div>
        </div>
      )}

      {activeTestTemplate && testRequirement && <DropTestModal template={activeTestTemplate} defaultWeight={Number(itemMasterDetails.weightGross) || 0} endpoint={`/tests/qc/${id}/${activeTestTemplate._id}`} requestKey={testRequirement.request_key} onClose={() => setActiveTestTemplate(null)} onSubmit={submitDropTest} />}

	      {inspectionRecordToUpdate &&
          !isViewOnly &&
          canUpdateInspectionRecord(inspectionRecordToUpdate) && (
	        <UpdateQcModal
	          qc={qc}
	          isAdmin={isAdmin}
	          inspectionRecord={inspectionRecordToUpdate}
	          onClose={() => setInspectionRecordToUpdate(null)}
	          onUpdated={() => {
	            setInspectionRecordToUpdate(null);
	            fetchQcDetails();
	          }}
	        />
	      )}

	      {showShippingModal && canFinalizeShipping && !isViewOnly && (
        <ShippingModal
          order={qc?.order}
          onClose={() => setShowShippingModal(false)}
          onSuccess={() => {
            setShowShippingModal(false);
            fetchQcDetails();
          }}
        />
      )}

      {showEditShippingModal && canShowEditShippingButton && (
        <EditOrderModal
          order={qc?.order}
          qcRecord={qc}
          onClose={() => setShowEditShippingModal(false)}
          onSuccess={() => {
            setShowEditShippingModal(false);
            fetchQcDetails();
          }}
        />
      )}

      {showEditInspectionModal && canEditInspectionRecords && !isViewOnly && (
        <EditInspectionRecordsModal
          qc={qc}
          canChangeInspector={isStrictAdmin}
          onClose={() => setShowEditInspectionModal(false)}
          onSuccess={() => {
            setShowEditInspectionModal(false);
            fetchQcDetails();
          }}
        />
      )}

      {showTransferRequestModal &&
        isAdmin &&
        canShowTransferRequest &&
        !isViewOnly && (
        <TransferQcRequestModal
          qc={qc}
          onClose={() => setShowTransferRequestModal(false)}
          onTransferred={() => {
            setShowTransferRequestModal(false);
            return fetchQcDetails();
          }}
        />
      )}

      {transferInspectionRecord &&
        canTransferInspectionRecords &&
        !isViewOnly && (
        <TransferInspectionModal
          qc={qc}
          inspectionRecord={transferInspectionRecord}
          sourceRemainingQuantity={sourceShippingRemainingQuantity}
          onClose={() => setTransferInspectionRecord(null)}
          onTransferred={() => {
            setTransferInspectionRecord(null);
            return fetchQcDetails();
          }}
        />
      )}

      {showGoodsNotReadyModal && !isViewOnly && (
        <GoodsNotReadyModal
          qc={qc}
          onClose={() => setShowGoodsNotReadyModal(false)}
          onSuccess={() => {
            setShowGoodsNotReadyModal(false);
            fetchQcDetails();
          }}
        />
      )}

      {showShiftForLaterModal &&
        !isViewOnly &&
        canShiftForLater && (
        <ShiftForLaterModal
          qc={qc}
          request={latestRequestEntry}
          onClose={() => setShowShiftForLaterModal(false)}
          onSuccess={() => {
            setShowShiftForLaterModal(false);
            fetchQcDetails();
          }}
        />
      )}

      {showRejectAllModal && !isViewOnly && (
        <RejectAllModal
          qc={qc}
          onClose={() => setShowRejectAllModal(false)}
          onSuccess={() => {
            setShowRejectAllModal(false);
            fetchQcDetails();
          }}
        />
      )}

      {previewFile && (
        <FilePreviewModal
          title={previewFile.title}
          url={previewFile.url}
          originalName={previewFile.originalName}
          previewMode={previewFile.previewMode}
          modalClassName={previewFile.modalClassName}
          onClose={() => setPreviewFile(null)}
        />
      )}

      </>}

      {showQcImageGallery && (
        <div
          className="qc-image-gallery-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="QC image gallery"
          onClick={handleCloseQcImageGallery}
        >
          <div
            className="qc-image-gallery-modal"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="d-flex flex-wrap align-items-center justify-content-between gap-2 mb-3">
              <div>
                <h3 className="h5 mb-1">QC Image Gallery</h3>
                <div className="small text-muted">
                  {loading ? "Loading…" : !qc ? "Could not load QC images." : showOnlyCommentedQcImages
                    ? `${visibleQcImages.length} of ${qcImages.length} image${qcImages.length === 1 ? "" : "s"} with comments`
                    : `${qcImages.length} image${qcImages.length === 1 ? "" : "s"} available`}
                </div>
                {!galleryOnly && previousQcImages === null && (
                  <div role="status" className="small text-muted">
                    {previousQcImagesError
                      ? "Previous PO photos could not be loaded. Reopen the gallery to retry."
                      : "Loading previous PO photos…"}
                  </div>
                )}
                {selectedQcImages.length > 0 && (
                  <div className="small text-muted">
                    {`${selectedQcImages.length} selected`}
                  </div>
                )}
              </div>
              <div className="qc-image-gallery-actions">
                <button
                  type="button"
                  className="btn btn-outline-primary btn-sm"
                  onClick={handleToggleSelectAllQcImages}
                  disabled={
                    selectableQcImageIds.length === 0 ||
                    deletingQcImages ||
                    downloadingQcImages
                  }
                >
                  {allSelectableQcImagesSelected ? "Clear Selection" : "Select All"}
                </button>
                <button
                  type="button"
                  className={`btn btn-sm ${showOnlyCommentedQcImages ? "btn-primary" : "btn-outline-primary"}`}
                  onClick={() => setShowOnlyCommentedQcImages((current) => !current)}
                  disabled={deletingQcImages || downloadingQcImages}
                >
                  With Comments{commentedQcImageCount > 0 ? ` (${commentedQcImageCount})` : ""}
                </button>
                <button
                  type="button"
                  className="btn btn-outline-success btn-sm"
                  onClick={handleDownloadSelectedQcImages}
                  disabled={
                    selectedQcImages.length === 0 ||
                    deletingQcImages ||
                    downloadingQcImages
                  }
                >
                  {downloadingQcImages
                    ? "Preparing Zip..."
                    : `Download Selected${selectedQcImages.length > 0 ? ` (${selectedQcImages.length})` : ""}`}
                </button>
                {canManageQcImages && (
                  <button
                    type="button"
                    className="btn btn-outline-danger btn-sm"
                    onClick={handleDeleteSelectedQcImages}
                    disabled={
                      selectedQcImages.length === 0 ||
                      selectedHasNonDeletableQcImages ||
                      deletingQcImages ||
                      downloadingQcImages
                    }
                    title={
                      selectedHasNonDeletableQcImages
                        ? "One or more selected images cannot be deleted from this gallery."
                        : undefined
                    }
                  >
                    {deletingQcImages
                      ? "Deleting..."
                      : `Delete Selected${selectedDeletableQcImages.length > 0 ? ` (${selectedDeletableQcImages.length})` : ""}`}
                  </button>
                )}
                <button
                  type="button"
                  className="btn btn-outline-secondary btn-sm"
                  onClick={handleCloseQcImageGallery}
                  autoFocus={galleryOnly}
                  disabled={deletingQcImages || downloadingQcImages}
                >
                  Close
                </button>
              </div>
            </div>

            <div className="qc-image-gallery-body" ref={qcImageGalleryBodyRef}>
              {loading || !qc ? null : qcImageGroups.length === 0 ? (
                <div className="qc-image-gallery-empty-state">
                  {showOnlyCommentedQcImages
                    ? "No QC images with comments found."
                    : !galleryOnly && previousQcImages === null
                      ? "No photos for this PO."
                      : "No QC images found."}
                </div>
              ) : (
                <div className="qc-image-gallery-accordion-list">
                  {qcImageGroups.map((group) => (
                    <details
                      className="qc-image-gallery-accordion"
                      key={group.key}
                    >
                      <summary className="qc-image-gallery-accordion-summary">
                        <span className="qc-image-gallery-summary-main">
                          {group.selectableIds.length > 0 && (
                            <label
                              className="qc-image-gallery-group-check"
                              onClick={(event) => event.stopPropagation()}
                            >
                              <input
                                type="checkbox"
                                className="form-check-input m-0"
                                checked={group.selectableIds.every((selectionValue) =>
                                  selectedQcImageIds.includes(selectionValue),
                                )}
                                ref={(input) => {
                                  if (!input) return;
                                  input.indeterminate =
                                    group.selectableIds.some((selectionValue) =>
                                      selectedQcImageIds.includes(selectionValue),
                                    ) &&
                                    !group.selectableIds.every((selectionValue) =>
                                      selectedQcImageIds.includes(selectionValue),
                                    );
                                }}
                                onChange={() => handleToggleQcImageGroupSelection(group)}
                                disabled={deletingQcImages || downloadingQcImages}
                              />
                            </label>
                          )}
                          <span>
                            <span className="fw-semibold">{group.title}</span>
                            {group.subtitle && (
                              <span className="text-muted"> | {group.subtitle}</span>
                            )}
                          </span>
                        </span>
                        <span className="qc-image-gallery-count-pill">
                          {group.images.length}
                        </span>
                      </summary>

                      <div className="qc-image-gallery-grid">
                        {group.images.map(({ image, index }) => {
                          const previewUrl = getQcImagePreviewUrl(image);
                          const thumbnailUrl = getQcImageThumbnailUrl(image);
                          const itemKey = getQcImageGalleryItemKey(image, index);
                          const shouldUsePreviewFallback =
                            fallbackGalleryThumbKeys.has(itemKey) && previewUrl;
                          const imageUrl = shouldUsePreviewFallback
                            ? previewUrl
                            : thumbnailUrl;
                          const shouldLoadImage =
                            Boolean(imageUrl) && visibleGalleryThumbKeys.has(itemKey);
                          const thumbLoaded = loadedGalleryThumbKeys.has(itemKey);
                          const isSelected = index === activeQcImageIndex;
                          const selectionValue = getQcImageSelectionValue(image);
                          const isChecked =
                            selectionValue && selectedQcImageIds.includes(selectionValue);
                          const comment = String(image?.comment || "").trim();

                          return (
                            <div
                              className="qc-image-gallery-thumb-wrap"
                              key={itemKey || `${image?.originalName || "qc-image"}-${index}`}
                              data-gallery-thumb-key={itemKey}
                              ref={(node) => registerQcGalleryThumbNode(itemKey, node)}
                            >
                              <button
                                type="button"
                                className={`qc-image-gallery-thumb${isSelected ? " is-active" : ""}${isChecked ? " is-marked" : ""}`}
                                onClick={() => handleOpenQcImageCarousel(index)}
                                title={image?.originalName || `QC image ${index + 1}`}
                              >
                                {imageUrl && shouldLoadImage ? (
                                  <img
                                    src={imageUrl}
                                    alt={image?.originalName || `QC image ${index + 1}`}
                                    className={`qc-image-gallery-thumb-image${thumbLoaded ? " is-loaded" : ""}`}
                                    decoding="async"
                                    onLoad={() => markGalleryThumbLoaded(itemKey)}
                                    onError={() =>
                                      handleGalleryThumbError(itemKey, imageUrl, previewUrl)
                                    }
                                  />
                                ) : imageUrl ? (
                                  <span
                                    className="qc-image-gallery-thumb-empty qc-image-gallery-thumb-skeleton"
                                    aria-hidden="true"
                                  />
                                ) : (
                                  <span className="qc-image-gallery-thumb-empty">
                                    {getQcImageUnavailableLabel(image)}
                                  </span>
                                )}
                                {comment && (
                                  <span className="qc-image-gallery-comment-indicator">
                                    {isRejectionImage(image) ? "Rejection Remark" : "Comment"}
                                  </span>
                                )}
                                {image?.gallery_source_label &&
                                  image?.gallery_source !== "qc" && (
                                  <span className="qc-image-gallery-source-indicator">
                                    {image.gallery_source_label}
                                  </span>
                                )}
                              </button>

                              {selectionValue && (
                                <label
                                  className="qc-image-gallery-thumb-check"
                                  onClick={(event) => event.stopPropagation()}
                                >
                                  <input
                                    type="checkbox"
                                    className="form-check-input m-0"
                                    checked={Boolean(isChecked)}
                                    onChange={() => handleToggleQcImageSelection(image)}
                                    disabled={deletingQcImages || downloadingQcImages}
                                  />
                                </label>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </details>
                  ))}
                </div>
              )}
            </div>

            {showQcImageCarousel && activeQcImage && (
              <div
                className="qc-image-carousel-backdrop"
                role="dialog"
                aria-modal="true"
                aria-label="QC image carousel"
                onClick={() => setShowQcImageCarousel(false)}
              >
                <div
                  className="qc-image-carousel-panel"
                  onClick={(event) => event.stopPropagation()}
                >
                  <button
                    type="button"
                    className="btn btn-outline-secondary btn-sm qc-image-carousel-close"
                    onClick={() => setShowQcImageCarousel(false)}
                  >
                    Close
                  </button>
                  <button
                    type="button"
                    className="qc-image-carousel-nav qc-image-carousel-nav--prev"
                    onClick={() => handleMoveQcImageCarousel(-1)}
                    aria-label="Previous image"
                  >
                    {"<"}
                  </button>
                  <div className={`qc-image-carousel-stage${qcImageCarouselZoom > 1 ? " is-zoomed" : ""}`}>
                    {getQcImagePreviewUrl(activeQcImage) ? (
                      <img
                        key={`${activeQcImageIndex}-${getQcImagePreviewUrl(activeQcImage)}`}
                        src={getQcImagePreviewUrl(activeQcImage)}
                        alt={activeQcImage?.originalName || "QC image"}
                        className="qc-image-carousel-image"
                        style={qcImageCarouselZoom > 1 && qcImageCarouselBaseSize ? {
                          width: `${qcImageCarouselBaseSize.width * qcImageCarouselZoom}px`,
                          height: `${qcImageCarouselBaseSize.height * qcImageCarouselZoom}px`,
                          maxWidth: "none",
                          maxHeight: "none",
                        } : undefined}
                        onLoad={(event) => {
                          const { width, height } = event.currentTarget.getBoundingClientRect();
                          setQcImageCarouselBaseSize({ width, height });
                        }}
                        loading="eager"
                        decoding="async"
                        fetchPriority="high"
                      />
                    ) : (
                      <div className="qc-image-carousel-empty">
                        {getQcImageUnavailableLabel(activeQcImage)}
                      </div>
                    )}
                  </div>
                  <button
                    type="button"
                    className="qc-image-carousel-nav qc-image-carousel-nav--next"
                    onClick={() => handleMoveQcImageCarousel(1)}
                    aria-label="Next image"
                  >
                    {">"}
                  </button>
                  <div className="qc-image-carousel-meta">
                    <div className="fw-semibold">
                      {activeQcImage?.originalName || "QC image"}
                    </div>
                    <div className="small text-muted">
                      {getQcImageUploadedDateLabel(activeQcImage)} | {getQcImageUploaderName(activeQcImage)}
                      {activeQcImage?.gallery_source_label
                        ? ` | ${activeQcImage.gallery_source_label}`
                        : ""}
                    </div>
                    {String(activeQcImage?.comment || "").trim() && (
                      <div className="small mt-2">
                        <strong>{isRejectionImage(activeQcImage) ? "Rejection Remark" : "Comment"}:</strong>{" "}
                        {String(activeQcImage.comment || "").trim()}
                      </div>
                    )}
                    <div className="qc-image-carousel-zoom-controls btn-group mt-2" aria-label="Image zoom controls">
                      <button type="button" className="btn btn-outline-secondary btn-sm" aria-label="Zoom out" onClick={() => setQcImageCarouselZoom((value) => Math.max(1, value - 0.25))} disabled={qcImageCarouselZoom === 1}>−</button>
                      <button type="button" className="btn btn-outline-secondary btn-sm" aria-label="Reset zoom" onClick={() => setQcImageCarouselZoom(1)} disabled={qcImageCarouselZoom === 1}>{qcImageCarouselZoom * 100}%</button>
                      <button type="button" className="btn btn-outline-secondary btn-sm" aria-label="Zoom in" onClick={() => setQcImageCarouselZoom((value) => Math.min(3, value + 0.25))} disabled={qcImageCarouselZoom === 3}>+</button>
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {reminderPopupOpen && (
        <div
          className="om-notification-popup-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="item-reminders-title"
        >
          <div className="om-notification-popup qc-claim-warning-modal">
            <div className="om-notification-popup-header">
              <div>
                <h5 id="item-reminders-title" className="mb-1">Item Reminders</h5>
                <div className="text-secondary small">
                  Notes from previous QC updates for this item.
                </div>
              </div>
            </div>
            <div className="om-notification-popup-body overflow-auto" style={{ maxHeight: "60vh" }}>
              <div className="d-grid gap-3">
                {itemReminders.map((reminder, index) => {
                  const imageUrl = String(
                    reminder?.image?.preview?.url ||
                    reminder?.image?.url ||
                    reminder?.image?.storage?.source_url ||
                    "",
                  ).trim();
                  const source = [
                    reminder?.order_id ? `PO ${reminder.order_id}` : "",
                    reminder?.created_by?.name || "",
                    reminder?.createdAt ? formatDateDDMMYYYY(reminder.createdAt) : "",
                  ].filter(Boolean).join(" | ");

                  return (
                    <div key={reminder?._id || `${reminder?.qc_id || "reminder"}-${index}`} className="border rounded p-2">
                      <div className="d-flex justify-content-between gap-2">
                        <div className="fw-semibold">QC Reminder {index + 1}</div>
                        <span className="badge text-bg-warning">Pending</span>
                      </div>
                      <div className="mt-1">{reminder?.comment}</div>
                      {imageUrl && (
                        <a href={imageUrl} target="_blank" rel="noreferrer" className="d-inline-block mt-2" onClick={(event) => {
                          event.preventDefault();
                          setPreviewFile({ title: `Reminder ${index + 1} attachment`, url: imageUrl, previewMode: "image" });
                        }}>
                          <img
                            src={imageUrl}
                            alt={`Reminder ${index + 1} attachment`}
                            className="img-thumbnail"
                            style={{ maxHeight: "180px", maxWidth: "100%" }}
                          />
                        </a>
                      )}
                      {source && <div className="small text-secondary mt-2">{source}</div>}
                      <button
                        type="button"
                        className="btn btn-outline-success btn-sm mt-2"
                        onClick={() => resolveReminder(reminder?._id)}
                        disabled={!reminder?._id || Boolean(resolvingReminderId)}
                      >
                        {resolvingReminderId === reminder?._id ? "Resolving..." : "Resolve"}
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
            <div className="om-notification-popup-footer">
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => setReminderPopupOpen(false)}
              >
                Acknowledge
              </button>
            </div>
          </div>
        </div>
      )}

      {claimWarningOpen && (
        <div
          className="om-notification-popup-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="claim-warning-title"
        >
          <div className="om-notification-popup qc-claim-warning-modal">
            <div className="om-notification-popup-header">
              <div>
                <h5 id="claim-warning-title" className="mb-1">
                  High Claim Percentage
                </h5>
                <div className="text-secondary small">
                  Review this item before continuing with QC.
                </div>
              </div>
            </div>
            <div className="om-notification-popup-body">
              <div className="qc-claim-warning-value">
                {formatClaimPercentage(claimPercentage)}%
              </div>
              <p className="mb-0 text-center">
                Item <strong>{itemMasterDetails.code}</strong> has a claim percentage
                greater than {CLAIM_WARNING_THRESHOLD}%.
              </p>
              {claimTenures.length > 0 && <div className="table-responsive mt-3"><table className="table table-sm mb-0"><thead><tr><th>Tenure</th><th>Delivered</th><th>Rejected</th><th>Claim</th></tr></thead><tbody>{claimTenures.map((tenure, index) => <tr key={tenure?._id || index}><td>{formatDateDDMMYYYY(tenure.from_date)} - {formatDateDDMMYYYY(tenure.to_date)}</td><td>{tenure.delivered_quantity}</td><td>{tenure.rejected_quantity}</td><td>{formatClaimPercentage(getTenureClaimPercentage(tenure))}%</td></tr>)}</tbody></table></div>}
            </div>
            <div className="om-notification-popup-footer">
              {claimWarningIsAutomatic && claimWarningSeconds > 0 && (
                <span className="small text-secondary">
                  You can acknowledge in {claimWarningSeconds} second
                  {claimWarningSeconds === 1 ? "" : "s"}...
                </span>
              )}
              <button
                type="button"
                className="btn btn-danger"
                disabled={claimWarningIsAutomatic && claimWarningSeconds > 0}
                onClick={acknowledgeClaimWarning}
              >
                Acknowledge
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
};

export default QcDetails;






