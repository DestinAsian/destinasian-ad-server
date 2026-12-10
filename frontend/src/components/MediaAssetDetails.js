import React, { useEffect, useRef, useState } from "react";
import { useConfirm } from "../contexts/ConfirmContext";
import { mediaLibraryAPI } from "../services/api";
import { getApiErrorMessage } from "../utils/apiError";
import BannerDownload from "./BannerDownload";
import UiIcon from "./UiIcon";

function UsageList({ title, items, emptyText }) {
  return (
    <section className="media-library-usage-list">
      <h3>{title}</h3>
      {items.length ? (
        <ul>{items.map((item) => <li key={item._id}>{item.name}</li>)}</ul>
      ) : <p>{emptyText}</p>}
    </section>
  );
}

export default function MediaAssetDetails({ asset, onDeleted, onReturn }) {
  const confirm = useConfirm();
  const [usage, setUsage] = useState(null);
  const [usageError, setUsageError] = useState(null);
  const [attempt, setAttempt] = useState(0);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState(null);
  const lifetime = useRef(null);
  const deletePending = useRef(false);
  const assetId = asset._id;

  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    return () => controller.abort();
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    mediaLibraryAPI.getUsage(assetId, controller.signal)
      .then(({ data }) => {
        if (!controller.signal.aborted) setUsage(data);
      })
      .catch((error) => {
        if (!controller.signal.aborted) {
          setUsageError(getApiErrorMessage(error, "Could not check where this image is used."));
        }
      });
    return () => controller.abort();
  }, [assetId, attempt]);

  const deleteImage = async () => {
    if (!usage?.canDelete || deletePending.current) return;
    const { signal } = lifetime.current;
    deletePending.current = true;
    setDeleteError(null);
    try {
      const confirmed = await confirm({
        title: "Delete image?",
        message: `Remove “${asset.name}” from Media Library?`,
        confirmLabel: "Delete",
        compactActions: true,
      });
      if (!confirmed || signal.aborted) return;

      setDeleting(true);
      await mediaLibraryAPI.delete(assetId);
      onDeleted(assetId);
    } catch (error) {
      if (signal.aborted) return;
      const latestUsage = error.response?.data?.usage;
      if (error.response?.status === 409 && latestUsage) {
        setUsage(latestUsage);
      } else if (error.response?.status === 404) {
        onDeleted(assetId);
      } else {
        setDeleteError(getApiErrorMessage(error, "Could not delete this image. Try again."));
      }
    } finally {
      deletePending.current = false;
      if (!signal.aborted) setDeleting(false);
    }
  };

  return (
    <div className="media-library-asset-details">
      <h2>{asset.name}</h2>
      <div className="media-library-preview">
        <img
          className="media-library-preview-image"
          src={asset.externalUrl || mediaLibraryAPI.previewUrl(assetId)}
          alt={asset.name}
          referrerPolicy="no-referrer"
        />
        <div className="media-library-preview-actions">
          <BannerDownload
            adUnit={{ ...asset, imageUrl: asset.externalUrl, hasImageCreative: true }}
            loadCreative={mediaLibraryAPI.getImage}
            iconOnly
            disabled={deleting}
          />
        </div>
      </div>
      {asset.mimeType && <p className="media-library-asset-format">{asset.mimeType}</p>}
      {usageError ? (
        <div>
          <p role="alert">{usageError}</p>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => {
            setUsageError(null);
            setAttempt((value) => value + 1);
          }}>Retry</button>
        </div>
      ) : !usage ? (
        <p role="status">Checking image usage…</p>
      ) : (
        <>
          <UsageList title="Banner Ads" items={usage.banners} emptyText="No banner ads use this image." />
          <UsageList title="Channels" items={usage.channels} emptyText="No channels use this image." />
          {!usage.canDelete && <p id="media-library-delete-reason" role="status">This image is in use and can’t be deleted.</p>}
        </>
      )}
      {deleteError && <p role="alert">{deleteError}</p>}
      <div className="media-library-asset-actions">
        <button type="button" className="btn btn-primary btn-sm media-library-close" onClick={onReturn}>
          Close
        </button>
        <button
          type="button"
          className="btn btn-secondary btn-sm media-library-delete"
          disabled={!usage?.canDelete || deleting}
          aria-describedby={usage && !usage.canDelete ? "media-library-delete-reason" : undefined}
          onClick={deleteImage}
        >
          <UiIcon name="delete" size={16} />
          {deleting ? "Deleting…" : "Delete"}
        </button>
      </div>
    </div>
  );
}
