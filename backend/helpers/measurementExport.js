const {
  BOX_SIZE_REMARK_OPTIONS,
  buildBoxMeasurementCbmSummary,
  calculateCbmFromLbh,
  detectBoxPackagingMode,
} = require("./boxMeasurement");
const { ITEM_SIZE_REMARK_OPTIONS } = require("./sizeEntryPayload");
const { LEGACY_SIZE_CLEANUP_GROUPS } = require("./itemLegacySizeCleanup");

const AXES = ["L", "B", "H"];
const positiveNumber = (value) => {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : null;
};
const hasMeasure = (entry, weightKey) => positiveNumber(entry?.[weightKey]) !== null
  || AXES.some((axis) => positiveNumber(entry?.[axis]) !== null);

const getEntries = (item, group, kind, weightKey) => {
  const sizes = item?.[`${group}_sizes`];
  if (Array.isArray(sizes) && sizes.some((entry) => hasMeasure(entry, weightKey))) {
    return sizes;
  }

  const legacy = LEGACY_SIZE_CLEANUP_GROUPS[group];
  if (!legacy) return [];
  const [whole, top, base, backupTop, backupBase] = legacy.legacyLbhPaths;
  const weight = item?.[legacy.weightPath];
  const weightSuffix = kind === "item" ? "net" : "gross";
  return [
    { ...item?.[whole], remark: kind, [weightKey]: weight?.[`total_${weightSuffix}`] },
    { ...(item?.[top] ?? item?.[backupTop]), remark: "top", [weightKey]: weight?.[`top_${weightSuffix}`] },
    { ...(item?.[base] ?? item?.[backupBase]), remark: "base", [weightKey]: weight?.[`bottom_${weightSuffix}`] },
  ].filter((entry) => hasMeasure(entry, weightKey));
};

const getPart = (entry, kind, entryCount, index) => {
  const cartonType = String(entry?.box_type ?? "").trim().toLowerCase();
  const remark = kind === "box" && ["inner", "master"].includes(cartonType)
    ? cartonType
    : entry?.remark || entry?.type;
  const part = String(remark ?? "").trim().toLowerCase();
  return part.replace(/(?<=[a-z])\s*(?=\d)/g, " ") || (entryCount === 1 ? kind : `entry ${index + 1}`);
};
const title = (value) => value.replace(/\b\w/g, (letter) => letter.toUpperCase());

const getItemCbm = (item, source, groups) => {
  const cbm = item?.cbm;
  const stored = positiveNumber(cbm?.[`calculated_${source}_total`]) || (
    source === "inspected"
      ? positiveNumber(cbm?.inspected_total) || positiveNumber(cbm?.calculated_total)
      : positiveNumber(cbm?.total)
  );
  if (stored) return stored;

  const boxes = groups[`${source}_box`];
  const mode = detectBoxPackagingMode(item?.[`${source}_box_mode`], boxes);
  const packingCbm = positiveNumber(buildBoxMeasurementCbmSummary({ sizes: boxes, mode }).total);
  if (packingCbm) return packingCbm;

  const sizes = groups[`${source}_item`].filter((entry) => AXES.every((axis) => positiveNumber(entry?.[axis])));
  const wholeItems = sizes.filter((entry) => /^item/i.test(String(entry?.remark || entry?.type || "").trim()));
  const total = (wholeItems.length ? wholeItems : sizes)
    .reduce((sum, entry) => sum + Number(calculateCbmFromLbh(entry)), 0);
  return positiveNumber(total.toFixed(6));
};

const ORDER_ITEM_LEGACY_MEASUREMENT_FIELDS = [...new Set(
  Object.values(LEGACY_SIZE_CLEANUP_GROUPS).flatMap(({ legacyLbhPaths, weightPath }) => [
    ...legacyLbhPaths,
    weightPath,
  ]),
)];

const buildMeasurementExport = (items, { includeMasterAndPd = false } = {}) => {
  const columns = [];
  const rows = items.map(() => ({}));
  const groupsByItem = items.map(() => ({}));
  const sources = includeMasterAndPd ? ["pis", "inspected", "master", "pd"] : ["pis", "inspected"];

  for (const source of sources) {
    for (const kind of ["item", "box"]) {
      const group = `${source}_${kind}`;
      const prefix = `${source === "pis" || source === "pd" ? source.toUpperCase() : title(source)} ${title(kind)}`;
      const weightKey = kind === "item" ? "net_weight" : "gross_weight";
      const weightLabel = kind === "item" ? "Net Weight" : "Gross Weight";
      const partOrder = (kind === "item"
        ? ITEM_SIZE_REMARK_OPTIONS
        : ["box", ...BOX_SIZE_REMARK_OPTIONS.filter((part) => part !== "box"), "inner", "master"]
      ).map((part) => getPart({ remark: part }, kind, 1, 0));
      const parts = new Map();

      items.forEach((item, rowIndex) => {
        const entries = getEntries(item, group, kind, weightKey);
        groupsByItem[rowIndex][group] = entries;
        const occurrences = new Map();
        entries.forEach((entry, index) => {
          if (!hasMeasure(entry, weightKey)) return;
          const part = getPart(entry, kind, entries.length, index);
          const occurrence = (occurrences.get(part) ?? 0) + 1;
          occurrences.set(part, occurrence);
          const partKey = JSON.stringify([part, occurrence]);
          if (!parts.has(partKey)) {
            const label = part === kind && occurrence === 1
              ? prefix
              : `${prefix} ${title(part)}${occurrence === 1 ? "" : ` (${occurrence})`}`;
            const key = `${group}_${parts.size}`;
            parts.set(partKey, { part, occurrence, label, key });
          }
          const { key } = parts.get(partKey);
          const dimensions = AXES.map((axis) => positiveNumber(entry?.[axis]));
          const row = rows[rowIndex];
          if (dimensions.some((dimension) => dimension !== null)) {
            row[`${key}_size`] = dimensions.map((dimension) => dimension ?? "–").join(" x ");
          }
          row[`${key}_weight`] = positiveNumber(entry?.[weightKey]);
        });
      });

      const rank = (part) => partOrder.includes(part) ? partOrder.indexOf(part) : partOrder.length;
      const sortedParts = [...parts.values()].sort((a, b) => rank(a.part) - rank(b.part)
        || a.part.localeCompare(b.part, undefined, { numeric: true }) || a.occurrence - b.occurrence);
      for (const { label, key } of sortedParts) {
        const sizeHeader = `${label} Size (cm)`;
        const weightHeader = `${label} ${weightLabel} (kg)`;
        columns.push(
          { key: `${key}_size`, header: sizeHeader, width: Math.min(60, Math.max(24, sizeHeader.length + 2)) },
          { key: `${key}_weight`, header: weightHeader, width: Math.min(60, weightHeader.length + 2) },
        );
      }
    }
  }
  columns.push(
    { key: "inspected_cbm", header: "Inspected CBM", width: 16 },
    { key: "pis_cbm", header: "PIS CBM", width: 14 },
  );
  items.forEach((item, index) => {
    rows[index].inspected_cbm = getItemCbm(item, "inspected", groupsByItem[index]);
    rows[index].pis_cbm = getItemCbm(item, "pis", groupsByItem[index]);
  });

  return { columns, rows };
};

module.exports = { buildMeasurementExport, ORDER_ITEM_LEGACY_MEASUREMENT_FIELDS };
