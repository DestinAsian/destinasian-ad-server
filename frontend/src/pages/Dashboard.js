import React, { useEffect, useMemo, useState } from "react";
import { Bar } from "react-chartjs-2";
import { Chart as ChartJS, BarElement, CategoryScale, LinearScale, Tooltip, Legend } from "chart.js";
import AccountSelector from "../components/AccountSelector";
import BannerPreview from "../components/BannerPreview";
import { useAuth } from "../contexts/AuthContext";
import { adUnitAPI, inventoryAPI, trackingAPI } from "../services/api";
import { getBannerChannelIds, matchesBannerSearch } from "../utils/inventorySearch";
import "../styles/Dashboard.css";

ChartJS.register(
  BarElement,
  CategoryScale,
  LinearScale,
  Tooltip,
  Legend,
);

const formatDateInput = (date) => {
  const dateValue = new Date(date);
  const year = dateValue.getFullYear();
  const month = String(dateValue.getMonth() + 1).padStart(2, "0");
  const day = String(dateValue.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
};

const getDefaultDateRange = () => {
  const endDate = new Date();
  const startDate = new Date();
  startDate.setDate(endDate.getDate() - 29);

  return {
    startDate: formatDateInput(startDate),
    endDate: formatDateInput(endDate),
  };
};

const formatNumber = (value) => {
  return new Intl.NumberFormat("en-US").format(Number(value) || 0);
};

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

const emptyReport = { impressions: 0, clicks: 0, ctr: 0, daily: [], topAdUnits: [] };

function BannerOverview({ searchQuery }) {
  const [dates, setDates] = useState(getDefaultDateRange);
  const [banners, setBanners] = useState([]);
  const [channels, setChannels] = useState([]);
  const [bannerId, setBannerId] = useState("");
  const [channelId, setChannelId] = useState("");
  const [search, setSearch] = useState(searchQuery.trim());
  const [report, setReport] = useState(emptyReport);
  const [loading, setLoading] = useState(true);
  const [optionsLoading, setOptionsLoading] = useState(true);
  const [reportError, setReportError] = useState("");
  const [optionsError, setOptionsError] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const validDates = dates.startDate && dates.endDate && dates.startDate <= dates.endDate;

  useEffect(() => {
    const timer = setTimeout(() => setSearch(searchQuery.trim()), 250);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  useEffect(() => {
    const controller = new AbortController();
    const config = { signal: controller.signal };
    Promise.all([
      adUnitAPI.getAll({ view: "summary" }, config),
      inventoryAPI.getAll(undefined, config),
    ]).then(([bannerResponse, channelResponse]) => {
      if (controller.signal.aborted) return;
      setBanners((bannerResponse.data || []).sort((a, b) => a.name.localeCompare(b.name)));
      setChannels((channelResponse.data || []).sort((a, b) => a.name.localeCompare(b.name)));
      setOptionsError(false);
    }).catch(() => {
      if (!controller.signal.aborted) setOptionsError(true);
    }).finally(() => {
      if (!controller.signal.aborted) setOptionsLoading(false);
    });
    return () => controller.abort();
  }, [refresh]);

  useEffect(() => {
    if (!validDates) return undefined;
    const controller = new AbortController();
    setLoading(true);
    setReportError("");
    trackingAPI.getAnalytics({
      ...dates,
      inventoryId: channelId || undefined,
      adUnitId: bannerId || undefined,
      search: search || undefined,
      searchScope: search ? "adUnit" : undefined,
      includeReportItems: true,
    }, { signal: controller.signal }).then(({ data }) => {
      if (!controller.signal.aborted) setReport({ ...emptyReport, ...data });
    }).catch(() => {
      if (!controller.signal.aborted) setReportError("Unable to refresh the report. The last successful results remain visible.");
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [bannerId, channelId, dates, refresh, search, validDates]);

  const breakdown = useMemo(() => {
    const metrics = new Map(report.topAdUnits.map((row) => [String(row.adUnitId), row]));
    const items = banners.filter((banner) => matchesBannerSearch(banner, search)
      && (!bannerId || banner._id === bannerId)
      && (!channelId || metrics.has(String(banner._id)) || getBannerChannelIds(banner).has(channelId)));
    return items.map((banner) => ({ banner, metrics: metrics.get(String(banner._id)) || emptyReport }));
  }, [bannerId, banners, channelId, report.topAdUnits, search]);

  const chartData = useMemo(() => buildDailyChartData(report.daily), [report.daily]);
  const retry = () => setRefresh((value) => value + 1);

  return (
    <>
      <header className="dashboard-page-header">
        <h1>Overview</h1>
        <div className="dashboard-overview-controls">
          <label className="dashboard-filter-field"><span className="account-list-label">Start Date</span>
            <input className="dashboard-date-input" type="date" value={dates.startDate} onChange={(event) => setDates({ ...dates, startDate: event.target.value })} />
          </label>
          <label className="dashboard-filter-field"><span className="account-list-label">End Date</span>
            <input className="dashboard-date-input" type="date" value={dates.endDate} onChange={(event) => setDates({ ...dates, endDate: event.target.value })} />
          </label>
          <label className="dashboard-filter-field"><span className="account-list-label">Ad Unit</span>
            <select className="account-select" value={bannerId} onChange={(event) => setBannerId(event.target.value)}>
              <option value="">All Ad Units</option>
              {banners.map((banner) => <option value={banner._id} key={banner._id}>{banner.name}{banner.crmAdId ? ` · ${banner.crmAdId}` : ""}</option>)}
            </select>
          </label>
          <label className="dashboard-filter-field"><span className="account-list-label">Ad Channel</span>
            <select className="account-select" value={channelId} onChange={(event) => setChannelId(event.target.value)}>
              <option value="">All Ad Channels</option>
              {channels.map((channel) => <option value={channel._id} key={channel._id}>{channel.name}</option>)}
            </select>
          </label>
          <AccountSelector filterClassName="overview-account-filter" />
        </div>
      </header>
      {!validDates && <p className="dashboard-analytics-error" role="alert">Choose a start date on or before the end date.</p>}
      {(reportError || optionsError) && (
        <div className="dashboard-analytics-error" role="alert">
          {reportError || "Unable to load ad unit and channel filters."}
          <button type="button" className="btn btn-secondary btn-sm" onClick={retry}>Retry</button>
        </div>
      )}
      <section className="dashboard-overview dashboard-overview-top-grid" aria-busy={Boolean(validDates && loading)}>
        <aside className="dashboard-kpi-grid dashboard-kpi-stack" aria-label="Overview totals">
          {[
            ["Impressions", formatNumber(report.impressions)],
            ["Clicks", formatNumber(report.clicks)],
            ["CTR", `${(Number(report.ctr) || 0).toFixed(2)}%`],
          ].map(([label, value]) => (
            <div className="stat-card dashboard-kpi-card" key={label}>
              <h4>{label}</h4><p className="stat-value">{value}</p>
            </div>
          ))}
        </aside>
        <div className="dashboard-chart-panel">
          <div className="dashboard-chart-header"><h3>Daily Performance</h3></div>
          <div className="dashboard-chart-canvas">
            {validDates && loading && <p className="no-data" role="status">Refreshing analytics…</p>}
            {chartData.labels.length > 0
              ? <Bar data={chartData} options={{ responsive: true, maintainAspectRatio: false, scales: { y: { beginAtZero: true } } }} aria-label="Daily impressions and clicks" />
              : !loading && <p className="no-data">No daily activity for this selection.</p>}
          </div>
        </div>
        <div className="dashboard-breakdown-panel">
          <div className="dashboard-breakdown-header">
            <h3>Ad Unit Performance</h3>
            {bannerId && <button type="button" className="dashboard-breakdown-reset" onClick={() => setBannerId("")}>View all Ad Units</button>}
          </div>
          {optionsLoading ? <p className="no-data" role="status">Loading Ad Units…</p> :
            breakdown.length === 0 ? <p className="no-data">No Ad Units match the report filters.</p> : (
              <div className="dashboard-breakdown-list">
                {breakdown.map(({ banner, metrics }) => (
                  <button
                    key={banner._id}
                    type="button"
                    aria-pressed={banner._id === bannerId}
                    className={`dashboard-breakdown-row${banner._id === bannerId ? " is-selected" : ""}`}
                    onClick={() => setBannerId(banner._id)}
                  >
                    <span className="dashboard-breakdown-identity">
                      <BannerPreview adUnit={banner} className="dashboard-breakdown-preview" deferUntilVisible />
                      <span className="dashboard-breakdown-name">{banner.name}</span>
                    </span>
                    <span>Impressions {formatNumber(metrics.impressions)}</span>
                    <span>Clicks {formatNumber(metrics.clicks)}</span>
                    <span>CTR {(Number(metrics.ctr) || 0).toFixed(2)}%</span>
                  </button>
                ))}
              </div>
            )}
        </div>
      </section>
    </>
  );
}

export default function Dashboard({ searchQuery = "" }) {
  const { currentAccount } = useAuth();
  return (
    <div className="dashboard dashboard-overview-page">
      {currentAccount?.id ? (
        <BannerOverview key={currentAccount.id} searchQuery={searchQuery} />
      ) : (
        <>
          <header className="dashboard-page-header"><h1>Overview</h1></header>
          <p className="no-data">No account is available.</p>
        </>
      )}
    </div>
  );
}
