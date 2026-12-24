const mongoose = require("mongoose");
const {
  getAllRolePermissions,
  getEffectivePermissionsForUser,
  resetRolePermissions,
  saveRolePermissions,
} = require("../services/permission.service");
const { ROLE_KEYS, normalizeRoleKey } = require("../helpers/permissions");
const { isStrictAdminRole, isSuperAdminLikeRole } = require("../helpers/userRole");
const User = require("../models/user.model");
const Brand = require("../models/brand.model");
const {
  assertBrandIdsExist,
  assertVendorAccessSelection,
  buildUserAccessUpdate,
  getVendorAccessOptions,
  serializeUserDataAccess,
} = require("../services/userDataAccess.service");

const getAccountDeletionError = (actor, target) => {
  if (!isStrictAdminRole(actor.role)) return "Only Admins and Super Admins can delete accounts.";
  if (String(actor._id) === String(target._id)) return "You cannot delete your own account.";
  if (isSuperAdminLikeRole(target.role) && !isSuperAdminLikeRole(actor.role)) {
    return "Only a Super Admin can delete another Super Admin account.";
  }
  return "";
};

const serializeManagedUser = (user, actor) => ({
  _id: String(user._id),
  name: user.name,
  username: user.username,
  email: user.email,
  role: normalizeRoleKey(user.role),
  data_access: serializeUserDataAccess(user),
  can_delete: !getAccountDeletionError(actor, user),
});

const getPermissions = async (_req, res) => {
  try {
    const payload = await getAllRolePermissions();
    return res.json({ success: true, ...payload });
  } catch (error) {
    console.error("Get permissions error:", error);
    return res.status(500).json({ message: "Failed to fetch permissions" });
  }
};

const getMyPermissions = async (req, res) => {
  try {
    const payload = await getEffectivePermissionsForUser(req.user);
    return res.json({ success: true, ...payload });
  } catch (error) {
    console.error("Get current permissions error:", error);
    return res.status(500).json({ message: "Failed to fetch current permissions" });
  }
};

const updateRolePermissions = async (req, res) => {
  try {
    const role = normalizeRoleKey(req.params.role);
    if (!ROLE_KEYS.includes(role)) {
      return res.status(400).json({ message: "Invalid role" });
    }

    const updated = await saveRolePermissions({
      role,
      permissions: req.body?.permissions || {},
      actor: req.user,
      auditAction: "update",
    });

    return res.json({
      success: true,
      role: updated,
      message: "Permissions updated successfully",
    });
  } catch (error) {
    console.error("Update permissions error:", error);
    return res.status(500).json({ message: "Failed to update permissions" });
  }
};

const getUserDataAccessSettings = async (req, res) => {
  try {
    const [users, brands, vendors] = await Promise.all([
      User.find({})
        .select("_id name username email role allowed_brands allowed_vendors")
        .populate("allowed_brands", "name")
        .sort({ name: 1, username: 1 })
        .lean(),
      Brand.find({}).select("_id name").sort({ name: 1 }).lean(),
      getVendorAccessOptions(),
    ]);

    return res.json({
      success: true,
      brands: brands.map((brand) => ({
        _id: String(brand._id),
        name: brand.name,
      })),
      vendors,
      users: users.map((user) => serializeManagedUser(user, req.user)),
    });
  } catch (error) {
    console.error("Get user data access settings error:", error);
    return res.status(500).json({ message: "Failed to fetch user data access settings" });
  }
};

const updateUserDataAccessSettings = async (req, res) => {
  try {
    const accessUpdate = buildUserAccessUpdate(req.body);
    await assertBrandIdsExist(accessUpdate.allowed_brands);
    await assertVendorAccessSelection({
      brandIds: accessUpdate.allowed_brands,
      vendorNames: accessUpdate.allowed_vendors,
    });

    const updatedUser = await User.findByIdAndUpdate(
      req.params.userId,
      {
        $set: {
          allowed_brands: accessUpdate.allowed_brands,
          allowed_vendors: accessUpdate.allowed_vendors,
        },
      },
      { new: true },
    )
      .select("_id name username email role allowed_brands allowed_vendors")
      .populate("allowed_brands", "name")
      .lean();

    if (!updatedUser) {
      return res.status(404).json({ message: "User not found" });
    }

    return res.json({
      success: true,
      message: "User data access updated successfully",
      user: serializeManagedUser(updatedUser, req.user),
    });
  } catch (error) {
    console.error("Update user data access settings error:", error);
    return res.status(error?.statusCode || 500).json({
      message: error?.message || "Failed to update user data access settings",
    });
  }
};

const deleteUserAccount = async (req, res) => {
  try {
    const { userId } = req.params;
    if (!mongoose.isObjectIdOrHexString(userId)) {
      return res.status(400).json({ message: "Invalid user ID." });
    }

    const target = await User.findById(userId).select("_id role").lean();
    if (!target) {
      return res.status(404).json({ message: "User not found." });
    }

    const deletionError = getAccountDeletionError(req.user, target);
    if (deletionError) {
      return res.status(403).json({ message: deletionError });
    }

    // Match the stored role exactly to cover legacy spellings and concurrent role changes.
    const result = await User.collection.deleteOne({ _id: target._id, role: target.role ?? null });
    if (result.deletedCount === 0) {
      return res.status(409).json({ message: "This account has changed. Refresh and try again." });
    }

    return res.json({ success: true, message: "User account deleted." });
  } catch (error) {
    console.error("Delete user account error:", error);
    return res.status(500).json({ message: "Failed to delete user account." });
  }
};

const resetRolePermissionDefaults = async (req, res) => {
  try {
    const role = normalizeRoleKey(req.params.role);
    if (!ROLE_KEYS.includes(role)) {
      return res.status(400).json({ message: "Invalid role" });
    }

    const updated = await resetRolePermissions({ role, actor: req.user });
    return res.json({
      success: true,
      role: updated,
      message: "Permissions reset to default",
    });
  } catch (error) {
    console.error("Reset permissions error:", error);
    return res.status(500).json({ message: "Failed to reset permissions" });
  }
};

module.exports = {
  deleteUserAccount,
  getMyPermissions,
  getPermissions,
  getUserDataAccessSettings,
  resetRolePermissionDefaults,
  updateUserDataAccessSettings,
  updateRolePermissions,
};
