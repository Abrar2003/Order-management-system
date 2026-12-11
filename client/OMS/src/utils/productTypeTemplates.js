import { BOX_ENTRY_TYPES, BOX_PACKAGING_MODES } from "./measuredSizeForm.js";

const NUMBER_LIST_ENTRY_LIMIT = 4;

export const PRODUCT_TYPE_TEMPLATE_STATUSES = Object.freeze([
  "draft",
  "active",
  "inactive",
  "archived",
]);

export const PRODUCT_TYPE_TEMPLATE_INPUT_TYPES = Object.freeze([
  "text",
  "textarea",
  "number",
  "number_list",
  "boolean",
  "select",
  "multiselect",
  "date",
  "item_size",
  "box_size",
  "file",
]);

export const PRODUCT_TYPE_TEMPLATE_VALUE_TYPES = Object.freeze([
  "string",
  "number",
  "boolean",
  "date",
  "array",
  "object",
]);

const normalizeText = (value) => String(value ?? "").trim();

export const normalizeTemplateKey = (value) =>
  normalizeText(value)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_+|_+$/g, "");

export const getProductTypeTemplateForEdit = (templates = [], key = "", version = 0) => {
  const currentKey = normalizeTemplateKey(key);
  const currentVersion = Number(version || 0);
  if (!currentKey) return null;

  return templates.reduce((selected, template) => {
    const templateVersion = Number(template?.version || 0);
    if (
      normalizeTemplateKey(template?.key) !== currentKey ||
      templateVersion <= 0 ||
      (templateVersion !== currentVersion &&
        !(template?.status === "active" && templateVersion > currentVersion))
    ) return selected;

    return templateVersion > Number(selected?.version || 0) ? template : selected;
  }, null);
};

export const isBlankValue = (value) => {
  if (value === undefined || value === null) return true;
  if (typeof value === "string") {
    return normalizeText(value) === "";
  }
  if (Array.isArray(value)) {
    return value.length === 0 || value.every((entry) => isBlankValue(entry));
  }
  return false;
};

export const sortTemplateGroups = (groups = []) =>
  (Array.isArray(groups) ? groups : [])
    .filter((group) => group?.is_active !== false)
    .map((group) => ({
      ...group,
      fields: (Array.isArray(group?.fields) ? group.fields : [])
        .filter((field) => field?.is_active !== false)
        .sort((left, right) => Number(left?.order || 0) - Number(right?.order || 0)),
    }))
    .sort((left, right) => Number(left?.order || 0) - Number(right?.order || 0));

export const sortTemplateFormFields = (fields = []) =>
  [...fields].sort(
    (left, right) => {
      const priority = (field) =>
        normalizeTemplateKey(field?.key).endsWith("_material_enabled")
          ? -1
          : Number(normalizeTemplateKey(field?.input_type) === "boolean");
      return priority(left) - priority(right);
    },
  );

export const flattenTemplateFields = (template = {}) =>
  sortTemplateGroups(template?.groups).flatMap((group) =>
    (Array.isArray(group?.fields) ? group.fields : []).map((field) => ({
      ...field,
      group_key: normalizeTemplateKey(group?.key),
      group_label: normalizeText(group?.label),
    })),
  );

const getSavedProductSpecFields = (item) => {
  const fields = item?.product_specs?.fields;
  return Array.isArray(fields) ? fields : [];
};

const isPimsField = (field) => normalizeTemplateKey(field?.group_key) === "pims";

export const getDisplayedProductSpecFields = (item) => {
  const fields = getSavedProductSpecFields(item);
  return normalizeTemplateKey(item?.product_type?.key) === "table"
    ? fields.filter((field) => !isPimsField(field))
    : fields;
};

export const isTemplateFieldVisible = (field = {}, fieldValues = {}) => {
  const visibleWhen = field?.validation?.visible_when;
  if (!visibleWhen || typeof visibleWhen !== "object" || Array.isArray(visibleWhen)) {
    return true;
  }

  return Object.entries(visibleWhen).every(([fieldKey, allowedValues]) =>
    (Array.isArray(allowedValues) ? allowedValues : [allowedValues]).includes(
      fieldValues?.[normalizeTemplateKey(fieldKey)],
    ),
  );
};

export const createEmptyItemSizeEntry = (remark = "") => ({
  L: "",
  B: "",
  H: "",
  net_weight: "",
  gross_weight: "",
  remark: normalizeTemplateKey(remark),
});

