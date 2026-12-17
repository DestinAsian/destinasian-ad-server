import React, { useMemo } from "react";
import { Bar } from "react-chartjs-2";
import { Chart as ChartJS, BarElement, CategoryScale, LinearScale, Tooltip, Legend } from "chart.js";
import BannerDeliveryMarker from "./BannerDeliveryMarker";
import BannerPreview from "./BannerPreview";

ChartJS.register(
  BarElement,
  CategoryScale,
  LinearScale,
  Tooltip,
  Legend,
);

const numberFormat = new Intl.NumberFormat("en-US");
export const formatNumber = (value) => numberFormat.format(Number(value) || 0);

const buildDailyChartData = (daily = []) => ({
  labels: daily.map((entry) =>
    new Date(entry.date).toLocaleDateString("en-US", {
      month: "short",
      day: "numeric",
    }),
  ),
  datasets: [
    {
      label: "Impressions",
      data: daily.map((entry) => entry.impressions || 0),
      borderColor: "#6f98a6",
      backgroundColor: "rgba(111, 152, 166, 0.72)",
      borderWidth: 1,
      borderRadius: 4,
      borderSkipped: false,
      maxBarThickness: 32,
    },
    {
      label: "Clicks",
      data: daily.map((entry) => entry.clicks || 0),
      borderColor: "#1f2b32",
      backgroundColor: "rgba(31, 43, 50, 0.78)",
      borderWidth: 1,
      borderRadius: 4,
      borderSkipped: false,
      maxBarThickness: 32,
    },
  ],
});

export const getReportTotals = (report) => [
  ["Impressions", formatNumber(report.impressions)],
  ["Clicks", formatNumber(report.clicks)],
  ["CTR", `${(Number(report.ctr) || 0).toFixed(2)}%`],
];

const dailyChartOptions = { responsive: true, maintainAspectRatio: false, scales: { y: { beginAtZero: true } } };

export function DailyReportChart({ daily, loading, options = dailyChartOptions }) {
  const chartData = useMemo(() => buildDailyChartData(daily), [daily]);

  return (
    <div className="dashboard-chart-canvas">
      {loading ? (
        <p className="no-data" role="status">Refreshing analytics…</p>
      ) : chartData.labels.length > 0 ? (
        <Bar data={chartData} options={options} aria-label="Daily impressions and clicks" />
      ) : (
        <p className="no-data" role="status">No activity for the selected dates and filters.</p>
      )}
    </div>
  );
}

export function AdUnitPerformance({ optionsLoading, breakdown, bannerId, setBannerId, statusFilter }) {
  return (
    <div className="dashboard-breakdown-panel">
      <div className="dashboard-breakdown-header">
        <h3>Banner Ad Performance</h3>
        <div className="reporting-breakdown-actions">
          {statusFilter.label && (
            <button type="button" className="dashboard-breakdown-reset" onClick={statusFilter.onClear}>
              Clear {statusFilter.label} filter
            </button>
          )}
          {bannerId && <button type="button" className="dashboard-breakdown-reset" onClick={() => setBannerId("")}>View all Banner Ads</button>}
        </div>
      </div>
      {optionsLoading ? <p className="no-data" role="status">Loading Banner Ads…</p> :
        breakdown.length === 0 ? <p className="no-data">No Banner Ads match the report filters.</p> : (
          <div className="dashboard-breakdown-list">
            {breakdown.map(({ banner, metrics, status }) => (
              <div
                key={banner._id}
                className={`dashboard-breakdown-row${banner._id === bannerId ? " is-selected" : ""}`}
              >
                <span className="dashboard-breakdown-identity">
                  <BannerPreview adUnit={banner} className="dashboard-breakdown-preview" deferUntilVisible />
                  <span className="reporting-banner-caption">
                    <button
                      type="button"
                      className="reporting-banner-select"
                      aria-pressed={banner._id === bannerId}
                      aria-describedby={`reporting-impressions-${banner._id} reporting-clicks-${banner._id} reporting-ctr-${banner._id}`}
                      onClick={() => setBannerId(banner._id)}
                    >
                      <span className="dashboard-breakdown-name">{banner.name}</span>
                    </button>
                    <BannerDeliveryMarker
                      status={status}
                      includeRunningAndEnded
                      pressed={statusFilter.value === status}
                      onClick={() => statusFilter.onToggle(status)}
                    />
                  </span>
                </span>
                <span id={`reporting-impressions-${banner._id}`}>Impressions {formatNumber(metrics.impressions)}</span>
                <span id={`reporting-clicks-${banner._id}`}>Clicks {formatNumber(metrics.clicks)}</span>
                <span id={`reporting-ctr-${banner._id}`}>CTR {(Number(metrics.ctr) || 0).toFixed(2)}%</span>
              </div>
            ))}
          </div>
        )}
    </div>
  );
}

export function ReportNotices({ dateError, reportError, optionsError, retry }) {
  return (
    <>
      {dateError && <p className="dashboard-analytics-error" role="alert">{dateError}</p>}
      {(reportError || optionsError) && (
        <div className="dashboard-analytics-error" role="alert">
          {reportError || "Unable to load banner ad and channel filters."}
          <button type="button" className="btn btn-secondary btn-sm" onClick={retry}>Retry</button>
        </div>
      )}
    </>
  );
}
