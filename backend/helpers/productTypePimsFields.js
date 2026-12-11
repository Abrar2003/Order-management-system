const PIMS_PRODUCT_TYPES = ["table", "cabinet"];

const ensureGroup = (template, key, label, order) => {
  const existing = template.groups.find((group) => group.key === key);
  if (existing) return existing;
  template.groups.push({ key, label, order, fields: [] });
  return template.groups.at(-1);
};

const placeField = (template, target, config) => {
  if (target.fields.some((field) => field.key === config.key)) return false;

  const source = template.groups.find((group) => group.fields.some((field) => field.key === config.key));
  const index = source?.fields.findIndex((field) => field.key === config.key);
  const previous = source?.fields.splice(index, 1)[0];
  const order = Math.max(0, ...target.fields.map((field) => Number(field.order) || 0)) + 10;
  target.fields.push({
    ...(previous?.toObject ? previous.toObject() : previous),
    ...config,
    order,
    is_active: true,
  });
  return true;
};

const applyProductTypePimsFields = (template) => {
  if (!PIMS_PRODUCT_TYPES.includes(template.key)) return false;

  const basicInfo = ensureGroup(template, "basic_info", "Basic Info", 10);
  const storage = ensureGroup(template, "storage", "Storage", 70);
  const maintenance = ensureGroup(template, "maintenance", "Maintenance", 95);
  return [
    placeField(template, basicInfo, {
      key: "season", label: "Season", input_type: "text", value_type: "string",
      description: "For example, SS26 or FW26.", source_headers: ["Season"],
    }),
    placeField(template, maintenance, {
      key: "maintenance_text", label: "Maintenance", input_type: "textarea", value_type: "string",
      source_headers: ["Maintenance", "Maintenance Text"],
    }),
    placeField(template, storage, {
      key: "carrying_capacity", label: "Carrying Capacity", input_type: "number", value_type: "number",
      unit: "kg", source_headers: ["Carrying capacity"],
      validation: storage.fields.some((field) => field.key === "storage_enabled")
        ? { visible_when: { storage_enabled: [true] } } : {},
    }),
  ].some(Boolean);
};

module.exports = { PIMS_PRODUCT_TYPES, applyProductTypePimsFields };
