const cron = require("node-cron");
const {
  recalculateAllUserBaselines,
} = require("./securityMonitoringService");

let baselineTask = null;

const startSecurityBaselineCron = () => {
  if (baselineTask) return baselineTask;
  // Only one PM2 web instance should run the nightly job.
  if ((process.env.NODE_APP_INSTANCE ?? "0") !== "0") return null;

  baselineTask = cron.schedule(
    "30 2 * * *",
    async () => {
      try {
        const result = await recalculateAllUserBaselines();
        console.log("[security] baseline recalculation complete", result);
      } catch (error) {
        console.error("[security] baseline cron failed", error);
      }
    },
    {
      timezone: "Asia/Kolkata",
      noOverlap: true,
    },
  );

  return baselineTask;
};

const stopSecurityBaselineCron = () => {
  if (!baselineTask) return;
  baselineTask.stop();
  baselineTask = null;
};

module.exports = {
  startSecurityBaselineCron,
  stopSecurityBaselineCron,
};
