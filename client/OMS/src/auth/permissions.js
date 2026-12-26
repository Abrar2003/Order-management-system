export const ROLE_LABELS = Object.freeze({
  admin: "Admin",
  super_admin: "Super Admin",
  manager: "Manager",
  product_manager: "Product Manager",
  inspection_manager: "Inspection Manager",
  qc: "QC",
  dev: "Dev",
  user: "User",
  viewer: "Viewer",
});

export const USER_ROLE_OPTIONS = Object.freeze([
  { value: "admin", label: ROLE_LABELS.admin },
  { value: "super_admin", label: ROLE_LABELS.super_admin },
  { value: "manager", label: ROLE_LABELS.manager },
  { value: "product_manager", label: ROLE_LABELS.product_manager },
  { value: "inspection_manager", label: ROLE_LABELS.inspection_manager },
  { value: "qc", label: ROLE_LABELS.qc },
  { value: "dev", label: ROLE_LABELS.dev },
  { value: "user", label: ROLE_LABELS.user },
  { value: "viewer", label: ROLE_LABELS.viewer },
]);

const ROLE_ALIASES = Object.freeze({
  admin: "admin",
  super_admin: "super_admin",
  "super admin": "super_admin",
  manager: "manager",
  product_manager: "product_manager",
  "product manager": "product_manager",
  "product manger": "product_manager",
  inspection_manager: "inspection_manager",
  "inspection manager": "inspection_manager",
  "inspection manger": "inspection_manager",
  operation_manager: "inspection_manager",
  "operation manager": "inspection_manager",
  "operation manger": "inspection_manager",
  qc: "qc",
  dev: "dev",
  user: "user",
  viewer: "viewer",
});

export const normalizeUserRole = (role) => {
  const normalized = String(role || "")
    .trim()
    .toLowerCase();
  if (!normalized) return "";

  const normalizedKey = normalized.replace(/[\s-]+/g, "_");
  return ROLE_ALIASES[normalized] || ROLE_ALIASES[normalizedKey] || normalizedKey;
};

export const isViewOnlyUserRole = (role) =>
  ["user", "viewer"].includes(normalizeUserRole(role));

export const isViewOnlyUser = (user) => isViewOnlyUserRole(user?.role);

export const isViewerRole = (role) => normalizeUserRole(role) === "viewer";

export const isQcOnlyUserRole = (role) =>
  normalizeUserRole(role) === "qc";

export const isStrictAdminRole = (role) =>
  ["admin", "super_admin"].includes(normalizeUserRole(role));

export const isAdminLikeRole = (role) =>
  ["admin", "super_admin", "manager", "product_manager", "inspection_manager"].includes(
    normalizeUserRole(role),
  );

export const isManagerLikeRole = (role) =>
  isAdminLikeRole(role)
  || ["manager", "product_manager", "inspection_manager"].includes(normalizeUserRole(role));

export const hasShipmentPrivilegeRole = (role) =>
  isManagerLikeRole(role) || normalizeUserRole(role) === "dev";

export const hasShipmentEditRole = (role) =>
  ["admin", "super_admin", "inspection_manager"].includes(normalizeUserRole(role));

export const isQcAllowedPagePath = (path = "") => {
  const pathname = String(path || "").trim().split(/[?#]/)[0] || "/";
  if (pathname === "/qc") return true;
  if (pathname === "/goods-ready-to-ship") return true;
  if (pathname === "/items") return true;
  if (/^\/items\/[^/]+\/details$/.test(pathname)) return true;
  if (pathname === "/employee-report") return true;
  if (pathname === "/item-files") return true;
  if (pathname === "/reports/inspectors") return true;
  if (/^\/qc\/[^/]+$/.test(pathname)) return true;
  if (/^\/qc\/[^/]+\/inspection-report$/.test(pathname)) return true;
  return false;
};
