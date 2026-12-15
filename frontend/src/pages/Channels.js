import React, { useEffect, useState } from "react";
import ChannelDirectoryList from "../components/ChannelDirectoryList";
import UiIcon from "../components/UiIcon";
import { useAuth } from "../contexts/AuthContext";
import { adUnitAPI, inventoryAPI } from "../services/api";
import { getApiErrorMessage } from "../utils/apiError";
import { countBannersByChannel } from "../utils/inventorySearch";
import { sortAlphabetically } from "../utils/listOrdering";

function ChannelList({ onOpenChannel }) {
  const [result, setResult] = useState(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const config = { signal: controller.signal };

    Promise.all([
      inventoryAPI.getAll(undefined, config),
      adUnitAPI.getAll({ view: "summary" }, config),
    ]).then(([channels, banners]) => {
      if (controller.signal.aborted) return;
      setResult({
        channels: sortAlphabetically(channels.data || []),
        counts: countBannersByChannel(banners.data || []),
      });
    }).catch((error) => {
      if (!controller.signal.aborted) {
        setResult({ error: getApiErrorMessage(error, "Unable to load channels.") });
      }
    });

    return () => controller.abort();
  }, [attempt]);

  if (!result) return <p className="channels-picker-empty" role="status">Loading channels…</p>;

  if (result.error) {
    return (
      <div className="channels-picker-empty">
        <p role="alert">{result.error}</p>
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => {
          setResult(null);
          setAttempt((previous) => previous + 1);
        }}>
          Retry
        </button>
      </div>
    );
  }

  return (
    <ChannelDirectoryList channels={result.channels} counts={result.counts} onOpenChannel={onOpenChannel} />
  );
}

export default function Channels({ onOpenChannel, onOpenManagement }) {
  const { currentAccount } = useAuth();

  return (
    <>
      <main className="channel-directory" aria-labelledby="channel-directory-title">
        <div className="channel-directory-content">
          <h1 id="channel-directory-title">Channels</h1>
          {currentAccount?.id ? (
            <ChannelList key={currentAccount.id} onOpenChannel={onOpenChannel} />
          ) : <p className="channels-picker-empty">No account is available.</p>}
        </div>
      </main>
      <footer className="channel-directory-footer" data-app-fixed-footer aria-hidden={!onOpenManagement || undefined}>
        {onOpenManagement && (
          <button type="button" onClick={onOpenManagement}>
            <span>Channel Management</span>
            <UiIcon name="arrow-right" size={16} />
          </button>
        )}
      </footer>
    </>
  );
}