export const createEmptyBoxSizeEntry = ({
  remark = "",
  boxType = BOX_ENTRY_TYPES.INDIVIDUAL,
} = {}) => ({
  L: "",
  B: "",
  H: "",
  net_weight: "",
  gross_weight: "",
  remark: normalizeTemplateKey(remark || boxType),
  box_type: normalizeTemplateKey(boxType || BOX_ENTRY_TYPES.INDIVIDUAL) || BOX_ENTRY_TYPES.INDIVIDUAL,
  item_count_in_inner:
    normalizeTemplateKey(boxType) === BOX_ENTRY_TYPES.INNER ? "" : "0",
  box_count_in_master:
    normalizeTemplateKey(boxType) === BOX_ENTRY_TYPES.MASTER ? "" : "0",
});

export const getDefaultValueTypeForInputType = (inputType = "text") => {
  switch (normalizeTemplateKey(inputType)) {
    case "number":
      return "number";
    case "number_list":
      return "array";
    case "boolean":
      return "boolean";
    case "date":
      return "date";
    case "multiselect":
      return "array";
    case "file":
      return "object";
    default:
      return "string";
  }
};

const serializeFileMetadata = (file) => {
  if (!file) return null;
  return {
    name: normalizeText(file?.name),
    size: Number(file?.size || 0),
    type: normalizeText(file?.type),
    last_modified: Number(file?.lastModified || 0),
  };
};

const toInputString = (value) => {
  if (value === undefined || value === null) return "";
  return String(value);
};

const toStoredSizeNumberString = (value) => {
  if (value === undefined || value === null) return "";
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) return "";
  return String(parsed).replace(/\.0+$/, "").replace(/(\.\d*?)0+$/, "$1");
};

const toStoredNumberListValues = (values = []) =>
  (Array.isArray(values) ? values : [])
    .map((value) => toStoredSizeNumberString(value))
    .filter((value) => value !== "");

const extractProductSpecFieldValue = (entry = {}) => {
  const valueType = normalizeTemplateKey(entry?.value_type);
  switch (valueType) {
    case "number":
      return entry?.value_number ?? "";
    case "boolean":
      return entry?.value_boolean ?? null;
    case "date":
      return entry?.value_date
        ? new Date(entry.value_date).toISOString().slice(0, 10)
        : "";
    case "array":
      if (normalizeTemplateKey(entry?.input_type) === "number_list") {
        return toStoredNumberListValues(entry?.value_array);
      }
      return Array.isArray(entry?.value_array) ? entry.value_array : [];
    case "object":
      return entry?.raw_value ?? null;
    case "string":
    default:
      return entry?.value_text ?? "";
  }
};

const findFieldValueEntry = (fields = [], field = {}) => {
  const safeFields = Array.isArray(fields) ? fields : [];
  return safeFields.find(
    (entry) => entry?.field_id && field?._id && String(entry.field_id) === String(field._id),
  ) || safeFields.find(
    (entry) => normalizeTemplateKey(entry?.key) === normalizeTemplateKey(field?.key),
  ) || null;
};

const hasStoredComponentMaterialValue = (fields = [], component = "") =>
  (Array.isArray(fields) ? fields : []).some((entry) => {
    const key = normalizeTemplateKey(entry?.key);
    if (!key.startsWith(`${component}_`) || key === `${component}_material_enabled`) {
      return false;
    }
    const valueType = normalizeTemplateKey(
      entry?.value_type || getDefaultValueTypeForInputType(entry?.input_type),
    );
    const value = extractProductSpecFieldValue(entry);
    return valueType === "boolean" ? value === true : !isBlankValue(value) && value !== "N/A";
  });

const LEGACY_COMPONENT_MATERIAL_FIELDS = Object.freeze({
  table: {
    top: ["material_top"],
    top_backing: ["backing_material"],
    legs: ["material_leg"],
    frame: ["material_frame"],
  },
  cabinet: {
    top: ["material_top"],
    legs: ["material_leg"],
    body: ["material_cabinet", "material_body"],
    back: ["material_back"],
    doors: ["material_door", "material_doors"],
    drawers: ["material_drawer", "material_drawers"],
    frame: ["material_frame"],
    base: ["material_base"],
    shelves: ["material_shelf", "material_shelves"],
  },
});

