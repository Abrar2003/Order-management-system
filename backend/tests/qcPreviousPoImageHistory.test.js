const assert = require("node:assert/strict");
const test = require("node:test");
const QC = require("../models/qc.model");
const Inspection = require("../models/inspection.model");
const { QC_READ_ORDER_MATCH } = require("../services/qcVendorAccess.service");
const { applyDataAccessMatch } = require("../services/userDataAccess.service");

const {
  getQCById,
  __test__: { selectPreviousPoImageHistory },
} = require("../controllers/qc.controller");

const referenceTime = Date.parse("2026-07-21T00:00:00.000Z");

const qcRecord = (id, orderId, lastInspectedDate, images = {}) => ({
  _id: id,
  order: orderId,
  order_meta: { order_id: orderId },
  last_inspected_date: lastInspectedDate,
  ...images,
});

const inspectionRecord = (id, qc, inspectionDate, images = {}) => ({
  _id: id,
  qc,
  inspection_date: inspectionDate,
  ...images,
});

const selectHistory = (qcRecords, inspectionRecords) =>
  selectPreviousPoImageHistory({
    qcRecords,
    inspectionRecords,
    referenceTime,
  });

test("includes QC photos for selected POs alongside recent inspection photos without duplicates", () => {
  const qcRecords = [
    qcRecord("qc-1", "po-1", "2026-07-01", {
      qc_images: [{ key: "qc-record.webp" }, { key: "inspection.webp" }],
    }),
    qcRecord("qc-2", "po-2", "2026-06-01"),
    qcRecord("qc-3", "po-3", "2026-07-02", {
      qc_images: [{ key: "unselected.webp" }],
    }),
  ];
  const history = selectHistory(qcRecords, [
    inspectionRecord("inspection-1", "qc-1", "2026-06-20", {
      qc_images: [{ key: "inspection.webp" }],
    }),
    inspectionRecord("inspection-2", "qc-2", "2026-06-10", {
      rejected_image: { key: "rejected.webp" },
    }),
  ]);

  assert.deepEqual(
    history.map((entry) => entry.inspection_record?._id || entry.qc_record._id),
    ["qc-1", "inspection-1", "inspection-2"],
  );
  assert.deepEqual(history[0].qc_record.qc_images, [{ key: "qc-record.webp" }]);
  assert.equal(qcRecords[0].qc_images.length, 2);
});

test("uses recent QC-model images only when recent inspections have no images", () => {
  const history = selectHistory(
    [
      qcRecord("qc-1", "po-1", "2026-07-01", {
        hardware_inspection: [{ key: "hardware.webp" }],
      }),
      qcRecord("qc-2", "po-2", "2026-06-01", {
        rejected_image: { key: "rejected.webp" },
      }),
      qcRecord("qc-older", "po-older", "2026-04-01"),
    ],
    [
      inspectionRecord("inspection-empty", "qc-1", "2026-06-20"),
      inspectionRecord("inspection-older", "qc-older", "2026-04-01", {
        qc_images: [{ key: "older.webp" }],
      }),
    ],
  );

  assert.deepEqual(
    history.map((entry) => entry.qc_record?._id),
    ["qc-1", "qc-2"],
  );
  assert.ok(history.every((entry) => entry.history_source === "qc"));
});

test("falls back to all image-bearing inspections from the two latest older POs", () => {
  const qcRecords = [
    qcRecord("qc-1", "po-latest", "2026-04-20"),
    qcRecord("qc-1-extra", "po-latest", "2026-04-10"),
    qcRecord("qc-2", "po-older", "2026-03-20"),
    qcRecord("qc-3", "po-oldest", "2026-02-20"),
  ];
  const history = selectHistory(qcRecords, [
    inspectionRecord("inspection-1", "qc-1", "2026-04-20", {
      qc_images: [{ key: "latest-1.webp" }],
    }),
    inspectionRecord("inspection-2", "qc-1-extra", "2026-04-10", {
      rejected_image: { key: "latest-2.webp" },
    }),
    inspectionRecord("inspection-3", "qc-2", "2026-03-20", {
      qc_images: [{ key: "older.webp" }],
    }),
    inspectionRecord("inspection-4", "qc-3", "2026-02-20", {
      qc_images: [{ key: "oldest.webp" }],
    }),
  ]);

  assert.deepEqual(
    history.map((entry) => entry.inspection_record?._id),
    ["inspection-1", "inspection-2", "inspection-3"],
  );
});

