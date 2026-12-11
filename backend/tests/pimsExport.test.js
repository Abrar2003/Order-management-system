const test = require("node:test");
const assert = require("node:assert/strict");
const XLSX = require("xlsx");
const { PIMS_HEADERS, CABINET_PIMS_HEADERS, buildPimsRow, buildPimsWorkbook } = require("../helpers/pimsExport");
const { buildProductDatabaseRow } = require("../helpers/productDatabase");
const { mapUploadedRowToProductSpecs } = require("../helpers/productTypeTemplates");
const { buildChairsAndLoungeChairsTemplate } = require("../scripts/seedChairsAndLoungeChairsTemplate");

const field = (key, value) => ({ key, value_type: "string", value_text: value });
const flag = (key, value) => ({ key, value_type: "boolean", value_boolean: value });
const diningTable = () => ({
  code: "000123", name: "Existing name", description: "Oak table", kd: true,
  product_type: { key: "table", label: "Table" },
  product_specs: {
    fields: [
      field("sub_product_type", "Dining Table"), field("article_name", "Old PIMS name"),
      field("item_number", "Old PIMS number"), field("description", "Old PIMS description"),
      field("season", "SS26"), field("top_color_name", "Brown, Black"),
      field("legs_color_name", "Black"), field("top_wood_type", "Oak"),
      field("legs_metal_type", "Steel"), field("finish", "Lacquered, brushed"),
      field("maintenance_text", "Wipe with a dry cloth"),
      { key: "table_top_thickness", value_type: "number", value_number: 3 },
      { key: "height_to_underside", value_type: "number", value_number: 72 },
      { key: "distances_between_legs", value_type: "array", value_array: [120, 60] },
    ],
    item_sizes: [{ remark: "article", L: 180, B: 90, H: 75 }],
    box_sizes: [
      { remark: "box3", L: 30, B: 20, H: 10, gross_weight: 5 },
      { remark: "box1", L: 190, B: 100, H: 15, gross_weight: 25 },
    ],
  },
});

test("PIMS workbook matches all image headings, preserving codes, colli slots, and source data", () => {
  const table = diningTable();
  const original = structuredClone(table);
  const buffer = buildPimsWorkbook([buildProductDatabaseRow(table)]);
  const workbook = XLSX.read(buffer, { type: "buffer" });
  const data = XLSX.utils.sheet_to_json(workbook.Sheets.PIMS, { header: 1, defval: "" });
  assert.deepEqual(data, [PIMS_HEADERS, [
    "000123", "Oak table", "SS26", "Brown, Black", "Oak, Steel", "Lacquered, brushed",
    "Wipe with a dry cloth", 180, 90, 75, 3, 72, "120, 60", "Yes",
    "190 x 100 x 15", "", "30 x 20 x 10", 25, "", 5,
  ]]);
  assert.equal(workbook.Sheets.PIMS.A2.t, "s");
  assert.deepEqual(table, original);
});

test("PIMS uses saved leg clearance for non-Dining Tables and keeps maintenance text separate", () => {
  const row = buildPimsRow({
    code: "001", description: "Coffee table", kd: false,
    pd_item_sizes: [{ remark: "item", L: 0, B: 50, H: 40 }],
    pd_box_sizes: [{ remark: "top", L: 110, B: 60, H: 10, gross_weight: 0 }],
    product_specs: {
      fields: [field("sub_product_type", "Coffee Table"), field("treated", "Lacquered"),
        { key: "wire_brush", label: "Wire Brush", value_type: "boolean", value_boolean: true },
        { key: "maintenance_instruction", value_type: "boolean", value_boolean: true },
        { key: "leg_clearance_from_floor", value_type: "number", value_number: 38 },
        { key: "assembly_needed", value_type: "boolean", value_boolean: true }],
      item_sizes: [{ remark: "article", L: 100, B: 50, H: 40 }],
    },
  });
  assert.equal(row[1], "Coffee table");
  assert.equal(row[5], "Lacquered, Wire Brush");
  assert.equal(row[6], "");
  assert.equal(row[7], 0);
  assert.equal(row[11], 38);
  assert.equal(row[12], "");
  assert.equal(row[13], "Yes");
  assert.equal(row[14], "110 x 60 x 10");
  assert.equal(row[17], 0);
  assert.deepEqual(buildPimsRow({}).slice(14), ["", "", "", "", "", ""]);
});

test("current tabletop clearance takes precedence over the old PIMS height, including zero", () => {
  const table = diningTable();
  table.product_specs.fields.push({ key: "leg_clearance_from_floor", value_type: "number", value_number: 0 });
  assert.equal(buildPimsRow(table)[11], 0);
});

test("PIMS ignores not-applicable materials and keeps spreadsheet text as text", () => {
  const table = diningTable();
  table.product_specs.fields.push(field("frame_wood_type", "N/A"));
  table.description = "=1+1";
  const book = XLSX.read(buildPimsWorkbook([table]), { type: "buffer" });
  assert.equal(book.Sheets.PIMS.B2.t, "s");
  assert.equal(book.Sheets.PIMS.B2.f, undefined);
  assert.equal(book.Sheets.PIMS.E2.v, "Oak, Steel");
});