const LEGACY_COMPONENT_COLOR_FIELDS = Object.freeze({
  table: { top: ["top_color"], legs: ["legs_color", "leg_color"], frame: ["frame_color"] },
  cabinet: {
    top: ["top_color", "color_top"],
    legs: ["legs_color", "leg_color"],
    body: ["color_cabinet", "cabinet_color"],
    frame: ["frame_color"],
  },
});

const getStoredProductSpecText = (entry = {}) =>
  normalizeText(entry?.value_text || entry?.raw_value);

const getFirstStoredProductSpecText = (fieldsByKey = new Map(), keys = []) => {
  for (const key of keys) {
    const value = getStoredProductSpecText(fieldsByKey.get(normalizeTemplateKey(key)));
    if (value && value !== "N/A") return value;
  }
  return "";
};

export const getLegacyComponentMaterialMigration = ({ item = {}, template = null } = {}) => {
  const templateKey = normalizeTemplateKey(template?.key);
  const templateVersion = Number(template?.version || 0);
  const sourceType = item?.product_type || {};
  if (
    templateVersion < 3 ||
    templateKey !== normalizeTemplateKey(sourceType?.key) ||
    Number(sourceType?.version || 0) >= 3 ||
    !LEGACY_COMPONENT_MATERIAL_FIELDS[templateKey]
  ) {
    return { components: {}, colors: {}, legacyReview: [] };
  }

  const fieldsByKey = new Map(
    (Array.isArray(item?.product_specs?.fields) ? item.product_specs.fields : []).map(
      (entry) => [normalizeTemplateKey(entry?.key), entry],
    ),
  );
  const components = Object.fromEntries(
    Object.entries(LEGACY_COMPONENT_MATERIAL_FIELDS[templateKey]).flatMap(([component, keys]) => {
      const value = getFirstStoredProductSpecText(fieldsByKey, keys);
      return value ? [[component, value]] : [];
    }),
  );
  const colors = Object.fromEntries(
    Object.entries(LEGACY_COMPONENT_COLOR_FIELDS[templateKey] || {}).flatMap(([component, keys]) => {
      const value = getFirstStoredProductSpecText(fieldsByKey, keys);
      return value ? [[component, value]] : [];
    }),
  );
  const legacyReview = ["material_1", "material_2"].flatMap((key) => {
    const value = getFirstStoredProductSpecText(fieldsByKey, [key]);
    return value ? [{ key, label: key.replace(/_/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase()), value }] : [];
  });

  return { components, colors, legacyReview };
};

export const applyLegacyComponentMaterialMigration = (formState = {}, migration = {}) => ({
  ...formState,
  fieldValues: {
    ...(formState?.fieldValues || {}),
    ...Object.fromEntries(
      [...Object.keys(migration?.components || {}), ...Object.keys(migration?.colors || {})]
        .map((component) => [`${component}_material_enabled`, true]),
    ),
    ...Object.fromEntries(
      Object.entries(migration?.colors || {}).flatMap(([component, color]) => [
        [`${component}_has_color`, true],
        [`${component}_color_name`, color],
      ]),
    ),
  },
});

export const getUnresolvedLegacyComponentMaterials = (migration = {}, fieldValues = {}) =>
  Object.entries(migration?.components || {}).filter(([component]) =>
    fieldValues?.[`${component}_material_enabled`] === true &&
    isBlankValue(fieldValues?.[`${component}_material_type`]),
  );

const findSizeEntryByRemark = (entries = [], remark = "") => {
  const normalizedRemark = normalizeTemplateKey(remark);
  return (
    (Array.isArray(entries) ? entries : []).find(
      (entry) => normalizeTemplateKey(entry?.remark) === normalizedRemark,
    ) || null
  );
};

const isNotApplicableSectionField = (field = {}, fieldValues = {}) => {
  const groupKey = normalizeTemplateKey(field?.group_key);
  const enabledKey = groupKey === "hardware" ? "hardware_enabled" :
    groupKey === "storage" ? "storage_enabled" : "";
  return enabledKey && field?.key !== enabledKey && fieldValues?.[enabledKey] === false;
};

