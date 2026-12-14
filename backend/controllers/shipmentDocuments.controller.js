const path = require("node:path");
const mongoose = require("mongoose");
const multer = require("multer");
const AdmZip = require("adm-zip");
const Order = require("../models/order.model");
const Sample = require("../models/sample.model");
const ShipmentDocuments = require("../models/shipmentDocuments.model");
const { GENERIC_UPLOAD_MAX_FILE_SIZE, handleGenericUploadErrors } = require("../config/multer.config");
const { parseDateOnly } = require("../helpers/dateOnly");
const { applyDataAccessMatch } = require("../services/userDataAccess.service");
const storage = require("../services/wasabiStorage.service");

const documentFields = { invoice: "Invoice", packing_list: "Packing list" };
const contentTypes = {
  ".pdf": "application/pdf",
  ".xls": "application/vnd.ms-excel",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
};
const zipEntries = { ".xlsx": "xl/workbook.xml", ".docx": "word/document.xml" };
const xlsHeader = Buffer.from("d0cf11e0a1b11ae1", "hex");
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { files: 2, fields: 3, fileSize: GENERIC_UPLOAD_MAX_FILE_SIZE, fieldSize: 4096 },
}).fields(Object.keys(documentFields).map((name) => ({ name, maxCount: 1 })));

const readUpload = (req, res, next) => {
  upload(req, res, (error) => handleGenericUploadErrors(error, req, res, next));
};

const documentMatchesType = (buffer, extension) => {
  if (extension === ".pdf") return buffer.subarray(0, 5).toString() === "%PDF-";
  if (extension === ".xls") return buffer.subarray(0, xlsHeader.length).equals(xlsHeader);
  try {
    const archive = new AdmZip(buffer);
    return Boolean(archive.getEntry("[Content_Types].xml") && archive.getEntry(zipEntries[extension]));
  } catch {
    return false;
  }
};

const shipmentContext = (value = {}) => ({
  container: String(value?.container ?? "").trim().toUpperCase(),
  stuffing_date: String(value?.stuffing_date ?? "").trim(),
  invoice_number: String(value?.invoice_number ?? "").trim(),
});

const create = async (req, res) => {
  const context = shipmentContext(req.body);
  if (!/^[A-Z]{4}-\d{6}-\d$/.test(context.container) ||
      !/^\d{4}-\d{2}-\d{2}$/.test(context.stuffing_date) || !parseDateOnly(context.stuffing_date)) {
    return res.status(400).json({ message: "Enter a valid container number and shipping date first." });
  }
  const documents = [];
  for (const [field, label] of Object.entries(documentFields)) {
    const file = req.files?.[field]?.[0];
    const name = file?.originalname?.trim() || "";
    if (!name) return res.status(400).json({ message: `${label} file is required.` });
    const extension = path.extname(name).toLowerCase();
    if (!Object.hasOwn(contentTypes, extension) || name.length > 255 ||
        /[\\/\u0000-\u001f\u007f]/.test(name) || !documentMatchesType(file.buffer, extension)) {
      return res.status(400).json({ message: `${label} must be a PDF, Excel (.xls or .xlsx), or DOCX file.` });
    }
    documents.push({
      field,
      buffer: file.buffer,
      metadata: {
        key: storage.createStorageKey({ folder: "shipment-documents", originalName: name, extension }),
        name,
        content_type: contentTypes[extension],
      },
    });
  }

  if (!storage.isConfigured()) return res.status(503).json({ message: "Document storage is unavailable." });
  const uploads = await Promise.allSettled(documents.map(({ buffer, metadata }) =>
    storage.uploadBuffer({ buffer, key: metadata.key, contentType: metadata.content_type }),
  ));
  try {
    const failure = uploads.find((result) => result.status === "rejected");
    if (failure) throw failure.reason;
    const saved = await ShipmentDocuments.create({
      ...context,
      uploader: req.user._id,
      ...Object.fromEntries(documents.map(({ field, metadata }) => [field, metadata])),
    });
    return res.status(201).json({ id: saved._id });
  } catch (error) {
    await Promise.allSettled(documents.map(({ metadata }) => storage.deleteObject(metadata.key)));
    console.error("Shipment document upload failed", error.message);
    return res.status(503).json({ message: "Could not save both documents. Try uploading them again." });
  }
};

const requireDocuments = ({ newSample = false } = {}) => async (req, res, next) => {
  const id = req.body?.shipment_documents_id;
  const shipment = newSample
    ? Array.isArray(req.body?.shipment) && req.body.shipment.length === 1 && req.body.shipment[0]
    : req.body;
  if (typeof id !== "string" || !mongoose.isObjectIdOrHexString(id) || !shipment) {
    return res.status(400).json({ message: "Upload both an invoice and a packing list." });
  }
  const documents = await ShipmentDocuments.findOne({
    _id: id,
    uploader: req.user._id,
    ...shipmentContext(shipment),
  }).select("_id").lean();
  if (!documents) {
    return res.status(400).json({ message: "Upload the invoice and packing list for these shipment details." });
  }
  req.shipmentDocumentsId = documents._id;
  return next();
};

const findOutOfScopeShipment = (model, match, user, options) => {
  const scope = applyDataAccessMatch({}, user, options);
  return Object.keys(scope).length ? model.exists({ ...match, $nor: [scope] }) : null;
};

const download = async (req, res) => {
  const { id, type } = req.params;
  const notFound = () => res.status(404).json({ message: "Shipment document not found." });
  if (!mongoose.isObjectIdOrHexString(id) || !Object.hasOwn(documentFields, type)) {
    return notFound();
  }
  const match = { "shipment.documents_id": id };
  const sampleScope = { vendorFields: ["vendor"] };
  // A single invoice or packing list can cover every shipment in the batch.
  const [order, sample, hiddenOrder, hiddenSample] = await Promise.all([
    Order.exists(applyDataAccessMatch({ ...match, archived: { $ne: true }, status: { $ne: "Cancelled" } }, req.user)),
    Sample.exists(applyDataAccessMatch(match, req.user, sampleScope)),
    findOutOfScopeShipment(Order, match, req.user),
    findOutOfScopeShipment(Sample, match, req.user, sampleScope),
  ]);
  if (!(order || sample) || hiddenOrder || hiddenSample) return notFound();
  const documents = await ShipmentDocuments.findById(id).select(type).lean();
  const file = documents?.[type];
  if (!file) return notFound();
  const url = await storage.getSignedObjectUrl(file.key, {
    download: true,
    filename: file.name,
    contentType: file.content_type,
    expiresIn: 300,
  });
  return res.set("Cache-Control", "private, no-store").redirect(url);
};

module.exports = { create, download, readUpload, requireDocuments };
