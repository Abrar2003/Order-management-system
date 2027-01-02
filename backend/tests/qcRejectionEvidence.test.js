const test = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");
const QC = require("../models/qc.model");
const Inspection = require("../models/inspection.model");
const {
  _private: { groupProductAnalyticsRows, processOrderAnalyticsRow },
} = require("../controllers/product.controller");

const {
  deleteQcImages,
  __test__: {
    applyInspectionQuantityTransfer,
    calculateQcAggregateMetrics,
    recalculateQcAggregateQuantities,
    getInspectionQuantityError,
    getRejectionEvidenceError,
  },
} = require("../controllers/qc.controller");

const image = (index, comment = "Rejected finish") => ({
  key: `rejections/${index}.jpg`,
  comment,
});

test("gallery deletion rejects current and legacy rejection images even in mixed selections", async (t) => {
  const qcId = "507f1f77bcf86cd799439011";
  const rejectedImageId = "507f1f77bcf86cd799439012";
  const qcImage = { key: "qc-images/ordinary.jpg" };
  const inspection = {
    _id: "507f1f77bcf86cd799439013",
    qc: qcId,
    rejected: 1,
    qc_images: [qcImage],
    rejected_images: [{ ...image(1), _id: rejectedImageId }, image(2), image(3)],
    rejected_image: image(4),
  };
  t.mock.method(QC, "findById", () => ({
    populate(value) { return value === "inspector" ? this : { _id: qcId, order: {} }; },
  }));
  t.mock.method(Inspection, "find", () => ({
    select() { return this; },
    lean: async () => [inspection],
  }));
  const updateInspection = t.mock.method(Inspection, "updateOne", async () => {
    assert.fail("A selection containing rejection images must not modify the inspection");
  });

  for (const selection of [{ image_ids: [rejectedImageId] }, { image_keys: [inspection.rejected_image.key] }]) {
    const res = {
      status(code) { this.statusCode = code; return this; },
      json(body) { this.body = body; return this; },
    };
    await deleteQcImages({
      params: { id: qcId },
      user: { role: "super_admin" },
      body: { ...selection, image_keys: [qcImage.key, ...(selection.image_keys || [])] },
    }, res);

    assert.equal(res.statusCode, 400);
    assert.match(res.body.message, /Rejection images cannot be deleted/);
  }
  assert.equal(updateInspection.mock.callCount(), 0);
});

test("rejected inspection quantities require 2-10 images with rejection remarks", () => {
  assert.equal(
    getRejectionEvidenceError({ rejected: 0 }),
    "",
  );
  assert.match(
    getRejectionEvidenceError({
      rejected: 1,
      inspection: { rejected_images: [image(1)] },
    }),
    /At least 2 rejection images/,
  );
  assert.equal(
    getRejectionEvidenceError({
      rejected: 1,
      inspection: { rejected_images: [image(1), image(2)] },
    }),
    "",
  );
  assert.match(
    getRejectionEvidenceError({
      rejected: 1,
      inspection: { rejected_images: [image(1), image(2, "")] },
    }),
    /rejection remark is required/,
  );
  assert.match(
    getRejectionEvidenceError({
      rejected: 1,
      inspection: {
        rejected_images: Array.from({ length: 11 }, (_, index) => image(index)),
      },
    }),
    /up to 10 rejection images/,
  );
});

test("inspection edits reuse saved rejection evidence unless the rejected quantity increases", () => {
  const previousRejected = 2;
  const inspection = { rejected_image: image(1, "") };

  for (const rejected of [1, 2]) {
    assert.equal(getRejectionEvidenceError({ rejected, previousRejected, inspection }), "");
  }
  assert.match(
    getRejectionEvidenceError({ rejected: 3, previousRejected, inspection }),
    /At least 2 rejection images/,
  );
  assert.equal(getRejectionEvidenceError({
    rejected: 3,
    previousRejected,
    inspection: { rejected_images: [image(1), image(2)] },
  }), "");
});

