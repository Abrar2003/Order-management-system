const mongoose = require("mongoose");

const ITEM_UPDATE_HISTORY_LIMIT = 200;
const MAX_STORED_STRING_LENGTH = 800;
const MAX_STORED_JSON_LENGTH = 1200;

const IGNORED_PATHS = new Set([
  "_id",
  "id",
  "__v",
  "createdAt",
  "updatedAt",
  "update_history",
  "pd_history",
  "form_drafts",
]);

const normalizeText = (value) => String(value ?? "").trim();

const isPlainObject = (value) =>
  value &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  !(value instanceof Date) &&
  !(value instanceof mongoose.Types.ObjectId);

const toPlainValue = (value) => {
  if (value === undefined) return null;
  if (value === null) return null;
  if (value instanceof Date) return value.toISOString();
  if (value instanceof mongoose.Types.ObjectId) return String(value);
  if (typeof value?.toObject === "function") {
    return toPlainValue(value.toObject({ depopulate: true }));
  }
  if (Array.isArray(value)) return value.map(toPlainValue);
  if (isPlainObject(value)) {
    return Object.keys(value)
      .filter((key) => key !== "_id")
      .sort()
      .reduce((accumulator, key) => {
        accumulator[key] = toPlainValue(value[key]);
        return accumulator;
      }, {});
  }
  if (typeof value === "string") return value;
  if (["number", "boolean"].includes(typeof value)) return value;
  return String(value);
};

const stableStringify = (value) => JSON.stringify(toPlainValue(value));

const valuesEqual = (left, right) => stableStringify(left) === stableStringify(right);

const shouldIgnorePath = (path = "") => {
  if (!path) return false;
  if (IGNORED_PATHS.has(path)) return true;
  const [root] = path.split(".");
  return IGNORED_PATHS.has(root);
};

const compactValue = (value) => {
  const plainValue = toPlainValue(value);

  if (typeof plainValue === "string") {
    if (plainValue.length <= MAX_STORED_STRING_LENGTH) return plainValue;
    return `${plainValue.slice(0, MAX_STORED_STRING_LENGTH)}...`;
  }

  if (Array.isArray(plainValue) || isPlainObject(plainValue)) {
    const serialized = JSON.stringify(plainValue);
    if (serialized.length <= MAX_STORED_JSON_LENGTH) return plainValue;
    return {
      summary: Array.isArray(plainValue)
        ? `Array(${plainValue.length})`
        : `Object(${Object.keys(plainValue || {}).length})`,
      truncated: serialized.slice(0, MAX_STORED_JSON_LENGTH),
    };
  }

  return plainValue;
};

const collectChangedPaths = (beforeValue, afterValue, prefix = "") => {
  if (shouldIgnorePath(prefix)) return [];

  const beforePlain = toPlainValue(beforeValue);
  const afterPlain = toPlainValue(afterValue);
  if (valuesEqual(beforePlain, afterPlain)) return [];

  const beforeIsObject = isPlainObject(beforePlain);
  const afterIsObject = isPlainObject(afterPlain);
  if (beforeIsObject && afterIsObject) {
    const keys = new Set([
      ...Object.keys(beforePlain || {}),
      ...Object.keys(afterPlain || {}),
    ]);
    const nestedChanges = [];
    for (const key of keys) {
      const path = prefix ? `${prefix}.${key}` : key;
      nestedChanges.push(
        ...collectChangedPaths(beforePlain?.[key], afterPlain?.[key], path),
      );
    }
    return nestedChanges.length > 0 ? nestedChanges : [prefix].filter(Boolean);
  }

  return [prefix].filter(Boolean);
};

const buildFieldChangeSnapshot = (before = {}, after = {}, changedFields = []) =>
  changedFields.reduce(
    (accumulator, fieldPath) => {
      const pathParts = fieldPath.split(".");
      const beforeValue = pathParts.reduce(
        (current, key) => (current && Object.prototype.hasOwnProperty.call(current, key)
          ? current[key]
          : undefined),
        before,
      );
      const afterValue = pathParts.reduce(
        (current, key) => (current && Object.prototype.hasOwnProperty.call(current, key)
          ? current[key]
          : undefined),
        after,
      );

      accumulator.before[fieldPath] = compactValue(beforeValue);
      accumulator.after[fieldPath] = compactValue(afterValue);
      return accumulator;
    },
    { before: {}, after: {} },
  );

