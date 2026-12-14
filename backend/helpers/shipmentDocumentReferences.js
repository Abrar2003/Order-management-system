const preserveShipmentDocumentReferences = (currentEntries, updatedEntries) => {
  const references = new Map((currentEntries || [])
    .filter((entry) => entry._id && entry.documents_id)
    .map((entry) => [String(entry._id), entry.documents_id]));
  for (const entry of updatedEntries) {
    const documentsId = references.get(String(entry._id));
    if (documentsId) entry.documents_id = documentsId;
  }
  return updatedEntries;
};

module.exports = { preserveShipmentDocumentReferences };
