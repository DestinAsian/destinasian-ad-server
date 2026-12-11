import React, { useEffect, useRef, useState } from "react";
import { useAuth } from "../contexts/AuthContext";
import { useConfirm } from "../contexts/ConfirmContext";
import { mediaLibraryAPI } from "../services/api";
import { getApiErrorMessage } from "../utils/apiError";
import { isFileDrag, mediaImageAccept, readBannerImage } from "../utils/mediaUpload";
import BannerDownload from "./BannerDownload";
import MediaAssetDetails from "./MediaAssetDetails";
import Modal from "./Modal";
import UiIcon from "./UiIcon";

export default function MediaLibrary({ onSelect, onCancel, onReturn, confirmAction }) {
  const { currentAccount } = useAuth();
  const confirm = useConfirm();
  const accountId = currentAccount?.id;
  const [{ search, page, pageSize, assetId }, setQuery] = useState({ search: "", page: 1, pageSize: "25" });
  const [result, setResult] = useState({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [selecting, setSelecting] = useState(false);
  const [selectionError, setSelectionError] = useState(null);
  const [upload, setUpload] = useState(null);
  const [draftImage, setDraftImage] = useState(null);
  const [dragging, setDragging] = useState(false);
  const [activeAsset, setActiveAsset] = useState(null);
  const [focusExistingId, setFocusExistingId] = useState(null);
  const [deleteNotice, setDeleteNotice] = useState("");
  const selectionRequest = useRef(null);
  const uploadRequest = useRef(null);
  const uploadInput = useRef(null);
  const scrollArea = useRef(null);
  const details = useRef(null);
  const searchTerm = search.trim();
  const uploading = upload?.status === "uploading";
  const readingImage = upload?.status === "reading";
  const busy = selecting || readingImage || uploading;

  useEffect(() => {
    if (!accountId) return undefined;

    const controller = new AbortController();
    setResult((current) => ({ ...current, status: "loading" }));
    mediaLibraryAPI.list({ search: searchTerm, page, pageSize, ...(assetId && { assetId }) }, controller.signal)
      .then(({ data }) => {
        if (!controller.signal.aborted) {
          setResult({ status: "ready", searchTerm, pageSize, assetId, requestedPage: page, attempt, ...data });
        }
      })
      .catch((error) => {
        if (!controller.signal.aborted) {
          setResult({ status: "error", message: getApiErrorMessage(error, "Unable to load Media Library.") });
        }
      });
    return () => controller.abort();
  }, [accountId, searchTerm, page, pageSize, assetId, attempt]);

  useEffect(() => {
    if (!focusExistingId || activeAsset?._id !== focusExistingId) return;
    const card = scrollArea.current?.querySelector("[data-active] .banner-gallery-open");
    if (!card) return;

    const mobile = window.matchMedia?.("(max-width: 740px)").matches;
    card.focus({ preventScroll: mobile });
    setFocusExistingId(null);
  }, [focusExistingId, activeAsset, result]);

  useEffect(() => () => {
    selectionRequest.current?.abort();
    uploadRequest.current?.abort();
  }, []);

  useEffect(() => {
    if (onSelect) return undefined;

    const preventFileNavigation = (event) => {
      if (event.defaultPrevented || !isFileDrag(event.dataTransfer)) return;
      event.preventDefault();
      if (event.type === "dragover") event.dataTransfer.dropEffect = "none";
    };
    window.addEventListener("dragover", preventFileNavigation);
    window.addEventListener("drop", preventFileNavigation);
    return () => {
      window.removeEventListener("dragover", preventFileNavigation);
      window.removeEventListener("drop", preventFileNavigation);
    };
  }, [onSelect]);

  const selectAsset = async (id) => {
    if (selectionRequest.current || uploadRequest.current) return;
    const controller = new AbortController();
    selectionRequest.current = controller;
    setSelecting(true);
    setSelectionError(null);

    try {
      const { data } = await mediaLibraryAPI.getImage(id, { signal: controller.signal });
      if (!controller.signal.aborted) onSelect(data.imageUrl);
    } catch (error) {
      if (!controller.signal.aborted) {
        setSelectionError(getApiErrorMessage(error, "Unable to load the selected image."));
      }
    } finally {
      selectionRequest.current = null;
      if (!controller.signal.aborted) setSelecting(false);
    }
  };

  const cancel = () => {
    if (uploading) return;
    selectionRequest.current?.abort();
    onCancel();
  };

  const readImage = async (file) => {
    if (!file || uploadRequest.current || selectionRequest.current || !accountId) return;

    const controller = new AbortController();
    uploadRequest.current = controller;
    if (onSelect) setSelectionError(null);
    setUpload({ status: "reading" });
    try {
      const imageUrl = await readBannerImage(file);
      if (controller.signal.aborted) return;

      const { data } = await mediaLibraryAPI.checkDuplicate(imageUrl, controller.signal);
      if (controller.signal.aborted) return;
      if (data.asset) {
        await reportDuplicate(data.asset, controller.signal);
        return;
      }

      setDraftImage({ name: file.name, imageUrl });
      setActiveAsset(null);
      setDeleteNotice("");
      setUpload(null);
      if (onSelect) scrollToDetailsOnMobile();
    } catch (error) {
      if (!controller.signal.aborted) {
        setUpload({ status: "error", message: getApiErrorMessage(error, "Unable to read image.") });
      }
    } finally {
      uploadRequest.current = null;
    }
  };

  const handleUpload = (event) => {
    const input = event.currentTarget;
    const file = input.files[0];
    input.value = "";
    readImage(file);
  };

  const resetGallery = () => {
    if (scrollArea.current) scrollArea.current.scrollTop = 0;
    if (window.matchMedia?.("(max-width: 740px)").matches) window.scrollTo(0, 0);
    setActiveAsset(null);
    setFocusExistingId(null);
    setQuery((current) => ({ pageSize: current.pageSize, search: "", page: 1 }));
    setAttempt((value) => value + 1);
  };

  const saveImage = async () => {
    if (!draftImage || uploadRequest.current || !accountId) return;

    const controller = new AbortController();
    uploadRequest.current = controller;
    setUpload({ status: "uploading" });
    try {
      const { data: asset } = await mediaLibraryAPI.upload({ ...draftImage, rejectDuplicate: true }, controller.signal);
      if (controller.signal.aborted) return;

      if (onSelect) {
        onSelect(draftImage.imageUrl, { uploaded: true });
        return;
      }

      setDraftImage(null);
      setUpload({ status: "saved", asset });
      resetGallery();
    } catch (error) {
      if (controller.signal.aborted) return;
      const existingAsset = error.response?.data?.asset;
      if (error.response?.status === 409 && existingAsset) {
        setDraftImage(null);
        await reportDuplicate(existingAsset, controller.signal);
      } else {
        setUpload({ status: "error", message: getApiErrorMessage(error, "Unable to save image. Try again.") });
      }
    } finally {
      uploadRequest.current = null;
    }
  };

  const handleDragOver = (event) => {
    if (!isFileDrag(event.dataTransfer)) return;
    event.preventDefault();
    const canDrop = Boolean(accountId && !uploadRequest.current && !selectionRequest.current);
    event.dataTransfer.dropEffect = canDrop ? "copy" : "none";
    setDragging(canDrop);
  };

  const handleDrop = (event) => {
    if (!isFileDrag(event.dataTransfer)) return;
    event.preventDefault();
    setDragging(false);
    if (uploadRequest.current || selectionRequest.current || !accountId) return;

    const files = event.dataTransfer.files;
    if (files.length > 1) {
      setUpload({ status: "error", message: "Drop one image at a time." });
      return;
    }
    readImage(files[0]);
  };

  const currentPage = result.status === "ready" ? result.page : page;
  const matchesFilter = result.searchTerm === searchTerm && result.pageSize === pageSize && result.assetId === assetId;
  const totalPages = matchesFilter ? result.totalPages : 0;
  const uploadedAsset = result.status === "ready" && result.attempt === attempt ? null : upload?.asset;
  const matchesQuery = matchesFilter && result.requestedPage === page;
  const listedAssets = matchesQuery && (result.status === "ready" || uploadedAsset)
    ? result.assets
    : [];
  const visibleAssets = uploadedAsset && !listedAssets.some((asset) => asset._id === uploadedAsset._id)
    ? [uploadedAsset, ...(pageSize === "full" ? listedAssets : listedAssets.slice(0, Number(pageSize) - 1))]
    : listedAssets;

  const scrollToDetailsOnMobile = () => {
    if (window.matchMedia?.("(max-width: 740px)").matches) {
      details.current?.scrollIntoView?.({ block: "start" });
    }
  };

  const showAssetDetails = (asset) => {
    setDeleteNotice("");
    if (onSelect) setSelectionError(null);
    setActiveAsset(asset);
    scrollToDetailsOnMobile();
  };

  const reportDuplicate = async (asset, signal) => {
    setUpload(null);
    const preview = await (confirmAction ?? confirm)({
      title: "Image already exists",
      message: `This image is already in Media Library as “${asset.name}”.`,
      cancelLabel: "Close",
      confirmLabel: "Preview Image",
      compactActions: true,
    });
    if (!preview || signal.aborted) return;

    setDraftImage(null);
    if (!visibleAssets.some((item) => item._id === asset._id)) {
      setQuery((current) => ({ ...current, assetId: asset._id, search: asset.name, page: 1 }));
    }
    showAssetDetails(asset);
    setFocusExistingId(asset._id);
  };

  const handleDeleted = (id) => {
    setResult((current) => ({ ...current, assets: current.assets?.filter((asset) => asset._id !== id) }));
    setUpload((current) => current?.status === "saved" ? null : current);
    setDeleteNotice("Image deleted.");
    resetGallery();
  };

  const goToPage = (nextPage, nextPageSize = pageSize) => {
    if (nextPage === currentPage && nextPageSize === pageSize) return;
    if (scrollArea.current) scrollArea.current.scrollTop = 0;
    if (!onSelect) {
      setUpload(null);
      setActiveAsset(null);
    }
    setQuery({ search, page: nextPage, pageSize: nextPageSize, assetId });
  };

  const searchControl = (
    <input
      className="media-gallery-search"
      type="search"
      aria-label="Search images"
      placeholder="Search images…"
      value={search}
      maxLength={255}
      disabled={busy || !accountId}
      onChange={(event) => {
        if (scrollArea.current) scrollArea.current.scrollTop = 0;
        if (!onSelect) {
          setUpload(null);
          setActiveAsset(null);
        }
        setQuery({ search: event.target.value, page: 1, pageSize });
      }}
    />
  );

  const uploadControls = (
    <div className="media-library-actions">
      {searchControl}
      <input ref={uploadInput} type="file" accept={mediaImageAccept} onChange={handleUpload} hidden />
      <button
        type="button"
        className="btn btn-primary btn-sm media-library-upload"
        onClick={() => uploadInput.current?.click()}
        disabled={!accountId || busy}
      >
        <UiIcon name="upload" size={16} />
        Upload Image
      </button>
    </div>
  );

  const dropHandlers = {
    onDragOver: handleDragOver,
    onDragLeave: (event) => {
      if (!event.currentTarget.contains(event.relatedTarget)) setDragging(false);
    },
    onDrop: handleDrop,
  };
  const dropZone = (
    <button
      type="button"
      className={`image-upload-box${dragging ? " is-drag-active" : ""}`}
      onClick={() => uploadInput.current?.click()}
      disabled={!accountId || busy}
    >
      <UiIcon name="image" size={28} />
      <span>Drag and drop an image here, or click to upload</span>
      <small>PNG, JPG, WebP up to 1 MB. GIF up to 10 MB.</small>
    </button>
  );
  const removeDraftImage = () => {
    setDraftImage(null);
    setUpload(null);
  };
  const uploadFeedback = (
    <>
      {readingImage && <p className="media-library-upload-message" role="status">Reading image…</p>}
      {upload?.status === "error" && <p className="media-library-upload-message error-message" role="alert">{upload.message}</p>}
    </>
  );

  const gallery = accountId ? (
      <div
        className="media-gallery-scroll"
        ref={scrollArea}
        onClick={(event) => {
          if (onSelect && busy) return;
          if (!event.target.closest(".banner-gallery-card, button, a")) {
            setActiveAsset(null);
            if (onSelect) setSelectionError(null);
          }
        }}
      >
        {upload?.status === "saved" && <p className="media-gallery-status" role="status">Image saved to Media Library.</p>}
        {deleteNotice && <p className="media-gallery-status" role="status">{deleteNotice}</p>}
        {result.status === "loading" && !uploadedAsset && <p className="media-gallery-status" role="status">Loading images…</p>}
        {result.status === "error" && (
          <div className="media-gallery-status">
            <p role="alert">{result.message}</p>
            <button className="btn btn-secondary btn-sm" type="button" onClick={() => setAttempt((value) => value + 1)}>Retry</button>
          </div>
        )}
        {(result.status === "ready" || uploadedAsset) && (
          visibleAssets.length ? (
            <ul className="banner-library-grid">
              {visibleAssets.map((asset) => (
                <li key={asset._id}>
                  <figure className="banner-gallery-card" data-active={activeAsset?._id === asset._id ? "true" : undefined}>
                    <img
                      className="banner-library-thumbnail"
                      src={asset.externalUrl || mediaLibraryAPI.previewUrl(asset._id)}
                      alt=""
                      loading="lazy"
                      referrerPolicy="no-referrer"
                    />
                    <figcaption>
                      <button
                        type="button"
                        className="banner-gallery-open"
                        aria-pressed={activeAsset?._id === asset._id}
                        disabled={busy || Boolean(draftImage)}
                        onClick={() => showAssetDetails(asset)}
                      >
                        {asset.name}
                      </button>
                    </figcaption>
                  </figure>
                </li>
              ))}
            </ul>
          ) : <p className="media-gallery-status" role="status">{searchTerm ? "No matching images." : "No images in Media Library yet."}</p>
        )}
      </div>
  ) : (
    <p className="media-gallery-status">No account is available.</p>
  );

  const pagination = accountId && (
      <div className="media-gallery-controls" data-app-fixed-footer={onSelect ? undefined : true}>
        <select
          className="media-gallery-page-size"
          aria-label="Images per page"
          value={pageSize}
          disabled={busy}
          onChange={(event) => goToPage(1, event.target.value)}
        >
          <option value="25">25</option>
          <option value="50">50</option>
          <option value="100">100</option>
          <option value="full">Full</option>
        </select>
        {totalPages > 1 && (
          <nav className="media-gallery-pages" aria-label="Media Library pagination">
            <button type="button" aria-label="Previous page" disabled={busy || currentPage <= 1} onClick={() => goToPage(currentPage - 1)}>‹</button>
            <button type="button" aria-label="Next page" disabled={busy || currentPage >= totalPages} onClick={() => goToPage(currentPage + 1)}>›</button>
          </nav>
        )}
      </div>
  );

  if (!onSelect) {
    return (
      <main className="media-library-page" aria-label="Media Library">
        <aside className="media-library-sidebar" aria-label="Media details">
          {uploadControls}
          <div
            ref={details}
            className="media-library-details"
            data-dragging={dragging || undefined}
            {...dropHandlers}
          >
            {uploadFeedback}
            {activeAsset ? (
              <MediaAssetDetails
                key={activeAsset._id}
                asset={activeAsset}
                onDeleted={handleDeleted}
                onReturn={onReturn}
              />
            ) : (
              <div className="media-library-stage">
                {draftImage ? (
                  <div className="media-library-preview">
                    <img className="media-library-preview-image" src={draftImage.imageUrl} alt={draftImage.name} draggable={false} />
                    <p>{draftImage.name}</p>
                  </div>
                ) : dropZone}
                <div className="media-library-asset-actions">
                  <button
                    type="button"
                    className="btn btn-primary btn-sm media-library-close"
                    onClick={draftImage ? saveImage : onReturn}
                    disabled={busy}
                  >
                    {draftImage ? (uploading ? "Saving…" : "Save") : "Close"}
                  </button>
                  {draftImage && (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      disabled={busy}
                      onClick={removeDraftImage}
                    >
                      Remove
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        </aside>
        <div className="media-library-workspace">
          {gallery}
        </div>
        {pagination}
      </main>
    );
  }

  const image = draftImage || activeAsset;

  return (
    <Modal
      isOpen
      title="Media Library"
      fullScreen={false}
      contentClassName="editor-panel-modal media-gallery-modal"
      onClose={cancel}
      closeDisabled={uploading}
    >
      <div className="media-library-picker">
        <div className="media-library-picker-content">
          <aside className="media-library-sidebar" aria-label="Media details">
            {uploadControls}
            <div
              ref={details}
              className="media-library-details"
              data-dragging={dragging || undefined}
              {...dropHandlers}
            >
              {uploadFeedback}
              {selectionError && <p className="media-library-upload-message error-message" role="alert">{selectionError}</p>}
              <div className="media-library-stage">
                {image ? (
                  <>
                    <p className="media-library-picker-image-name">{image.name}</p>
                    <img
                      className="media-library-preview-image"
                      src={draftImage?.imageUrl || activeAsset?.externalUrl || mediaLibraryAPI.previewUrl(image._id)}
                      alt={image.name}
                      referrerPolicy="no-referrer"
                      draggable={false}
                    />
                    <div className="media-library-asset-actions">
                      {draftImage ? (
                        <>
                          <button type="button" className="btn btn-primary btn-sm media-library-close" disabled={busy} onClick={saveImage}>
                            {uploading ? "Saving…" : "Save & Use"}
                          </button>
                          <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={removeDraftImage}>
                            Remove
                          </button>
                        </>
                      ) : (
                        <>
                          <button
                            type="button"
                            className="btn btn-primary btn-sm media-library-close"
                            disabled={busy}
                            onClick={() => selectAsset(activeAsset._id)}
                          >
                            {selecting ? "Loading image…" : "Use Image"}
                          </button>
                          <BannerDownload
                            key={activeAsset._id}
                            adUnit={{ ...activeAsset, imageUrl: activeAsset.externalUrl, hasImageCreative: true }}
                            loadCreative={mediaLibraryAPI.getImage}
                            iconOnly
                            disabled={busy}
                          />
                        </>
                      )}
                    </div>
                  </>
                ) : dropZone}
              </div>
            </div>
          </aside>
          <div className="media-library-workspace">{gallery}</div>
        </div>
        {pagination}
      </div>
    </Modal>
  );
}
