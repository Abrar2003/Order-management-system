const assert = require("node:assert/strict");
const test = require("node:test");
const { classifyHsn } = require("../services/containerEudr.service");

test("container EUDR matching uses six HS digits and keeps workbook chapter and heading prefixes", () => {
  for (const value of [
    "48030000", "47070000", "4407.99.10", "9403 60", "94036000",
    "940161", "9401.61.00", "9401619010", "9401 91", "94019110", 94019190, "94013101",
  ]) {
    assert.equal(classifyHsn(value), "required", String(value));
  }
  for (const value of ["9403 20 00", "94017100", "94013200", "49010000", "44220000"]) {
    assert.equal(classifyHsn(value), "not_required", value);
  }
  for (const value of [undefined, "", "94", "9403", "94016", "94A360", "940360/00"]) {
    assert.equal(classifyHsn(value), "needs_hsn_review", String(value));
  }
});

test("an unavailable EUDR lookup leaves the HSN result independent of chain data", async (t) => {
  const permissions = require("../services/permission.service");
  t.mock.method(permissions, "userHasPermission", async () => true);
  const env = {
    JWT_SECRET: "test-oms-secret",
    OMS_V2_BRIDGE_SECRET: "test-bridge-secret-at-least-32-characters",
    EUDR_V2_PUBLIC_URL: "https://example.invalid/eudr-tool/",
    OMS_PUBLIC_URL: "https://example.invalid/",
  };
  for (const [name, value] of Object.entries(env)) {
    const previous = process.env[name];
    t.after(() => {
      if (previous === undefined) delete process.env[name];
      else process.env[name] = previous;
    });
    process.env[name] = value;
  }
  const request = t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 503 }));
  const { getContainerChainLinks } = require("../integrations/eudrV2.chains");
  const result = await getContainerChainLinks(["TEST-123"], { _id: "66c59c9b69c9b119c65f048e" });
  assert.deepEqual(result, { links: new Map(), unavailable: true });
  assert.equal(request.mock.callCount(), 1);
  assert.equal(classifyHsn("94036000"), "required");
});