export const createProductTypeFormState = ({ item = {}, template = null } = {}) => {
  const specs = item?.product_specs || {};
  const flattenedFields = flattenTemplateFields(template || {});
  const fieldValues = {};
  const itemSizeValues = {};
  const boxSizeValues = {};

  flattenedFields.forEach((field) => {
    const inputType = normalizeTemplateKey(field?.input_type);
    const fieldKey = normalizeTemplateKey(field?.key);
    const valueType = normalizeTemplateKey(
      field?.value_type || getDefaultValueTypeForInputType(inputType),
    );

    if (inputType === "item_size") {
      const matchedEntry = findSizeEntryByRemark(
        specs?.item_sizes,
        field?.size_remark || field?.key,
      );
      itemSizeValues[fieldKey] = matchedEntry
        ? {
            ...createEmptyItemSizeEntry(field?.size_remark || field?.key),
            L: toStoredSizeNumberString(matchedEntry?.L),
            B: toStoredSizeNumberString(matchedEntry?.B),
            H: toStoredSizeNumberString(matchedEntry?.H),
            net_weight: toStoredSizeNumberString(matchedEntry?.net_weight),
            gross_weight: toStoredSizeNumberString(matchedEntry?.gross_weight),
          }
        : createEmptyItemSizeEntry(field?.size_remark || field?.key);
      return;
    }

    if (inputType === "box_size") {
      const matchedEntry = findSizeEntryByRemark(
        specs?.box_sizes,
        field?.size_remark || field?.key,
      );
      boxSizeValues[fieldKey] = matchedEntry
        ? {
            ...createEmptyBoxSizeEntry({
              remark: field?.size_remark || field?.key,
              boxType: matchedEntry?.box_type || field?.box_type,
            }),
            L: toStoredSizeNumberString(matchedEntry?.L),
            B: toStoredSizeNumberString(matchedEntry?.B),
            H: toStoredSizeNumberString(matchedEntry?.H),
            net_weight: toStoredSizeNumberString(matchedEntry?.net_weight),
            gross_weight: toStoredSizeNumberString(matchedEntry?.gross_weight),
            box_type:
              normalizeTemplateKey(matchedEntry?.box_type || field?.box_type) ||
              BOX_ENTRY_TYPES.INDIVIDUAL,
            item_count_in_inner: toStoredSizeNumberString(matchedEntry?.item_count_in_inner || 0),
            box_count_in_master: toStoredSizeNumberString(matchedEntry?.box_count_in_master || 0),
          }
        : createEmptyBoxSizeEntry({
            remark: field?.size_remark || field?.key,
            boxType: field?.box_type || BOX_ENTRY_TYPES.INDIVIDUAL,
          });
      return;
    }

    const existingValueEntry = findFieldValueEntry(specs?.fields, field);
    if (fieldKey.endsWith("_material_enabled") && !existingValueEntry) {
      const component = fieldKey.slice(0, -"_material_enabled".length);
      fieldValues[fieldKey] = hasStoredComponentMaterialValue(specs?.fields, component);
      return;
    }
    if (
      existingValueEntry &&
      extractProductSpecFieldValue(existingValueEntry) !== "N/A"
    ) {
      fieldValues[fieldKey] = extractProductSpecFieldValue(existingValueEntry);
      return;
    }

    if (valueType === "boolean") {
      fieldValues[fieldKey] =
        field?.default_value === null || field?.default_value === undefined
          ? null
          : Boolean(field.default_value);
      return;
    }

    if (valueType === "array") {
      fieldValues[fieldKey] = Array.isArray(field?.default_value)
        ? field.default_value
        : [];
      return;
    }

    fieldValues[fieldKey] = field?.default_value ?? "";
  });

  return {
    fieldValues,
    itemSizeValues,
    boxSizeValues,
  };
};

const toNonNegativeNumber = (value, label) => {
  if (isBlankValue(value)) return null;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new Error(`${label} must be a non-negative number`);
  }
  return parsed;
};

const getNumberListMaxEntries = (field = {}) => {
  const parsed = Number.parseInt(
    String(field?.validation?.max_entries ?? NUMBER_LIST_ENTRY_LIMIT).trim(),
    10,
  );
  if (!Number.isFinite(parsed) || parsed < 1) return NUMBER_LIST_ENTRY_LIMIT;
  return Math.min(parsed, NUMBER_LIST_ENTRY_LIMIT);
};

