const mongoose = require("mongoose");

const replacementSchema = new mongoose.Schema({
  _id: { type: String, required: true },
  name: { type: String, required: true },
  content_type: { type: String, required: true },
  shipment_keys: [{ type: String, required: true }],
  uploaded_at: { type: Date, required: true },
  uploaded_by: { type: mongoose.Schema.Types.ObjectId, required: true },
});

const fileSchema = new mongoose.Schema({
  kind: { type: String, enum: ["invoice", "packing_list"], required: true },
  name: { type: String, required: true },
  content_type: { type: String, required: true },
  revision: { type: Number },
  replacements: { type: [replacementSchema], default: undefined },
}, { _id: false });

const containerDocumentSchema = new mongoose.Schema({
  _id: String,
  shipment_keys: [{ type: String, required: true }],
  files: [fileSchema],
  uploaded_at: { type: Date, required: true },
  uploaded_by: { type: mongoose.Schema.Types.ObjectId, required: true },
});

containerDocumentSchema.index({ shipment_keys: 1 });

module.exports = mongoose.model("container_documents", containerDocumentSchema);
