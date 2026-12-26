import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { logout, getUserFromToken } from "../auth/auth.service";
import UploadOrdersModal from "./UploadOrdersModal";
import RectifyPdfModal from "./RectifyPdfModal";
import AllocateLabelsModal from "./AllocateLabelsModal";
import ChangePasswordModal from "./ChangePasswordModal";
import CheckLabelsModal from "./CheckLabelsModal";
import {
  buildItemFilesPagePath,
  ITEM_FILE_NAV_OPTIONS,
  ITEM_FILE_OPTIONS,
  SHIPPING_MARKS_SUB_OPTIONS,
} from "../constants/itemFiles";
import NotificationBell from "../notifications/NotificationBell";
import {
  isManagerLikeRole,
  isQcOnlyUserRole,
  isViewerRole,
  isStrictAdminRole,
  normalizeUserRole,
} from "../auth/permissions";
import { usePermissions } from "../auth/PermissionContext";
import "../App.css";

const routeMenuItem = (key, label, path) => ({
  key,
  label,
  kind: "route",
  path,
});

const actionMenuItem = (key, label, action, tone = "default") => ({
  key,
  label,
  kind: "action",
  action,
  tone,
});

const groupMenuItem = (key, label, items) => ({
  key,
  label,
  kind: "group",
  items: Array.isArray(items) ? items : [],
});

const sortEntriesByLabel = (entries) =>
  [...entries].sort((left, right) =>
    String(left?.label || "").localeCompare(String(right?.label || ""), undefined, {
      sensitivity: "base",
    })
  );

const ITEM_DOC_FILE_TYPES = new Set([
  "pis_file",
  "assembly_file",
  "logistics_ean",
  "mounting_file",
  "packeging_ppt",
]);

const SHIPPING_MARKS_FILE_TYPES = new Set(
  SHIPPING_MARKS_SUB_OPTIONS.map((option) => option.value),
);

const itemFileRouteMenuItem = (option) =>
  routeMenuItem(
    `items-file-${option.value}`,
    option.label,
    buildItemFilesPagePath(option.value),
  );