test("falls back to QC-model images from the two latest older POs", () => {
  const history = selectHistory(
    [
      qcRecord("qc-1", "po-latest", "2026-04-20", {
        qc_images: [{ key: "latest.webp" }],
      }),
      qcRecord("qc-2", "po-older", "2026-03-20", {
        qc_images: [{ key: "older.webp" }],
      }),
      qcRecord("qc-3", "po-oldest", "2026-02-20", {
        qc_images: [{ key: "oldest.webp" }],
      }),
    ],
    [],
  );

  assert.deepEqual(history.map((entry) => entry.qc_record?._id), ["qc-1", "qc-2"]);
  assert.ok(history.every((entry) => entry.history_source === "qc"));
});

test("includes both QC and inspection images for the two latest older POs", () => {
  const history = selectHistory(
    [
      qcRecord("qc-empty", "po-empty", "2026-05-10"),
      qcRecord("qc-1", "po-latest", "2026-05-01", {
        qc_images: [{ key: "legacy-qc.webp" }],
      }),
      qcRecord("qc-2", "po-older", "2026-04-20", {
        hardware_inspection: [{ key: "legacy-hardware.webp" }],
      }),
      qcRecord("qc-3", "po-oldest", "2026-03-20"),
      qcRecord("qc-future", "po-future", "2026-07-22", {
        qc_images: [{ key: "future.webp" }],
      }),
    ],
    [
      inspectionRecord("inspection-1", "qc-1", "2026-04-10", {
        goods_not_ready_images: [{ key: "goods-not-ready.webp" }],
      }),
      inspectionRecord("inspection-2", "qc-1", "2026-02-20", {
        rejected_images: [{ key: "older-rejection.webp" }],
      }),
      inspectionRecord("inspection-3", "qc-3", "2026-03-20", {
        rejected_image: { key: "oldest.webp" },
      }),
      inspectionRecord("inspection-future", "qc-future", "2026-07-22", {
        qc_images: [{ key: "future-inspection.webp" }],
      }),
    ],
  );

  assert.deepEqual(
    history.map((entry) => [
      entry.history_source,
      entry.inspection_record?._id || entry.qc_record._id,
    ]),
    [
      ["qc", "qc-1"],
      ["qc", "qc-2"],
      ["inspection", "inspection-1"],
      ["inspection", "inspection-2"],
    ],
  );
});

test("includes the 60-day cutoff, excludes later records, and returns empty without images", () => {
  const cutoffRecord = inspectionRecord("cutoff", "qc-1", "", {
    createdAt: new Date(referenceTime - 60 * 24 * 60 * 60 * 1000),
    goods_not_ready_images: [{ key: "cutoff.webp" }],
  });
  const laterRecord = inspectionRecord("later", "qc-1", "2026-07-22", {
    qc_images: [{ key: "later.webp" }],
  });

  assert.deepEqual(
    selectHistory(
      [
        qcRecord("qc-1", "po-1", "2026-05-01"),
        qcRecord("qc-older", "po-older", "2026-04-01", {
          qc_images: [{ key: "older.webp" }],
        }),
      ],
      [cutoffRecord, laterRecord],
    ).map((entry) => entry.inspection_record?._id),
    ["cutoff"],
  );
  assert.deepEqual(
    selectHistory([qcRecord("qc-empty", "po-empty", "2026-07-01")], []),
    [],
  );
});

test("includes archived PO inspection photos only when a linked inspection survives", () => {
  const history = selectHistory(
    [
      qcRecord("qc-active", "po-active", "2026-07-01"),
      qcRecord("qc-archived", "po-archived", "2026-06-20", {
        order: { _id: "po-archived", archived: true },
        inspection_record: ["archived-inspection"],
      }),
      qcRecord("qc-stale", "po-stale", "2026-06-30", {
        order: { _id: "po-stale", archived: true },
        inspection_record: ["missing-inspection"],
        qc_images: [{ key: "stale-qc.webp" }],
      }),
      qcRecord("qc-wrong-link", "po-wrong-link", "2026-06-29", {
        order: { _id: "po-wrong-link", archived: true },
        inspection_record: ["active-inspection"],
      }),
    ],
    [
      inspectionRecord("active-inspection", "qc-active", "2026-07-01", {
        qc_images: [{ key: "active.webp" }],
      }),
      inspectionRecord("archived-inspection", "qc-archived", "2026-06-20", {
        rejected_image: { key: "archived.webp" },
      }),
      inspectionRecord("unlinked-inspection", "qc-stale", "2026-06-30", {
        qc_images: [{ key: "unlinked.webp" }],
      }),
      inspectionRecord("wrong-link-inspection", "qc-wrong-link", "2026-06-29", {
        qc_images: [{ key: "wrong-link.webp" }],
      }),
    ],
  );

  assert.deepEqual(history.map((entry) => entry.inspection_record?._id), [
    "active-inspection", "archived-inspection",
  ]);
});

