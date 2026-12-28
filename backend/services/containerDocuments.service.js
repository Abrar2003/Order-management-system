const path = require("node:path");
const { createHash } = require("node:crypto");
const ContainerDocument = require("../models/containerDocument.model");
const storage = require("./wasabiStorage.service");

const TYPES = new Map([
  [".pdf", "application/pdf"],
  [".xls", "application/vnd.ms-excel"],
  [".xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
  [".ods", "application/vnd.oasis.opendocument.spreadsheet"],
  [".csv", "text/csv"],
]);

const FIELDS = [
  { name: "invoice_file", maxCount: 1 },
  { name: "packing_list_file", maxCount: 1 },
];
const MAX_FILE_SIZE = 10 * 1024 * 1024;
const FILE_FORMAT_MESSAGE = "Use PDF, XLS, XLSX, ODS, or CSV for container documents.";
const ORIGINAL_VERSION = "original";
const DIGEST = /^[a-f0-9]{64}$/;
const getContentType = (filename) => TYPES.get(path.extname(filename).toLowerCase());
const storageKey = (id, kind, version = ORIGINAL_VERSION) =>
  `container-documents/${id}/${kind}${version === ORIGINAL_VERSION ? "" : `/${version}`}`;
const shipmentKey = (type, parentId, shipmentId) => `${type}:${parentId}:${shipmentId}`;
const digest = (value) => createHash("sha256").update(value).digest("hex");
const requestError = (statusCode, message) => Object.assign(new Error(message), { statusCode });

function getFileForShipment(batch, file, key) {
  const version = file.replacements?.find((entry) => entry.shipment_keys.includes(key));
  return {
    id: batch._id,
    kind: file.kind,
    version: version?._id || ORIGINAL_VERSION,
    name: version?.name ?? file.name,
    content_type: version?.content_type ?? file.content_type,
    uploaded_at: version?.uploaded_at ?? batch.uploaded_at,
  };
}

function parseReplacementTargets(raw, files) {
  if (raw === undefined) return {};
  let targets;
  try {
    targets = JSON.parse(raw);
  } catch {
    throw requestError(400, "Invalid document replacement.");
  }
  if (!targets || Array.isArray(targets) || typeof targets !== "object") {
    throw requestError(400, "Invalid document replacement.");
  }

  for (const [field, target] of Object.entries(targets)) {
    if (!FIELDS.some(({ name }) => name === field) || !files?.[field]?.length ||
        typeof target?.id !== "string" || !DIGEST.test(target.id) ||
        typeof target.version !== "string" || (target.version !== ORIGINAL_VERSION && !DIGEST.test(target.version)) ||
        typeof target.shipment_key !== "string") {
      throw requestError(400, "Choose the document to replace and select a replacement file.");
    }
  }
  return targets;
}

async function prepareReplacement(upload, target, shipmentKeys, userId) {
  const { id, version, shipment_key: anchor } = target;
  const { kind, name, content_type } = upload.metadata;
  const notFound = () => requestError(404, "The document to replace was not found in this container.");
  if (!shipmentKeys.includes(anchor)) throw notFound();

  const batch = await ContainerDocument.findOne({ _id: id, shipment_keys: anchor }).lean();
  const file = batch?.files.find((entry) => entry.kind === kind);
  if (!file) throw notFound();

  // The same submitted replacement can be retried after a lost response.
  const replacementId = digest(JSON.stringify([version, upload.metadata, digest(upload.buffer)]));
  const activeAnchor = getFileForShipment(batch, file, anchor).version;
  if (activeAnchor !== version && activeAnchor !== replacementId) {
    throw requestError(409, "This document has changed. Reopen Update Container and choose the current file.");
  }

  const previousReplacements = file.replacements || [];
  const activeVersions = new Map(previousReplacements.flatMap((entry) =>
    entry.shipment_keys.map((key) => [key, entry._id]),
  ));
  const scopedKeys = new Set(shipmentKeys);
  const replacedKeys = new Set(batch.shipment_keys.filter((key) =>
    scopedKeys.has(key) && (activeVersions.get(key) || ORIGINAL_VERSION) === version,
  ));
  if (!replacedKeys.size) return null;

  const existingReplacement = previousReplacements.find((entry) => entry._id === replacementId);
  const replacement = {
    _id: replacementId,
    name,
    content_type,
    shipment_keys: [...(existingReplacement?.shipment_keys || []), ...replacedKeys],
    uploaded_at: existingReplacement?.uploaded_at || new Date(),
    uploaded_by: existingReplacement?.uploaded_by || userId,
  };
  const replacements = previousReplacements
    .filter((entry) => entry._id !== replacementId)
    .map((entry) => ({
      ...entry,
      shipment_keys: entry.shipment_keys.filter((key) => !replacedKeys.has(key)),
    }))
    .filter((entry) => entry.shipment_keys.length);
  replacements.push(replacement);

  return {
    id,
    kind,
    revision: file.revision,
    replacements,
    object: { ...upload, key: storageKey(id, kind, replacementId) },
  };
}

async function commitReplacement({ id, kind, revision, replacements }) {
  const result = await ContainerDocument.updateOne({
    _id: id,
    files: { $elemMatch: { kind, revision: revision ?? { $exists: false } } },
  }, {
    $set: { "files.$.replacements": replacements },
    $inc: { "files.$.revision": 1 },
  });
  if (!result.matchedCount) {
    throw requestError(409, "This document changed during the upload. Reopen Update Container and choose the current file.");
  }
}

async function saveFiles(files, shipmentKeys, userId, rawReplacementTargets) {
  const targets = parseReplacementTargets(rawReplacementTargets, files);
  const uploads = FIELDS.flatMap(({ name: field }) => {
    const file = files?.[field]?.[0];
    if (!file) return [];
    const name = file.originalname.trim();
    const contentType = getContentType(name);
    if (!contentType || name.length > 255 || /[\u0000-\u001f\u007f]/.test(name)) {
      throw requestError(400, FILE_FORMAT_MESSAGE);
    }
    if (!file.size || file.size > MAX_FILE_SIZE) {
      throw requestError(400, "Each document must be non-empty and at most 10 MB.");
    }
    return [{
      buffer: file.buffer,
      metadata: { kind: field.replace(/_file$/, ""), name, content_type: contentType },
      target: targets[field],
    }];
  });
  if (!uploads.length) return;
  if (!storage.isConfigured()) {
    throw requestError(503, "Container document storage is unavailable.");
  }

  const shipment_keys = [...new Set(shipmentKeys)].sort();
  const newUploads = uploads.filter(({ target }) => !target);
  const filesMetadata = newUploads.map(({ metadata }) => metadata);
  // A retry after a lost response should point to the same files and batch.
  const fingerprints = newUploads.map(({ buffer, metadata }) => ({
    ...metadata,
    digest: digest(buffer),
  }));
  const id = digest(JSON.stringify([shipment_keys, fingerprints]));
  const [existingBatch, ...replacementPlans] = await Promise.all([
    newUploads.length ? ContainerDocument.exists({ _id: id }) : null,
    ...uploads.filter(({ target }) => target)
      .map((upload) => prepareReplacement(upload, upload.target, shipment_keys, userId)),
  ]);
  const replacements = replacementPlans.filter(Boolean);
  const newBatchUploads = existingBatch ? [] : newUploads.map((upload) => ({
    ...upload,
    key: storageKey(id, upload.metadata.kind),
  }));
  const storageUploads = [...newBatchUploads, ...replacements.map(({ object }) => object)];
  const uploadResults = await Promise.allSettled(storageUploads.map(({ buffer, key, metadata }) => storage.uploadBuffer({
    buffer,
    key,
    contentType: metadata.content_type,
    cacheControl: "private, no-store",
  })));
  const failedUpload = uploadResults.find((result) => result.status === "rejected");
  if (failedUpload) {
    throw Object.assign(requestError(502, "Could not upload the container documents. Try again."), {
      cause: failedUpload.reason,
    });
  }
  await Promise.all(replacements.map(commitReplacement));
  if (newBatchUploads.length) {
    await ContainerDocument.updateOne({ _id: id }, {
      $setOnInsert: { shipment_keys, files: filesMetadata, uploaded_at: new Date(), uploaded_by: userId },
    }, { upsert: true });
  }
}

async function listFilesByShipment(shipmentKeys) {
  if (!shipmentKeys.length) return new Map();
  const visibleKeys = new Set(shipmentKeys);
  const batches = await ContainerDocument.find({ shipment_keys: { $in: [...visibleKeys] } })
    .select("files shipment_keys uploaded_at")
    .sort({ uploaded_at: -1 })
    .lean();
  const byShipment = new Map();

  for (const batch of batches) {
    for (const key of batch.shipment_keys) {
      if (!visibleKeys.has(key)) continue;
      if (!byShipment.has(key)) byShipment.set(key, []);
      byShipment.get(key).push(...batch.files.map((file) => getFileForShipment(batch, file, key)));
    }
  }
  return byShipment;
}

const getDownloadUrl = (file) => storage.getSignedObjectUrl(storageKey(file.id, file.kind, file.version), {
  download: true,
  filename: file.name,
  contentType: file.content_type,
  expiresIn: 60,
});

module.exports = { FIELDS, MAX_FILE_SIZE, FILE_FORMAT_MESSAGE, getContentType, shipmentKey, saveFiles, listFilesByShipment, getFileForShipment, getDownloadUrl };