const validateSizeEntry = (entry = {}, label = "", { requireCountField = "" } = {}) => {
  const errors = {};
  const hasAnyValue = [
    "L",
    "B",
    "H",
    "net_weight",
    "gross_weight",
    "item_count_in_inner",
    "box_count_in_master",
  ].some((field) => !isBlankValue(entry?.[field]));

  if (!hasAnyValue) {
    return { errors, hasAnyValue: false };
  }

  ["L", "B", "H"].forEach((field) => {
    if (isBlankValue(entry?.[field])) {
      errors[field] = `${label} ${field} is required`;
      return;
    }
    try {
      toNonNegativeNumber(entry?.[field], `${label} ${field}`);
    } catch (error) {
      errors[field] = error.message;
    }
  });

  ["net_weight", "gross_weight"].forEach((field) => {
    if (isBlankValue(entry?.[field])) return;
    try {
      toNonNegativeNumber(entry?.[field], `${label} ${field.replace(/_/g, " ")}`);
    } catch (error) {
      errors[field] = error.message;
    }
  });

  if (requireCountField === "item_count_in_inner") {
    try {
      const parsed = toNonNegativeNumber(entry?.item_count_in_inner, `${label} item count in inner`);
      if (!Number.isFinite(parsed) || parsed <= 0) {
        errors.item_count_in_inner = `${label} item count in inner must be greater than 0`;
      }
    } catch (error) {
      errors.item_count_in_inner = error.message;
    }
  }

  if (requireCountField === "box_count_in_master") {
    try {
      const parsed = toNonNegativeNumber(entry?.box_count_in_master, `${label} box count in master`);
      if (!Number.isFinite(parsed) || parsed <= 0) {
        errors.box_count_in_master = `${label} box count in master must be greater than 0`;
      }
    } catch (error) {
      errors.box_count_in_master = error.message;
    }
  }

  return { errors, hasAnyValue: true };
};

export const validateProductTypeFormState = ({
  template = null,
  selectedProductTypeKey = "",
  formState = {},
  includeSizeFields = true,
} = {}) => {
  const errors = {
    product_type: "",
    fields: {},
    item_sizes: {},
    box_sizes: {},
  };

  const normalizedProductTypeKey = normalizeTemplateKey(selectedProductTypeKey);
  if (!template || !normalizedProductTypeKey) {
    return {
      valid: true,
      errors,
    };
  }

  flattenTemplateFields(template).forEach((field) => {
    const fieldKey = normalizeTemplateKey(field?.key);
    const inputType = normalizeTemplateKey(field?.input_type);
    if (!includeSizeFields && ["item_size", "box_size"].includes(inputType)) return;
    if (!isTemplateFieldVisible(field, formState?.fieldValues)) return;
    const valueType = normalizeTemplateKey(
      field?.value_type || getDefaultValueTypeForInputType(inputType),
    );

    if (inputType === "item_size") {
      const entry =
        formState?.itemSizeValues?.[fieldKey] ||
        createEmptyItemSizeEntry(field?.size_remark || field?.key);
      const { errors: entryErrors, hasAnyValue } = validateSizeEntry(entry, field?.label || field?.key);
      if (field?.required && !hasAnyValue) {
        errors.item_sizes[fieldKey] = {
          _error: `${field?.label || field?.key} is required`,
        };
        return;
      }
      if (Object.keys(entryErrors).length > 0) {
        errors.item_sizes[fieldKey] = entryErrors;
      }
      return;
    }

    if (inputType === "box_size") {
      const entry =
        formState?.boxSizeValues?.[fieldKey] ||
        createEmptyBoxSizeEntry({
          remark: field?.size_remark || field?.key,
          boxType: field?.box_type,
        });
      const boxType = normalizeTemplateKey(entry?.box_type || field?.box_type);
      const requiredCountField =
        boxType === BOX_ENTRY_TYPES.INNER
          ? "item_count_in_inner"
          : boxType === BOX_ENTRY_TYPES.MASTER
          ? "box_count_in_master"
          : "";
      const { errors: entryErrors, hasAnyValue } = validateSizeEntry(
        entry,
        field?.label || field?.key,
        { requireCountField: requiredCountField },
      );
      if (field?.required && !hasAnyValue) {
        errors.box_sizes[fieldKey] = {
          _error: `${field?.label || field?.key} is required`,
        };
        return;
      }
      if (
        ![
          BOX_ENTRY_TYPES.INDIVIDUAL,
          BOX_ENTRY_TYPES.INNER,
          BOX_ENTRY_TYPES.MASTER,
        ].includes(boxType)
      ) {
        entryErrors.box_type = `${field?.label || field?.key} box type is invalid`;
      }
      if (Object.keys(entryErrors).length > 0) {
        errors.box_sizes[fieldKey] = entryErrors;
      }
      return;
    }

    const currentValue = formState?.fieldValues?.[fieldKey];
    if (inputType === "number_list") {
      const values = Array.isArray(currentValue) ? currentValue : [];
      const hasAnyValue = values.some((entry) => !isBlankValue(entry));
      if (field?.required && !hasAnyValue) {
        errors.fields[fieldKey] = `${field?.label || field?.key} is required`;
        return;
      }
      if (!hasAnyValue) return;

      const maxEntries = getNumberListMaxEntries(field);
      if (values.length > maxEntries) {
        errors.fields[fieldKey] =
          `${field?.label || field?.key} can have at most ${maxEntries} values`;
        return;
      }

      const invalidIndex = values.findIndex((entry) => {
        if (isBlankValue(entry)) return true;
        const parsed = Number(entry);
        return !Number.isFinite(parsed) || parsed < 0;
      });
      if (invalidIndex >= 0) {
        errors.fields[fieldKey] =
          `${field?.label || field?.key} distance ${invalidIndex + 1} must be a non-negative number`;
      }
      return;
    }

    if (field?.required) {
      const missingBoolean = valueType === "boolean" && currentValue === null;
      if (missingBoolean || isBlankValue(currentValue)) {
        errors.fields[fieldKey] = `${field?.label || field?.key} is required`;
        return;
      }
    }

    if (isBlankValue(currentValue)) return;

    if (valueType === "number") {
      const parsed = Number(currentValue);
      if (!Number.isFinite(parsed)) {
        errors.fields[fieldKey] = `${field?.label || field?.key} must be a valid number`;
      }
      return;
    }

    if (valueType === "date") {
      const parsed = Date.parse(currentValue);
      if (!Number.isFinite(parsed)) {
        errors.fields[fieldKey] = `${field?.label || field?.key} must be a valid date`;
      }
      return;
    }

    if (inputType === "select") {
      const options = Array.isArray(field?.options) ? field.options : [];
      if (options.length > 0 && !options.includes(currentValue)) {
        errors.fields[fieldKey] = `${field?.label || field?.key} must use one of the template options`;
      }
      return;
    }

    if (inputType === "multiselect") {
      const values = Array.isArray(currentValue) ? currentValue : [];
      const options = Array.isArray(field?.options) ? field.options : [];
      if (options.length > 0 && values.some((entry) => !options.includes(entry))) {
        errors.fields[fieldKey] = `${field?.label || field?.key} contains an invalid option`;
      }
    }
  });

  const valid =
    !errors.product_type &&
    Object.keys(errors.fields).length === 0 &&
    Object.keys(errors.item_sizes).length === 0 &&
    Object.keys(errors.box_sizes).length === 0;

  return {
    valid,
    errors,
  };
};

