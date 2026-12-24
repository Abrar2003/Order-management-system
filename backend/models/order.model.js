const mongoose = require("mongoose");
const {
  coerceVendorValueForSchema,
  embeddedVendorSchema,
  resolveDocumentVendorFields,
} = require("../helpers/vendorRef");

const ACTIVE_ORDER_STATUSES = [
  "Pending",
  "Under Inspection",
  "Inspection Done",
  "Partial Shipped",
  "Shipped",
];

const SHIPMENT_QUERY_STATUSES = [
  "Inspection Done",
  "Partial Shipped",
  "Shipped",
];

const normalizeShipmentInvoiceNumber = (value, fallback = "") => {
  const normalized = String(value ?? "").trim();
  return normalized || String(fallback ?? "").trim();
};

const RevisedEtdHistorySchema = new mongoose.Schema(
  {
    revised_etd: { type: Date, required: true },
    updated_at: { type: Date, default: Date.now },
    updated_by: {
      user: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "users",
        default: null,
      },
      name: { type: String, default: "" },
    },
  },
  { _id: false },
);

const AuditActorSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      default: null,
    },
    name: { type: String, default: "" },
  },
  { _id: false },
);

const ShippingReadinessSchema = new mongoose.Schema({
  confirmed: { type: Boolean, required: true },
  revision: { type: Number, required: true },
  item_code: String,
  hs_code: String,
  passed_quantity: Number,
  available_quantity: Number,
  updated_at: { type: Date, required: true },
  updated_by: { type: AuditActorSchema, required: true },
}, { _id: false });

const ReferenceDocumentCommentSchema = new mongoose.Schema({
  text: { type: String, required: true, trim: true, maxlength: 2000 },
  author: { type: AuditActorSchema, required: true },
  created_at: { type: Date, required: true },
});

const ReferenceDocumentFileSchema = new mongoose.Schema({
  name: { type: String, required: true },
  size: { type: Number, required: true },
  content_type: { type: String, required: true },
  key: { type: String, required: true },
  comments: { type: [ReferenceDocumentCommentSchema], default: [] },
});

const ReferenceDocumentBatchSchema = new mongoose.Schema({
  group_key: { type: String, required: true },
  uploader: { type: AuditActorSchema, required: true },
  uploaded_at: { type: Date, required: true },
  files: { type: [ReferenceDocumentFileSchema], required: true },
});

const ShipmentEntrySchema = new mongoose.Schema(
  {
    container: { type: String, trim: true, required: true },
    invoice_number: {
      type: String,
      trim: true,
      required: false,
      default: "",
    },
    stuffing_date: { type: Date },
    eudr_needed: { type: Boolean, default: false },
    shipping_ETD: { type: Date, default: null },
    shipping_ETA: { type: Date, default: null },
    quantity: { type: Number },
    pending: { type: Number },
    cases: [{ type: Number, required: true }],
    remaining_remarks: { type: String },
    stuffed_by: {
      // Keep legacy shipment rows saveable even if they were created before
      // stuffed_by was introduced. New shipment writes are still validated
      // at the controller layer before they reach the model.
      name: { type: String, default: "", trim: true },
      id: { type: mongoose.Schema.Types.ObjectId, default: null },
    },
    checked: {
      checked_by: { type: mongoose.Schema.Types.ObjectId, default: null },
      checked: { type: Boolean, required: true, default: false },
    },
    updated_at: { type: Date, default: Date.now },
    updated_by: { type: AuditActorSchema, default: () => ({}) },
  },
  { _id: true },
);

const ReminderSchema = new mongoose.Schema(
  {
    type: { type: String, enum: ["qc", "admin"], default: "qc", required: true },
    status: { type: String, enum: ["pending", "resolved"], default: "pending", required: true },
    comment: { type: String, required: true, trim: true, maxlength: 2000 },
    image: { type: mongoose.Schema.Types.Mixed, default: null },
    linked_qc: { type: mongoose.Schema.Types.ObjectId, ref: "qc", default: null },
    created_by: { type: AuditActorSchema, default: () => ({}) },
    createdAt: { type: Date, default: Date.now },
    resolved_by: { type: AuditActorSchema, default: null },
    resolvedAt: { type: Date, default: null },
  },
  { _id: true },
);

