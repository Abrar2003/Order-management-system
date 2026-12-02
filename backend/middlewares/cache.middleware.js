const {
  SHORT_CACHE_TTL,
  buildCacheKey,
  getCacheGeneration,
  isVersionedCachePrefix,
  getCache,
  setCache,
} = require("../services/cache.service");

const cacheRoute = (prefix, ttlSeconds = SHORT_CACHE_TTL) => async (req, res, next) => {
  if (req.method !== "GET") return next();
  // QC vendor access must be rechecked after completion or reassignment.
  if (["items", "qc"].includes(prefix) && String(req.user?.role).trim().toLowerCase() === "qc") return next();

  const baseKey = buildCacheKey(prefix, req);
  const generation = isVersionedCachePrefix(prefix) ? await getCacheGeneration(prefix) : "";
  if (generation === null) return next();
  const cacheKey = generation === "" ? baseKey : `${baseKey}:v${generation}`;
  const cachedBody = await getCache(cacheKey);
  if (cachedBody !== null) {
    res.setHeader("X-OMS-Cache", "HIT");
    return res.status(200).json(cachedBody);
  }

  const originalJson = res.json.bind(res);
  res.json = (body) => {
    if (!res.headersSent && res.statusCode < 400) {
      res.setHeader("X-OMS-Cache", "MISS");
      setCache(cacheKey, body, ttlSeconds).catch((error) => {
        console.warn("[cache] failed to store route response", {
          prefix,
          message: error?.message || String(error),
        });
      });
    }

    return originalJson(body);
  };

  return next();
};

const invalidateCacheOnSuccess = (invalidateFn, { beforeResponse = false } = {}) => (req, res, next) => {
  const invalidate = () => Promise.resolve().then(() => invalidateFn(req)).catch((error) => {
    console.warn("[cache] invalidation failed", {
      message: error?.message || String(error),
    });
  });
  if (beforeResponse) {
    const originalJson = res.json.bind(res);
    res.json = (body) => res.statusCode >= 200 && res.statusCode < 400
      ? invalidate().then(() => originalJson(body))
      : originalJson(body);
    return next();
  }

  res.on("finish", () => {
    if (res.statusCode < 200 || res.statusCode >= 400) return;
    invalidate();
  });

  next();
};

module.exports = {
  cacheRoute,
  invalidateCacheOnSuccess,
};