test("photos added to an existing rejection still require remarks and respect the upload limit", () => {
  const edit = { rejected: 1, previousRejected: 1 };
  assert.equal(getRejectionEvidenceError({
    ...edit,
    inspection: { rejected_images: [image(1)] },
    newImages: [image(1)],
  }), "");
  assert.match(getRejectionEvidenceError({
    ...edit,
    inspection: { rejected_image: image(1), rejected_images: [image(2, "")] },
    newImages: [image(2, "")],
  }), /rejection remark is required/);
  assert.match(getRejectionEvidenceError({
    ...edit,
    inspection: {
      rejected_image: image(0),
      rejected_images: Array.from({ length: 10 }, (_, index) => image(index + 1)),
    },
    newImages: [image(10)],
  }), /up to 10 rejection images/);
});

test("manual inspection quantities enforce whole pieces and allow unclassified checked pieces", () => {
  assert.equal(
    getInspectionQuantityError({ checked: 10, passed: 7, rejected: 2, offered: 10 }),
    "",
  );
  assert.equal(
    getInspectionQuantityError({ checked: 10, passed: 7, rejected: 3, offered: 10 }),
    "",
  );
  assert.match(
    getInspectionQuantityError({ checked: 10, passed: 7, rejected: 4, offered: 10 }),
    /cannot exceed checked/,
  );
  assert.match(
    getInspectionQuantityError({ checked: 11, passed: 7, rejected: 2, offered: 10 }),
    /cannot exceed offered/,
  );
  for (const value of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.match(
      getInspectionQuantityError({ checked: 10, passed: 7, rejected: value, offered: 10 }),
      /non-negative whole number/,
    );
  }
});

test("inspection quantities cannot exceed the request, including cumulative updates", () => {
  for (const quantity of [0, 9, 10]) {
    assert.equal(getInspectionQuantityError({ offered: quantity, checked: quantity,
      passed: quantity, requested: 10 }), "");
  }
  for (const field of ["offered", "checked", "passed", "rejected"]) {
    assert.match(getInspectionQuantityError({ offered: 10, checked: 10,
      requested: 10, [field]: 11 }), /cannot exceed requested quantity/);
  }
  assert.match(getInspectionQuantityError({ offered: 6 + 5, requested: 10 }),
    /cannot exceed requested quantity/);
  assert.match(getInspectionQuantityError({ offered: 1, requested: 0 }),
    /cannot exceed requested quantity/);
});

test("QC aggregate sums stored rejected values and ignores transferred records", () => {
  const result = calculateQcAggregateMetrics(
    { request_type: "FULL", request_history: [] },
    [
      { checked: 10, passed: 7, rejected: 2, vendor_offered: 10, status: "Inspection Done" },
      { checked: 4, passed: 1, rejected: 3, vendor_offered: 4, status: "transferred" },
      { checked: 5, passed: 5, vendor_offered: 5, status: "Inspection Done" },
    ],
  );

  assert.equal(result.totalRejected, 2);
});

test("QC aggregate keeps AQL checked quantity separate from effective passed quantity", () => {
  const qc = {
    request_type: "AQL",
    request_history: [
      { _id: "request-1", quantity_requested: 50 },
      { _id: "request-2", quantity_requested: 100 },
    ],
    quantities: {
      client_demand: 250,
      vendor_provision: 70,
      qc_checked: 150,
      qc_passed: 150,
      pending: 100,
      qc_rejected: 0,
    },
  };
  const inspections = [
    {
      request_history_id: "request-1",
      status: "Inspection Done",
      vendor_offered: 50,
      checked: 10,
      passed: 10,
    },
    {
      request_history_id: "request-2",
      status: "Inspection Done",
      vendor_offered: 20,
      checked: 20,
      passed: 20,
    },
  ];

  recalculateQcAggregateQuantities(qc, inspections);

  assert.equal(qc.quantities.vendor_provision, 70);
  assert.equal(qc.quantities.qc_checked, 30);
  assert.equal(qc.quantities.qc_passed, 150);
  assert.equal(qc.quantities.pending, 100);
});

