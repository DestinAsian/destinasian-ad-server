import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import BannerPreview from "./BannerPreview";
import { adUnitAPI, inventoryAPI } from "../services/api";
import { groupBannerSearchResults } from "../utils/inventorySearch";

export default function HeaderSearchResults({ query, initialScrollTop, onSelectBanner, onSelectChannel }) {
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

  const results = useMemo(() => data ? groupBannerSearchResults(data.banners, data.channels, query) : [], [query, data]);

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
                  {banners.map((banner) => (
                    <li key={banner._id}>
                      <button
                        type="button"
                        className="app-search-result campaign-table-adunit-cell"
                        onClick={() => onSelectBanner(banner._id, resultsRef.current.scrollTop)}
                      >
                        <BannerPreview adUnit={banner} deferUntilVisible />
                        <strong className="app-search-result-name">{banner.name}</strong>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : <p className="app-search-message">No Banner Ads in this channel.</p>}
            </li>
          ))}
        </ul>
      ) : <p className="app-search-message" role="status">No matching Channels or Banner Ads.</p>}
    </div>
  );
}
