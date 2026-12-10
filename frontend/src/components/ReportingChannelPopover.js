import React from "react";
import { countBannersByChannel } from "../utils/inventorySearch";
import UiIcon from "./UiIcon";

export default function ReportingChannelPopover({
  id, focusRef, onClose, onSelect, onRetry, channels, banners, selectedId, loading, error,
}) {
  const counts = countBannersByChannel(banners);
  const selectChannel = (channelId) => {
    onSelect(channelId);
    onClose();
  };

  return (
    <div
      id={id}
      className="reporting-channel-popover filter-popover"
      role="dialog"
      aria-labelledby={`${id}-title`}
    >
      <div className="filter-popover-header">
        <span id={`${id}-title`}>Channels</span>
        {selectedId && (
          <button type="button" className="reporting-channel-reset" onClick={() => selectChannel("")}>
            All Ad Channels
          </button>
        )}
        <button
          ref={focusRef}
          type="button"
          className="filter-popover-close"
          aria-label="Close Channels"
          onClick={onClose}
        >
          <UiIcon name="close" size={18} />
        </button>
      </div>

      {loading ? (
        <p className="reporting-channel-status" role="status">Loading channels…</p>
      ) : error ? (
        <div className="reporting-channel-status">
          <p role="alert">Unable to load channels.</p>
          <button type="button" className="btn btn-secondary btn-sm" onClick={onRetry}>Retry</button>
        </div>
      ) : channels.length ? (
        <ul className="reporting-channel-options" aria-label="Available channels">
          {channels.map(({ _id, name }) => {
            const channelId = String(_id);
            const count = counts.get(channelId) || 0;
            return (
              <li key={channelId}>
                <button
                  type="button"
                  className="reporting-channel-option"
                  aria-pressed={selectedId === channelId}
                  aria-label={`${name}, ${count} linked ${count === 1 ? "banner" : "banners"}`}
                  onClick={() => selectChannel(channelId)}
                >
                  <span className="reporting-channel-count" aria-hidden="true">({count})</span>
                  <span>{name}</span>
                </button>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="reporting-channel-status" role="status">No channels in this account.</p>
      )}
    </div>
  );
}