export const getProductTypeValidationErrorMessages = ({ template = null, errors = {} } = {}) => {
  const fieldsByKey = new Map(
    flattenTemplateFields(template).map((field) => [
      normalizeTemplateKey(field?.key),
      field,
    ]),
  );
  const describe = (key, message) => {
    const field = fieldsByKey.get(normalizeTemplateKey(key));
    const group = normalizeText(field?.group_label || field?.label || key);
    const text = normalizeText(message);
    return group && text ? `${group}: ${text}` : text;
  };
  const fieldMessages = Object.entries(errors?.fields || {}).map(([key, message]) =>
    describe(key, message),
  );
  const sizeMessages = [errors?.item_sizes, errors?.box_sizes].flatMap((sections) =>
    Object.entries(sections || {}).flatMap(([key, values]) =>
      Object.values(values || {}).map((message) => describe(key, message)),
    ),
  );

  return [...fieldMessages, ...sizeMessages].filter(Boolean);
};

const buildFieldValuePayload = (field = {}, value) => {
  const inputType = normalizeTemplateKey(field?.input_type);
  const valueType = normalizeTemplateKey(
    field?.value_type || getDefaultValueTypeForInputType(inputType),
  );
  const basePayload = {
    field_id: field?._id || null,
    key: normalizeTemplateKey(field?.key),
    label: normalizeText(field?.label),
    group_key: normalizeTemplateKey(field?.group_key),
    group_label: normalizeText(field?.group_label),
    input_type: inputType,
    value_type: valueType,
    unit: normalizeText(field?.unit),
    value_text: "",
    value_number: null,
    value_boolean: null,
    value_date: null,
    value_array: [],
    raw_value: value ?? null,
    source_header: "",
  };

  if (valueType === "number") {
    basePayload.value_number = isBlankValue(value) ? null : Number(value);
    return basePayload;
  }

  if (valueType === "boolean") {
    basePayload.value_boolean =
      value === null || value === undefined ? null : Boolean(value);
    return basePayload;
  }

  if (valueType === "date") {
    basePayload.value_date = isBlankValue(value) ? null : value;
    return basePayload;
  }

  if (valueType === "array") {
    if (inputType === "number_list") {
      basePayload.value_array = (Array.isArray(value) ? value : [])
        .filter((entry) => !isBlankValue(entry))
        .map((entry) => Number(entry))
        .filter((entry) => Number.isFinite(entry) && entry >= 0)
        .slice(0, getNumberListMaxEntries(field));
      basePayload.raw_value = basePayload.value_array;
      return basePayload;
    }

    basePayload.value_array = Array.isArray(value) ? value : [];
    return basePayload;
  }

  if (valueType === "object") {
    if (value instanceof File) {
      const metadata = serializeFileMetadata(value);
      basePayload.value_text = metadata?.name || "";
      basePayload.raw_value = metadata;
      return basePayload;
    }

    if (value && typeof value === "object") {
      basePayload.value_text = normalizeText(value?.name || value?.file_name);
      basePayload.raw_value = value;
      return basePayload;
    }

    return basePayload;
  }

  basePayload.value_text = normalizeText(value);
  return basePayload;
};

