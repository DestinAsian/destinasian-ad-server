const datePattern = /^\d{4}-\d{2}-\d{2}$/;

export const dateKey = (date) => date.toISOString().slice(0, 10);

export function parseReportDate(value) {
  if (!datePattern.test(value) || value.startsWith("0000")) return null;
  const date = new Date(value + "T00:00:00Z");
  return Number.isNaN(date.getTime()) || dateKey(date) !== value ? null : date;
}

export function calendarDate(year, month, day = 1) {
  const date = new Date(0);
  date.setUTCFullYear(year, month, day);
  return date;
}

export function addCalendarDays(date, days) {
  return calendarDate(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + days);
}

export function getTodayForReport(now = new Date()) {
  return calendarDate(now.getFullYear(), now.getMonth(), now.getDate());
}

const range = (start, end) => ({ startDate: dateKey(start), endDate: dateKey(end) });
const recentDays = (today, days) => range(addCalendarDays(today, 1 - days), today);

export const getDefaultDateRange = () => recentDays(getTodayForReport(), 30);

export function getReportDatePresets(today) {
  const year = today.getUTCFullYear();
  const month = today.getUTCMonth();
  const yesterday = addCalendarDays(today, -1);
  return [
    { id: "today", label: "Today", dates: range(today, today) },
    { id: "yesterday", label: "Yesterday", dates: range(yesterday, yesterday) },
    { id: "last-7-days", label: "Last 7 days", dates: recentDays(today, 7) },
    { id: "last-30-days", label: "Last 30 days", dates: recentDays(today, 30) },
    { id: "this-month", label: "This month", dates: range(calendarDate(year, month), today) },
    { id: "last-month", label: "Last month", dates: range(calendarDate(year, month - 1), calendarDate(year, month, 0)) },
  ];
}

export function getDateRangeError({ startDate, endDate }) {
  if (!parseReportDate(startDate) || !parseReportDate(endDate)) return "Choose a start date and an end date.";
  if (startDate > endDate) return "Choose a start date on or before the end date.";
  return "";
}
