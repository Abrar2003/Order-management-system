import { formatDateDDMMYYYY } from "./date";

export const getDropTestWaiverText = (waiver) => waiver
  ? `Item passed on ${formatDateDDMMYYYY(waiver.passed_on)}. Waiver expires on ${formatDateDDMMYYYY(waiver.expires_on)}.`
  : "";
