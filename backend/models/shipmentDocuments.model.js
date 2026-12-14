const mongoose = require("mongoose");

const fileSchema = new mongoose.Schema({
  key: { type: String, required: true },
  name: { type: String, required: true },
  content_type: { type: String, required: true },
}, { _id: false });

const shipmentDocumentsSchema = new mongoose.Schema({
  uploader: { type: mongoose.Schema.Types.ObjectId, required: true },
  container: { type: String, required: true },
  stuffing_date: { type: String, required: true },
  invoice_number: { type: String, default: "" },
  invoice: { type: fileSchema, required: true },
  packing_list: { type: fileSchema, required: true },
}, { timestamps: true });

module.exports = mongoose.model("ShipmentDocuments", shipmentDocumentsSchema);
