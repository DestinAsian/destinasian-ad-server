import React from "react";
import BannerDeliveryMarker, { getBannerDeliveryMarker } from "./BannerDeliveryMarker";
import BannerPreview from "./BannerPreview";
import UiIcon from "./UiIcon";
import "../styles/BannerLibrary.css";

export default function ReportingBannerPopover({
  id, focusRef, onClose, onSelect, onRetry, options, selectedId, loading, error, statusFilter,
}) {
  const selectBanner = (bannerId) => {
    onSelect(bannerId);
    onClose();
  };

  return (
    <div
      id={id}
      className="reporting-banner-popover filter-popover"
      role="dialog"
      aria-labelledby={`${id}-title`}
    >
      <div className="filter-popover-header">
        <span id={`${id}-title`}>Banner Ads</span>
        {selectedId && (
          <button type="button" className="reporting-banner-reset" onClick={() => selectBanner("")}>
            All Banner Ads
          </button>
        )}
        <button
          ref={focusRef}
          type="button"
          className="filter-popover-close"
          aria-label="Close Banner Ads"
          onClick={onClose}
        >
          <UiIcon name="close" size={18} />
        </button>
      </div>

      {statusFilter.label && (
        <button type="button" className="reporting-banner-reset reporting-status-reset" onClick={statusFilter.onClear}>
          Clear {statusFilter.label} filter
        </button>
      )}

      {loading ? (
        <p className="reporting-banner-status" role="status">Loading Banner Ads…</p>
      ) : error ? (
        <div className="reporting-banner-status">
          <p role="alert">Unable to load Banner Ads.</p>
          <button type="button" className="btn btn-secondary btn-sm" onClick={onRetry}>Retry</button>
        </div>
      ) : options.length ? (
        <ul className="banner-library-grid reporting-banner-options" aria-label="Available Banner Ads">
          {options.map(({ banner, status }) => {
            const markerId = getBannerDeliveryMarker(status, { includeRunningAndEnded: true })
              ? `${id}-status-${banner._id}`
              : undefined;

            return (
              <li key={banner._id} className="reporting-banner-card">
                <BannerPreview adUnit={banner} className="banner-library-thumbnail" deferUntilVisible />
                <div className="reporting-banner-caption">
                  <button
                    type="button"
                    className="reporting-banner-option reporting-banner-select"
                    aria-label={banner.name}
                    aria-describedby={markerId}
                    aria-pressed={selectedId === banner._id}
                    onClick={() => selectBanner(banner._id)}
                  >
                    {banner.name}
                  </button>
                  <BannerDeliveryMarker
                    status={status}
                    id={markerId}
                    includeRunningAndEnded
                    pressed={statusFilter.value === status}
                    onClick={() => statusFilter.onToggle(status)}
                  />
                </div>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="reporting-banner-status" role="status">
          {statusFilter.label ? `No Banner Ads with status ${statusFilter.label}.` : "No Banner Ads in this account."}
        </p>
      )}
    </div>
  );
}
