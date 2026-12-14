const mongoose = require("mongoose");

const vendorSchema = new mongoose.Schema({
  name: {
    type: String,
    required: true,
  },
  owner_name: {
    type: String,
  },
  email: {
    type: String,
  },
  phone: {
    type: String,
  },
  address: {
    type: String,
  },
  gst: { type: String, trim: true, uppercase: true, default: "" },
  pan: { type: String, trim: true, uppercase: true, default: "" },
  country: {
    type: String,
    trim: true,
    default: "India",
    enum: ["India", "China", "Vietnam", "Indonesia"],
  },
  vendor_code: [
    {
      _id: false,
      brand: { type: String, trim: true, default: "" },
      code: { type: String, trim: true, default: "" },
    },
  ],
  contact_person: [
    {
      name: { type: String },
      email: { type: String },
      phone: { type: String },
      type: { type: String, enum: ["merchant", "shipment"] },
    },
  ],
  brands: [
    {
      brand_id: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "brands",
      },
      brand_name: {
        type: String,
      },
    },
  ],
  default_shipping_time: {
    type: Number,
    default: 0,
  },
  is_active: {
    type: Boolean,
    default: true,
  },
  created_at: {
    type: Date,
    default: Date.now,
  },
  created_by: {
    type: new mongoose.Schema({
      user: { type: mongoose.Schema.Types.ObjectId, ref: "users", required: true, immutable: true },
      name: { type: String, trim: true, immutable: true },
    }, { _id: false }),
    immutable: true,
  },
  updated_at: {
    type: Date,
    default: Date.now,
  },
  merge_aliases: {
    type: [new mongoose.Schema({
      vendor_id: { type: mongoose.Schema.Types.ObjectId, ref: "Vendor", required: true },
      name: { type: String, trim: true, required: true },
    }, { _id: false })],
    default: undefined,
  },
  merged_into: { type: mongoose.Schema.Types.ObjectId, ref: "Vendor" },
  deleted_at: {
    type: Date,
  },
});

module.exports = mongoose.models.Vendor || mongoose.model("Vendor", vendorSchema, "vendors");
