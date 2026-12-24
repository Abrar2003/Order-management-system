const test = require("node:test");
const assert = require("node:assert/strict");
const { once } = require("node:events");
const bcrypt = require("bcryptjs");
const express = require("express");
const mongoose = require("mongoose");
const User = require("../models/user.model");
const Inspector = require("../models/inspector.model");
const RolePermission = require("../models/rolePermission.model");
const securityMonitoring = require("../services/securityMonitoringService");
const { signAccessToken } = require("../services/authToken.service");

const query = (value) => ({
  select() { return this; },
  populate() { return this; },
  sort() { return this; },
  lean: async () => value,
});

test("account management enforces the signed-in user's role", async (t) => {
  const previousSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = "local-account-deletion-test";
  t.after(() => {
    if (previousSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previousSecret;
  });

  const admin = { _id: new mongoose.Types.ObjectId(), role: "admin" };
  const otherAdmin = { _id: new mongoose.Types.ObjectId(), role: "admin" };
  const superAdmin = { _id: new mongoose.Types.ObjectId(), role: "super admin" };
  const otherSuperAdmin = { _id: new mongoose.Types.ObjectId(), role: "super_admin" };
  const manager = { _id: new mongoose.Types.ObjectId(), role: "manager" };
  const user = { _id: new mongoose.Types.ObjectId(), role: "user" };
  const accounts = [admin, otherAdmin, superAdmin, otherSuperAdmin, manager, user];
  const users = new Map(accounts.map((account) => [String(account._id), { ...account }]));
  const inspectors = new Map();
  let adminDeleteEnabled = true;
  let adminEditEnabled = true;
  let adminManageEnabled = true;
  let promoteBeforeDelete = false;
  let promoteBeforeRoleUpdate = false;

  t.mock.method(User, "findById", (id) => {
    const account = users.get(String(id).toLowerCase());
    return query(account ? { ...account } : null);
  });
  t.mock.method(User, "findOne", async () => admin);
  t.mock.method(User.collection, "deleteOne", async ({ _id, role }) => {
    const id = String(_id);
    const account = users.get(id);
    if (promoteBeforeDelete) account.role = "super admin";
    const deleted = account?.role === role && users.delete(id);
    return { deletedCount: Number(deleted) };
  });
  t.mock.method(User.collection, "updateOne", async (filter, { $set }) => {
    const account = users.get(String(filter._id));
    if (promoteBeforeRoleUpdate) account.role = "super admin";
    if (
      !account || account.role !== filter.role ||
      (Object.hasOwn(filter, "password") && account.password !== filter.password)
    ) return { matchedCount: 0 };
    Object.assign(account, $set);
    return { matchedCount: 1 };
  });
  t.mock.method(Inspector, "findOne", ({ user: userId }) =>
    query(inspectors.get(String(userId))),
  );
  t.mock.method(Inspector, "findOneAndUpdate", ({ _id }, { $setOnInsert }) => {
    const inspector = { _id, user: $setOnInsert.user };
    inspectors.set(String(inspector.user), inspector);
    return query(inspector);
  });
  t.mock.method(RolePermission, "findOne", ({ role }) => query(
    role === "admin" ? {
      permissions: { users: { delete: adminDeleteEnabled, edit: adminEditEnabled, manage: adminManageEnabled } },
    } : null,
  ));
  t.mock.method(securityMonitoring, "logSecurityActivity", async () => {});

  const app = express();
  app.use(express.json());
  app.use("/permissions", require("../routers/permissions.routes"));
  app.use("/auth", require("../routers/auth.routes"));
  app.use("/users", require("../routers/user.routes"));
  const server = app.listen(0, "127.0.0.1");
  t.after(() => server.close());
  await once(server, "listening");
  const origin = `http://127.0.0.1:${server.address().port}`;

  const request = async (actor, method, path, body) => {
    const response = await fetch(origin + path, {
      method,
      headers: {
        ...(actor && { authorization: `Bearer ${signAccessToken(actor)}` }),
        ...(body && { "content-type": "application/json" }),
      },
      body: body && JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  };
  const remove = async (actor, id) =>
    (await request(actor, "DELETE", `/permissions/users/${id}`)).status;

  await t.test("role changes protect privileged accounts and preserve inspector history", async () => {
    const changeRole = (actor, id, role) =>
      request(actor, "PATCH", `/permissions/users/${id}/role`, { role });
    const changeStatus = async (actor, id, role) => (await changeRole(actor, id, role)).status;
    assert.equal(await changeStatus(null, user._id, "admin"), 401);
    assert.equal(await changeStatus(manager, user._id, "admin"), 403);
    assert.equal(await changeStatus(admin, admin._id, "viewer"), 403);
    assert.equal(await changeStatus(superAdmin, superAdmin._id, "viewer"), 403);
    assert.equal(await changeStatus(admin, superAdmin._id, "admin"), 403);
    assert.equal(await changeStatus(admin, otherSuperAdmin._id, "admin"), 403);
    assert.equal(await changeStatus(admin, user._id, " Super-Admin "), 403);
    assert.equal(await changeStatus(admin, user._id, ["admin"]), 400);
    assert.equal(await changeStatus(admin, user._id, "invalid"), 400);
    assert.equal(await changeStatus(admin, "invalid", "admin"), 400);
    assert.equal(await changeStatus(admin, new mongoose.Types.ObjectId(), "admin"), 404);

    adminEditEnabled = false;
    assert.equal(await changeStatus(admin, user._id, "admin"), 403);
    adminEditEnabled = true;
    assert.equal(await changeStatus(admin, otherAdmin._id, "viewer"), 200);
    assert.equal((await request(otherAdmin, "GET", "/permissions/me")).body.role, "viewer");
    assert.equal(await changeStatus(admin, otherAdmin._id, "admin"), 200);

    assert.equal(await changeStatus(superAdmin, otherSuperAdmin._id, "admin"), 200);
    assert.equal(await changeStatus(superAdmin, otherSuperAdmin._id, "super_admin"), 200);
    assert.equal(await changeStatus(admin, otherSuperAdmin._id, "admin"), 403);

    const qcChange = await changeRole(admin, user._id, "qc");
    assert.equal(qcChange.status, 200);
    assert.equal(qcChange.body.user.role, "qc");
    const storedUser = users.get(String(user._id));
    const inspector = inspectors.get(String(user._id));
    assert.equal(storedUser.isQC, true);
    assert.equal(storedUser.inspector_id, inspector._id);
    assert.equal(await changeStatus(admin, user._id, "viewer"), 200);
    assert.equal(storedUser.isQC, false);
    assert.equal(storedUser.inspector_id, null);
    assert.equal(await changeStatus(admin, user._id, "qc"), 200);
    assert.equal(inspectors.get(String(user._id)), inspector);
    assert.equal(storedUser.inspector_id, inspector._id);

    promoteBeforeRoleUpdate = true;
    assert.equal(await changeStatus(admin, user._id, "viewer"), 409);
    assert.equal(storedUser.role, "super admin");
    promoteBeforeRoleUpdate = false;
    assert.equal(await changeStatus(superAdmin, user._id, "user"), 200);
  });

  await t.test("password resets protect Super Admins and persist only a bcrypt hash", async () => {
    const previousPassword = "fixture-original";
    const newPassword = "fixture-replacement";
    const originalHash = await bcrypt.hash(previousPassword, 4);
    for (const account of users.values()) account.password = originalHash;
    const reset = (actor, target, password = newPassword, confirmation = password) =>
      request(actor, "PATCH", "/auth/force-change-password", {
        user_id: target._id,
        new_password: password,
        confirm_password: confirmation,
      });

    assert.equal((await reset(null, user)).status, 401);
    assert.equal((await reset(user, otherAdmin)).status, 403);
    assert.equal((await reset(manager, otherAdmin)).status, 403);
    assert.equal((await reset(admin, admin)).status, 403);
    assert.equal((await reset(superAdmin, superAdmin)).status, 403);
    assert.equal((await reset(admin, otherSuperAdmin)).status, 403);
    assert.equal((await reset(admin, user, newPassword, "mismatch")).status, 400);
    assert.equal((await reset(admin, user, previousPassword)).status, 400);
    assert.equal((await reset(admin, user, ` ${newPassword}`)).status, 400);
    assert.equal((await reset(admin, user, "é".repeat(37))).status, 400);

    adminManageEnabled = false;
    assert.equal((await reset(admin, user)).status, 403);
    adminManageEnabled = true;
    assert.equal((await reset(admin, user)).status, 200);
    const adminReset = await reset(admin, otherAdmin);
    assert.equal(adminReset.status, 200);
    assert.equal(Object.hasOwn(adminReset.body.data, "password"), false);
    assert.equal((await reset(superAdmin, otherSuperAdmin)).status, 200);
    const storedHash = users.get(String(otherSuperAdmin._id)).password;
    assert.equal(await bcrypt.compare(newPassword, storedHash), true);
    assert.equal(await bcrypt.compare(previousPassword, storedHash), false);

    promoteBeforeRoleUpdate = true;
    assert.equal((await reset(admin, user, "fixture-second-replacement")).status, 409);
    assert.equal(await bcrypt.compare(newPassword, users.get(String(user._id)).password), true);
    promoteBeforeRoleUpdate = false;
    assert.equal((await reset(admin, user)).status, 403);
    users.get(String(user._id)).role = "user";
  });

  assert.equal(await remove(null, otherAdmin._id), 401);
  assert.equal(await remove(manager, otherAdmin._id), 403);
  assert.equal(await remove(user, otherAdmin._id), 403);
  assert.equal(await remove(admin, "invalid"), 400);
  assert.equal(await remove(admin, admin._id.toHexString().toUpperCase()), 403);
  assert.equal(await remove(superAdmin, superAdmin._id), 403);
  assert.equal(await remove(admin, superAdmin._id), 403);
  assert.equal(await remove(admin, otherSuperAdmin._id), 403);

  adminDeleteEnabled = false;
  assert.equal(await remove(admin, otherAdmin._id), 403);
  adminDeleteEnabled = true;
  assert.equal(await remove(admin, otherAdmin._id), 200);
  assert.equal(await remove(admin, otherAdmin._id), 404);
  assert.equal(await remove(otherAdmin, user._id), 401);
  assert.equal(await remove(superAdmin, otherSuperAdmin._id), 200);

  promoteBeforeDelete = true;
  assert.equal(await remove(admin, user._id), 409);
  assert.equal(users.get(String(user._id)).role, "super admin");

  const create = async (actor, role) => (await request(actor, "POST", "/users", {
    role,
    name: "New user",
    username: "new-user",
    email: "new-user@example.invalid",
    password: "test-password",
  })).status;
  assert.equal(await create(manager, "admin"), 403);
  assert.equal(await create(admin, "Super_Admin"), 403);
  assert.equal(await create(admin, "admin"), 409);
  assert.equal(await create(superAdmin, "super_admin"), 409);
});
