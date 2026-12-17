import React, { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import UiIcon from "./UiIcon";
import {
  addCalendarDays, calendarDate, dateKey, getDateRangeError, getReportDatePresets, getTodayForReport, parseReportDate,
} from "../utils/reportDateRange";
import "../styles/ReportingDates.css";

const monthFormat = new Intl.DateTimeFormat("en-GB", { month: "short", timeZone: "UTC" });
const dayFormat = new Intl.DateTimeFormat("en-GB", { dateStyle: "full", timeZone: "UTC" });
const months = Array.from({ length: 12 }, (_, month) => monthFormat.format(calendarDate(2024, month)));
const weekdays = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const dayOffsets = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };

function moveToMonth(date, year, month) {
  const first = calendarDate(year, month);
  const last = calendarDate(year, month + 1, 0);
  return addCalendarDays(first, Math.min(date.getUTCDate(), last.getUTCDate()) - 1);
}

function ReportCalendar({ label, value, today, onChange }) {
  const inputId = useId();
  const [cursor, setCursor] = useState(() => parseReportDate(value) || today);
  const activeDay = useRef(null);
  const moveFocus = useRef(false);
  const year = cursor.getUTCFullYear();
  const month = cursor.getUTCMonth();
  const todayKey = dateKey(today);
  const firstWeekday = calendarDate(year, month).getUTCDay();
  const lastDay = calendarDate(year, month + 1, 0).getUTCDate();
  const firstYear = Math.max(1, year - 10);
  const lastYear = Math.min(9999, year + 10);
  const years = Array.from({ length: lastYear - firstYear + 1 }, (_, index) => firstYear + index);

  useEffect(() => {
    const selected = parseReportDate(value);
    if (selected) setCursor(selected);
  }, [value]);

  useLayoutEffect(() => {
    if (moveFocus.current) {
      activeDay.current?.focus();
      moveFocus.current = false;
    }
  }, [cursor]);

  const handleDayKey = (event) => {
    const { key, shiftKey } = event;
    let next;
    if (key in dayOffsets) next = addCalendarDays(cursor, dayOffsets[key]);
    else if (key === "Home" || key === "End") {
      next = addCalendarDays(cursor, (key === "Home" ? 0 : 6) - cursor.getUTCDay());
    } else if (key === "PageUp" || key === "PageDown") {
      next = moveToMonth(cursor, year, month + (key === "PageUp" ? -1 : 1) * (shiftKey ? 12 : 1));
    } else return;

    event.preventDefault();
    if (next.getUTCFullYear() < 1 || next.getUTCFullYear() > 9999) return;
    moveFocus.current = true;
    setCursor(next);
  };

  return (
    <section className="reporting-date-calendar" aria-label={label}>
      <label className="reporting-date-field" htmlFor={inputId}>
        <span>{label}</span>
        <input id={inputId} type="date" value={value} max="9999-12-31" onChange={(event) => onChange(event.target.value)} />
      </label>
      <div className="reporting-calendar-navigation">
        <button type="button" aria-label={label + " previous month"} disabled={year === 1 && month === 0}
          onClick={() => setCursor(moveToMonth(cursor, year, month - 1))}>
          <UiIcon name="arrow-left" />
        </button>
        <select aria-label={label + " month"} value={month}
          onChange={(event) => setCursor(moveToMonth(cursor, year, Number(event.target.value)))}>
          {months.map((name, index) => <option key={name} value={index}>{name}</option>)}
        </select>
        <select aria-label={label + " year"} value={year}
          onChange={(event) => setCursor(moveToMonth(cursor, Number(event.target.value), month))}>
          {years.map((option) => <option key={option}>{option}</option>)}
        </select>
        <button type="button" aria-label={label + " next month"} disabled={year === 9999 && month === 11}
          onClick={() => setCursor(moveToMonth(cursor, year, month + 1))}>
          <UiIcon name="arrow-right" />
        </button>
      </div>
      <table className="reporting-calendar-days" aria-label={label + " calendar"}>
        <thead>
          <tr>
            {weekdays.map((name) => <th scope="col" aria-label={name} key={name}>{name[0]}</th>)}
          </tr>
        </thead>
        <tbody>
          {Array.from({ length: Math.ceil((firstWeekday + lastDay) / 7) }, (_, week) => (
            <tr key={week}>
              {weekdays.map((name, index) => {
                const day = week * 7 + index - firstWeekday + 1;
                if (day < 1 || day > lastDay) return <td key={name} />;
                const date = calendarDate(year, month, day);
                const key = dateKey(date);
                const active = day === cursor.getUTCDate();
                return (
                  <td key={name}>
                    <button
                      type="button"
                      ref={active ? activeDay : undefined}
                      tabIndex={active ? 0 : -1}
                      aria-label={dayFormat.format(date)}
                      aria-pressed={key === value}
                      aria-current={key === todayKey ? "date" : undefined}
                      onClick={() => onChange(key)}
                      onKeyDown={handleDayKey}
                    >
                      {day}
                    </button>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

export default function ReportingDatesPopover({ id, focusRef, dates, onApply, onClose }) {
  const [today] = useState(getTodayForReport);
  const presets = getReportDatePresets(today);
  const [draft, setDraft] = useState(dates);
  const [preset, setPreset] = useState(() => presets.find(({ dates: range }) =>
    range.startDate === dates.startDate && range.endDate === dates.endDate)?.id || "custom");
  const error = getDateRangeError(draft);

  const selectPreset = (value) => {
    setPreset(value);
    const option = presets.find((item) => item.id === value);
    if (option) setDraft(option.dates);
  };

  const changeDate = (key, value) => {
    setPreset("custom");
    setDraft((current) => ({ ...current, [key]: value }));
  };

  return (
    <div id={id} className="reporting-date-popover filter-popover" role="dialog" aria-labelledby={id + "-title"}>
      <header className="filter-popover-header">
        <h2 id={id + "-title"}>Dates</h2>
        <select ref={focusRef} aria-label="Date range preset" value={preset}
          onChange={(event) => selectPreset(event.target.value)}>
          <option value="custom">Custom range</option>
          {presets.map(({ id: value, label }) => <option key={value} value={value}>{label}</option>)}
        </select>
      </header>
      <div className="reporting-date-calendars">
        <ReportCalendar label="Start Date" value={draft.startDate} today={today} onChange={(value) => changeDate("startDate", value)} />
        <ReportCalendar label="End Date" value={draft.endDate} today={today} onChange={(value) => changeDate("endDate", value)} />
      </div>
      <div className="reporting-date-footer">
        {error && <p role="alert">{error}</p>}
        <div className="reporting-date-actions">
          <button type="button" className="btn btn-secondary" onClick={onClose}>Cancel</button>
          <button type="button" className="btn btn-primary" disabled={Boolean(error)} onClick={() => {
            onApply(draft);
            onClose();
          }}>
            Apply
          </button>
        </div>
      </div>
    </div>
  );
}
