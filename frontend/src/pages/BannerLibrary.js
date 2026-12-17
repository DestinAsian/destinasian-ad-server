import React, { useCallback, useEffect, useRef, useState } from "react";
import BannerDeliveryMarker, { getBannerDeliveryMarker } from "../components/BannerDeliveryMarker";
import BannerDownload from "../components/BannerDownload";
import BannerEditor from "../components/BannerEditor";
import BannerPreview from "../components/BannerPreview";
import ChannelDirectoryList from "../components/ChannelDirectoryList";
import UiIcon from "../components/UiIcon";
import { useAuth } from "../contexts/AuthContext";
import { adUnitAPI, inventoryAPI } from "../services/api";
import { getApiErrorMessage } from "../utils/apiError";
import { getBannerDeliveryStatus, isAdUnitEnded } from "../utils/deliveryEligibility";
import { countBannersByChannel, getBannerChannelIds } from "../utils/inventorySearch";
import { compareByLabel, sortAlphabetically } from "../utils/listOrdering";
import "../styles/BannerLibrary.css";

function getCreationDate(adUnit) {
  const createdAt = Date.parse(adUnit.createdAt);
  return Number.isFinite(createdAt) ? createdAt : Date.parse(adUnit.startDate);
}

function compareDates(left, right, getDate, direction) {
  const leftDate = getDate(left);
  const rightDate = getDate(right);
  if (!Number.isFinite(leftDate) || !Number.isFinite(rightDate)) {
    return Number(!Number.isFinite(leftDate)) - Number(!Number.isFinite(rightDate))
      || compareByLabel(left, right);
  }

  return (leftDate - rightDate) * direction || compareByLabel(left, right);
}

const sortOptions = [
  { label: "A–Z", compare: compareByLabel },
  { label: "Z–A", compare: (left, right) => compareByLabel(right, left) },
  { label: "Newest", compare: (left, right) => compareDates(left, right, getCreationDate, -1) },
  { label: "Oldest", compare: (left, right) => compareDates(left, right, getCreationDate, 1) },
];