test("partial inspection transfers retain the source inspection balance", () => {
  const sourceInspection = {
    status: "Inspection Done",
    vendor_offered: 10,
    checked: 10,
    passed: 10,
    rejected: 0,
    pending_after: 0,
    labels_added: [101, 102, 103, 104],
    label_ranges: [{ start: 101, end: 104 }],
    remarks: "",
  };

  const result = applyInspectionQuantityTransfer({
    sourceInspection,
    transferQuantity: 4,
    transferLabels: [101, 102],
    transferNote: "Transferred 4 to PO TARGET",
  });
  const aggregate = calculateQcAggregateMetrics(
    { request_type: "FULL", request_history: [] },
    [sourceInspection],
  );

  assert.equal(result.fullyTransferred, false);
  assert.equal(sourceInspection.status, "Inspection Done");
  assert.equal(sourceInspection.vendor_offered, 6);
  assert.equal(sourceInspection.checked, 6);
  assert.equal(sourceInspection.passed, 6);
  assert.equal(sourceInspection.pending_after, 4);
  assert.deepEqual(sourceInspection.labels_added, [103, 104]);
  assert.equal(aggregate.totalEffectivePassed, 6);
});

test("product analytics uses manual rejection instead of unchecked quantity", () => {
  const result = processOrderAnalyticsRow({
    quantity: 10,
    inspections: [
      {
        inspection_date: "2026-08-27",
        checked: 10,
        passed: 7,
        rejected: 2,
      },
    ],
  });

  assert.equal(result.rejectionPercent, 20);
});

test("product analytics calculates inspection, packed, and offer times", () => {
  const order = {
    itemId: "item-1",
    itemCode: "ITEM-1",
    quantity: 10,
    order_date: "2026-08-01",
    inspections: [
      { inspection_date: "2026-08-03", passed: 4 },
      { inspection_date: "2026-08-08", passed: 6 },
    ],
  };

  const po = processOrderAnalyticsRow(order);
  const [item] = groupProductAnalyticsRows([order]);

  assert.equal(po.inspectionCount, 2);
  assert.equal(po.inspectionTimeDays, 5);
  assert.equal(po.offerTimeDays, 2);
  assert.equal(po.packedTimeDays, 7);
  assert.equal(item.inspectionCount, 2);
  assert.equal(item.avgPackedTimeDays, 7);
  assert.equal(item.avgOfferTimeDays, 2);
});

test("product analytics calculates dates from Kolkata calendar days", () => {
  const result = processOrderAnalyticsRow({
    quantity: 10,
    order_date: new Date("2026-08-01T20:00:00Z"),
    inspections: [{ inspection_date: new Date("2026-08-02T20:00:00Z"), passed: 10 }],
  });

  assert.equal(result.orderDate, "2026-08-02");
  assert.equal(result.offerTimeDays, 1);
  assert.equal(result.packedTimeDays, 1);
});

test("product analytics uses one day for a single inspection", () => {
  const result = processOrderAnalyticsRow({
    quantity: 10,
    order_date: "2026-08-01",
    inspections: [{ inspection_date: "2026-08-03", passed: 10 }],
  });

  assert.equal(result.inspectionCount, 1);
  assert.equal(result.inspectionTimeDays, 1);
});

test("inspection schema stores manual rejected quantity, defaults old values to zero, and caps images", async () => {
  const record = new Inspection({
    qc: new mongoose.Types.ObjectId(),
    inspector: new mongoose.Types.ObjectId(),
    inspection_date: "2026-08-27",
    requested_date: "2026-08-27",
    vendor_requested: 10,
    vendor_offered: 10,
    checked: 8,
    passed: 5,
    rejected: 2,
    pending_after: 5,
    createdBy: new mongoose.Types.ObjectId(),
  });

  await record.validate();
  assert.equal(record.rejected, 2);

  const legacyRecord = new Inspection({
    qc: new mongoose.Types.ObjectId(),
    inspector: new mongoose.Types.ObjectId(),
    inspection_date: "2026-08-27",
    requested_date: "2026-08-27",
    vendor_requested: 10,
    vendor_offered: 10,
    checked: 8,
    passed: 5,
    pending_after: 5,
    createdBy: new mongoose.Types.ObjectId(),
  });
  await legacyRecord.validate();
  assert.equal(legacyRecord.rejected, 0);

  record.rejected = 1.5;
  await assert.rejects(record.validate(), /rejected must be a whole number/);
  record.rejected = 4;
  await assert.rejects(record.validate(), /passed and rejected cannot exceed checked/);
  record.rejected = 2;

  record.rejected_images = Array.from({ length: 11 }, (_, index) => image(index));
  await assert.rejects(record.validate(), /rejected_images cannot exceed 10 images/);
});
