export const getItemPoTarget = (row = {}, isQcUser = false) => {
  const qcId = String(row.qc_id || "").trim();
  if (String(row.current_status || "").trim().toLowerCase() === "archived") {
    return qcId && Number(row.inspection_count || 0) > 0 ? `/qc/${encodeURIComponent(qcId)}` : "";
  }
  if (qcId && (isQcUser || Number(row.inspection_count || 0) > 0)) {
    return `/qc/${encodeURIComponent(qcId)}`;
  }
  const po = String(row.po || "").trim();
  return !isQcUser && po ? `/orders?order_id=${encodeURIComponent(po)}` : "";
};
