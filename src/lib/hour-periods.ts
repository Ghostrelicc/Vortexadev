import { sumUsageRange, type UsageBucket } from "@/components/period-usage-grid";

const HOUR = 3_600_000;

export function clockHourPair(hourly: UsageBucket[], now: number, allowRaw = true) {
  const hourStart = Math.floor(now / HOUR) * HOUR;
  return {
    thisHour: sumUsageRange(hourly, hourStart, now + 1, allowRaw),
    lastHour: sumUsageRange(hourly, hourStart - HOUR, hourStart, allowRaw),
  };
}
