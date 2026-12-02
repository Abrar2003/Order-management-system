import { formatDateDDMMYYYY } from "../utils/date";

const OrderHistoryContent = ({ title, status, error, items }) => {
  const label = title.toLowerCase();
  if (status === "idle" || status === "loading") {
    return <div className="tooltip-empty">Loading {label}...</div>;
  }
  if (status === "error") return <div className="tooltip-empty">{error}</div>;
  if (items.length === 0) return <div className="tooltip-empty">No {label}.</div>;

  return (
    <>
      <div className="tooltip-title">{title}</div>
      {items.map((entry) => {
        const remarks = Array.isArray(entry.remarks) ? entry.remarks.join(" | ") : entry.remarks;
        return (
          <div key={entry.id} className="tooltip-entry">
            <div className="tooltip-row">
              <span>{entry.before || "-"}</span>
              <span className="tooltip-detail">→</span>
              <span>{entry.after || "-"}</span>
            </div>
            <div className="tooltip-detail">
              {formatDateDDMMYYYY(entry.updated_at, "-")}
              {entry.updated_by_name ? ` | ${entry.updated_by_name}` : ""}
            </div>
            {remarks && <div className="tooltip-detail">{remarks}</div>}
          </div>
        );
      })}
    </>
  );
};

export default OrderHistoryContent;
