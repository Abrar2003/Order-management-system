import { getDropTestWaiverText } from "../utils/dropTest";

const DropTestStatusTag = ({ requirement, loading = false, onClick }) => {
  const result = requirement?.result;
  const status = loading ? "Loading…" : !requirement ? "Unavailable" :
    result === "pass" ? "Pass" : result === "fail" ? "Fail" :
      requirement.missing_test_ids?.length ? "Pending" : "Not Required";
  const resultClass = result === "pass" ? " is-updated" : result === "fail" ? " is-failed" : "";
  const waiverText = getDropTestWaiverText(requirement?.waiver);
  const Tag = onClick ? "button" : "div";
  const tagProps = onClick
    ? { type: "button", onClick }
    : { role: "status", "aria-label": "Drop Test status" };

  return (
    <Tag
      {...tagProps}
      className={`qc-order-status-tag${onClick ? " border-0" : ""}${resultClass}`}
      title={waiverText || (onClick ? "View Drop Test status and history" : undefined)}
    >
      <span>Drop Test</span>
      <strong>{status}</strong>
    </Tag>
  );
};

export default DropTestStatusTag;
