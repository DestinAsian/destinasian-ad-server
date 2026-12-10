import React from "react";
import { getBannerLibraryPath } from "../utils/bannerLibraryRoute";
import "../styles/Channels.css";

export default function ChannelDirectoryList({ channels, counts, onOpenChannel, selectedId }) {
  if (!channels.length) {
    return <p className="channels-picker-empty" role="status">No channels in this account.</p>;
  }

  return (
    <ul className="channels-picker-options channel-directory-list" aria-label="Available channels">
      {channels.map(({ _id, name }) => {
        const id = String(_id);
        const count = counts.get(id) || 0;

        return (
          <li key={id}>
            <a
              className="channel-directory-link"
              href={getBannerLibraryPath(id)}
              aria-current={selectedId === id ? "true" : undefined}
              aria-label={`${name}, ${count} linked ${count === 1 ? "banner" : "banners"}`}
              onClick={(event) => {
                if (event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
                event.preventDefault();
                onOpenChannel(id);
              }}
            >
              <span className="channels-picker-count" aria-hidden="true">({count})</span>
              <span>{name}</span>
            </a>
          </li>
        );
      })}
    </ul>
  );
}
