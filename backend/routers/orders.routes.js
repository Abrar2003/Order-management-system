const express = require("express");
const upload = require("../config/multer.config");
const referenceDocuments = require("../controllers/orderReferenceDocuments.controller");
const goodsReadyToShip = require("../controllers/goodsReadyToShip.controller");
const authenticate = require("../middlewares/auth.middleware");
const {
  requireNonViewer,
  requirePermission,
  requireShipmentEditAccess,
} = require("../middlewares/permission.middleware");
const {
  cacheRoute,
  invalidateCacheOnSuccess,
} = require("../middlewares/cache.middleware");
const {
  SHORT_CACHE_TTL,
  MEDIUM_CACHE_TTL,
} = require("../services/cache.service");
const {
  invalidateOrderCaches,
  invalidatePatterns,
} = require("../services/cacheInvalidation.service");
const {
  securityLog,
} = require("../middlewares/securityActivityLogger");
const {
  uploadOrders,
  getManualOrderOptions,
  getManualOrderPo,
  createOrdersManually,
  rectifyPdfOrders,
  getUploadLogs,
  getOrderEditLogs,
  getOrderItemHistory,
  lookupPreviousOrder,
  getOrders,
  getPoStatusReport,
  getPendingPoReport,
  getOrdersByFiltersDb,
  getOrderById,
  getVendorSummaryByBrand,
  getEtdCalendarOrders,
  getTodayEtdOrdersByBrand,
  getOrdersByBrandAndStatus,
  exportOrdersByBrandAndStatus,
  getOrderSummary,
  getPackedGoods,
  getAllPackedGoods,
  exportPackedGoods,
  getShippingPending,
  exportShippingPending,
  getContainersDb,
  exportContainersDb,
  exportFilteredContainerReport,
  exportWeeklyContainerReport,
  updateContainer,
  uploadContainerDocuments,
  downloadContainerDocument,
  getShipmentsDb,
  getShipmentTimberCft,
  exportShipmentsDb,
  checkShipmentRows,
  getDelayedPoReport,
  getUpcomingEtdReport,
  getShippingDelayReport,
  exportDelayedPoReport,
  exportPendingPoReport,
  exportUpcomingEtdReport,
  exportShippingDelayReport,
  exportOrdersDb,
  editOrder,
  bulkUpdateRevisedEtd,
  editCompleteOrder,
  archiveOrder,
  unarchiveOrder,
  getArchivedOrders,
  syncZeroQuantityOrdersArchive,
  finalizeOrder,
  getRevisedEtdHistory,
  recalculateTotalPoCbm,
  reSync,
} = require("../controllers/order.controller");

const router = express.Router();
const invalidateOrdersOnSuccess = invalidateCacheOnSuccess(invalidateOrderCaches);
const cacheContainers = cacheRoute("orders", SHORT_CACHE_TTL);

router.post(
  "/upload-orders",
  authenticate,
  requirePermission("uploads", "upload"),
  invalidateOrdersOnSuccess,
  upload.safeSingle("file"),
  uploadOrders,
);

router.post(
  "/manual-orders",
  authenticate,
  requirePermission("orders", "create"),
  invalidateOrdersOnSuccess,
  createOrdersManually,
);

router.get(
  "/manual-options",
  authenticate,
  requirePermission("orders", "create"),
  getManualOrderOptions,
);

router.get(
  "/manual-po",
  authenticate,
  requirePermission("orders", "create"),
  getManualOrderPo,
);

router.post("/reference-documents/uploads", authenticate, referenceDocuments.prepare);
router.get("/:id/reference-documents", authenticate, requirePermission("orders", "view"), referenceDocuments.list);
router.post("/:id/reference-documents", authenticate, requirePermission("orders", "edit"), referenceDocuments.commit);
router.get("/:id/reference-documents/:fileId/link", authenticate, requirePermission("orders", "view"), referenceDocuments.link);
router.post("/:id/reference-documents/:fileId/comments", authenticate, requirePermission("orders", "view"), referenceDocuments.comment);