test("includes archived POs with surviving inspections in the two-PO fallback", () => {
  const history = selectHistory(
    [
      qcRecord("qc-archived", "po-archived", "2026-05-01", {
        order: { _id: "po-archived", archived: true },
        inspection_record: [{ _id: "linked-inspection" }, "archived-photo-inspection"],
        qc_images: [{ key: "archived-qc.webp" }],
      }),
      qcRecord("qc-stale", "po-stale", "2026-07-01", {
        order: { _id: "po-stale", archived: true },
        inspection_record: ["missing-inspection"],
        qc_images: [{ key: "stale-qc.webp" }],
      }),
      qcRecord("qc-active", "po-active", "2026-04-10"),
      qcRecord("qc-oldest", "po-oldest", "2026-03-10", {
        qc_images: [{ key: "oldest.webp" }],
      }),
    ],
    [
      inspectionRecord("linked-inspection", "qc-archived", "2026-04-15"),
      inspectionRecord("archived-photo-inspection", "qc-archived", "2026-04-01", {
        hardware_inspection: [{ key: "archived-inspection.webp" }],
      }),
      inspectionRecord("active-inspection", "qc-active", "2026-04-10", {
        qc_images: [{ key: "active.webp" }],
      }),
    ],
  );

  assert.deepEqual(history.map((entry) => entry.inspection_record?._id || entry.qc_record._id), [
    "qc-archived", "active-inspection", "archived-photo-inspection",
  ]);
});

test("previous-images requests return all 76 photos from an eligible archived PO across the cutoff", async (t) => {
  const current = {
    _id: "current-qc",
    order: { _id: "current-order", vendor: "Vendor A" },
    inspector: "inspector-1",
    item: { item_code: "ITEM-1" },
    last_inspected_date: "2026-12-29",
  };
  const archived = qcRecord("qc-archived", "20260273", "2026-10-30", {
    order: { _id: "po-archived", order_id: "20260273", archived: true, vendor: "Vendor A" },
    inspection_record: ["oct-30", "oct-27"],
  });
  const unrelated = qcRecord("qc-unrelated", "unrelated-order", "2026-10-28");
  const inspections = [
    inspectionRecord("oct-30", archived._id, "2026-10-30", {
      qc_images: [{ url: "https://example.com/oct-30.jpg" }],
    }),
    inspectionRecord("oct-27", archived._id, "2026-10-27", {
      qc_images: Array.from({ length: 75 }, (_, index) => ({
        url: `https://example.com/oct-27-${index}.jpg`,
      })),
    }),
    inspectionRecord("oct-28", unrelated._id, "2026-10-28", {
      qc_images: [{ url: "https://example.com/unrelated.jpg" }],
    }),
    inspectionRecord("dec-30", archived._id, "2026-12-30", {
      qc_images: [{ url: "https://example.com/later.jpg" }],
    }),
  ];
  const user = { role: "QC", _id: current.inspector };
  t.mock.method(QC, "findById", () => ({
    populate() { return this; },
    select() { return this; },
    then(resolve) { return Promise.resolve({ ...current, toObject: () => current }).then(resolve); },
  }));
  t.mock.method(QC, "find", (match) => {
    assert.deepEqual(match._id, { $ne: current._id });
    return {
      select(fields) { assert.match(fields, /inspection_record/); return this; },
      populate(options) {
        if (options.path === "order") {
          assert.deepEqual(options.match, applyDataAccessMatch(QC_READ_ORDER_MATCH, {
            ...user, qc_vendor_scope: [current.order.vendor],
          }));
          assert.match(options.select, /archived/);
        }
        return this;
      },
      lean: async () => [archived, unrelated],
    };
  });
  t.mock.method(Inspection, "find", (match) => {
    assert.deepEqual(match, { qc: { $in: [archived._id, unrelated._id] } });
    return { select() { return this; }, populate() { return this; }, lean: async () => inspections };
  });

  const res = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
  await getQCById({ params: { id: current._id }, query: { view: "previous_images" }, user }, res);
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.deepEqual(res.body.data.map((record) => ({
    po: record.order_id,
    archived: record.archived,
    date: record.inspection_date,
    count: record.qc_images.length,
  })), [
    { po: "20260273", archived: true, date: "2026-10-30", count: 1 },
    { po: "20260273", archived: true, date: "2026-10-27", count: 75 },
  ]);
  assert.equal(res.body.data[1].qc_images[74].url, "https://example.com/oct-27-74.jpg");
});