test("mixed exports retain the Table layout and put Cabinets in their own column order", () => {
  const cabinet = buildProductDatabaseRow({
    code: "0042", description: "Oak cabinet", kd: true,
    product_type: { key: "cabinet", label: "Cabinet" },
    pd_item_sizes: [{ remark: "item1", L: 40, B: 120, H: 80, net_weight: 32 }],
    pd_box_sizes: [{ remark: "box2", L: 130, B: 50, H: 90, gross_weight: 36 }],
    product_specs: {
      fields: [
        field("season", "FW26"), field("maintenance_text", "Wipe with a dry cloth"),
        flag("top_material_enabled", true), field("top_material_type", "Wood"),
        field("top_wood_type", "Oak, Walnut"), field("top_stone_type", "Stale marble"),
        flag("top_has_color", true), field("top_color_name", "Brown, Natural"),
        flag("body_material_enabled", false), field("body_wood_type", "Disabled pine"),
        field("body_color_name", "Disabled green"), field("body_coating_type", "Plating"),
        flag("base_material_enabled", true), field("base_material_type", "Metal"),
        field("base_metal_type", "Steel"), field("base_coating_type", "Powder Coating"),
        flag("base_has_color", false), field("base_color_name", "Disabled red"),
        field("material_1", "Stale legacy material"), field("color_1", "Stale legacy color"),
        flag("storage_enabled", true),
        { key: "carrying_capacity", value_type: "number", value_number: 25 },
      ],
    },
  });
  const book = XLSX.read(buildPimsWorkbook([
    diningTable(), cabinet, { product_type: { key: "sofa" } },
  ]), { type: "buffer" });
  assert.deepEqual(book.SheetNames, ["PIMS", "Cabinets", "Chairs and Lounge Chairs"]);
  assert.deepEqual(CABINET_PIMS_HEADERS, [
    "Article number", "Article name", "Season", "Color", "Material", "Finish", "Maintenance",
    "KD", "Nett weight", "Width", "Depth", "Height", "Carrying capacity",
    "Package size colli 1", "Package size colli 2", "Package size colli 3",
    "Weight colli 1", "Weight colli 2", "Weight colli 3",
  ]);
  assert.deepEqual(XLSX.utils.sheet_to_json(book.Sheets.Cabinets, { header: 1, defval: "" }), [
    CABINET_PIMS_HEADERS,
    ["0042", "Oak cabinet", "FW26", "Brown, Natural", "Oak, Walnut, Steel", "Powder Coating",
      "Wipe with a dry cloth", "Yes", 32, 120, 40, 80, 25, "", "130 x 50 x 90", "", "", 36, ""],
  ]);
  assert.equal(book.Sheets.Cabinets.A2.t, "s");
  cabinet.product_specs.fields.find((entry) => entry.key === "storage_enabled").value_boolean = false;
  assert.equal(buildPimsRow(cabinet)[12], "");
  assert.deepEqual(XLSX.read(buildPimsWorkbook([], "cabinet"), { type: "buffer" }).SheetNames, ["Cabinets"]);
});

test("older cabinets retain saved material, color, and finish values", () => {
  const row = buildPimsRow({
    product_type: { key: "cabinet" },
    product_specs: { fields: [
      field("material_cabinet", "Oak"), field("material_drawer", "Plywood"),
      field("color_cabinet", "Natural"), field("leg_color", "Black"), flag("powder_coating", true),
    ] },
  });
  assert.deepEqual(row.slice(3, 6), ["Natural, Black", "Oak, Plywood", "Powder Coating"]);
});

test("the chairs sheet exports the image headings and all saved template values in order", () => {
  const expectedHeaders = [
    "Article number", "Article name", "Season", "Color", "Material", "Fabric", "Finish",
    "Chair base", "Maintenance", "KD", "Nett weight", "Width", "Depth", "Height",
    "Seatdepth", "Seatheight", "Armrest height", "Carrying capacity", "Colli", "Package size", "Weight colli",
  ];
  const expectedValues = [
    "000042", "Swivel lounge chair", "SS26", "Sand, Black", "Oak, Steel", "Bouclé", "Lacquered",
    "180 degrees swivel with automatic return", "Wipe with a dry cloth", "No", 13.5, 74, 82, 91,
    47, 44, "", 120, 1, "81 x 86 x 98", 0,
  ];
  const template = buildChairsAndLoungeChairsTemplate();
  const productType = { key: template.key, label: template.label };
  const source = Object.fromEntries(expectedHeaders.map((header, index) => [header, expectedValues[index]]));
  source.Color = "Sand,Black, Sand";
  const chair = buildProductDatabaseRow({
    code: "MASTER-001", description: "Master description", kd: true,
    product_type: productType,
    product_specs: mapUploadedRowToProductSpecs(source, template),
  });
  const book = XLSX.read(buildPimsWorkbook([chair], template.key), { type: "buffer" });
  assert.deepEqual(book.SheetNames, [template.label]);
  const sheet = book.Sheets[template.label];
  assert.deepEqual(XLSX.utils.sheet_to_json(sheet, { header: 1, defval: "" }), [expectedHeaders, expectedValues]);
  assert.equal(sheet.A2.t, "s");

  const empty = XLSX.read(buildPimsWorkbook([], template.label), { type: "buffer" });
  assert.deepEqual(empty.SheetNames, [template.label]);
  assert.deepEqual(XLSX.utils.sheet_to_json(empty.Sheets[template.label], { header: 1 }), [expectedHeaders]);

  const fallback = buildPimsRow({ code: "00093", description: "Dining chair", product_type: productType });
  assert.deepEqual(fallback.slice(0, 3), ["00093", "Dining chair", ""]);
});
