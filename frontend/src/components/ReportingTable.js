import React, { useState } from "react";
import { compareByLabel } from "../utils/listOrdering";
import { formatNumber } from "./AdUnitReport";
import UiIcon from "./UiIcon";

const sortableColumns = [
  { key: "name", label: "Banner Ad", initialDirection: "ascending" },
  { key: "impressions", label: "Impressions", initialDirection: "descending" },
  { key: "clicks", label: "Clicks", initialDirection: "descending" },
];

const count = (value) => Number(value) || 0;

export default function ReportingTable({ breakdown, loading, onOpenBanner }) {
  const [sort, setSort] = useState({ key: "name", direction: "ascending" });
  const direction = sort.direction === "ascending" ? 1 : -1;
  const rows = loading ? [] : [...breakdown].sort((left, right) => {
    const byName = compareByLabel(left.banner, right.banner);
    if (sort.key === "name") return byName * direction;
    return (count(left.metrics[sort.key]) - count(right.metrics[sort.key])) * direction || byName;
  });

  const toggleSort = ({ key, initialDirection }) => {
    setSort((current) => {
      if (current.key !== key) return { key, direction: initialDirection };
      return { key, direction: current.direction === "ascending" ? "descending" : "ascending" };
    });
  };

  return (
    <table className="reporting-table" aria-label="Banner Ad Performance" aria-busy={loading} tabIndex={-1}>
      <colgroup>
        <col className="reporting-table-id" />
        <col />
        <col className="reporting-table-impressions" />
        <col className="reporting-table-clicks" />
      </colgroup>
      <thead>
        <tr>
          <th scope="col">Ad ID</th>
          {sortableColumns.map((column) => {
            const active = sort.key === column.key;
            return (
              <th key={column.key} scope="col" aria-sort={active ? sort.direction : undefined}>
                <button type="button" onClick={() => toggleSort(column)}>
                  {column.label}
                  {active && <UiIcon name={direction === 1 ? "chevron-up" : "chevron-down"} size={14} />}
                </button>
              </th>
            );
          })}
        </tr>
      </thead>
      <tbody>
        {rows.map(({ banner, metrics }) => (
          <tr key={banner._id}>
            <td className="reporting-table-number">{banner.crmAdId || "—"}</td>
            <th scope="row">
              <button
                type="button"
                className="reporting-table-banner"
                onClick={(event) => onOpenBanner(banner._id, event.currentTarget)}
              >
                {banner.name}
              </button>
            </th>
            <td className="reporting-table-number">{formatNumber(metrics.impressions)}</td>
            <td className="reporting-table-number">{formatNumber(metrics.clicks)}</td>
          </tr>
        ))}
        {!rows.length && (
          <tr>
            <td className="reporting-table-message" colSpan={4}>
              <span role="status">{loading ? "Refreshing analytics…" : "No Banner Ads match the report filters."}</span>
            </td>
          </tr>
        )}
      </tbody>
    </table>
  );
}
