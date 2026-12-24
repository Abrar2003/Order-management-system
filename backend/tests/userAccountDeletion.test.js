const test = require("node:test");
const assert = require("node:assert/strict");
const { once } = require("node:events");
const express = require("express");
const mongoose = require("mongoose");
const User = require("../models/user.model");
const RolePermission = require("../models/rolePermission.model");
const securityMonitoring = require("../services/securityMonitoringService");
const { signAccessToken } = require("../services/authToken.service");

const query = (value) => ({
  select() { return this; },
  populate() { return this; },
  lean: async () => value,
});

test("account deletion and privileged account creation enforce the signed-in user's role", async (t) => {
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
  let adminDeleteEnabled = true;
  let promoteBeforeDelete = false;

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
  t.mock.method(RolePermission, "findOne", ({ role }) => query(
    role === "admin" ? { permissions: { users: { delete: adminDeleteEnabled } } } : null,
  ));
  t.mock.method(securityMonitoring, "logSecurityActivity", async () => {});

  const app = express();
  app.use(express.json());
  app.use("/permissions", require("../routers/permissions.routes"));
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
    await response.json();
    return response.status;
  };
  const remove = (actor, id) => request(actor, "DELETE", `/permissions/users/${id}`);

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

  const create = (actor, role) => request(actor, "POST", "/users", {
    role,
    name: "New user",
    username: "new-user",
    email: "new-user@example.invalid",
    password: "test-password",
  });
  assert.equal(await create(manager, "admin"), 403);
  assert.equal(await create(admin, "Super_Admin"), 403);
  assert.equal(await create(admin, "admin"), 409);
  assert.equal(await create(superAdmin, "super_admin"), 409);
});
