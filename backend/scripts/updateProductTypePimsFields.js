const path = require("node:path");
const mongoose = require("mongoose");
const { loadEnvFiles } = require("../config/loadEnv");
const connectDB = require("../config/connectDB");
const ProductTypeTemplate = require("../models/productTypeTemplate.model");
const { PIMS_PRODUCT_TYPES, applyProductTypePimsFields } = require("../helpers/productTypePimsFields");

const main = async () => {
  loadEnvFiles({ cwd: path.resolve(__dirname, ".."), preserveExistingEnv: true });
  await connectDB();
  const templates = await ProductTypeTemplate.find({ key: { $in: PIMS_PRODUCT_TYPES }, status: "active" });
  for (const template of templates) {
    if (applyProductTypePimsFields(template)) {
      await template.save();
      console.log(`Updated ${template.label} v${template.version}.`);
    }
  }
};

if (require.main === module) {
  main().catch((error) => {
    console.error("Product type PIMS field update failed:", error.message);
    process.exitCode = 1;
  }).finally(() => mongoose.connection.close(false).catch(() => {}));
}