router.post(
  "/rectify-pdf",
  authenticate,
  requirePermission("uploads", "upload"),
  invalidateOrdersOnSuccess,
  upload.safeSingle("file"),
  rectifyPdfOrders,
);

router.get(
  "/previous-order-check",
  authenticate,
  requirePermission("orders", "view"),
  lookupPreviousOrder,
);

router.get(
  "/upload-logs",
  authenticate,
  requireNonViewer,
  requirePermission("uploads", "view"),
  cacheRoute("orders", MEDIUM_CACHE_TTL),
  getUploadLogs,
);

router.get(
  "/edit-logs",
  authenticate,
  requireNonViewer,
  requirePermission("orders", "view"),
  cacheRoute("orders", MEDIUM_CACHE_TTL),
  getOrderEditLogs,
);

router.get(
  "/:id/item-history",
  authenticate,
  requireNonViewer,
  requirePermission("orders", "view"),
  getOrderItemHistory,
);

// List orders (pagination + sorting)
router.get(
  "/",
  authenticate,
  requirePermission("orders", "view"),
  cacheRoute("orders", SHORT_CACHE_TTL),
  getOrders,
);

// List order's brands and vendors
router.get("/brands-and-vendors", authenticate, requirePermission("orders", "view"), cacheRoute("options-v2", MEDIUM_CACHE_TTL), getOrderSummary);
router.get("/shipping-pending", authenticate, requirePermission("orders", "view"), cacheRoute("orders", SHORT_CACHE_TTL), getShippingPending);
router.get("/goods-ready-to-ship", authenticate, requirePermission("orders", "view"), goodsReadyToShip.list);
for (const [format, action] of [["xlsx", "export_excel"], ["pdf", "export_pdf"]]) {
  router.get(
    `/goods-ready-to-ship/export/${format}`,
    authenticate,
    requirePermission("orders", "view"),
    securityLog(action, "goods_ready_to_ship", {
      metadata: (req, res) => ({ filters: req.query, rows: res.locals.exportRowCount }),
    }),
    (req, res) => goodsReadyToShip.exportReport(req, res, format),
  );
}
router.patch(
  "/goods-ready-to-ship/:id",
  authenticate,
  requirePermission("orders", "view"),
  requireShipmentEditAccess(),
  invalidateCacheOnSuccess(() => invalidatePatterns(["orders:*"]), { beforeResponse: true }),
  goodsReadyToShip.update,
);
router.get(
  "/shipping-pending/export",
  authenticate,
  requirePermission("orders", "export"),
  securityLog("export_excel", "shipping_pending", {
    metadata: (req) => ({ filters: req.query || {} }),
  }),
  exportShippingPending,
);
router.get("/packed-goods", authenticate, requirePermission("orders", "view"), cacheRoute("orders", SHORT_CACHE_TTL), getPackedGoods);
router.get("/packed-goods/all", authenticate, requirePermission("orders", "view"), cacheRoute("orders", SHORT_CACHE_TTL), getAllPackedGoods);
router.get(
  "/packed-goods/export",
  authenticate,
  requirePermission("orders", "export"),
  securityLog("export_excel", "packed_goods", {
    metadata: (req) => ({ filters: req.query || {} }),
  }),
  exportPackedGoods,
);

//get orders by brand and status
router.get(
  "/brand/:brand/vendor/:vendor/status/:status",
  authenticate,
  requirePermission("orders", "view"),
  cacheRoute("orders", SHORT_CACHE_TTL),
  getOrdersByBrandAndStatus,
);
for (const [suffix, format, action] of [["", "pdf", "export_pdf"], ["/xls", "xls", "export_excel"]]) {
  router.post(
    `/brand/:brand/vendor/:vendor/status/:status/export${suffix}`,
    authenticate,
    requirePermission("orders", "export"),
    securityLog(action, "orders_by_brand", {
      metadata: (req) => ({ filters: req.params, orderIds: req.body?.order_ids }),
    }),
    (req, res) => exportOrdersByBrandAndStatus(req, res, format),
  );
}