const buildNotApplicableFieldValuePayload = (field = {}) => ({
  ...buildFieldValuePayload(
    { ...field, input_type: "text", value_type: "string" },
    "N/A",
  ),
  input_type: normalizeTemplateKey(field?.input_type),
});

const toMeaningfulSizePayloadEntry = (entry = {}) => {
  const hasMeaningfulSizeValue = (value) => {
    if (isBlankValue(value)) return false;
    const parsed = Number(value);
    return !Number.isFinite(parsed) || parsed !== 0;
  };
  const hasAnyValue = [
    "L",
    "B",
    "H",
    "net_weight",
    "gross_weight",
    "item_count_in_inner",
    "box_count_in_master",
  ].some((field) => hasMeaningfulSizeValue(entry?.[field]));

  if (!hasAnyValue) return null;

  const payload = {
    remark: normalizeTemplateKey(entry?.remark),
  };

  [
    "L",
    "B",
    "H",
    "net_weight",
    "gross_weight",
    "item_count_in_inner",
    "box_count_in_master",
  ].forEach((field) => {
    if (hasMeaningfulSizeValue(entry?.[field])) {
      payload[field] = Number(entry[field]);
    }
  });

  const boxType = normalizeTemplateKey(entry?.box_type || BOX_ENTRY_TYPES.INDIVIDUAL);
  if (boxType) {
    payload.box_type = boxType;
  }

  return payload;
};

