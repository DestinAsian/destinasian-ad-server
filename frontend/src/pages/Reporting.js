import React, { useState } from "react";
import { AdUnitPerformance, DailyReportChart, getReportTotals, ReportNotices } from "../components/AdUnitReport";
import { getBannerDeliveryMarker } from "../components/BannerDeliveryMarker";
import ReportingBannerPopover from "../components/ReportingBannerPopover";
import ReportingChannelPopover from "../components/ReportingChannelPopover";
import ReportingFilters from "../components/ReportingFilters";
import { useAuth } from "../contexts/AuthContext";
import useAdUnitReport from "../hooks/useAdUnitReport";
import { getBannerDeliveryStatusBySchedule } from "../utils/deliveryEligibility";
import "../styles/Dashboard.css";
import "../styles/Reporting.css";

const reportDateFormat = new Intl.DateTimeFormat("en-GB", {
  day: "numeric", month: "short", year: "numeric", timeZone: "UTC",
});

const reportChartFont = { family: "Rubik, sans-serif", size: 12 };
const reportingChartOptions = {
  responsive: true,
  maintainAspectRatio: false,
  scales: {
    x: {
      grid: { display: false },
      ticks: { autoSkip: true, autoSkipPadding: 12, maxRotation: 0, font: reportChartFont },
    },
    y: { beginAtZero: true, ticks: { font: reportChartFont } },
  },
  plugins: {
    legend: { labels: { usePointStyle: true, pointStyle: "circle", boxWidth: 9, font: reportChartFont } },
    tooltip: { titleFont: { ...reportChartFont, weight: 600 }, bodyFont: reportChartFont },
  },
};

const formatReportDate = (value) => {
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? reportDateFormat.format(date) : value;
};

function ReportContent({ searchQuery, accountName }) {
  const {
    dates, setDates, banners, channels, bannerId, setBannerId, channelId, setChannelId,
    report, loading, optionsLoading, reportError, optionsError, dateError, breakdown, retry,
  } = useAdUnitReport(searchQuery);
  const [selectedStatus, setSelectedStatus] = useState("");
  const now = Date.now();
  const bannerOptions = banners.map((banner) => ({ banner, status: getBannerDeliveryStatusBySchedule(banner, now) }));
  const statusByBannerId = new Map(bannerOptions.map(({ banner, status }) => [banner._id, status]));
  const matchesStatus = ({ status }) => !selectedStatus || status === selectedStatus;
  const statusFilter = {
    value: selectedStatus,
    label: getBannerDeliveryMarker(selectedStatus, { includeRunningAndEnded: true }),
    onToggle: (status) => setSelectedStatus((current) => current === status ? "" : status),
    onClear: () => setSelectedStatus(""),
  };
  const visibleBreakdown = breakdown
    .map((entry) => ({ ...entry, status: statusByBannerId.get(entry.banner._id) }))
    .filter(matchesStatus);

  const fields = [
    {
      key: "start-date", label: "Start Date", value: dates.startDate,
      onChange: (startDate) => setDates((current) => ({ ...current, startDate })),
    },
    {
      key: "end-date", label: "End Date", value: dates.endDate,
      onChange: (endDate) => setDates((current) => ({ ...current, endDate })),
    },
    {
      key: "ad-unit", label: "Select Banner Ad", shortLabel: "Banner",
      renderPopover: (popoverProps) => (
        <ReportingBannerPopover
          {...popoverProps}
          options={bannerOptions.filter(matchesStatus)}
          selectedId={bannerId}
          statusFilter={statusFilter}
          loading={optionsLoading}
          error={optionsError}
          onSelect={setBannerId}
          onRetry={retry}
        />
      ),
    },
    {
      key: "channel", label: "Select Channel", shortLabel: "Channel",
      renderPopover: (popoverProps) => (
        <ReportingChannelPopover
          {...popoverProps}
          channels={channels}
          banners={banners}
          selectedId={channelId}
          loading={optionsLoading}
          error={optionsError}
          onSelect={setChannelId}
          onRetry={retry}
        />
      ),
    },
  ];
  const chartContext = [
    [dates.startDate, dates.endDate].map(formatReportDate).join(" – "),
    banners.find((banner) => banner._id === bannerId)?.name,
    channels.find((channel) => channel._id === channelId)?.name,
  ].filter(Boolean).join(" · ");
  const topAdUnitName = report.topAdUnits[0]?.name;
  const hasResults = !loading && !reportError;

  return (
    <>
      <ReportNotices dateError={dateError} reportError={reportError} optionsError={optionsError} retry={retry} />
      {!dateError && (
        <div className="reporting-results" aria-busy={loading}>
          <dl className="reporting-summary" aria-label="Report totals">
            {getReportTotals(report).map(([label, value]) => (
              <div className="reporting-metric" key={label}>
                <dt>{label}</dt>
                <dd>{hasResults ? value : "—"}</dd>
              </div>
            ))}
          </dl>

          <section className="dashboard-chart-panel reporting-chart" aria-labelledby="reporting-daily-heading">
            <header className="reporting-chart-header">
              <div>
                <h2 id="reporting-daily-heading">Daily Performance</h2>
                <p>{chartContext}</p>
              </div>
              <div className="reporting-chart-meta">
                {accountName && <p>{accountName}</p>}
                {topAdUnitName && <p>Top Banner Ad · {topAdUnitName}</p>}
              </div>
            </header>
            {!reportError && <DailyReportChart daily={report.daily} loading={loading} options={reportingChartOptions} />}
          </section>

          {hasResults && (
            <AdUnitPerformance
              optionsLoading={optionsLoading}
              breakdown={visibleBreakdown}
              bannerId={bannerId}
              setBannerId={setBannerId}
              statusFilter={statusFilter}
            />
          )}
        </div>
      )}
      <ReportingFilters fields={fields} singleRow />
    </>
  );
}

export default function Reporting({ searchQuery = "" }) {
  const { currentAccount } = useAuth();

  return (
    <main className="reporting-page" aria-label="Reporting">
      <div className="reporting-content">
        {currentAccount?.id ? (
          <ReportContent key={currentAccount.id} searchQuery={searchQuery} accountName={currentAccount.name} />
        ) : (
          <p className="no-data">No account is available.</p>
        )}
      </div>
    </main>
  );
}