// get orders with optional filters via query params
router.get("/filters", authenticate, requirePermission("orders", "view"), cacheRoute("orders", SHORT_CACHE_TTL), getOrdersByFiltersDb);
router.get(
  "/export",
  authenticate,
  requirePermission("orders", "export"),
  securityLog("export_excel", "orders", {
    metadata: (req) => ({ filters: req.query || {} }),
  }),
  exportOrdersDb,
);
router.get(
  "/po-status-report",
  authenticate,
  requirePermission("reports", "view"),
  cacheRoute("reports", MEDIUM_CACHE_TTL),
  getPoStatusReport,
);
router.get(
  "/pending-po-report",
  authenticate,
  requirePermission("reports", "view"),
  cacheRoute("reports", MEDIUM_CACHE_TTL),
  getPendingPoReport,
);
router.get(
  "/delayed-po-report",
  authenticate,
  requirePermission("reports", "view"),
  cacheRoute("reports", MEDIUM_CACHE_TTL),
  getDelayedPoReport,
);
router.get(
  "/upcoming-etd-report",
  authenticate,
  requirePermission("reports", "view"),
  cacheRoute("reports", MEDIUM_CACHE_TTL),
  getUpcomingEtdReport,
);
router.get(
  "/shipping-delay-report",
  authenticate,
  requirePermission("reports", "view"),
  cacheRoute("reports", MEDIUM_CACHE_TTL),
  getShippingDelayReport,
);
router.get(
  "/delayed-po-report/export",
  authenticate,
  requirePermission("reports", "export"),
  securityLog("export_excel", "delayed_po_report", {
    metadata: (req) => ({ filters: req.query || {} }),
  }),
  exportDelayedPoReport,
);
router.get(
  "/pending-po-report/export",
  authenticate,
  requirePermission("reports", "export"),
  securityLog("export_excel", "pending_po_report", {
    metadata: (req) => ({ filters: req.query || {} }),
  }),
  exportPendingPoReport,
);
router.get(
  "/upcoming-etd-report/export",
  authenticate,
  requirePermission("reports", "export"),
  securityLog("export_excel", "upcoming_etd_report", {
    metadata: (req) => ({ filters: req.query || {} }),
  }),
  exportUpcomingEtdReport,
);
router.get(
  "/shipping-delay-report/export",
  authenticate,
  requirePermission("reports", "export"),
  securityLog("export_excel", "shipping_delay_report", {
    metadata: (req) => ({ filters: req.query || {} }),
  }),
  exportShippingDelayReport,
);
router.get("/revised-etd-history", authenticate, requirePermission("orders", "view"), cacheRoute("orders", SHORT_CACHE_TTL), getRevisedEtdHistory);

// List shipped/partially shipped/inspection-done items with latest shipment details
router.get(
  "/containers",
  authenticate,
  requirePermission("containers", "view"),
  (req, res, next) => {
    if (req.query.include_eudr_status !== "true") return cacheContainers(req, res, next);
    res.set("Cache-Control", "private, no-store");
    return next();
  },
  getContainersDb,
);

router.get(
  "/containers/export",
  authenticate,
  requirePermission("containers", "view"),
  securityLog("export_excel", "containers", {
    metadata: (req) => ({ filters: req.query || {} }),
  }),
  exportContainersDb,
);

router.get(
  "/containers/export/pdf",
  authenticate,
  requirePermission("containers", "view"),
  securityLog("export_pdf", "containers", {
    metadata: (req) => ({ filters: req.query || {} }),
  }),
  exportFilteredContainerReport,
);

router.get(
  "/containers/weekly-report",
  authenticate,
  requirePermission("containers", "view"),
  securityLog("export_pdf", "containers", {
    metadata: (req) => ({ date: req.query.date }),
  }),
  exportWeeklyContainerReport,
);

router.patch(
  "/containers/update",
  authenticate,
  requireShipmentEditAccess("containers"),
  invalidateOrdersOnSuccess,
  upload.containerDocumentsUpload,
  updateContainer,
);

