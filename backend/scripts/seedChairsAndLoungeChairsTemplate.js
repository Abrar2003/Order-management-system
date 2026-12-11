const path = require("node:path");
const mongoose = require("mongoose");
const { loadEnvFiles } = require("../config/loadEnv");
const connectDB = require("../config/connectDB");
const ProductTypeTemplate = require("../models/productTypeTemplate.model");
const { prepareTemplatePayload } = require("../helpers/productTypeTemplates");

const buildChairsAndLoungeChairsTemplate = () => prepareTemplatePayload({
  key: "chairs_and_lounge_chairs",
  label: "Chairs and Lounge Chairs",
  version: 1,
  status: "active",
  groups: [
    {
      label: "Article Details",
      fields: [
        { label: "Article Number", searchable: true, filterable: true, show_in_table: true },
        { label: "Article Name", searchable: true, show_in_table: true },
        { label: "Season", description: "For example, SS26 or FW26." },
        { label: "Color", description: "Separate multiple colors with commas." },
        { label: "Material", description: "Separate multiple materials with commas." },
        { label: "Fabric" },
        { label: "Finish", description: "For example, lacquered or brushed." },
        {
          label: "Chair Base",
          input_type: "select",
          options: [
            "Fixed",
            "Swivel",
            "180 degrees swivel with automatic return",
            "360 degrees swivel with automatic return",
          ],
        },
        { label: "Maintenance", input_type: "textarea", description: "For example, wipe with a dry cloth." },
        { label: "KD", input_type: "select", options: ["No", "Yes"], description: "Select Yes if the base needs assembly." },
      ],
    },
    {
      label: "Measurements",
      fields: [
        { label: "Nett Weight", input_type: "number", unit: "kg", aliases: ["Net Weight"] },
        { label: "Width", input_type: "number", unit: "cm" },
        { label: "Depth", input_type: "number", unit: "cm" },
        { label: "Height", input_type: "number", unit: "cm" },
        { key: "seat_depth", label: "Seatdepth", input_type: "number", unit: "cm", aliases: ["Seat Depth"] },
        { key: "seat_height", label: "Seatheight", input_type: "number", unit: "cm", aliases: ["Seat Height"] },
        { label: "Armrest Height", input_type: "number", unit: "cm", description: "Leave blank if the chair has no armrests." },
        { label: "Carrying Capacity", input_type: "number", unit: "kg" },
      ],
    },
    {
      label: "Packaging",
      fields: [
        { label: "Colli", input_type: "number", description: "Number of packages." },
        { label: "Package Size", unit: "cm", description: "Enter length × width × height." },
        { label: "Weight Colli", input_type: "number", unit: "kg" },
      ],
    },
  ].map((group) => ({
    ...group,
    fields: group.fields.map(({ aliases = [], ...field }) => ({
      ...field,
      source_headers: [field.label, ...aliases],
    })),
  })),
});

const main = async () => {
  loadEnvFiles({ cwd: path.resolve(__dirname, ".."), preserveExistingEnv: true });
  await connectDB();

  const template = buildChairsAndLoungeChairsTemplate();
  const now = new Date();
  const result = await ProductTypeTemplate.updateOne(
    { key: template.key, version: template.version },
    { $setOnInsert: { ...template, createdAt: now, updatedAt: now } },
    { upsert: true, runValidators: true, timestamps: false },
  );
  console.log(`${template.label} v${template.version} ${result.upsertedCount ? "created" : "already exists"}.`);
};

if (require.main === module) {
  main()
    .catch((error) => {
      console.error("Chairs and Lounge Chairs template setup failed:", error);
      process.exitCode = 1;
    })
    .finally(() => mongoose.connection.close(false).catch(() => {}));
}

module.exports = { buildChairsAndLoungeChairsTemplate };