const buildItemHistoryActor = (user = {}) => ({
  user: user?._id || user?.id || null,
  name:
    normalizeText(user?.name) ||
    normalizeText(user?.email) ||
    normalizeText(user?.username) ||
    normalizeText(user?.role),
  role: normalizeText(user?.role),
});

const appendItemUpdateHistory = (
  item,
  {
    before = {},
    after = null,
    reqUser = {},
    action = "update",
    source = "",
    route = "",
    metadata = {},
    timestamp = new Date(),
  } = {},
) => {
  if (!item) return null;

  const afterSnapshot = after || (typeof item.toObject === "function" ? item.toObject() : item);
  const changedFields = collectChangedPaths(before || {}, afterSnapshot || {})
    .filter((fieldPath) => !shouldIgnorePath(fieldPath))
    .sort();

  if (changedFields.length === 0 && action !== "create") {
    return null;
  }

  const snapshot = buildFieldChangeSnapshot(before || {}, afterSnapshot || {}, changedFields);
  const entry = {
    action: normalizeText(action) || "update",
    source: normalizeText(source),
    route: normalizeText(route),
    actor: buildItemHistoryActor(reqUser),
    timestamp,
    changed_fields: changedFields,
    before: snapshot.before,
    after: snapshot.after,
    metadata: metadata && typeof metadata === "object" ? metadata : {},
  };

  const currentHistory = Array.isArray(item.update_history) ? item.update_history : [];
  item.update_history = [...currentHistory, entry].slice(-ITEM_UPDATE_HISTORY_LIMIT);
  if (typeof item.markModified === "function") {
    item.markModified("update_history");
  }

  return entry;
};

const ITEM_DESCRIPTION_HISTORY_FIELDS = [
  "description",
  "update_history.source",
  "update_history.timestamp",
  "update_history.actor.name",
  "update_history.before.description",
  "update_history.after.description",
].join(" ");

const getItemDescriptionCorrections = (item, storedDescription) => {
  const original = normalizeText(storedDescription);
  let description = normalizeText(item?.description);
  if (description === original) return [];

  const history = item?.update_history || [];
  const corrections = [];
  for (let index = history.length - 1; index >= 0; index--) {
    const entry = history[index];
    if (!Object.hasOwn(entry?.after || {}, "description")) continue;
    if (entry.source !== "item_update" || normalizeText(entry.after.description) !== description) break;
    corrections.push(entry);
    description = normalizeText(entry.before?.description);
    if (description === original) return corrections;
  }
  return [];
};

const boxDimensionsKey = (sizes, ignoreOrientation = false) => {
  if (!Array.isArray(sizes)) return null;
  return JSON.stringify(sizes.map((box) => {
    const dimensions = [Number(box?.L), Number(box?.B), Number(box?.H)];
    return ignoreOrientation ? dimensions.sort((a, b) => a - b) : dimensions;
  }).sort());
};

const getInspectedBoxSourceQcId = (item) => {
  const change = item?.update_history?.findLast((entry) => (
    entry.changed_fields?.includes("inspected_box_sizes") && (
      !Array.isArray(entry.after?.inspected_box_sizes) ||
      boxDimensionsKey(entry.before?.inspected_box_sizes) !== boxDimensionsKey(entry.after.inspected_box_sizes)
    )
  ));
  const qcId = change?.metadata?.qc_id;
  // Saving the Item can rotate box dimensions to match the reference layout.
  return mongoose.isObjectIdOrHexString(qcId) &&
    boxDimensionsKey(change.after?.inspected_box_sizes, true) === boxDimensionsKey(item.inspected_box_sizes, true)
    ? String(qcId)
    : null;
};

module.exports = {
  ITEM_UPDATE_HISTORY_LIMIT,
  ITEM_DESCRIPTION_HISTORY_FIELDS,
  appendItemUpdateHistory,
  buildItemHistoryActor,
  getItemDescriptionCorrections,
  getInspectedBoxSourceQcId,
};
