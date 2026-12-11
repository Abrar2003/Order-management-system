const mongoose = require("mongoose");
const path = require("path");
const { loadEnvFiles } = require("../config/loadEnv");
const connectDB = require("../config/connectDB");
const ProductTypeTemplate = require("../models/productTypeTemplate.model");

const main = async () => {
  loadEnvFiles({ cwd: path.resolve(__dirname, ".."), preserveExistingEnv: true });
  await connectDB();
  const result = await ProductTypeTemplate.updateMany(
    { key: "table", "groups.key": "pims" },
    { $pull: { groups: { key: "pims" } } },
  );
  console.log(`Removed the PIMS group from ${result.modifiedCount} Table template(s).`);
};

if (require.main === module) {
  main().catch((error) => {
    console.error("PIMS group removal failed:", error.message);
    process.exitCode = 1;
  }).finally(() => mongoose.connection.close(false).catch(() => {}));
}
