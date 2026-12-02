const { advanceCacheGeneration, deleteCacheByPattern, isVersionedCachePrefix } = require("./cache.service");

const CACHE_PREFIXES = Object.freeze({
  orders: "orders:*",
  dashboard: "dashboard:*",
  reports: "reports:*",
  analytics: "analytics:*",
  qc: "qc:*",
  items: "items:*",
  masterWorkflow: "master-workflow-v1:*",
  pisDiffs: "pis-diffs-v3:*",
  pisDiffReports: "pis-diff-reports-v3:*",
  options: "options:*",
});

const uniquePatterns = (patterns = []) =>
  [...new Set((Array.isArray(patterns) ? patterns : []).filter(Boolean))];

const invalidatePatterns = async (patterns = []) => {
  const normalizedPatterns = uniquePatterns(patterns);
  if (normalizedPatterns.length === 0) return { deleted: 0, patterns: [] };

  const results = await Promise.allSettled(
    normalizedPatterns.map((pattern) => {
      const prefix = pattern.slice(0, -2);
      return pattern === `${prefix}:*` && isVersionedCachePrefix(prefix)
        ? advanceCacheGeneration(prefix)
        : deleteCacheByPattern(pattern);
    }),
  );

  return {
    deleted: results.reduce(
      (sum, result) =>
        sum + (result.status === "fulfilled" ? Number(result.value || 0) : 0),
      0,
    ),
    patterns: normalizedPatterns,
  };
};

const invalidateOrderCaches = () =>
  invalidatePatterns([
    CACHE_PREFIXES.orders,
    CACHE_PREFIXES.dashboard,
    CACHE_PREFIXES.reports,
    CACHE_PREFIXES.analytics,
    CACHE_PREFIXES.qc,
    CACHE_PREFIXES.items,
    CACHE_PREFIXES.masterWorkflow,
    CACHE_PREFIXES.pisDiffs,
    CACHE_PREFIXES.pisDiffReports,
    CACHE_PREFIXES.options,
  ]);

const invalidateQcCaches = () =>
  invalidatePatterns([
    CACHE_PREFIXES.qc,
    CACHE_PREFIXES.orders,
    CACHE_PREFIXES.dashboard,
    CACHE_PREFIXES.reports,
    CACHE_PREFIXES.analytics,
    CACHE_PREFIXES.items,
    CACHE_PREFIXES.masterWorkflow,
    CACHE_PREFIXES.pisDiffs,
    CACHE_PREFIXES.pisDiffReports,
  ]);

const ITEM_CACHE_PATTERNS = Object.freeze([
  CACHE_PREFIXES.items,
  CACHE_PREFIXES.masterWorkflow,
  CACHE_PREFIXES.pisDiffs,
  CACHE_PREFIXES.pisDiffReports,
  CACHE_PREFIXES.options,
  CACHE_PREFIXES.analytics,
  CACHE_PREFIXES.reports,
  CACHE_PREFIXES.orders,
  CACHE_PREFIXES.qc,
  CACHE_PREFIXES.dashboard,
]);

const invalidateItemCaches = () =>
  invalidatePatterns(ITEM_CACHE_PATTERNS);

const invalidateReportCaches = () =>
  invalidatePatterns([
    CACHE_PREFIXES.reports,
    CACHE_PREFIXES.analytics,
    CACHE_PREFIXES.dashboard,
  ]);

const invalidateAllOmsCaches = () =>
  invalidatePatterns(Object.values(CACHE_PREFIXES));

module.exports = {
  invalidateOrderCaches,
  invalidateQcCaches,
  invalidateItemCaches,
  invalidateReportCaches,
  invalidateAllOmsCaches,
  invalidatePatterns,
  __test__: { ITEM_CACHE_PATTERNS },
};