function BannerGallery({ channelId, onFilterByChannel, onClearChannel, selectedBannerId, onSelectBanner, onDismissBanner, onEditStatusChange }) {
  const [result, setResult] = useState({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [showLive, setShowLive] = useState(true);
  const [sortLabel, setSortLabel] = useState(sortOptions[0].label);
  const [now, setNow] = useState(Date.now);
  const [channelOpen, setChannelOpen] = useState(false);
  const [draftChannelId, setDraftChannelId] = useState("");
  const [channelOptions, setChannelOptions] = useState(null);
  const [channelAttempt, setChannelAttempt] = useState(0);
  const channelTriggerRef = useRef(null);
  const channelPanelRef = useRef(null);
  const channelCloseRef = useRef(null);
  const sortOrder = sortOptions.find(({ label }) => label === sortLabel) ?? sortOptions[0];
  const hasChannelFilter = Boolean(channelId);
  const needsChannelOptions = hasChannelFilter || channelOpen;

  const closeChannelPanel = useCallback(() => {
    setChannelOpen(false);
    channelTriggerRef.current?.focus({ preventScroll: true });
  }, []);

  const toggleChannelPanel = () => {
    if (channelOpen) {
      closeChannelPanel();
    } else {
      setDraftChannelId(channelId);
      setChannelOpen(true);
    }
  };

  useEffect(() => {
    const controller = new AbortController();
    adUnitAPI.getAll({ view: "summary" }, { signal: controller.signal })
      .then(({ data }) => {
        if (!controller.signal.aborted) {
          setResult({ status: "ready", adUnits: data });
        }
      })
      .catch((error) => {
        if (!controller.signal.aborted) {
          setResult((current) => current.status === "ready" ? current : {
            status: "error",
            message: getApiErrorMessage(error, "Unable to load Banner Library."),
          });
        }
      });

    return () => controller.abort();
  }, [attempt]);

  useEffect(() => {
    if (!needsChannelOptions) return undefined;

    const controller = new AbortController();
    inventoryAPI.getAll(undefined, { signal: controller.signal })
      .then(({ data }) => {
        if (!controller.signal.aborted) setChannelOptions({ channels: sortAlphabetically(data || []) });
      })
      .catch((error) => {
        if (!controller.signal.aborted) {
          setChannelOptions({ error: getApiErrorMessage(error, "Unable to load channels.") });
        }
      });
    return () => controller.abort();
  }, [needsChannelOptions, channelAttempt]);

  useEffect(() => {
    if (!channelOpen) return undefined;

    channelCloseRef.current?.focus({ preventScroll: true });
    const handleOutsidePress = (event) => {
      if (!channelPanelRef.current?.contains(event.target) && !channelTriggerRef.current?.contains(event.target)) {
        setChannelOpen(false);
      }
    };
    const handleEscape = (event) => {
      if (event.key === "Escape") closeChannelPanel();
    };
    document.addEventListener("pointerdown", handleOutsidePress);
    document.addEventListener("keydown", handleEscape);
    return () => {
      document.removeEventListener("pointerdown", handleOutsidePress);
      document.removeEventListener("keydown", handleEscape);
    };
  }, [channelOpen, closeChannelPanel]);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60000);
    return () => window.clearInterval(timer);
  }, []);

  if (result.status === "loading") {
    return <p className="banner-library-status" role="status">Loading banners…</p>;
  }

  if (result.status === "error") {
    return (
      <div className="banner-library-status">
        <p role="alert">{result.message}</p>
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          onClick={() => {
            setResult({ status: "loading" });
            setAttempt((previous) => previous + 1);
          }}
        >
          Retry
        </button>
      </div>
    );
  }

  const channel = channelOptions?.channels?.find(({ _id }) => String(_id) === channelId);
  const canSaveChannel = draftChannelId !== channelId
    && channelOptions?.channels?.some(({ _id }) => String(_id) === draftChannelId);
  const unavailableChannel = hasChannelFilter && Boolean(channelOptions?.channels) && !channel;
  const deliveryLabel = showLive ? "current" : "ended";
  const emptyMessage = unavailableChannel
    ? "This channel is unavailable in this account."
    : !hasChannelFilter && !result.adUnits.length
      ? "No Banner Ads in this account."
      : `No ${deliveryLabel} banners in ${channel?.name || (hasChannelFilter ? "this channel" : "this account")}.`;
  const visibleAdUnits = result.adUnits
    .filter((adUnit) => !hasChannelFilter || (!unavailableChannel && getBannerChannelIds(adUnit).has(channelId)))
    .map((adUnit) => {
      const status = getBannerDeliveryStatus(adUnit, now);
      return { adUnit, status, marker: getBannerDeliveryMarker(status), ended: isAdUnitEnded(adUnit, now) };
    })
    .filter(({ status, marker, ended }) => showLive ? !ended && (status === "Running" || Boolean(marker)) : ended)
    .sort((left, right) => sortOrder.compare(left.adUnit, right.adUnit));

  const applySavedAdUnit = (saved) => {
    const { _id, campaign } = saved;
    setResult((current) => ({
      ...current,
      adUnits: current.adUnits.map((adUnit) => {
        if (adUnit._id === _id) {
          return {
            ...adUnit, ...saved, crmAdId: saved.crmAdId,
            hasImageCreative: Boolean(saved.imageUrl),
          };
        }
        // An updated schedule can extend the delivery record shared by older Ad Units.
        return campaign?._id && adUnit.campaign?._id === campaign._id
          ? { ...adUnit, campaign }
          : adUnit;
      }),
    }));
    setNow(Date.now());
    setAttempt((value) => value + 1);
  };

  const removeDeletedAdUnit = (id) => {
    setResult((current) => ({
      ...current,
      adUnits: current.adUnits.filter((adUnit) => adUnit._id !== id),
    }));
    onSelectBanner(null);
    setAttempt((value) => value + 1);
  };

  const renderSortButton = (option) => (
    <button
      key={option.label}
      type="button"
      aria-controls="banner-library-results"
      aria-pressed={sortOrder === option}
      onClick={() => setSortLabel(option.label)}
    >
      {option.label}
    </button>
  );

  return (
    <>
      {hasChannelFilter && (
        <p className="banner-library-channel">
          Channel: <strong>{channel?.name || (unavailableChannel ? "Unavailable" : "Selected channel")}</strong>
        </p>
      )}
      {visibleAdUnits.length ? (
        <ul className="banner-library-grid" id="banner-library-results">
          {visibleAdUnits.map(({ adUnit, status, marker }) => (
            <li key={adUnit._id}>
              <figure className="banner-gallery-card">
                <BannerPreview adUnit={adUnit} className="banner-library-thumbnail" deferUntilVisible />
                <figcaption>
                  <button
                    type="button"
                    className="banner-gallery-open"
                    aria-label={`Edit ${adUnit.name}`}
                    aria-describedby={marker ? `banner-library-status-${adUnit._id}` : undefined}
                    onClick={() => onSelectBanner(adUnit._id)}
                  >
                    {adUnit.name}
                  </button>
                  {marker && <BannerDeliveryMarker status={status} id={`banner-library-status-${adUnit._id}`} />}
                </figcaption>
                {(adUnit.hasImageCreative || adUnit.imageUrl) && (
                  <div className="banner-gallery-download">
                    <BannerDownload adUnit={adUnit} iconOnly />
                  </div>
                )}
              </figure>
            </li>
          ))}
        </ul>
      ) : (
        <p className="banner-library-status" id="banner-library-results" role="status">
          {emptyMessage}
        </p>
      )}

      <div className="banner-library-toolbar" data-app-fixed-footer>
        <div className="banner-library-controls">
          <button
            type="button"
            role="switch"
            className="banner-library-delivery-switch"
            aria-label="Live banners"
            aria-checked={showLive}
            aria-controls="banner-library-results"
            title={showLive ? "Show ended banners" : "Show current banners"}
            onClick={() => {
              setNow(Date.now());
              setShowLive((current) => !current);
            }}
          >
            <span aria-hidden="true">Ended</span>
            <span aria-hidden="true">Live</span>
          </button>

          <div className="banner-library-sort" role="group" aria-label="Channel and banner sorting">
            {sortOptions.slice(0, 2).map(renderSortButton)}
            <button
              ref={channelTriggerRef}
              type="button"
              aria-haspopup="dialog"
              aria-expanded={channelOpen}
              aria-controls="banner-library-channel-panel"
              data-filtered={hasChannelFilter}
              onClick={toggleChannelPanel}
            >
              Channel
            </button>
            {sortOptions.slice(2).map(renderSortButton)}
          </div>
          {hasChannelFilter && (
            <button
              type="button"
              className="banner-library-clear-channel"
              aria-controls="banner-library-results"
              onClick={() => {
                closeChannelPanel();
                onClearChannel();
              }}
            >
              Clear Filter
            </button>
          )}
        </div>
        <div
          ref={channelPanelRef}
          className="banner-library-channel-panel filter-popover"
          id="banner-library-channel-panel"
          role={channelOpen ? "dialog" : undefined}
          aria-labelledby={channelOpen ? "banner-library-channel-title" : undefined}
          hidden={!channelOpen}
        >
          {channelOpen && (
            <>
              <div className="filter-popover-header">
                <span id="banner-library-channel-title">Channels</span>
                <button
                  ref={channelCloseRef}
                  type="button"
                  className="filter-popover-close"
                  aria-label="Close Channels"
                  onClick={closeChannelPanel}
                >
                  <UiIcon name="close" size={18} />
                </button>
              </div>
              <div className="banner-library-channel-list">
                {!channelOptions ? (
                  <p className="channels-picker-empty" role="status">Loading channels…</p>
                ) : channelOptions.error ? (
                  <div className="channels-picker-empty">
                    <p role="alert">{channelOptions.error}</p>
                    <button type="button" className="btn btn-secondary btn-sm" onClick={() => {
                      setChannelOptions(null);
                      setChannelAttempt((previous) => previous + 1);
                    }}>
                      Retry
                    </button>
                  </div>
                ) : (
                  <ChannelDirectoryList
                    channels={channelOptions.channels}
                    counts={countBannersByChannel(result.adUnits)}
                    selectedId={draftChannelId}
                    onSelectChannel={setDraftChannelId}
                  />
                )}
              </div>
              <div className="banner-library-channel-actions">
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={!canSaveChannel}
                  onClick={() => {
                    closeChannelPanel();
                    onFilterByChannel(draftChannelId);
                  }}
                >
                  Save
                </button>
              </div>
            </>
          )}
        </div>
      </div>

      {selectedBannerId && (
        <BannerEditor
          key={selectedBannerId}
          adUnitId={selectedBannerId}
          summary={result.adUnits.find((adUnit) => adUnit._id === selectedBannerId)}
          now={now}
          onClose={() => onSelectBanner(null)}
          onDismiss={onDismissBanner}
          onSaved={applySavedAdUnit}
          onDeleted={removeDeletedAdUnit}
          onEditStatusChange={onEditStatusChange}
        />
      )}
    </>
  );
}

export default function BannerLibrary({ channelId, onFilterByChannel, onClearChannel, selectedBannerId, onSelectBanner, onDismissBanner, onEditStatusChange }) {
  const { currentAccount } = useAuth();

  return (
    <main className="banner-library" aria-label="Banner Library">
      {currentAccount?.id ? (
        <BannerGallery
          key={currentAccount.id}
          channelId={channelId}
          onFilterByChannel={onFilterByChannel}
          onClearChannel={onClearChannel}
          selectedBannerId={selectedBannerId}
          onSelectBanner={onSelectBanner}
          onDismissBanner={onDismissBanner}
          onEditStatusChange={onEditStatusChange}
        />
      ) : (
        <p className="banner-library-status">No account is available.</p>
      )}
    </main>
  );
}
