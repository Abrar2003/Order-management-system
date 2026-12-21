const QC = require("../models/qc.model");
const Test = require("../models/tests.model");
const { buildRequirementStatus, getCurrentRequest, getDropTestWaiver } = require("../helpers/dropTest");
const { APP_DATE_TIMEZONE, parseDateOnly } = require("../helpers/dateOnly");

const findDropTestWaiverSource = async (itemCode, inspectionDate = new Date()) => {
  const day = parseDateOnly(inspectionDate);
  if (!itemCode || !day) return null;
  // Two calendar months span at most 62 days. The helper applies the exact expiry in the app timezone.
  const since = new Date(day.getTime() - 63 * 86400_000);
  const recentPass = { test_type: "drop", result: "pass", completed_at: { $gte: since, $lte: new Date() } };
  const [latest] = await QC.aggregate([
    { $match: { "item.item_code": itemCode, test_runs: { $elemMatch: recentPass } } },
    { $unwind: "$test_runs" },
    { $match: {
      "test_runs.test_type": recentPass.test_type,
      "test_runs.result": recentPass.result,
      "test_runs.completed_at": recentPass.completed_at,
      $expr: { $lte: [
        { $dateToString: { date: "$test_runs.completed_at", format: "%Y-%m-%d", timezone: APP_DATE_TIMEZONE } },
        day.toISOString().slice(0, 10),
      ] },
    } },
    { $sort: { "test_runs.completed_at": -1 } },
    { $limit: 1 },
    { $project: { run_id: "$test_runs._id", completed_at: "$test_runs.completed_at" } },
  ]);
  const waiver = getDropTestWaiver(latest?.completed_at, inspectionDate);
  return waiver ? { waiver, qcId: latest._id, runId: latest.run_id } : null;
};

const findDropTestWaiver = async (itemCode, inspectionDate) =>
  (await findDropTestWaiverSource(itemCode, inspectionDate))?.waiver ?? null;

const getItemDropTestStatus = async (item, orders) => {
  let latest = null;
  for (const { qc_record: qc, archived, status } of orders) {
    if (!qc || archived || status === "Cancelled") continue;
    const { date, entry } = getCurrentRequest(qc);
    const createdAt = new Date(entry?.createdAt || qc.createdAt || 0).getTime() || 0;
    if (!latest || date > latest.date || (date === latest.date && createdAt > latest.createdAt)) {
      latest = { qc, date, createdAt };
    }
  }

  const qc = latest?.qc;
  const [activeTests, waiver] = await Promise.all([
    Test.find({ is_active: true }).select("version").lean(),
    findDropTestWaiver(qc?.item?.item_code || item.code),
  ]);
  const { result, missing_test_ids } = buildRequirementStatus({
    qc,
    activeTests,
    claimPercentage: item.claim_percentage,
    waiver,
  });
  return { result, missing_test_ids, waiver };
};

module.exports = { findDropTestWaiver, findDropTestWaiverSource, getItemDropTestStatus };
