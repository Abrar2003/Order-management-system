const express = require("express");
const auth = require("../middlewares/auth.middleware");
const {
  requireAdminOnlyPermissionManagement,
  requirePermission,
} = require("../middlewares/permission.middleware");
const { securityLog } = require("../middlewares/securityActivityLogger");
const {
  deleteUserAccount,
  getMyPermissions,
  getPermissions,
  getUserDataAccessSettings,
  resetRolePermissionDefaults,
  updateUserDataAccessSettings,
  updateRolePermissions,
} = require("../controllers/permission.controller");

const router = express.Router();

router.get("/me", auth, getMyPermissions);

router.use(auth, requireAdminOnlyPermissionManagement);

router.get("/", getPermissions);
router.get("/users/access", getUserDataAccessSettings);
router.patch("/users/:userId/access", updateUserDataAccessSettings);
router.delete(
  "/users/:userId",
  requirePermission("users", "delete"),
  securityLog("delete", "user", { resourceId: (req) => req.params.userId }),
  deleteUserAccount,
);
router.patch("/:role", updateRolePermissions);
router.post("/reset/:role", resetRolePermissionDefaults);

module.exports = router;
