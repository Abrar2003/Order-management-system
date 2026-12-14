const express = require("express");
const upload = require("../config/multer.config");
const shipmentDocuments = require("../controllers/shipmentDocuments.controller");
const auth = require("../middlewares/auth.middleware");
const { invalidateCacheOnSuccess } = require("../middlewares/cache.middleware");
const { invalidateOrderCaches } = require("../services/cacheInvalidation.service");
const {
  requirePermission,
  requirePermissionOrRoles,
} = require("../middlewares/permission.middleware");
const {
  getSamples,
  createSample,
  updateSample,
  finalizeSampleShipment,
  getShippedSamples,
  uploadSampleFile,
  convertToItem,
} = require("../controllers/sample.controller");

const router = express.Router();
const invalidateShippingOnSuccess = invalidateCacheOnSuccess(invalidateOrderCaches);
const SAMPLE_MUTATION_ROLE_KEYS = [
  "admin",
  "super_admin",
  "inspection_manager",
  "product_manager",
];

router.get(
  "/",
  auth,
  requirePermission("samples", "view"),
  getSamples,
);

router.get(
  "/shipped",
  auth,
  requirePermission("samples", "view"),
  getShippedSamples,
);

router.post(
  "/",
  auth,
  requirePermissionOrRoles("samples", "create", SAMPLE_MUTATION_ROLE_KEYS),
  createSample,
);

router.post(
  "/bulk-shipment",
  auth,
  requirePermissionOrRoles("samples", "create", SAMPLE_MUTATION_ROLE_KEYS),
  shipmentDocuments.requireDocuments({ newSample: true }),
  invalidateShippingOnSuccess,
  createSample,
);

router.patch(
  "/:id",
  auth,
  requirePermissionOrRoles("samples", "edit", SAMPLE_MUTATION_ROLE_KEYS),
  updateSample,
);

router.patch(
  "/:id/finalize-shipment",
  auth,
  requirePermissionOrRoles("samples", "edit", SAMPLE_MUTATION_ROLE_KEYS),
  finalizeSampleShipment,
);

router.patch(
  "/:id/finalize-shipment/bulk",
  auth,
  requirePermissionOrRoles("samples", "edit", SAMPLE_MUTATION_ROLE_KEYS),
  shipmentDocuments.requireDocuments(),
  invalidateShippingOnSuccess,
  finalizeSampleShipment,
);

router.post(
  "/:id/files",
  auth,
  requirePermissionOrRoles("samples", "edit", SAMPLE_MUTATION_ROLE_KEYS),
  requirePermission("images_documents", "upload"),
  upload.safeSingle("file"),
  uploadSampleFile,
);

router.post(
  "/:id/convert-to-item",
  auth,
  requirePermissionOrRoles("samples", "edit", SAMPLE_MUTATION_ROLE_KEYS),
  requirePermission("items", "create"),
  convertToItem,
);

module.exports = router;
