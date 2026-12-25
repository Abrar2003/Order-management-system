import assert from "node:assert/strict";
import test from "node:test";
import {
  SHIPPING_MARK_FILE_PAGE_OPTIONS,
  buildItemFileUploadRequest,
  getItemFileApprovalInfo,
  getItemFileValues,
  getShippingMarkStatus,
  isItemFileOptionAvailableForItem,
} from "./itemFiles.js";

test("shipping mark page keeps the five upload destinations separate", () => {
  assert.deepEqual(SHIPPING_MARK_FILE_PAGE_OPTIONS.map(option => option.value), [
    "shipping_marks", "flat_carton", "ean", "logistics_ean", "three_d_carton",
  ]);
  for (const option of SHIPPING_MARK_FILE_PAGE_OPTIONS) {
    const file = new File(["test"], `${option.value}.pdf`, { type: "application/pdf" });
    const request = buildItemFileUploadRequest({ itemId: "item-1", fileType: option.value, file });
    assert.equal(request.path, "/items/item-1/files");
    assert.equal(request.formData.get("file_type"), option.value);
    assert.equal(request.formData.get("file").name, file.name);
  }
});

test("shipping mark status requires a stored file before showing approval", () => {
  const file = { key: "shipping-mark.pdf" };
  assert.equal(getShippingMarkStatus({ shipping_mark_updated: true }), "Not Uploaded");
  assert.equal(getShippingMarkStatus({ shipping_marks: { files: [file] } }), "Not Approved");
  assert.equal(getShippingMarkStatus({
    shipping_marks: { shipping_marks_1: file },
    shipping_mark_updated: true,
  }), "Approved");
});

test("shipping mark page preserves legacy files and KD eligibility", () => {
  const file = { key: "legacy.pdf" };
  const item = { shipping_marks: { shipping_marks_1: file, flat_carton_2: file } };
  assert.deepEqual(getItemFileValues(item, "shipping_marks"), [file]);
  assert.deepEqual(getItemFileValues(item, "flat_carton"), [file]);
  assert.deepEqual(getItemFileValues(item, "ean"), []);
  assert.equal(isItemFileOptionAvailableForItem("logistics_ean", item), false);
  assert.equal(isItemFileOptionAvailableForItem("logistics_ean", { kd: true }), true);
});

test("file approval info only exposes approver metadata when the current file key matches", () => {
  const approvedAt = "2026-12-20T10:00:00.000Z";
  const approvedItem = {
    cad_file: { key: "cad-v2" },
    file_approvals: {
      cad_file: {
        file_key: "cad-v2",
        approved_by: { user: "qc-1", name: "  Alice QC  " },
        approved_at: approvedAt,
      },
    },
  };
  assert.deepEqual(getItemFileApprovalInfo(approvedItem, "cad_file"), {
    isApproved: true,
    approvedByName: "Alice QC",
    approvedAt,
  });

  const staleApprovalItem = {
    cad_file: { public_id: "cad-v3" },
    file_approvals: approvedItem.file_approvals,
  };
  assert.deepEqual(getItemFileApprovalInfo(staleApprovalItem, "cad_file"), {
    isApproved: false,
    approvedByName: "",
    approvedAt: null,
  });
});
