import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import BannerDeliveryMarker, { getBannerDeliveryMarker } from "./BannerDeliveryMarker";
import BannerPreview from "./BannerPreview";
import { adUnitAPI, inventoryAPI } from "../services/api";
import { getBannerDeliveryStatusBySchedule } from "../utils/deliveryEligibility";
import { groupBannerSearchResults } from "../utils/inventorySearch";

export default function HeaderSearchResults({
  query, initialScrollTop, statusFilter, onStatusChange, onSelectBanner, onSelectChannel,
}) {
  const [data, setData] = useState(null);
  const [loadError, setLoadError] = useState(false);
  const resultsRef = useRef(null);

  useEffect(() => {
    const controller = new AbortController();
    const request = { signal: controller.signal };
    Promise.all([
      adUnitAPI.getAll({ view: "summary" }, request),
      inventoryAPI.getAll(undefined, request).catch(() => null),
    ])
      .then(([banners, channels]) => {
        if (!controller.signal.aborted) {
          setData({ banners: banners.data || [], channels: channels?.data || [], channelsUnavailable: channels === null });
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setLoadError(true);
      });
    return () => controller.abort();
  }, []);

  const results = useMemo(() => {
    if (!data) return [];
    const now = Date.now();
    return groupBannerSearchResults(data.banners, data.channels, query)
      .map((group) => ({
        ...group,
        banners: group.banners
          .map((banner) => ({ banner, status: getBannerDeliveryStatusBySchedule(banner, now) }))
          .filter(({ status }) => !statusFilter || status === statusFilter),
      }))
      .filter((group) => group.matchesChannel || group.banners.length);
  }, [query, data, statusFilter]);
  const statusLabel = getBannerDeliveryMarker(statusFilter, { includeRunningAndEnded: true });

  useLayoutEffect(() => {
    const list = resultsRef.current;
    if (!list || initialScrollTop == null) return undefined;

    list.scrollTop = initialScrollTop;
    if (Math.abs(list.scrollTop - initialScrollTop) < 1 || typeof ResizeObserver !== "function") return undefined;

    const observer = new ResizeObserver(() => {
      list.scrollTop = initialScrollTop;
      if (Math.abs(list.scrollTop - initialScrollTop) < 1) observer.disconnect();
    });
    observer.observe(list);
    return () => observer.disconnect();
  }, [data, initialScrollTop]);

  if (!query.trim()) return null;
  if (loadError) return <p className="app-search-message" role="alert">Unable to load search results.</p>;
  if (!data) return <p className="app-search-message" role="status">Loading Channels and Banner Ads…</p>;

  return (
    <div ref={resultsRef} className="app-search-results" role="region" aria-label="Search results" tabIndex={0}>
      {statusLabel && (
        <div className="app-search-status">
          <button type="button" onClick={() => onStatusChange("")}>Clear {statusLabel} filter</button>
        </div>
      )}
      {data.channelsUnavailable && <p className="app-search-message" role="status">Unable to load all Channels.</p>}
      {results.length ? (
        <ul className="app-search-channels" aria-label="Channels and Banner Ads">
          {results.map(({ id, name, banners }) => (
            <li className="app-search-channel" key={id ?? name}>
              <h2 className="app-search-channel-name">
                {id ? (
                  <button
                    type="button"
                    className="app-search-channel-open"
                    aria-haspopup="dialog"
                    onClick={() => onSelectChannel(id, resultsRef.current.scrollTop)}
                  >
                    {name}
                  </button>
                ) : name}
              </h2>
              {banners.length ? (
                <ul className="app-search-banners" aria-label={`Banner Ads in ${name}`}>
                  {banners.map(({ banner, status }) => (
                    <li key={banner._id} className="app-search-result-row campaign-table-adunit-cell">
                      <BannerPreview adUnit={banner} deferUntilVisible />
                      <div className="app-search-result-copy">
                        <button
                          type="button"
                          className="app-search-result app-search-result-name"
                          onClick={() => onSelectBanner(banner._id, resultsRef.current.scrollTop)}
                        >
                          {banner.name}
                        </button>
                        <BannerDeliveryMarker
                          status={status}
                          includeRunningAndEnded
                          pressed={statusFilter === status}
                          onClick={() => onStatusChange(statusFilter === status ? "" : status)}
                        />
                      </div>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="app-search-message">
                  {statusLabel ? "No Banner Ads with this status." : "No Banner Ads in this channel."}
                </p>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="app-search-message" role="status">
          {statusLabel ? "No matching Banner Ads with this status." : "No matching Channels or Banner Ads."}
        </p>
      )}
    </div>
  );
}
