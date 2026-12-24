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
  updateUserRole,
  updateRolePermissions,
} = require("../controllers/permission.controller");

const router = express.Router();

router.get("/me", auth, getMyPermissions);

router.use(auth, requireAdminOnlyPermissionManagement);

router.get("/", getPermissions);
router.get("/users/access", getUserDataAccessSettings);
router.patch("/users/:userId/access", updateUserDataAccessSettings);
router.patch(
  "/users/:userId/role",
  requirePermission("users", "edit"),
  securityLog("role_change", "user", {
    resourceId: (req) => req.params.userId,
    metadata: (_req, res) => res.locals.userRoleChange,
  }),
  updateUserRole,
);
router.delete(
  "/users/:userId",
  requirePermission("users", "delete"),
  securityLog("delete", "user", { resourceId: (req) => req.params.userId }),
  deleteUserAccount,
);
router.patch("/:role", updateRolePermissions);
router.post("/reset/:role", resetRolePermissionDefaults);

module.exports = router;
