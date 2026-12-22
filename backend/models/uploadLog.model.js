const mongoose = require("mongoose");
const {
  coerceVendorArrayForSchema,
  coerceVendorValueForSchema,
  embeddedVendorSchema,
  isEmbeddedVendor,
  resolveVendorFromInput,
  resolveDocumentVendorFields,
} = require("../helpers/vendorRef");

const UploadedOrderSummarySchema = new mongoose.Schema(
  {
    order_id: { type: String, required: true, trim: true },
    items_count: { type: Number, default: 0, min: 0 },
    remark: { type: String, default: "", trim: true },
  },
  { _id: false },
);

const VendorUploadSummarySchema = new mongoose.Schema(
  {
    brand: { type: String, required: true, trim: true },
    vendor: {
      type: embeddedVendorSchema,
      required: true,
      set: coerceVendorValueForSchema,
    },
    uploaded_order_ids: { type: [String], default: [] },
    uploaded_orders_count: { type: Number, default: 0, min: 0 },
    uploaded_items_count: { type: Number, default: 0, min: 0 },
    items_per_order: { type: [UploadedOrderSummarySchema], default: [] },
    missing_open_order_ids: { type: [String], default: [] },
    missing_open_orders_count: { type: Number, default: 0, min: 0 },
    remark: { type: String, default: "", trim: true },
  },
  { _id: false },
);

const DuplicateEntrySchema = new mongoose.Schema(
  {
    order_id: { type: String, default: "", trim: true },
    item_code: { type: String, default: "", trim: true },
    reason: { type: String, default: "", trim: true },
  },
  { _id: false },
);

const UploadConflictSchema = new mongoose.Schema(
  {
    type: {
      type: String,
      default: "OPEN_ORDER_MISSING_IN_UPLOAD",
      enum: ["OPEN_ORDER_MISSING_IN_UPLOAD"],
    },
    brand: { type: String, required: true, trim: true },
    vendor: {
      type: embeddedVendorSchema,
      required: true,
      set: coerceVendorValueForSchema,
    },
    order_id: { type: String, required: true, trim: true },
    message: { type: String, required: true, trim: true },
  },
  { _id: false },
);

const UploadLogSchema = new mongoose.Schema(
  {
    uploaded_by: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      default: null,
    },
    uploaded_by_name: { type: String, default: "", trim: true },
    source_filename: { type: String, default: "", trim: true },
    source_size_bytes: { type: Number, default: 0, min: 0 },
    source_file_storage: {
      key: { type: String, default: "", trim: true },
      originalName: { type: String, default: "", trim: true },
      contentType: { type: String, default: "", trim: true },
      size: { type: Number, default: 0, min: 0 },
    },

    total_rows_received: { type: Number, default: 0, min: 0 },
    total_rows_unique: { type: Number, default: 0, min: 0 },
    inserted_item_rows: { type: Number, default: 0, min: 0 },
    updated_item_rows: { type: Number, default: 0, min: 0 },
    manual_request_hash: { type: String, select: false },
    duplicate_count: { type: Number, default: 0, min: 0 },
    duplicate_entries: { type: [DuplicateEntrySchema], default: [] },

    uploaded_brands: { type: [String], default: [] },
    uploaded_vendors: {
      type: [embeddedVendorSchema],
      default: [],
      set: coerceVendorArrayForSchema,
    },
    total_distinct_orders_uploaded: { type: Number, default: 0, min: 0 },

    vendor_summaries: { type: [VendorUploadSummarySchema], default: [] },
    conflicts: { type: [UploadConflictSchema], default: [] },
    remarks: { type: [String], default: [] },

    status: {
      type: String,
      enum: ["success", "success_with_conflicts", "failed"],
      default: "success",
    },
    error_message: { type: String, default: "", trim: true },
  },
  { timestamps: true },
);

UploadLogSchema.index({ createdAt: -1 });
UploadLogSchema.index({ uploaded_by: 1, createdAt: -1 });
UploadLogSchema.index({ uploaded_brands: 1, createdAt: -1 });
UploadLogSchema.index({ "uploaded_vendors.vendor_id": 1, createdAt: -1 });
UploadLogSchema.index({ "vendor_summaries.brand": 1, createdAt: -1 });
UploadLogSchema.index({ "vendor_summaries.vendor.vendor_id": 1, createdAt: -1 });
UploadLogSchema.index({ "conflicts.brand": 1, "conflicts.vendor.vendor_id": 1, "conflicts.order_id": 1 });

UploadLogSchema.pre("validate", async function resolveVendorReferences() {
  await resolveDocumentVendorFields(this, { array: ["uploaded_vendors"] });

  if (Array.isArray(this.vendor_summaries)) {
    for (const summary of this.vendor_summaries) {
      if (!summary?.vendor || isEmbeddedVendor(summary.vendor)) continue;
      summary.vendor = await resolveVendorFromInput(summary.vendor);
    }
  }

  if (Array.isArray(this.conflicts)) {
    for (const conflict of this.conflicts) {
      if (!conflict?.vendor || isEmbeddedVendor(conflict.vendor)) continue;
      conflict.vendor = await resolveVendorFromInput(conflict.vendor);
    }
  }
});

module.exports = mongoose.model("upload_logs", UploadLogSchema);
