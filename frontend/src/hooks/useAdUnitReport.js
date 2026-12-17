import { useEffect, useLayoutEffect, useMemo, useState } from "react";
import { adUnitAPI, inventoryAPI, trackingAPI } from "../services/api";
import { applySavedBanner } from "../utils/bannerUpdates";
import { getBannerChannelIds, matchesBannerSearch } from "../utils/inventorySearch";
import { getDateRangeError, getDefaultDateRange } from "../utils/reportDateRange";

const emptyReport = { impressions: 0, clicks: 0, ctr: 0, daily: [], topAdUnits: [] };

export default function useAdUnitReport(searchQuery, bannerUpdate) {
  const [dates, setDates] = useState(getDefaultDateRange);
  const [banners, setBanners] = useState([]);
  const [channels, setChannels] = useState([]);
  const [bannerId, setBannerId] = useState("");
  const [channelId, setChannelId] = useState("");
  const [search, setSearch] = useState(searchQuery.trim());
  const [result, setResult] = useState(null);
  const [optionsLoading, setOptionsLoading] = useState(true);
  const [optionsError, setOptionsError] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const { startDate, endDate } = dates;
  const dateError = getDateRangeError(dates);

  const params = useMemo(() => ({
    startDate,
    endDate,
    inventoryId: channelId || undefined,
    adUnitId: bannerId || undefined,
    search: search || undefined,
    searchScope: search ? "adUnit" : undefined,
    includeReportItems: true,
  }), [startDate, endDate, channelId, bannerId, search]);

  const currentResult = result?.params === params && result.refresh === refresh ? result : null;
  const loading = !dateError && !currentResult;
  const report = currentResult?.report ?? emptyReport;
  const reportError = currentResult?.error ?? "";

  useEffect(() => {
    const timer = setTimeout(() => setSearch(searchQuery.trim()), 250);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  useLayoutEffect(() => {
    if (bannerUpdate?.deletedBannerId) {
      setBanners((current) => current.filter(({ _id }) => _id !== bannerUpdate.deletedBannerId));
    } else if (bannerUpdate?.savedBanner) {
      const { savedBanner } = bannerUpdate;
      setBanners((current) => applySavedBanner(current, savedBanner)
        .sort((a, b) => a.name.localeCompare(b.name)));
    }
  }, [bannerUpdate]);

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
    if (dateError) return undefined;
    const controller = new AbortController();
    trackingAPI.getAnalytics(params, { signal: controller.signal }).then(({ data }) => {
      if (!controller.signal.aborted) {
        setResult({ params, refresh, report: { ...emptyReport, ...data } });
      }
    }).catch(() => {
      if (!controller.signal.aborted) {
        setResult((current) => ({
          params,
          refresh,
          report: current?.params === params && current.refresh === refresh ? current.report : undefined,
          error: "Unable to refresh the report.",
        }));
      }
    });
    return () => controller.abort();
  }, [dateError, params, refresh, bannerUpdate]);

  const breakdown = useMemo(() => {
    const metrics = new Map(report.topAdUnits.map((row) => [String(row.adUnitId), row]));
    const items = banners.filter((banner) => matchesBannerSearch(banner, search)
      && (!bannerId || banner._id === bannerId)
      && (!channelId || metrics.has(String(banner._id)) || getBannerChannelIds(banner).has(channelId)));
    return items.map((banner) => ({ banner, metrics: metrics.get(String(banner._id)) || emptyReport }));
  }, [bannerId, banners, channelId, report.topAdUnits, search]);

  const retry = () => setRefresh((value) => value + 1);

  return {
    dates, setDates, banners, channels, bannerId, setBannerId, channelId, setChannelId,
    report, loading, optionsLoading, reportError, hasReport: Boolean(currentResult?.report),
    optionsError, dateError, breakdown, retry,
  };
}