router.post(
  "/containers/documents",
  authenticate,
  requireShipmentEditAccess("containers"),
  invalidateOrdersOnSuccess,
  upload.containerDocumentsUpload,
  uploadContainerDocuments,
);

router.get(
  "/containers/documents/:id/:kind/:key",
  authenticate,
  requirePermission("containers", "view"),
  downloadContainerDocument,
);

router.get(
  "/shipments/export",
  authenticate,
  requirePermission("shipments", "export"),
  securityLog("export_excel", "shipments", {
    metadata: (req) => ({ filters: req.query || {} }),
  }),
  exportShipmentsDb,
);

router.get(
  "/shipments",
  authenticate,
  requirePermission("shipments", "view"),
  cacheRoute("orders", SHORT_CACHE_TTL),
  getShipmentsDb,
);

router.get("/shipments/timber-cft/:itemCode", authenticate, requirePermission("orders", "edit"), getShipmentTimberCft);

router.patch(
  "/shipments/check",
  authenticate,
  requireShipmentEditAccess("shipments"),
  invalidateOrdersOnSuccess,
  checkShipmentRows,
);

// Finalize shipping / add shipment entry
router.patch(
  "/edit-order/:id",
  authenticate,
  requireShipmentEditAccess("orders"),
  invalidateOrdersOnSuccess,
  editOrder,
);

router.patch(
  "/bulk-revised-etd",
  authenticate,
  requirePermission("orders", "edit"),
  invalidateOrdersOnSuccess,
  bulkUpdateRevisedEtd,
);

router.patch(
  "/edit-complete-order/:id",
  authenticate,
  requirePermission("orders", "edit"),
  invalidateOrdersOnSuccess,
  editCompleteOrder,
);

router.patch(
  "/archive-order/:id",
  authenticate,
  requirePermission("orders", "delete"),
  securityLog("archive", "order"),
  invalidateOrdersOnSuccess,
  archiveOrder,
);

router.patch(
  "/unarchive-order/:id",
  authenticate,
  requirePermission("orders", "edit"),
  securityLog("unarchive", "order"),
  invalidateOrdersOnSuccess,
  unarchiveOrder,
);

router.get(
  "/archived",
  authenticate,
  requirePermission("orders", "view"),
  cacheRoute("orders", SHORT_CACHE_TTL),
  getArchivedOrders,
);

router.post(
  "/sync-zero-quantity-archive",
  authenticate,
  requirePermission("orders", "sync"),
  invalidateOrdersOnSuccess,
  syncZeroQuantityOrdersArchive,
);

router.patch(
  "/finalize-order/:id",
  authenticate,
  requirePermission("orders", "edit"),
  invalidateOrdersOnSuccess,
  finalizeOrder,
);

router.get("/etd-calendar", authenticate, requirePermission("dashboard", "view"), cacheRoute("dashboard", SHORT_CACHE_TTL), getEtdCalendarOrders);
router.get("/today-etd-orders", authenticate, requirePermission("dashboard", "view"), cacheRoute("dashboard", SHORT_CACHE_TTL), getTodayEtdOrdersByBrand);

// Get vendor summary by brand
router.get("/:brand/vendor-summary", authenticate, requirePermission("dashboard", "view"), cacheRoute("dashboard", SHORT_CACHE_TTL), getVendorSummaryByBrand);
router.get("/:brand/today-etd-orders", authenticate, requirePermission("dashboard", "view"), cacheRoute("dashboard", SHORT_CACHE_TTL), getTodayEtdOrdersByBrand);

// Get order by ID
router.get("/order-by-id/:id", authenticate, requirePermission("orders", "view"), cacheRoute("orders", SHORT_CACHE_TTL), getOrderById);

router.post(
  "/recalculate-total-po-cbm",
  authenticate,
  requirePermission("orders", "sync"),
  invalidateOrdersOnSuccess,
  recalculateTotalPoCbm,
);

// Resync the calendar
router.post(
  "/re-sync",
  authenticate,
  requirePermission("calendar", "sync"),
  invalidateOrdersOnSuccess,
  reSync,
);

module.exports = router;
