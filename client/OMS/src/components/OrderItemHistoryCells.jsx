import { useId, useRef, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { getOrderItemHistory } from "../services/orders.service";
import OrderHistoryContent from "./OrderHistoryContent";
import Tooltip from "./Tooltip";

const HistoryCell = ({ title, value, link, status, error, items, onOpen }) => {
  const tooltipId = useId();
  const historyProps = onOpen ? {
    "aria-describedby": tooltipId,
  } : {};
  const triggerClassName = onOpen ? "orders-item-history-trigger" : "";
  const trigger = link ? (
    <Link {...link} {...historyProps} className={`orders-item-code-link ${triggerClassName}`}>{value}</Link>
  ) : (
    <span {...historyProps} className={triggerClassName} tabIndex={onOpen ? 0 : undefined}>{value}</span>
  );

  return (
    <td>
      {onOpen ? (
        <Tooltip onOpen={onOpen} content={
          <div id={tooltipId} role="tooltip" className="orders-item-history-content">
            <OrderHistoryContent title={title} status={status} error={error} items={items} />
          </div>
        }>
          {trigger}
        </Tooltip>
      ) : trigger}
    </td>
  );
};

const OrderItemHistoryCells = ({ order, canViewHistory }) => {
  const { pathname, search } = useLocation();
  const [history, setHistory] = useState({ status: "idle" });
  const pending = useRef(false);
  const itemCode = String(order.item?.item_code ?? "").trim();

  const loadHistory = async () => {
    if (pending.current || history.status === "success") return;
    pending.current = true;
    setHistory({ status: "loading" });
    try {
      setHistory({ status: "success", data: await getOrderItemHistory(order._id) });
    } catch {
      setHistory({ status: "error", error: "Failed to load item history." });
    } finally {
      pending.current = false;
    }
  };

  const historyProps = {
    status: history.status,
    error: history.error,
    onOpen: canViewHistory && order._id ? loadHistory : undefined,
  };
  const itemLink = itemCode ? {
    to: `/items/${encodeURIComponent(itemCode)}/orders-history`,
    state: { fromItems: `${pathname}${search}` },
  } : undefined;

  return (
    <>
      <HistoryCell
        {...historyProps}
        title="Item Code History"
        value={itemCode || "N/A"}
        link={itemLink}
        items={history.data?.item_code ?? []}
      />
      <HistoryCell
        {...historyProps}
        title="Description History"
        value={(order.item_display_description ?? order.item?.description) || "N/A"}
        items={history.data?.description ?? []}
      />
    </>
  );
};

export default OrderItemHistoryCells;
