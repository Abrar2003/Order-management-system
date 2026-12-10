import { isAdminLikeRole, isManagerLikeRole, normalizeUserRole } from "../auth/permissions.js";
import { getTodayISODate } from "./date.js";

const MANAGER_ALLOWED_PAST_DAYS = 2;
const QC_UPDATE_GRACE_DAYS = 1;

const UPDATE_QC_PAST_DAYS_OVERRIDE_BY_USER = Object.freeze({
  "6993ff47473290fa1cf76b65": 3,
});

const normalizeUserId = (value = "") => String(value || "").trim();

const parseUserIdList = (value = "") =>
  [...new Set(
    String(value || "")
      .split(",")
      .map((entry) => normalizeUserId(entry))
      .filter(Boolean),
  )];

const env = import.meta.env || {};

const LABEL_EXEMPT_USERS = new Set(
  parseUserIdList(
    env.LabelExemptUsers ||
      env.LABEL_EXEMPT_USERS ||
      env.VITE_LabelExemptUsers ||
      env.VITE_LABEL_EXEMPT_USERS ||
      "",
  ),
);

export const isLabelExemptUser = (userId = "") =>
  LABEL_EXEMPT_USERS.has(normalizeUserId(userId));

const shiftIsoDate = (isoDate, days) => {
  const date = new Date(isoDate);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};

export const getUpdateQcDateWindow = ({
  role = "",
  userId = "",
  todayIso = getTodayISODate(),
  requestDateIso = "",
} = {}) => {
  const normalizedUserId = normalizeUserId(userId);
  if (isLabelExemptUser(normalizedUserId)) {
    return null;
  }

  const normalizedRole = normalizeUserRole(role);
  const isManager = !isAdminLikeRole(normalizedRole) && isManagerLikeRole(normalizedRole);
  const override = UPDATE_QC_PAST_DAYS_OVERRIDE_BY_USER[normalizedUserId];
  const hasOverride = Number.isInteger(override) && override >= 0;
  if (normalizedRole === "qc" && !hasOverride) {
    const minDate = requestDateIso || todayIso;
    return {
      minDate,
      maxDate: shiftIsoDate(minDate, QC_UPDATE_GRACE_DAYS),
      usesRequestDate: Boolean(requestDateIso),
      message: requestDateIso
        ? "QC can update only on the request date and the following day."
        : "QC can update QC only for today and tomorrow.",
    };
  }

  const daysBack = hasOverride ? override : isManager ? MANAGER_ALLOWED_PAST_DAYS : 0;
  const actorLabel = isManager ? "Manager" : "QC";
  const dayLabel = daysBack === 1 ? "day" : "days";
  return {
    minDate: shiftIsoDate(todayIso, -daysBack),
    maxDate: todayIso,
    usesRequestDate: false,
    message: `${actorLabel} can update QC only for today and previous ${daysBack} ${dayLabel}.`,
  };
};