const Navbar = () => {
  const user = getUserFromToken();
  const role = user?.role;
  const normalizedRole = normalizeUserRole(role);
  const { hasPermission, isAdmin, role: permissionRole } = usePermissions();
  const isVendorAdmin = isStrictAdminRole(permissionRole || role) || isAdmin;

  const navigate = useNavigate();
  const navShellRef = useRef(null);

  const [showUploadExcelModal, setShowUploadExcelModal] = useState(false);
  const [showManualUpdateModal, setShowManualUpdateModal] = useState(false);
  const [showUpdatePdfModal, setShowUpdatePdfModal] = useState(false);
  const [showAllocateModal, setShowAllocateModal] = useState(false);
  const [showCheckLabelsModal, setShowCheckLabelsModal] = useState(false);
  const [showChangePasswordModal, setShowChangePasswordModal] = useState(false);
  const [showMobileMenu, setShowMobileMenu] = useState(false);
  const [openMobileSection, setOpenMobileSection] = useState("");
  const [openMobileGroup, setOpenMobileGroup] = useState("");
  const [openDesktopDropdown, setOpenDesktopDropdown] = useState("");
  const [openDesktopMenuSection, setOpenDesktopMenuSection] = useState("");
  const [openDesktopSubmenu, setOpenDesktopSubmenu] = useState("");

  const getInitialTheme = () => {
    const stored = localStorage.getItem("theme");
    if (stored === "light" || stored === "dark" || stored === "system") {
      return stored;
    }
    return "system";
  };

  const [theme, setTheme] = useState(getInitialTheme);

  const canAccessQc = hasPermission("qc", "view");
  const isQcOnlyRole = isQcOnlyUserRole(normalizedRole);
  const isViewer = isViewerRole(permissionRole || role);
  const canManageOrders =
    hasPermission("orders", "edit") ||
    hasPermission("orders", "create") ||
    hasPermission("uploads", "upload");
  const canViewOrderPages = hasPermission("orders", "view");
  const canManageLabels =
    hasPermission("labels", "manage") || hasPermission("labels", "assign");
  const canCreateUsers = hasPermission("users", "create");
  const canCreateVendors = hasPermission("vendors", "create");
  const canAccessAnalytics = hasPermission("reports", "view");
  const canManageProductDatabase = hasPermission("product_database", "view");
  const canUploadFinish = hasPermission("finishes", "upload");
  const canViewFinishes = hasPermission("finishes", "view") || canUploadFinish;
  const canViewPis = hasPermission("pis", "view");
  const canViewSamples = hasPermission("samples", "view");
  const canAccessOmsAssistant = hasPermission("oms_assistant", "view");

  const closeAllMenus = useCallback(() => {
    setShowMobileMenu(false);
    setOpenMobileSection("");
    setOpenMobileGroup("");
    setOpenDesktopDropdown("");
    setOpenDesktopMenuSection("");
    setOpenDesktopSubmenu("");
  }, []);

  const themeLabel = useMemo(() => {
    if (theme === "system") return "Theme: System";
    if (theme === "dark") return "Theme: Dark";
    return "Theme: Light";
  }, [theme]);

  const toggleTheme = useCallback(() => {
    setTheme((prev) => {
      if (prev === "system") return "light";
      if (prev === "light") return "dark";
      return "system";
    });
  }, []);

  const handleLogout = useCallback(async () => {
    closeAllMenus();
    await logout();
    navigate("/signin");
  }, [closeAllMenus, navigate]);

  const handleNavigate = useCallback(
    (path) => {
      closeAllMenus();
      navigate(path);
    },
    [closeAllMenus, navigate],
  );

  const runMenuAction = useCallback(
    (action) => {
      closeAllMenus();

      if (action === "eudr-v2-launch") {
        const base = import.meta.env.VITE_EUDR_V2_URL || "/eudr-tool/";
        window.location.assign(base.replace(/\/$/, "") + "/api/auth/launch");
        return;
      }
      if (action === "toggle-theme") {
        toggleTheme();
        return;
      }

      if (action === "change-password") {
        setShowChangePasswordModal(true);
        return;
      }

      if (action === "allocate-labels") {
        setShowAllocateModal(true);
        return;
      }

      if (action === "check-labels") {
        setShowCheckLabelsModal(true);
        return;
      }

      if (action === "update-orders-excel") {
        setShowUploadExcelModal(true);
        return;
      }

      if (action === "update-orders-pdf") {
        setShowUpdatePdfModal(true);
        return;
      }

      if (action === "update-orders-manual") {
        setShowManualUpdateModal(true);
        return;
      }

      if (action === "logout") {
        handleLogout();
      }
    },
    [closeAllMenus, handleLogout, toggleTheme],
  );

  const desktopDirectLinks = useMemo(() => {
    if (isQcOnlyRole) {
      return [
        routeMenuItem("qc", "QC", "/qc"),
        ...(canViewOrderPages
          ? [routeMenuItem("goods-ready-to-ship", "Goods Ready to Ship", "/goods-ready-to-ship")]
          : []),
        ...(canAccessOmsAssistant
          ? [routeMenuItem("oms-assistant", "OMS Assistant", "/oms-assistant")]
          : []),
        routeMenuItem("inspector-reports", "Inspections Report", "/reports/inspectors"),
      ];
    }

    const links = [];

    if (canAccessOmsAssistant) {
      links.push(
        routeMenuItem("oms-assistant", "OMS Assistant", "/oms-assistant"),
      );
    }

    if (canAccessQc) {
      links.push(
        routeMenuItem("qc", "QC", "/qc"),
      );
    }

    if (hasPermission("shipments", "view")) {
      links.push(routeMenuItem("shipments", "Shipments", "/shipments"));
    }

    if (hasPermission("containers", "view")) {
      links.push(routeMenuItem("containers", "Containers", "/containers"));
    }

    if (isVendorAdmin) {
      links.push(routeMenuItem("vendors", "Vendors", "/vendors"));
    }

    return links;
  }, [
    canAccessOmsAssistant,
    canAccessQc,
    canViewOrderPages,
    hasPermission,
    isQcOnlyRole,
    isVendorAdmin,
    permissionRole,
  ]);

  const generalMenuItems = useMemo(
    () => (isQcOnlyRole ? [] : [routeMenuItem("home", "Home", "/")]),
    [isQcOnlyRole],
  );

  const itemMenuItems = useMemo(() => {
    if (isQcOnlyRole) {
      return [
        ...(hasPermission("items", "view") ? [routeMenuItem("items-all", "View Items", "/items")] : []),
        groupMenuItem("qc-file-approvals", "File Approvals", [
          routeMenuItem("qc-cad-approval", "AutoCAD Approval", "/item-files?file_type=cad_file&country=India"),
          routeMenuItem("qc-assembly-approval", "Assembly Approval", "/item-files?file_type=assembly_file&country=India"),
          routeMenuItem("qc-mounting-approval", "Mounting Approval", "/item-files?file_type=mounting_file&country=India"),
        ]),
      ];
    }
    if (!hasPermission("items", "view")) return [];
    if (isViewer) {
      return [
        routeMenuItem("items-all", "View Items", "/items"),
        routeMenuItem("item-masters", "Item Masters", "/item-masters"),
        routeMenuItem("item-database", "Item Database", "/item-database"),
        routeMenuItem("product-database", "Product Database", "/product-database"),
      ];
    }

    const itemDocMenuItems = ITEM_FILE_NAV_OPTIONS
      .filter((option) => ITEM_DOC_FILE_TYPES.has(option.value))
      .map(itemFileRouteMenuItem);

    const shippingMarksMenuItems = [
      routeMenuItem("shipping-mark-files", "Shipping Mark Files", "/shipping-mark-files"),
      ...SHIPPING_MARKS_SUB_OPTIONS.map(itemFileRouteMenuItem),
    ];

    const otherItemFileMenuItems = ITEM_FILE_NAV_OPTIONS
      .filter(
        (option) =>
          !ITEM_DOC_FILE_TYPES.has(option.value) &&
          !SHIPPING_MARKS_FILE_TYPES.has(option.value),
      )
      .map(itemFileRouteMenuItem);

    return [
      routeMenuItem("items-all", "View Items", "/items"),
      routeMenuItem("item-masters", "Item Masters", "/item-masters"),
      routeMenuItem("item-database", "Item Database", "/item-database"),
      ...otherItemFileMenuItems,
      ...(itemDocMenuItems.length > 0
        ? [groupMenuItem("items-docs", "Item's Docs", itemDocMenuItems)]
        : []),
      ...(shippingMarksMenuItems.length > 0
        ? [groupMenuItem("items-shipping-marks", "Shipping Marks", shippingMarksMenuItems)]
        : []),
    ];
  }, [hasPermission, isQcOnlyRole, isViewer]);

  const itemDetailsMenuItems = useMemo(() => {
    if (isQcOnlyRole || isViewer) return [];

    const items = [];
    if (canViewPis) {
      items.push(
        routeMenuItem("pis", "PIS", "/pis"),
        routeMenuItem("pis-diffs", "PIS Diffs", "/pis-diffs"),
        routeMenuItem("qc-report-mismatch", "Reports mismatch lv 1", "/reports/qc-report-mismatch"),
        routeMenuItem("final-pis-check", "Final PIS Check", "/final-pis-check"),
        ...(canAccessAnalytics ? [
          routeMenuItem("qc-report-mismatch-level-2", "Reports mismatch lv 2", "/reports/qc-report-mismatch-level-2"),
        ] : []),
        routeMenuItem("final-masters", "Final Master", "/final-masters"),
        routeMenuItem("master-vs-pd", "Master vs PD", "/master-vs-pd"),
      );
    }
    if (canAccessAnalytics) {
      items.push(
        routeMenuItem(
          "pis-inspection-master-comparison",
          "PIS Inspection & Master Mismatch",
          "/reports/pis-inspection-master-comparison",
        ),
      );
      if (!canViewPis) {
        items.push(routeMenuItem("qc-report-mismatch", "Reports mismatch lv 1", "/reports/qc-report-mismatch"));
      }
    }
    return items;
  }, [canAccessAnalytics, canViewPis, isQcOnlyRole, isViewer]);

  const orderMenuItems = useMemo(() => {
    if (!canViewOrderPages || isQcOnlyRole) return [];

    return [
      routeMenuItem("all-orders", "All Orders", "/all-orders"),
      routeMenuItem("open-orders", "Open Orders", "/open-orders"),
      routeMenuItem("inspected-orders", "Inspected Orders", "/inspected-orders"),
      routeMenuItem("goods-ready-to-ship", "Goods Ready to Ship", "/goods-ready-to-ship"),
      routeMenuItem("shipped-orders", "Shipped Orders", "/shipped-orders"),
    ];
  }, [canViewOrderPages, isQcOnlyRole]);

  const reportMenuItems = useMemo(() => {
    const inspectionReports = [
      routeMenuItem("daily-reports", "Daily Inspection Report", "/daily-reports"),
      routeMenuItem("weekly-summary", "Weekly Order Summary", "/summary/weekly"),
      routeMenuItem("daily-summary", "Daily Summary", "/summary/daily"),
    ];

    if (!hasPermission("reports", "view")) return [];

    const employeeReport = routeMenuItem("employee-report", "Employee Report", "/employee-report");
    if (isQcOnlyRole) {
      return [groupMenuItem("performance-reports", "Performance Reports", [employeeReport])];
    }

    const performanceReports = [
      employeeReport,
      routeMenuItem("inspector-reports", "Inspector Performance Report", "/reports/inspectors"),
      routeMenuItem("vendor-performance-report", "Detailed Vendor Performance Report", "/reports/vendor-performance"),
      routeMenuItem("vendor-reports", "Vendor Performance Report", "/reports/vendors"),
      ...(isVendorAdmin ? [routeMenuItem("vendor-details", "Vendor Details", "/vendors")] : []),
      routeMenuItem(
        "vendor-wise-qa",
        "Vendor Wise QA Performance Report",
        "/reports/vendor-wise-qa",
      ),
    ];

    const orderReports = [
      routeMenuItem("daily-shipments", "Daily Shipment Report", "/reports/daily-shipments"),
      routeMenuItem("delayed-pos", "Delayed PO", "/reports/delayed-pos"),
      routeMenuItem("upcoming-etd", "Upcoming ETD", "/reports/upcoming-etd"),
      routeMenuItem("shipping-delay", "Shipping Delay", "/reports/shipping-delay"),
      routeMenuItem("po-status", "PO Status", "/reports/po-status"),
      routeMenuItem("pending-po", "Pending PO", "/reports/pending-po"),
      routeMenuItem(
        "monthly-shipments",
        "Monthly Shipments Reports",
        "/reports/monthly-shipments",
      ),
      routeMenuItem("shipping-pending", "Shipping Pending", "/shipping-pending"),
      routeMenuItem("packed-goods", "Packed Goods", "/packed-goods"),
      routeMenuItem("weekly-packed-goods", "Weekly Packed Goods", "/weekly-packed-goods"),
      routeMenuItem("archived-orders", "Archived", "/archived-orders"),
    ];

    const otherReports = [
      ...(canAccessAnalytics
        ? [routeMenuItem("product-analytics", "Product Analytics", "/reports/product-analytics")]
        : []),
      ...(canManageLabels
        ? [actionMenuItem("check-labels", "Check Labels", "check-labels")]
        : []),
      routeMenuItem("claims", "Claims", "/reports/claims"),
      routeMenuItem("claim-comparison", "Claim Comparison", "/reports/claim-comparison"),
      routeMenuItem("inspected-items-report", "Inspected Items Report", "/reports/inspected-items"),
      routeMenuItem("samples", "Shipped Samples", "/shipped-samples"),
      routeMenuItem("common-errors", "Common Errors", "/reports/common-errors"),
      ...(hasPermission("complaints", "view") && isManagerLikeRole(permissionRole)
        ? [routeMenuItem("complaints", "Complains", "/complaints")]
        : []),
    ];

    return [
      groupMenuItem("inspection-reports", "Inspection Reports", inspectionReports),
      groupMenuItem("performance-reports", "Performance Reports", performanceReports),
      groupMenuItem("order-reports", "Order Reports", orderReports),
      groupMenuItem("other-reports", "Other Reports", otherReports),
    ].filter((group) => Array.isArray(group.items) && group.items.length > 0);
  }, [canAccessAnalytics, canManageLabels, hasPermission, isQcOnlyRole]);

  const processMenuItems = useMemo(() => {
    if (isQcOnlyRole || isViewer) return [];

    const items = [];

    if (hasPermission("qc", "assign")) {
      items.push(routeMenuItem("align-inspectors", "Align Inspectors", "/align-inspectors"));
    }

    if (canViewSamples) {
      items.push(
        routeMenuItem("samples", "Samples", "/samples"),
      );
    }

    if (hasPermission("containers", "edit") || hasPermission("containers", "manage")) {
      items.push(routeMenuItem("bulk-shipping", "Bulk Shipping", "/container"));
    }

    if (canManageLabels) {
      items.push(actionMenuItem("allocate-labels", "Allocate Labels", "allocate-labels"));
    }

    return items;
  }, [canManageLabels, canViewSamples, hasPermission, isQcOnlyRole, isViewer]);

  const uploadOrdersMenuItems = useMemo(() => {
    if (!canManageOrders || isQcOnlyRole) return [];

    return [
      actionMenuItem(
        "update-orders-excel",
        "Upload Orders by Excel",
        "update-orders-excel",
      ),
      actionMenuItem(
        "update-orders-pdf",
        "Upload Orders by PDF",
        "update-orders-pdf",
      ),
      actionMenuItem(
        "update-orders-manual",
        "Upload Orders Manually",
        "update-orders-manual",
      ),
    ];
  }, [canManageOrders, isQcOnlyRole]);

  const updateOrdersMenuItems = useMemo(() => {
    if (isQcOnlyRole || isViewer) return [];

    const items = [];

    if (canManageProductDatabase) {
      items.push(
        routeMenuItem("product-database", "Product Database", "/product-database"),
      );
    }

    if (canViewFinishes) {
      items.push(routeMenuItem("finishes", "Finishes", "/finishes"));
    }

    if (hasPermission("containers", "edit") || hasPermission("containers", "manage")) {
      items.push(routeMenuItem("bulk-shipping", "Bulk Shipping", "/container"));
    }

    if (canManageLabels) {
      items.push(actionMenuItem("allocate-labels", "Allocate Labels", "allocate-labels"));
    }

    return items;
  }, [canManageProductDatabase, canViewFinishes, isQcOnlyRole, isViewer]);

  const uploadAddMenuItems = useMemo(() => {
    if (isQcOnlyRole || isViewer) return [];

    const items = [];

    if (canUploadFinish) {
      items.push(routeMenuItem("upload-finish", "Upload Finish", "/pis?open_finish=1"));
    }

    if (uploadOrdersMenuItems.length > 0) {
      items.push(groupMenuItem("upload-orders", "Upload Orders", uploadOrdersMenuItems));
    }

    const mainItemFileOptions = ITEM_FILE_OPTIONS.filter(
      (option) => option.value !== "shipping_marks"
    );
    items.push(
      ...mainItemFileOptions.map((option) =>
        routeMenuItem(
          `items-file-${option.value}`,
          option.label,
          buildItemFilesPagePath(option.value),
        )
      )
    );

    const shippingMarksMenuItems = SHIPPING_MARKS_SUB_OPTIONS.map((option) =>
      routeMenuItem(
        `items-file-${option.value}`,
        option.label,
        buildItemFilesPagePath(option.value),
      )
    );

    shippingMarksMenuItems.unshift(
      routeMenuItem("shipping-mark-files", "Shipping Mark Files", "/shipping-mark-files"),
    );
    items.push(groupMenuItem("shipping-marks-group", "Shipping Marks", shippingMarksMenuItems));

    return sortEntriesByLabel(items);
  }, [
    canUploadFinish,
    canViewPis,
    isQcOnlyRole,
    isViewer,
    uploadOrdersMenuItems,
  ]);

  const logMenuItems = useMemo(() => {
    if (
      (!canViewOrderPages && !canViewPis && !canManageProductDatabase) ||
      isQcOnlyRole ||
      isViewer
    ) {
      return [];
    }

    const items = [];
    if (canViewOrderPages) {
      items.push(
        routeMenuItem("upload-logs", "Upload Logs", "/upload-logs"),
        routeMenuItem("order-edit-logs", "Order Edit Logs", "/order-edit-logs"),
      );
    }
    if (canViewPis || canManageProductDatabase) {
      items.push(routeMenuItem("pis-update-logs", "PIS Update Logs", "/pis-update-logs"));
    }
    return items;
  }, [canManageProductDatabase, canViewOrderPages, canViewPis, isQcOnlyRole, isViewer]);

  const settingsMenuItems = useMemo(
    () => {
      const items = [];
      if (hasPermission("eudr", "view")) items.push(actionMenuItem("eudr-v2", "Open EUDR", "eudr-v2-launch"));
      if (isStrictAdminRole(permissionRole || role) && hasPermission("settings", "manage")) items.push(routeMenuItem("wood-species", "Wood Species", "/settings/wood-species"));

      if (canCreateUsers) {
        items.push(routeMenuItem("create-users", "Create User", "/users/new"));
      }

      if (isVendorAdmin) {
        items.push(routeMenuItem("vendor-details", "Vendor Details", "/vendors"));
      }

      if (canCreateVendors) {
        items.push(routeMenuItem("create-vendors", "Create Vendor", "/vendors/new"));
      }

      if (hasPermission("product_type_templates", "view") && isManagerLikeRole(permissionRole)) {
        items.push(
          routeMenuItem(
            "product-type-templates",
            "Product Type Templates",
            "/settings/product-type-templates",
          ),
        );
      }

      if (canAccessQc && isManagerLikeRole(permissionRole || role)) {
        items.push(routeMenuItem("tests", "Tests", "/tests"));
      }

      if (isAdmin) {
        items.push(
          routeMenuItem("permission-management", "Rights Management", "/settings/permissions"),
          routeMenuItem("employee-management", "Employee Management", "/settings/employee-management"),
        );
      }

      if (isStrictAdminRole(permissionRole || role)) {
        items.push(routeMenuItem("security-monitoring", "Security Monitoring", "/security"));
      }

      items.push(
        actionMenuItem("theme", themeLabel, "toggle-theme"),
        actionMenuItem("change-password", "Change Password", "change-password"),
        actionMenuItem("logout", "Logout", "logout", "danger"),
      );

      return items;
    },
    [canAccessQc, canCreateUsers, canCreateVendors, hasPermission, isAdmin, permissionRole, role, themeLabel],
  );

  const menuSections = useMemo(
    () =>
      [
        { key: "items", label: "Items", items: itemMenuItems },
        { key: "item-details", label: "Item Details", items: itemDetailsMenuItems },
        { key: "orders", label: "Orders", items: orderMenuItems },
        { key: "reports", label: "Reports", items: reportMenuItems },
        { key: "process", label: "Process", items: processMenuItems },
        { key: "update-orders", label: "Update", items: updateOrdersMenuItems },
        { key: "upload-add", label: "Upload", items: uploadAddMenuItems },
        { key: "logs", label: "Logs", items: logMenuItems },
        { key: "settings", label: "Settings", items: settingsMenuItems },
      ].filter((section) => Array.isArray(section.items) && section.items.length > 0),
    [
      itemMenuItems,
      itemDetailsMenuItems,
      logMenuItems,
      orderMenuItems,
      processMenuItems,
      reportMenuItems,
      settingsMenuItems,
      updateOrdersMenuItems,
      uploadAddMenuItems,
    ],
  );

  const desktopPrimaryDropdownSections = useMemo(
    () =>
      menuSections.filter(
        (section) =>
          section.key === "items" ||
          section.key === "item-details" ||
          section.key === "orders" ||
          section.key === "reports" ||
          section.key === "process" ||
          section.key === "update-orders" ||
          section.key === "upload-add",
      ),
    [menuSections],
  );

  const desktopQuickLinkEntries = useMemo(() => {
    const directLinks = desktopDirectLinks.map((item) => ({
      kind: "route",
      key: item.key,
      label: item.label,
      item,
    }));

    const dropdownSections = desktopPrimaryDropdownSections.map((section) => ({
      kind: "section",
      key: section.key,
      label: section.label,
      section,
    }));

    return sortEntriesByLabel([...directLinks, ...dropdownSections]);
  }, [desktopDirectLinks, desktopPrimaryDropdownSections]);

  const desktopOverflowSections = useMemo(
    () =>
      menuSections.filter(
        (section) =>
          section.key !== "items" &&
          section.key !== "item-details" &&
          section.key !== "orders" &&
          section.key !== "reports" &&
          section.key !== "process" &&
          section.key !== "update-orders" &&
          section.key !== "upload-add",
      ),
    [menuSections],
  );

  useEffect(() => {
    if (theme === "system") {
      delete document.documentElement.dataset.theme;
    } else {
      document.documentElement.dataset.theme = theme;
    }
    localStorage.setItem("theme", theme);
  }, [theme]);

  useEffect(() => {
    const handleClickOutside = (event) => {
      if (navShellRef.current && !navShellRef.current.contains(event.target)) {
        closeAllMenus();
      }
    };

    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [closeAllMenus]);

  const toggleMobileSection = (sectionKey) => {
    setOpenMobileSection((prev) => (prev === sectionKey ? "" : sectionKey));
    setOpenMobileGroup("");
  };

  const toggleDesktopDropdown = (sectionKey) => {
    setOpenDesktopDropdown((prev) => (prev === sectionKey ? "" : sectionKey));
    setShowMobileMenu(false);
    setOpenMobileSection("");
    setOpenMobileGroup("");
    setOpenDesktopMenuSection("");
    setOpenDesktopSubmenu("");
  };

  const toggleDesktopMenuSection = (sectionKey) => {
    setOpenDesktopMenuSection((prev) => (prev === sectionKey ? "" : sectionKey));
  };

  const toggleMobileGroup = (groupKey) => {
    setOpenMobileGroup((prev) => (prev === groupKey ? "" : groupKey));
  };

  const toggleDesktopSubmenu = (groupKey) => {
    setOpenDesktopSubmenu((prev) => (prev === groupKey ? "" : groupKey));
  };

  const renderMenuItem = (item, className = "") => {
    const buttonClassName = [
      "list-group-item",
      "list-group-item-action",
      "text-start",
      item.tone === "danger" ? "text-danger" : "",
      className,
    ]
      .filter(Boolean)
      .join(" ");

    const handleSelect =
      item.kind === "route"
        ? () => handleNavigate(item.path)
        : () => runMenuAction(item.action);

    return (
      <button
        key={item.key}
        type="button"
        className={buttonClassName}
        onClick={handleSelect}
      >
        {item.label}
      </button>
    );
  };

  const renderMobileMenuEntry = (item, parentKey = "") => {
    if (item.kind !== "group") {
      return renderMenuItem(item, parentKey ? "ps-4" : "");
    }

    const groupKey = `${parentKey}${item.key}`;
    return (
      <div key={groupKey}>
        <button
          type="button"
          className="list-group-item list-group-item-action text-start d-flex justify-content-between align-items-center"
          aria-expanded={openMobileGroup === groupKey}
          onClick={() => toggleMobileGroup(groupKey)}
        >
          <span>{item.label}</span>
          <span className="small text-secondary">
            {openMobileGroup === groupKey ? "Hide" : "Show"}
          </span>
        </button>
        {openMobileGroup === groupKey &&
          item.items.map((childItem) => renderMobileMenuEntry(childItem, `${groupKey}:`))}
      </div>
    );
  };

  const renderDesktopDropdownEntry = (item, sectionKey = "") => {
    if (item.kind !== "group") {
      return renderMenuItem(item);
    }

    const submenuKey = `${sectionKey}:${item.key}`;
    const isSubmenuOpen = openDesktopSubmenu === submenuKey;
    const opensOnHover =
      sectionKey === "reports" ||
      sectionKey === "upload-add" ||
      sectionKey === "items";

    return (
      <div
        key={submenuKey}
        className="position-relative"
        onMouseEnter={
          opensOnHover ? () => setOpenDesktopSubmenu(submenuKey) : undefined
        }
        onMouseLeave={
          opensOnHover
            ? () =>
                setOpenDesktopSubmenu((prev) => (prev === submenuKey ? "" : prev))
            : undefined
        }
      >
        <button
          type="button"
          className={`list-group-item list-group-item-action text-start d-flex justify-content-between align-items-center ${isSubmenuOpen ? "active" : ""}`}
          aria-expanded={isSubmenuOpen}
          onClick={() => toggleDesktopSubmenu(submenuKey)}
        >
          <span>{item.label}</span>
          <span className="small">{isSubmenuOpen ? "\u203A" : "\u203A"}</span>
        </button>
        {isSubmenuOpen && (
          <div className="card om-main-menu-dropdown om-main-menu-subdropdown shadow-sm">
            <div className="list-group list-group-flush">
              {item.items.map((childItem) => renderMenuItem(childItem))}
            </div>
          </div>
        )}
      </div>
    );
  };

  return (
    <>
      <div className="page-shell pt-3">
        <div className="om-navbar-stack" ref={navShellRef}>
          <nav className="navbar bg-body-tertiary rounded-4 px-3 py-2 om-navbar om-card">
            <div className="container-fluid px-0 d-flex align-items-center gap-2">
              <button
                type="button"
                className="om-nav-brand h5 mb-0 me-2"
                onClick={() => handleNavigate(isQcOnlyRole ? "/qc" : "/")}
              >
                Order Management System
              </button>

              <div className="d-none d-lg-flex ms-auto align-items-center small text-secondary">
                {user?.name || "User"} ({role || "N/A"})
              </div>

              <div className="position-relative d-lg-none ms-auto">
                <button
                  type="button"
                  className="btn btn-outline-primary btn-sm rounded-pill om-hamburger-btn"
                  aria-expanded={showMobileMenu}
                  onClick={() => {
                    setShowMobileMenu((prev) => !prev);
                    setOpenDesktopDropdown("");
                  }}
                  title="Menu"
                >
                  <span aria-hidden="true">&#9776;</span>
                  <span>Menu</span>
                </button>

                {showMobileMenu && (
                  <div className="card om-main-menu-dropdown shadow-sm">
                    <div className="list-group list-group-flush">
                      <div className="list-group-item text-secondary small">
                        {user?.name || "User"} ({role || "N/A"})
                      </div>

                      {generalMenuItems.map((item) => renderMenuItem(item))}

                      {desktopDirectLinks.map((item) => renderMenuItem(item))}

                      {menuSections.map((section) => (
                        <div key={`mobile-section-${section.key}`}>
                          <button
                            type="button"
                            className="list-group-item list-group-item-action text-start d-flex justify-content-between align-items-center"
                            aria-expanded={openMobileSection === section.key}
                            onClick={() => toggleMobileSection(section.key)}
                          >
                            <span>{section.label}</span>
                            <span className="small text-secondary">
                              {openMobileSection === section.key ? "Hide" : "Show"}
                            </span>
                          </button>

                          {openMobileSection === section.key &&
                            section.items.map((item) =>
                              renderMobileMenuEntry(item, `${section.key}:`)
                            )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>
          </nav>

          <div className="om-route-bar rounded-4 px-2 py-2 d-none d-lg-flex flex-wrap gap-2 mt-2">
            {desktopQuickLinkEntries.map((entry) =>
              entry.kind === "route" ? (
                <button
                  key={entry.key}
                  type="button"
                  className="btn btn-outline-primary btn-sm rounded-pill"
                  onClick={() => handleNavigate(entry.item.path)}
                >
                  {entry.item.label}
                </button>
              ) : (
                <div key={`desktop-section-${entry.section.key}`} className="position-relative">
                  <button
                    type="button"
                    className={`btn btn-sm rounded-pill ${openDesktopDropdown === entry.section.key ? "btn-primary" : "btn-outline-primary"}`}
                    aria-expanded={openDesktopDropdown === entry.section.key}
                    onClick={() => toggleDesktopDropdown(entry.section.key)}
                  >
                    {entry.section.label}
                  </button>

                  {openDesktopDropdown === entry.section.key && (
                    <div
                      className="card om-main-menu-dropdown shadow-sm"
                      style={{ left: 0, right: "auto" }}
                    >
                      <div className="list-group list-group-flush">
                        {entry.section.items.map((item) =>
                          renderDesktopDropdownEntry(item, entry.section.key)
                        )}
                      </div>
                    </div>
                  )}
                </div>
              )
            )}

            <div className="d-flex align-items-center gap-2 ms-auto">
              <NotificationBell />

              {(generalMenuItems.length > 0 || desktopOverflowSections.length > 0) && (
                <div className="position-relative">
                  <button
                    type="button"
                    className={`btn btn-sm rounded-pill ${openDesktopDropdown === "menu" ? "btn-primary" : "btn-outline-primary"}`}
                    aria-expanded={openDesktopDropdown === "menu"}
                    onClick={() => toggleDesktopDropdown("menu")}
                  >
                    Menu
                  </button>

                  {openDesktopDropdown === "menu" && (
                    <div
                      className="card om-main-menu-dropdown shadow-sm"
                      style={{ left: "auto", right: 0 }}
                    >
                      <div className="list-group list-group-flush">
                        {generalMenuItems.map((item) => renderMenuItem(item))}

                        {desktopOverflowSections.map((section) => (
                          <div key={`desktop-overflow-${section.key}`}>
                            <button
                              type="button"
                              className="list-group-item list-group-item-action text-start d-flex justify-content-between align-items-center"
                              aria-expanded={openDesktopMenuSection === section.key}
                              onClick={() => toggleDesktopMenuSection(section.key)}
                            >
                              <span>{section.label}</span>
                              <span className="small text-secondary">
                                {openDesktopMenuSection === section.key ? "Hide" : "Show"}
                              </span>
                            </button>
                            {openDesktopMenuSection === section.key &&
                              section.items.map((item) => renderMenuItem(item, "ps-4"))}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {showUploadExcelModal && (
        <UploadOrdersModal
          title="Update Orders by Excel"
          initialMode="upload"
          allowedModes={["upload"]}
          onClose={() => setShowUploadExcelModal(false)}
          onSuccess={() => {
            setShowUploadExcelModal(false);
          }}
        />
      )}

      {showUpdatePdfModal && (
        <RectifyPdfModal
          title="Update Orders by PDF"
          onClose={() => setShowUpdatePdfModal(false)}
          onSuccess={() => {}}
        />
      )}

      {showManualUpdateModal && (
        <UploadOrdersModal
          title="Update Orders Manually"
          initialMode="manual"
          allowedModes={["manual"]}
          onClose={() => setShowManualUpdateModal(false)}
          onSuccess={() => {
            setShowManualUpdateModal(false);
          }}
        />
      )}

      {showAllocateModal && (
        <AllocateLabelsModal
          onClose={() => {
            setShowAllocateModal(false);
          }}
        />
      )}

      {showCheckLabelsModal && (
        <CheckLabelsModal
          onClose={() => {
            setShowCheckLabelsModal(false);
          }}
        />
      )}

      {showChangePasswordModal && (
        <ChangePasswordModal
          onClose={() => {
            setShowChangePasswordModal(false);
          }}
          onSuccess={() => {
            setShowChangePasswordModal(false);
          }}
        />
      )}
    </>
  );
};

export default Navbar;
