import axios from "axios";

const instance = axios.create({
  baseURL: import.meta.env?.VITE_API_BASE_URL || "/api",
  withCredentials: true,
});

let refreshRequest = null;

const qcStartupRead = (config = {}) =>
  config.method === "get" &&
  /^\/qc(?:\/|$)/.test(globalThis.window?.location?.pathname || "") &&
  (/^\/(?:auth\/me|permissions\/me|qc\/list|tests\/qc\/[a-f0-9]{24})$/i.test(config.url) ||
    (/^\/qc\/[a-f0-9]{24}$/i.test(config.url) && config.params?.view === "details"));

const transientGatewayStatuses = new Set([502, 503, 504, 520, 521, 522, 523, 524]);

instance.interceptors.request.use((config) => {
  if (qcStartupRead(config) && !config.timeout) config.timeout = 6000;
  return config;
});

const VENDOR_SINGLE_KEYS = new Set(["vendor"]);
const VENDOR_ARRAY_KEYS = new Set(["vendors", "uploaded_vendors", "vendor_options"]);
const BINARY_RESPONSE_TYPES = new Set(["arraybuffer", "blob", "document", "stream"]);

const isPlainObject = (value) =>
  Object.prototype.toString.call(value) === "[object Object]";

const isBinaryResponse = (res) => {
  const responseType = String(res?.config?.responseType || "").trim().toLowerCase();
  if (BINARY_RESPONSE_TYPES.has(responseType)) return true;

  const data = res?.data;
  return (
    (typeof Blob !== "undefined" && data instanceof Blob) ||
    (typeof ArrayBuffer !== "undefined" && data instanceof ArrayBuffer) ||
    (typeof FormData !== "undefined" && data instanceof FormData)
  );
};

const isVendorRefObject = (value) =>
  isPlainObject(value) &&
  (
    Object.prototype.hasOwnProperty.call(value, "vendor_id") ||
    Object.prototype.hasOwnProperty.call(value, "vendorId") ||
    Object.prototype.hasOwnProperty.call(value, "country")
  ) &&
  !Array.isArray(value.brand_ids) &&
  (value.name || value.vendor_name || value.vendorName || value.label || value.value);

const getVendorDisplayName = (value) => {
  if (typeof value === "string") return value.trim();
  if (!isPlainObject(value)) return "";
  return String(
    value.name ||
      value.vendor_name ||
      value.vendorName ||
      value.label ||
      value.value ||
      "",
  ).trim();
};

const normalizeVendorArray = (values = []) => {
  const rawValues = Array.isArray(values) ? values : [values];
  const canFlatten = rawValues.every(
    (entry) => typeof entry === "string" || isVendorRefObject(entry),
  );
  if (!canFlatten) return rawValues.map((entry) => normalizeApiVendorRefs(entry));

  return [
    ...new Set(rawValues.map(getVendorDisplayName).filter(Boolean)),
  ].sort((left, right) => left.localeCompare(right));
};

export const normalizeApiVendorRefs = (value, key = "") => {
  // Access metadata needs vendor IDs as well as display names.
  if (key === "vendor_scope") return value;
  if (Array.isArray(value)) {
    if (VENDOR_ARRAY_KEYS.has(key)) return normalizeVendorArray(value);
    return value.map((entry) => normalizeApiVendorRefs(entry));
  }

  if (!isPlainObject(value)) return value;

  if (
    VENDOR_SINGLE_KEYS.has(key) &&
    isVendorRefObject(value) &&
    !Object.prototype.hasOwnProperty.call(value, "gst") &&
    !Object.prototype.hasOwnProperty.call(value, "pan")
  ) {
    const displayName = getVendorDisplayName(value);
    if (displayName) return displayName;
  }

  return Object.fromEntries(
    Object.entries(value).map(([entryKey, entryValue]) => [
      entryKey,
      normalizeApiVendorRefs(entryValue, entryKey),
    ]),
  );
};

const redirectToSignin = () => {
  if (window.location.pathname !== "/signin") {
    window.location.assign("/signin");
  }
};

instance.interceptors.response.use(
  (res) => {
    if (res?.data && !isBinaryResponse(res)) {
      res.data = normalizeApiVendorRefs(res.data);
    }
    return res;
  },
  async (err) => {
    const originalRequest = err.config || {};

    if (
      !originalRequest._qcReadRetried &&
      !originalRequest.signal?.aborted &&
      qcStartupRead(originalRequest) &&
      (err.code === "ERR_NETWORK" || err.code === "ECONNABORTED" ||
        transientGatewayStatuses.has(err.response?.status))
    ) {
      return instance({ ...originalRequest, _qcReadRetried: true });
    }

    if (
      err.response?.status === 401 &&
      !originalRequest._retry &&
      !originalRequest.skipAuthRefresh
    ) {
      originalRequest._retry = true;
      try {
        refreshRequest =
          refreshRequest ||
          instance.post("/auth/refresh", null, { skipAuthRefresh: true });
        await refreshRequest;
        refreshRequest = null;
        return instance(originalRequest);
      } catch (refreshError) {
        refreshRequest = null;
        redirectToSignin();
        return Promise.reject(refreshError);
      }
    }

    if (err.response?.status === 401 && !originalRequest.skipAuthRefresh) {
      redirectToSignin();
    }
    return Promise.reject(err);
  },
);

export default instance;
