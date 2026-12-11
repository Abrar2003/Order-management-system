const XLSX = require("xlsx");
const { normalizeTemplateKey } = require("./productTypeTemplates");
const { TABLETOP_CLEARANCE } = require("./productTypePimsFields");

const ARTICLE_HEADERS = [
  "Article number", "Article name", "Season", "Color", "Material", "Finish", "Maintenance",
];
const PACKAGE_HEADERS = [
  "Package size colli 1", "Package size colli 2", "Package size colli 3",
  "Weight colli 1", "Weight colli 2", "Weight colli 3",
];
const PIMS_HEADERS = [
  ...ARTICLE_HEADERS, "Length", "Width", "Height", "Thickness of tabletop",
  TABLETOP_CLEARANCE.label, "Distance between legs", "KD",
  ...PACKAGE_HEADERS,
];
const CABINET_PIMS_HEADERS = [
  ...ARTICLE_HEADERS, "KD", "Nett weight", "Width", "Depth", "Height", "Carrying capacity",
  ...PACKAGE_HEADERS,
];
const CHAIR_PRODUCT_TYPE = "chairs_and_lounge_chairs";
const CHAIR_PIMS_COLUMNS = [
  ["Article number", "article_number"],
  ["Article name", "article_name"],
  ["Season", "season"],
  ["Color", "color"],
  ["Material", "material"],
  ["Fabric", "fabric"],
  ["Finish", "finish"],
  ["Chair base", "chair_base"],
  ["Maintenance", "maintenance"],
  ["KD", "kd"],
  ["Nett weight", "nett_weight"],
  ["Width", "width"],
  ["Depth", "depth"],
  ["Height", "height"],
  ["Seatdepth", "seat_depth"],
  ["Seatheight", "seat_height"],
  ["Armrest height", "armrest_height"],
  ["Carrying capacity", "carrying_capacity"],
  ["Colli", "colli"],
  ["Package size", "package_size"],
  ["Weight colli", "weight_colli"],
];
const CHAIR_PIMS_HEADERS = CHAIR_PIMS_COLUMNS.map(([header]) => header);

const text = (value) => String(value ?? "").trim();
const isPlaceholder = (value) => /^(n\/a|-)$/i.test(text(value));
const joinValues = (values) => [...new Set(values.flatMap((value) =>
  text(value).split(",").map(text).filter((entry) => entry && !isPlaceholder(entry)),
))].join(", ");

const specValue = (field) => {
  if (!field) return "";
  if (field.value_type === "boolean") return field.value_boolean ?? "";
  if (field.value_type === "number") return field.value_number ?? "";
  if (field.value_type === "array") return (field.value_array || []).join(", ");
  return text(field.value_text || field.raw_value);
};

const dimensions = (entry) => entry && [entry.L, entry.B, entry.H].every(
  (value) => value !== undefined && value !== null && value !== "",
) ? [entry.L, entry.B, entry.H].join(" x ") : "";

