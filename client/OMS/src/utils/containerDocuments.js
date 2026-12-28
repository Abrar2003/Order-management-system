const EXTENSIONS = [".pdf", ".xls", ".xlsx", ".ods", ".csv"];
export const CONTAINER_DOCUMENT_ACCEPT = EXTENSIONS.join(",");
export const CONTAINER_DOCUMENT_FIELDS = [
  { key: "invoice_file", label: "Invoice" },
  { key: "packing_list_file", label: "Packing List" },
];

export function validateContainerDocuments(files) {
  for (const { key, label } of CONTAINER_DOCUMENT_FIELDS) {
    const file = files[key];
    if (!file) continue;
    if (!EXTENSIONS.some((extension) => file.name.trim().toLowerCase().endsWith(extension))) {
      return `${label} must be a PDF, XLS, XLSX, ODS, or CSV file.`;
    }
    if (!file.size || file.size > 10 * 1024 * 1024) {
      return `${label} must be non-empty and at most 10 MB.`;
    }
  }
  return "";
}

export function withContainerDocuments(fields, files) {
  const selected = CONTAINER_DOCUMENT_FIELDS.filter(({ key }) => files[key]);
  if (!selected.length) return fields;

  const form = new FormData();
  for (const [key, value] of Object.entries(fields)) form.append(key, value);
  for (const { key } of selected) form.append(key, files[key]);
  return form;
}
