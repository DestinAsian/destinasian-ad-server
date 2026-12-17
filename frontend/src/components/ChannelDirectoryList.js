import React from "react";
import { getBannerLibraryPath } from "../utils/bannerLibraryRoute";
import "../styles/Channels.css";

export default function ChannelDirectoryList({ channels, counts, onOpenChannel, onSelectChannel, selectedId }) {
  if (!channels.length) {
    return <p className="channels-picker-empty" role="status">No channels in this account.</p>;
  }

  return (
    <ul className="channel-directory-list" aria-label="Available channels">
      {channels.map(({ _id, name }) => {
        const id = String(_id);
        const count = counts.get(id) || 0;
        const label = `${name}, ${count} linked ${count === 1 ? "banner" : "banners"}`;
        const content = (
          <>
            <span className="channels-picker-count" aria-hidden="true">({count})</span>
            <span>{name}</span>
          </>
        );

        return (
          <li key={id}>
            {onSelectChannel ? (
              <button
                type="button"
                className="channel-directory-link"
                aria-pressed={selectedId === id}
                aria-label={label}
                onClick={() => onSelectChannel(id)}
              >
                {content}
              </button>
            ) : (
              <a
                className="channel-directory-link"
                href={getBannerLibraryPath(id)}
                aria-label={label}
                onClick={(event) => {
                  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
                  event.preventDefault();
                  onOpenChannel(id);
                }}
              >
                {content}
              </a>
            )}
          </li>
        );
      })}
    </ul>
  );
}