const Order_Schema = new mongoose.Schema(
  {
    order_id: { type: String, required: true },
    item: {
      item_code: { type: String, required: true },
      description: { type: String }
    },
    brand: { type: String, required: true },
    vendor: {
      type: embeddedVendorSchema,
      required: true,
      set: coerceVendorValueForSchema,
    },
    ETD: { type: Date },
    revised_ETD: { type: Date },
    revised_etd_history: { type: [RevisedEtdHistorySchema], default: [] },
    order_date: { type: Date, default: Date.now },
    status: {
      type: String,
      enum: [...ACTIVE_ORDER_STATUSES, "Cancelled"],
      default: "Pending",
    },
    total_po_cbm: { type: Number, default: 0, min: 0 },
    quantity: { type: Number, required: true },
    shipment: { type: [ShipmentEntrySchema], default: [] }, 
    shipping_readiness: { type: ShippingReadinessSchema, select: false },
    gcal: {
      calendarId: { type: String, default: null },
      eventId: { type: String, default: null },
      lastSyncedAt: { type: Date, default: null },
      lastSyncError: { type: String, default: null },
    },
    qc_record: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "qc",
      default: null,
    },
    reminders: { type: [ReminderSchema], default: [] },
    order_reference_documents: {
      type: [ReferenceDocumentBatchSchema],
      default: undefined,
      select: false,
    },
    manual_order_revision: { type: Number, default: 0, select: false },
    archived: { type: Boolean, default: false },
    archived_remark: { type: String, default: "" },
    archived_at: { type: Date, default: null },
    archived_previous_status: {
      type: String,
      enum: ACTIVE_ORDER_STATUSES,
      default: null,
    },
    archived_by: {
      user: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "users",
        default: null,
      },
      name: { type: String, default: "" },
    },
    updated_by: { type: AuditActorSchema, default: () => ({}) },
  },
  { timestamps: true }
);

// Exact PO + brand + vendor lookups drive calendar sync and order-link resolution.
Order_Schema.index(
  { order_id: 1, brand: 1, "vendor.vendor_id": 1 },
  { name: "orders_order_brand_vendor_idx" },
);

// The dashboard calendar finds current revised ETDs first, then original ETDs.
Order_Schema.index(
  { brand: 1, revised_ETD: 1, ETD: 1, order_id: 1 },
  { name: "orders_brand_effective_etd_calendar_idx" },
);

// PO + item lookups are used heavily for duplicate detection and previous-order replacement.
Order_Schema.index(
  { order_id: 1, "item.item_code": 1 },
  { name: "orders_order_item_code_idx" },
);

// Vendor/status screens page newest orders first, so keep the filter and recency sort together.
Order_Schema.index(
  { "vendor.vendor_id": 1, status: 1, order_date: -1, order_id: 1 },
  { name: "orders_vendor_status_order_date_idx" },
);

// Item drilldowns read many rows by item code and then sort by the latest order/update activity.
Order_Schema.index(
  { "item.item_code": 1, order_date: -1, updatedAt: -1, order_id: 1 },
  { name: "orders_item_code_activity_idx" },
);

// Shipment searches focus on shippable statuses and container lookups, so keep this index partial.
Order_Schema.index(
  {
    "shipment.container": 1,
    "vendor.vendor_id": 1,
    order_date: -1,
    updatedAt: -1,
    order_id: 1,
  },
  {
    name: "orders_shipment_container_vendor_idx",
    partialFilterExpression: {
      status: { $in: SHIPMENT_QUERY_STATUSES },
    },
  },
);

// Monthly shipment reporting filters shipped rows by status/archive and stuffing date,
// then groups by container/brand/vendor.
Order_Schema.index(
  {
    status: 1,
    archived: 1,
    "shipment.stuffing_date": 1,
    "shipment.container": 1,
    brand: 1,
    "vendor.vendor_id": 1,
  },
  {
    name: "orders_monthly_shipments_report_idx",
  },
);

// Archived-order pages sort by archive time; this replaces the old single-field archived index.
Order_Schema.index(
  { archived: 1, archived_at: -1, updatedAt: -1, order_id: -1 },
  {
    name: "orders_archived_list_idx",
    partialFilterExpression: { archived: true },
  },
);

Order_Schema.pre("validate", async function resolveVendorReferences() {
  await resolveDocumentVendorFields(this, { single: ["vendor"] });
});

Order_Schema.pre("validate", function backfillLegacyShipmentInvoices() {
  if (!Array.isArray(this.shipment)) return;

  this.shipment.forEach((entry) => {
    if (!entry) return;
    entry.invoice_number = normalizeShipmentInvoiceNumber(
      entry.invoice_number,
      "",
    );

    if (!entry.stuffed_by || typeof entry.stuffed_by !== "object") {
      entry.stuffed_by = {};
    }

    if (!String(entry.stuffed_by.name || "").trim()) {
      entry.stuffed_by.name = String(entry.updated_by?.name || "").trim();
    }

    if (!entry.stuffed_by.id && entry.updated_by?.user) {
      entry.stuffed_by.id = entry.updated_by.user;
    }
  });
});

Order_Schema.index({ "shipment.container": 1 }, { collation: { locale: "en", strength: 2 } });
Order_Schema.index({ "shipment._id": 1 });
Order_Schema.index({ "vendor.vendor_id": 1 });
Order_Schema.index({ "item.item_code": 1 });
Order_Schema.index({ "order_reference_documents.group_key": 1 }, { sparse: true });
module.exports = mongoose.model("orders", Order_Schema);
