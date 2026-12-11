const test = require("node:test");
const assert = require("node:assert/strict");
const { buildComponentMaterialV3Template } = require("../scripts/createComponentMaterialV3Templates");
const { applyProductTypePimsFields } = require("../helpers/productTypePimsFields");
const ProductTypeTemplate = require("../models/productTypeTemplate.model");

const sourceTemplate = (key) => ({
  key,
  label: key === "table" ? "Table" : "Cabinet",
  version: 2,
  groups: [
    { key: "basic_info", label: "Basic Info", order: 10, fields: [{ key: "item_number", label: "Item Number", input_type: "text", value_type: "string" }] },
    { key: "materials", label: "Materials & Finish", order: 30, fields: [{ key: "material_top", label: "Material Top", input_type: "text", value_type: "string" }] },
    { key: "colors", label: "Colors", order: 50, fields: [{ key: "top_color", label: "Top Color", input_type: "text", value_type: "string" }] },
    { key: "details", label: "Details", order: 60, fields: [{ key: "backing_material", label: "Backing Material", input_type: "text", value_type: "string" }] },
  ],
});

test("component material v3 templates replace material groups with component sections", () => {
  const table = buildComponentMaterialV3Template(sourceTemplate("table"));
  const cabinet = buildComponentMaterialV3Template(sourceTemplate("cabinet"));

  assert.deepEqual(table.groups.map((group) => group.key), ["basic_info", "top", "top_backing", "legs", "frame", "details", "storage", "maintenance"]);
  assert.deepEqual(cabinet.groups.slice(1, 10).map((group) => group.key), ["top", "legs", "body", "back", "doors", "drawers", "frame", "base", "shelves"]);
  const top = table.groups.find((group) => group.key === "top");
  const cabinetBase = cabinet.groups.find((group) => group.key === "base");
  const cabinetLegs = cabinet.groups.find((group) => group.key === "legs");
  assert.equal(top.fields.find((entry) => entry.key === "top_material_enabled").default_value, false);
  assert.equal(top.fields.find((entry) => entry.key === "top_wood_type").required, true);
  assert.deepEqual(top.fields.find((entry) => entry.key === "top_wood_type").validation.visible_when, {
    top_material_enabled: [true],
    top_material_type: ["Wood"],
  });
  assert.deepEqual(top.fields.find((entry) => entry.key === "top_material_type").options, ["Wood", "Stone", "Metal"]);
  assert.equal(top.fields.find((entry) => entry.key === "top_inlay").default_value, false);
  assert.deepEqual(top.fields.find((entry) => entry.key === "top_coating_type").options, ["Powder Coating", "Plating", "Other"]);
  assert.equal(top.fields.find((entry) => entry.key === "top_wire_brush").default_value, false);
  assert.ok(cabinetBase.fields.some((entry) => entry.key === "pattern_in_base"));
  assert.ok(cabinetLegs.fields.some((entry) => entry.key === "leg_shape"));
  assert.ok(cabinetLegs.fields.some((entry) => entry.key === "number_of_legs"));
});

test("existing Table and Cabinet templates get PIMS fields and preserve existing field IDs", async () => {
  for (const key of ["table", "cabinet"]) {
    const template = new ProductTypeTemplate({
      key, label: key, groups: [
        { key: "basic_info", label: "Basic Info", fields: [] },
        { key: "storage", label: "Storage", fields: [
          { key: "storage_enabled", label: "Storage", input_type: "boolean", value_type: "boolean" },
        ] },
        { key: "pims", label: "PIMS", fields: [
          { key: "season", label: "Season", input_type: "text", value_type: "string" },
          { key: "maintenance_text", label: "Maintenance Text", input_type: "textarea", value_type: "string" },
        ] },
      ],
    });
    const [seasonId, maintenanceId] = template.groups[2].fields.map((entry) => entry._id.toString());
    assert.equal(applyProductTypePimsFields(template), true);
    assert.equal(applyProductTypePimsFields(template), false);
    await template.validate();
    const group = (groupKey) => template.groups.find((entry) => entry.key === groupKey);
    assert.equal(group("basic_info").fields[0]._id.toString(), seasonId);
    assert.equal(group("maintenance").fields[0]._id.toString(), maintenanceId);
    assert.equal(group("maintenance").fields[0].input_type, "textarea");
    const capacity = group("storage").fields.find((entry) => entry.key === "carrying_capacity");
    assert.equal(capacity.unit, "kg");
    assert.deepEqual(capacity.validation.visible_when, { storage_enabled: [true] });
    assert.equal(group("pims").fields.length, 0);
  }
});

test("Table uses the same clearance field with the new label and both import headings", async () => {
  const template = new ProductTypeTemplate({
    key: "table", label: "Table", groups: [{ key: "sizes", label: "Sizes", fields: [{
      key: "leg_clearance_from_floor", label: "Leg Clearance From Floor",
      input_type: "number", value_type: "number", unit: "cm",
      source_headers: ["Leg Cleance distance from Floor"],
    }] }],
  });
  const existingId = template.groups[0].fields[0]._id;
  assert.equal(applyProductTypePimsFields(template), true);
  assert.equal(applyProductTypePimsFields(template), false);
  await template.validate();
  const [clearance] = template.groups[0].fields;
  assert.equal(template.groups[0].fields.length, 1);
  assert.deepEqual(clearance._id, existingId);
  assert.equal(clearance.key, "leg_clearance_from_floor");
  assert.equal(clearance.unit, "cm");
  assert.equal(clearance.label, "Height up until bottom of tabletop");
  assert.deepEqual([...clearance.source_headers], [
    "Leg Cleance distance from Floor", "Leg Clearance From Floor", "Leg Clearance From Ground",
    "Height up until bottom of tabletop",
  ]);
});