export const buildProductTypePayload = ({
  template = null,
  selectedProductTypeKey = "",
  formState = {},
  includeSizeFields = true,
  existingItem = null,
} = {}) => {
  const normalizedProductTypeKey = normalizeTemplateKey(selectedProductTypeKey);

  if (!template || !normalizedProductTypeKey) {
    return {
      product_type: null,
      product_specs: {
        fields: [],
        item_sizes: [],
        box_sizes: [],
        box_mode: BOX_PACKAGING_MODES.INDIVIDUAL,
        raw_values: {},
      },
    };
  }

  const productFields = [];
  const itemSizes = [];
  const boxSizes = [];
  const rawValues = {};
  const templateFields = flattenTemplateFields(template);

  templateFields.forEach((field) => {
    const fieldKey = normalizeTemplateKey(field?.key);
    if (!isTemplateFieldVisible(field, formState?.fieldValues)) {
      if (isNotApplicableSectionField(field, formState?.fieldValues)) {
        const payloadEntry = buildNotApplicableFieldValuePayload(field);
        productFields.push(payloadEntry);
        rawValues[fieldKey] = "N/A";
      }
      return;
    }
    const inputType = normalizeTemplateKey(field?.input_type);

    if (!includeSizeFields && (inputType === "item_size" || inputType === "box_size")) {
      return;
    }

    if (inputType === "item_size") {
      const entry = toMeaningfulSizePayloadEntry(formState?.itemSizeValues?.[fieldKey]);
      if (entry) {
        itemSizes.push({
          ...entry,
          box_type: undefined,
          item_count_in_inner: undefined,
          box_count_in_master: undefined,
        });
        rawValues[fieldKey] = {
          ...entry,
          box_type: undefined,
          item_count_in_inner: undefined,
          box_count_in_master: undefined,
        };
      }
      return;
    }

    if (inputType === "box_size") {
      const entry = toMeaningfulSizePayloadEntry(formState?.boxSizeValues?.[fieldKey]);
      if (entry) {
        boxSizes.push(entry);
        rawValues[fieldKey] = entry;
      }
      return;
    }

    const currentValue = formState?.fieldValues?.[fieldKey];
    if (
      inputType !== "boolean" &&
      inputType !== "multiselect" &&
      inputType !== "file" &&
      isBlankValue(currentValue)
    ) {
      return;
    }

    if (inputType === "multiselect" && (!Array.isArray(currentValue) || currentValue.length === 0)) {
      return;
    }

    if (inputType === "boolean" && currentValue === null) {
      return;
    }

    if (inputType === "file" && !currentValue) {
      return;
    }

    const payloadEntry = buildFieldValuePayload(field, currentValue);
    productFields.push(payloadEntry);
    rawValues[fieldKey] =
      currentValue instanceof File ? serializeFileMetadata(currentValue) : currentValue;
  });

  if (normalizedProductTypeKey === "table" && normalizeTemplateKey(existingItem?.product_type?.key) === "table") {
    const editableKeys = new Set(templateFields.map((field) => normalizeTemplateKey(field.key)));
    const savedRawValues = existingItem?.product_specs?.raw_values || {};
    for (const field of getSavedProductSpecFields(existingItem).filter(isPimsField)) {
      if (editableKeys.has(normalizeTemplateKey(field.key))) continue;
      productFields.push(field);
      if (Object.hasOwn(savedRawValues, field.key)) rawValues[field.key] = savedRawValues[field.key];
    }
  }

  const productType = {
    template: template?._id || null,
    key: normalizeTemplateKey(template?.key || selectedProductTypeKey),
    label: normalizeText(template?.label),
    version: Number(template?.version || 1),
  };

  const boxModeTypes = boxSizes.reduce(
    (types, entry) => {
      const boxType = normalizeTemplateKey(entry?.box_type);
      if (boxType === BOX_ENTRY_TYPES.INNER) types.inner = true;
      if (boxType === BOX_ENTRY_TYPES.MASTER) types.master = true;
      return types;
    },
    { inner: false, master: false },
  );
  const boxMode = boxModeTypes.inner
    ? BOX_PACKAGING_MODES.CARTON
    : boxModeTypes.master
      ? BOX_PACKAGING_MODES.INDIVIDUAL_MASTER
      : BOX_PACKAGING_MODES.INDIVIDUAL;

  return {
    product_type: productType,
    product_specs: {
      fields: productFields,
      item_sizes: itemSizes.map(({ box_type, item_count_in_inner, box_count_in_master, ...entry }) => entry),
      box_sizes: boxSizes,
      box_mode: boxMode,
      raw_values: rawValues,
    },
  };
};

export const hasProductTypeFormValues = (formState = {}) =>
  Object.values(formState?.fieldValues || {}).some((value) => !isBlankValue(value)) ||
  Object.values(formState?.itemSizeValues || {}).some((entry) =>
    ["L", "B", "H", "net_weight", "gross_weight"].some(
      (field) => !isBlankValue(entry?.[field]),
    ),
  ) ||
  Object.values(formState?.boxSizeValues || {}).some((entry) =>
    [
      "L",
      "B",
      "H",
      "net_weight",
      "gross_weight",
      "item_count_in_inner",
      "box_count_in_master",
    ].some((field) => !isBlankValue(entry?.[field])),
  );

export const createTemplateGroupDraft = () => ({
  key: "",
  label: "",
  description: "",
  order: 0,
  is_active: true,
  fields: [],
});

export const createTemplateFieldDraft = () => ({
  key: "",
  label: "",
  description: "",
  input_type: "text",
  value_type: "string",
  unit: "",
  required: false,
  searchable: false,
  filterable: false,
  show_in_table: false,
  order: 0,
  options: [],
  default_value: null,
  validation: {},
  source_headers: [],
  size_source_headers: {
    L: [],
    B: [],
    H: [],
    net_weight: [],
    gross_weight: [],
    item_count_in_inner: [],
    box_count_in_master: [],
  },
  size_remark: "",
  box_type: BOX_ENTRY_TYPES.INDIVIDUAL,
  is_active: true,
});

export const createTemplateDraft = () => ({
  key: "",
  label: "",
  description: "",
  version: 1,
  status: "draft",
  groups: [],
});