const buildPimsRow = (row) => {
  const productType = text(row.product_type?.key).toLowerCase();
  const specs = row.product_specs || {};
  const fields = specs.fields || [];
  const byKey = new Map(fields.map((field) => [field.key, field]));
  const value = (key) => {
    const result = specValue(byKey.get(key));
    return isPlaceholder(result) ? "" : result;
  };
  if (productType === CHAIR_PRODUCT_TYPE) {
    const chairValues = {
      article_number: text(value("article_number") || row.code),
      article_name: text(value("article_name") || row.description),
      color: joinValues([value("color")]),
      material: joinValues([value("material")]),
    };
    return CHAIR_PIMS_COLUMNS.map(([, key]) => chairValues[key] ?? value(key));
  }

  const enabled = (component) => value(`${component}_material_enabled`) !== false;
  const hasComponentSwitches = fields.some((field) => /_material_enabled$/.test(field.key));
  const componentValues = (pattern, legacyPattern, isVisible) => fields.filter(({ key }) => {
    const match = key.match(pattern);
    if (match) return enabled(match[1]) && isVisible(match[1], match[2]);
    return !hasComponentSwitches && legacyPattern.test(key);
  }).map(({ key }) => value(key)).filter((entry) => typeof entry !== "boolean");
  const colors = componentValues(/^(.+)_color_name$/,
    /^(color(_\d+|_top|_cabinet)?|(top|legs?|frame|cabinet)_color)$/,
    (component) => value(`${component}_has_color`) !== false);
  const materials = componentValues(/^(.+)_(wood|stone|metal)_type$/,
    /^(material(_\d+|_top|_leg|_frame|_cabinet|_body|_back|_doors?|_drawers?|_base|_shelf|_shelves)?|backing_material)$/,
    (component, material) => {
      const selected = text(value(`${component}_material_type`)).toLowerCase();
      return !selected || selected === material;
    });
  const itemSizes = row.pd_item_sizes?.length ? row.pd_item_sizes : specs.item_sizes || [];
  const article = itemSizes.find((entry) => ["item", "article"].includes(entry.remark))
    || itemSizes.find((entry) => entry.remark === "item1")
    || itemSizes.find((entry) => !entry.remark);
  const boxes = row.pd_box_sizes?.length ? row.pd_box_sizes : specs.box_sizes || [];
  const numberedBoxes = [1, 2, 3].map((number) => {
    const numbered = boxes.find((entry) => entry.remark === `box${number}`);
    // Preserve numbered slots even when an earlier colli has no data.
    return numbered || (boxes.some((entry) => /^box[123]$/.test(entry.remark))
      ? undefined : boxes[number - 1]);
  });
  const finish = value("finish") || joinValues([
    value("treated"), value("lacquer_type"),
    !hasComponentSwitches && value("powder_coating") === true ? "Powder Coating" : "",
    ...fields.flatMap(({ key, label }) => {
      const coating = key.match(/^(.+)_coating_type$/);
      if (coating && enabled(coating[1])) {
        const type = text(value(`${coating[1]}_material_type`)).toLowerCase();
        if (type && type !== "metal") return [];
        return [value(key) === "Other" ? value(`${coating[1]}_coating_other`) : value(key)];
      }
      const brushOrSealer = key.match(/^(?:(.+)_)?(wire_brush|sandblasting|sandblasted|sealer)$/);
      return brushOrSealer && (!brushOrSealer[1] || enabled(brushOrSealer[1])) && value(key) === true
        ? [label] : [];
    }),
  ]);
  const articleValues = [
    text(row.code), text(row.description), value("season"), joinValues(colors),
    joinValues(materials), finish, value("maintenance_text"),
  ];
  const kd = row.kd === true || value("assembly_needed") === true ? "Yes" : "No";
  const packageValues = [
    ...numberedBoxes.map(dimensions), ...numberedBoxes.map((entry) => entry?.gross_weight ?? ""),
  ];
  if (productType === "cabinet") {
    return [
      ...articleValues, kd, article?.net_weight ?? "", article?.B ?? "", article?.L ?? "",
      article?.H ?? "", value("storage_enabled") === false ? "" : value("carrying_capacity"),
      ...packageValues,
    ];
  }

  const dining = text(value("sub_product_type") || row.sub_product_type).toLowerCase() === "dining table";
  const clearance = value(TABLETOP_CLEARANCE.key);
  return [
    ...articleValues,
    article?.L ?? "", article?.B ?? "", article?.H ?? "",
    value("table_top_thickness"),
    clearance === "" ? value("height_to_underside") : clearance,
    dining ? value("distances_between_legs") || dimensions(
      (specs.item_sizes || []).find((entry) => entry.remark === "leg_distance"),
    ) : "",
    kd,
    ...packageValues,
  ];
};

const buildPimsWorkbook = (rows, productType = "") => {
  const tabs = new Map([
    ["table", { name: "PIMS", headers: PIMS_HEADERS, data: [] }],
    ["cabinet", { name: "Cabinets", headers: CABINET_PIMS_HEADERS, data: [] }],
    [CHAIR_PRODUCT_TYPE, { name: "Chairs and Lounge Chairs", headers: CHAIR_PIMS_HEADERS, data: [] }],
  ]);
  for (const row of rows) {
    const tab = tabs.get(text(row.product_type?.key).toLowerCase());
    if (tab) tab.data.push(buildPimsRow(row));
  }
  const filter = normalizeTemplateKey(productType);
  const hasMatches = [...tabs.values()].some(({ data }) => data.length > 0);
  const workbook = XLSX.utils.book_new();
  for (const [key, { name, headers, data }] of tabs) {
    const showChairLayout = !filter && key === CHAIR_PRODUCT_TYPE;
    const showDefaultLayout = !hasMatches && !tabs.has(filter) && key === "table";
    if (!data.length && key !== filter && !showChairLayout && !showDefaultLayout) continue;
    const sheet = XLSX.utils.aoa_to_sheet([headers, ...data]);
    sheet["!cols"] = headers.map((header) => ({ wch: Math.max(18, header.length + 2) }));
    XLSX.utils.book_append_sheet(workbook, sheet, name);
  }
  return XLSX.write(workbook, { type: "buffer", bookType: "xlsx" });
};

module.exports = { PIMS_HEADERS, CABINET_PIMS_HEADERS, buildPimsRow, buildPimsWorkbook };
