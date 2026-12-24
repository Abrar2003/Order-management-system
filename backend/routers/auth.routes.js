const express = require("express");
const {
  signup,
  signin,
  refresh,
  logout,
  me,
  updateBrandScope,
  getUsers,
  changePassword,
  forceChangeUserPassword,
} = require("../controllers/auth.controller");
const auth = require("../middlewares/auth.middleware");
const { requirePermission } = require("../middlewares/permission.middleware");
const createRateLimiter = require("../middlewares/rateLimit.middleware");
const { securityLog } = require("../middlewares/securityActivityLogger");

const router = express.Router();
const authRateLimit = createRateLimiter({
  keyPrefix: "auth",
  maxRequests: process.env.AUTH_RATE_LIMIT_MAX_REQUESTS || 20,
  windowMs: process.env.AUTH_RATE_LIMIT_WINDOW_MS || 15 * 60 * 1000,
  message: "Too many authentication attempts. Please try again later.",
});

router.post("/signup", authRateLimit, signup);
router.post("/signin", authRateLimit, signin);
router.post("/refresh", authRateLimit, refresh);
router.post("/logout", logout);
router.get("/me", auth, me);
router.post("/brand-scope", auth, updateBrandScope);
router.patch("/change-password", auth, changePassword);
router.patch(
  "/force-change-password",
  authRateLimit,
  auth,
  requirePermission("users", "manage"),
  securityLog("password_reset", "user", { resourceId: (_req, res) => res.locals.passwordResetUserId }),
  forceChangeUserPassword,
);
router.get(
  "/",
  auth,
  requirePermission("users", "view"),
  getUsers
);

module.exports = router;
