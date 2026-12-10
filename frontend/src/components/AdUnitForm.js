import React, { useMemo, useRef, useState, useEffect } from "react";
import { adUnitAPI, inventoryAPI } from "../services/api";
import { getApiErrorMessage } from "../utils/apiError";
import { isFileDrag, mediaImageAccept, readBannerImage, uploadBannerImage } from "../utils/mediaUpload";
import AdUnitChannelDialog from "./AdUnitChannelDialog";
import MediaLibrary from "./MediaLibrary";
import UiIcon from "./UiIcon";
import { sortSelectedFirst } from "../utils/listOrdering";

const formatToLocalDateTime = (date) => {
  if (!date) return "";
  const parsedDate = date instanceof Date ? date : new Date(date);
  const year = parsedDate.getFullYear();
  const month = String(parsedDate.getMonth() + 1).padStart(2, "0");
  const day = String(parsedDate.getDate()).padStart(2, "0");
  const hours = String(parsedDate.getHours()).padStart(2, "0");
  const minutes = String(parsedDate.getMinutes()).padStart(2, "0");
  return `${year}-${month}-${day}T${hours}:${minutes}`;
};

const getRecommendedStartDate = () => {
  const recommended = new Date();
  recommended.setMinutes(recommended.getMinutes() + 5);
  return formatToLocalDateTime(recommended);
};

const getInitialFormData = (adUnit) => {
  const inventoryIds = (Array.isArray(adUnit?.inventories) ? adUnit.inventories : [])
    .map((inventory) => inventory?._id || inventory)
    .filter(Boolean);
  const fallbackInventory = adUnit?.inventory?._id || adUnit?.inventory;

  return {
    name: adUnit?.name || "",
    inventoryIds: inventoryIds.length || !fallbackInventory ? inventoryIds : [fallbackInventory],
    startDate: adUnit ? formatToLocalDateTime(adUnit.startDate) : getRecommendedStartDate(),
    endDate: formatToLocalDateTime(adUnit?.endDate),
    imageUrl: adUnit?.imageUrl || "",
    clickUrl: adUnit?.clickUrl || "",
    altText: adUnit?.altText ?? "",
  };
};

function AdUnitForm({
  adUnit,
  submitting: saving,
  deleting = false,
  disabled = false,
  campaign,
  saveRevision = 0,
  standalone = false,
  fixedFooter = false,
  useMediaLibrary = false,
  showAltText = false,
  channelPickerLabel = "Ad Channels *",
  imageControls,
  children,
  onDraftStatusChange,
  onSubmit,
  onCancel,
  onDelete,
}) {
  const [isUploadingMedia, setIsUploadingMedia] = useState(false);
  const [mediaFeedback, setMediaFeedback] = useState("");
  const mediaRequestRef = useRef(null);
  const uploadInputRef = useRef(null);
  const libraryButtonRef = useRef(null);
  const focusLibraryButton = useRef(false);
  const submitting = saving || deleting || disabled || isUploadingMedia;
  const [baseline, setBaseline] = useState(() => getInitialFormData(adUnit));
  const [formData, setFormData] = useState(baseline);
  const [errors, setErrors] = useState({});
  const [imagePreview, setImagePreview] = useState(null);
  const [imageError, setImageError] = useState(null);
  const [isImageDragActive, setIsImageDragActive] = useState(false);
  const [inventories, setInventories] = useState([]);
  const [inventoryError, setInventoryError] = useState(null);
  const [inventoryLoading, setInventoryLoading] = useState(true);
  const [channelDialogMode, setChannelDialogMode] = useState(null);
  const [isBannerLibraryOpen, setIsBannerLibraryOpen] = useState(false);
  const [startDateTouched, setStartDateTouched] = useState(false);
  const [inventorySearchQuery, setInventorySearchQuery] = useState("");
  const [bannerLibrary, setBannerLibrary] = useState([]);
  const [bannerLibraryStatus, setBannerLibraryStatus] = useState("idle");
  const [bannerLibraryError, setBannerLibraryError] = useState(null);
  const [bannerLibrarySearch, setBannerLibrarySearch] = useState("");
  const bannerLibraryRequestRef = useRef(null);
  const { inventoryIds: inventoryOrdering, startDate: initialStartDateValue, endDate: initialEndDateValue } = baseline;
  const hasUnsavedChanges = Object.keys(baseline).some((key) => (
    key === "inventoryIds"
      ? JSON.stringify(formData.inventoryIds) !== JSON.stringify(inventoryOrdering)
      : formData[key] !== baseline[key]
  ));

  useEffect(() => {
    onDraftStatusChange?.({ dirty: hasUnsavedChanges, saving: Boolean(submitting) });
  }, [onDraftStatusChange, hasUnsavedChanges, submitting]);

  useEffect(() => () => onDraftStatusChange?.({ dirty: false, saving: false }), [onDraftStatusChange]);

  useEffect(() => {
    if (!useMediaLibrary) return undefined;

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
  }, [useMediaLibrary]);

  useEffect(() => {
    const nextFormData = getInitialFormData(adUnit);
    setBaseline(nextFormData);
    setFormData(nextFormData);
    setImagePreview(nextFormData.imageUrl || null);
    setIsBannerLibraryOpen(false);
    setMediaFeedback("");
    mediaRequestRef.current?.abort();
    mediaRequestRef.current = null;
    setIsUploadingMedia(false);
    setChannelDialogMode(null);
    setInventorySearchQuery("");
    if (bannerLibraryRequestRef.current) {
      bannerLibraryRequestRef.current.abort();
      bannerLibraryRequestRef.current = null;
    }
    setBannerLibrary([]);
    setBannerLibraryStatus("idle");
    setBannerLibraryError(null);
    setBannerLibrarySearch("");
    setStartDateTouched(false);
    setErrors({});
    setImageError(null);
    setIsImageDragActive(false);
    // Only a new editor or an acknowledged save establishes a new baseline.
    // A background refresh of the parent must not discard a dirty draft.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [adUnit?._id, saveRevision]);

  useEffect(() => {
    const controller = new AbortController();
    const loadInventories = async () => {
      try {
        setInventoryLoading(true);
        const response = await inventoryAPI.getAll(undefined, { signal: controller.signal });
        if (controller.signal.aborted) return;
        setInventories(response.data || []);
        setInventoryError(null);
      } catch (err) {
        if (controller.signal.aborted) return;
        setInventoryError("Failed to load ad channels");
      } finally {
        if (!controller.signal.aborted) setInventoryLoading(false);
      }
    };
    loadInventories();
    return () => controller.abort();
  }, []);

  useEffect(() => () => {
    mediaRequestRef.current?.abort();
    if (bannerLibraryRequestRef.current) {
      bannerLibraryRequestRef.current.abort();
      bannerLibraryRequestRef.current = null;
    }
  }, []);

  useEffect(() => {
    if (!submitting && focusLibraryButton.current) {
      focusLibraryButton.current = false;
      libraryButtonRef.current?.focus();
    }
  }, [submitting]);

  const loadBannerLibrary = async () => {
    if (bannerLibraryRequestRef.current) return;

    const controller = new AbortController();
    bannerLibraryRequestRef.current = controller;
    setBannerLibraryStatus("loading");
    setBannerLibraryError(null);

    try {
      const response = await adUnitAPI.getBannerLibrary(controller.signal);
      if (controller.signal.aborted) return;
      setBannerLibrary(response.data?.banners || []);
      setBannerLibraryStatus("success");
    } catch (err) {
      if (controller.signal.aborted || err?.code === "ERR_CANCELED") return;
      setBannerLibrary([]);
      setBannerLibraryStatus("error");
      setBannerLibraryError("Failed to load banner library.");
    } finally {
      if (bannerLibraryRequestRef.current === controller) {
        bannerLibraryRequestRef.current = null;
      }
    }
  };

  const openBannerLibrary = () => {
    setIsBannerLibraryOpen(true);
    if (!useMediaLibrary && bannerLibraryStatus === "idle") {
      loadBannerLibrary();
    }
  };

  const isEditingAdUnit = Boolean(adUnit);
  const isEditingActiveAdUnit = Boolean(adUnit && adUnit.status === "active");
  const confirmChannelsBeforeSave = standalone && !isEditingAdUnit;

  const validateForm = ({ inventoryIds = formData.inventoryIds, requireChannel = true } = {}) => {
    const newErrors = {};
    const now = new Date();
    const oldStartCutoff = new Date(now.getTime() - 24 * 60 * 60 * 1000);

    if (!formData.name.trim()) {
      newErrors.name = "Banner Ad name is required";
    }

    if (
      !isEditingAdUnit && requireChannel && inventoryIds.length === 0
    ) {
      newErrors.inventoryIds = "At least one ad channel is required";
    }

    if (!formData.startDate) {
      newErrors.startDate = "Start date and time is required";
    }

    if (!formData.endDate) {
      newErrors.endDate = "End date and time is required";
    }

    const startDateChanged =
      isEditingAdUnit &&
      startDateTouched &&
      initialStartDateValue &&
      formData.startDate !== initialStartDateValue;
    const shouldValidateStartDate = !isEditingAdUnit || startDateTouched;

    if (formData.startDate && shouldValidateStartDate) {
      const startDateTime = new Date(formData.startDate);
      if (!isEditingAdUnit && startDateTime < oldStartCutoff) {
        newErrors.startDate =
          "Start date cannot be more than 1 day in the past";
      }
      if (
        isEditingActiveAdUnit &&
        startDateChanged
      ) {
        newErrors.startDate =
          "Pause the Banner Ad before changing its start date.";
      }
    }

    if (formData.endDate) {
      const endDateTime = new Date(formData.endDate);
      if (!isEditingAdUnit && endDateTime < now) {
        newErrors.endDate = "End date and time must be in the future";
      }
    }

    if (formData.startDate && formData.endDate) {
      const startDateTime = new Date(formData.startDate);
      const endDateTime = new Date(formData.endDate);
      if (startDateTime > endDateTime) {
        newErrors.endDate =
          "End date and time must be after start date and time";
      }
    }

    if (campaign) {
      const campaignStart = new Date(campaign.startDate);

      if (formData.startDate && shouldValidateStartDate) {
        const startDateTime = new Date(formData.startDate);
        if (startDateTime < campaignStart) {
          newErrors.startDate =
            "Start date and time cannot be before the existing delivery window";
        }
      }
    }

    if (!formData.imageUrl && !adUnit?.htmlCreative && !adUnit?.iframeUrl) {
      newErrors.imageUrl = "1:1 image is required";
    }

    if (!formData.clickUrl.trim() && (!isEditingAdUnit || adUnit?.clickUrl)) {
      newErrors.clickUrl = "Click-through URL is required";
    } else if (formData.clickUrl.trim()) {
      try {
        new URL(formData.clickUrl);
      } catch (err) {
        newErrors.clickUrl =
          "Please enter a valid URL (e.g., https://example.com)";
      }
    }

    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  };

  const handleChange = (e) => {
    const { name, value } = e.target;

    if (name === "startDate") {
      setStartDateTouched(true);
    }

    setFormData((prev) => ({
      ...prev,
      [name]: value,
    }));

    if (errors[name]) {
      setErrors((prev) => {
        const next = { ...prev };
        delete next[name];
        return next;
      });
    }
  };

  const toggleInventory = (inventoryId) => {
    setFormData((prev) => {
      const exists = prev.inventoryIds.includes(inventoryId);
      return {
        ...prev,
        inventoryIds: exists
          ? prev.inventoryIds.filter((id) => id !== inventoryId)
          : [...prev.inventoryIds, inventoryId],
      };
    });

    if (errors.inventoryIds) {
      setErrors((prev) => {
        const next = { ...prev };
        delete next.inventoryIds;
        return next;
      });
    }
  };

  const selectedInventoriesCount = Array.isArray(formData.inventoryIds)
    ? formData.inventoryIds.length
    : 0;
  const inventorySummaryLabel =
    selectedInventoriesCount > 0
      ? `${selectedInventoriesCount} ${selectedInventoriesCount === 1 ? "ad channel" : "ad channels"} selected`
      : "No ad channels selected";
  const normalizedInventorySearch = String(inventorySearchQuery || "").trim().toLowerCase();
  const visibleInventories = useMemo(() => {
    const matchingInventories = normalizedInventorySearch
      ? inventories.filter((inventory) =>
          String(inventory?.name || "").toLowerCase().includes(normalizedInventorySearch),
        )
      : inventories;
    const selectedIds = new Set(inventoryOrdering.map(String));
    return sortSelectedFirst(
      matchingInventories,
      (inventory) => selectedIds.has(String(inventory?._id || "")),
    );
  }, [inventoryOrdering, inventories, normalizedInventorySearch]);
  const normalizedBannerLibrarySearch = String(bannerLibrarySearch || "").trim().toLowerCase();
  const visibleBannerLibrary = useMemo(() => {
    const matchingBanners = normalizedBannerLibrarySearch
      ? bannerLibrary.filter((banner) => {
      const searchableText = [
        banner?.name,
        banner?.mimeType
      ].filter(Boolean).join(" ").toLowerCase();
      return searchableText.includes(normalizedBannerLibrarySearch);
        })
      : bannerLibrary;
    return sortSelectedFirst(
      matchingBanners,
      (banner) => banner?.imageUrl === formData.imageUrl,
    );
  }, [bannerLibrary, formData.imageUrl, normalizedBannerLibrarySearch]);

  const applyImageSelection = (imageUrl) => {
    setFormData((prev) => ({
      ...prev,
      imageUrl,
    }));
    setImagePreview(imageUrl);
    setImageError(null);
    if (errors.imageUrl) {
      setErrors((prev) => {
        const next = { ...prev };
        delete next.imageUrl;
        return next;
      });
    }
  };

  const uploadMediaImage = async (file) => {
    if (mediaRequestRef.current || submitting) return;
    const controller = new AbortController();
    mediaRequestRef.current = controller;
    setIsUploadingMedia(true);
    setImageError(null);
    setMediaFeedback("");

    try {
      const uploaded = await uploadBannerImage(file, controller.signal);
      if (!uploaded) return;
      applyImageSelection(uploaded.imageUrl);
      focusLibraryButton.current = true;
      setIsBannerLibraryOpen(false);
      setMediaFeedback("Image saved to Media Library.");
    } catch (error) {
      if (!controller.signal.aborted) setImageError(getApiErrorMessage(error, "Unable to load the image."));
    } finally {
      if (mediaRequestRef.current === controller) {
        mediaRequestRef.current = null;
        setIsUploadingMedia(false);
      }
    }
  };

  const selectMediaAsset = (imageUrl, { uploaded = false } = {}) => {
    applyImageSelection(imageUrl);
    setIsBannerLibraryOpen(false);
    const feedback = uploaded ? "Image saved to Media Library." : "Image selected.";
    const action = adUnit?._id ? "update" : "create";
    setMediaFeedback(`${feedback} Save to ${action} this banner.`);
  };

  const processImageFile = async (file, resetInput) => {
    if (!file) return;
    setImageError(null);
    setMediaFeedback("");

    try {
      if (useMediaLibrary) {
        await uploadMediaImage(file);
      } else {
        applyImageSelection(await readBannerImage(file));
      }
    } catch (error) {
      setImageError(error.message);
    } finally {
      if (resetInput) resetInput();
    }
  };

  const handleImageUpload = (e) => {
    const input = e.target;
    processImageFile(input.files[0], () => {
      input.value = "";
    });
  };

  const handleImageDragOver = (event) => {
    if (!isFileDrag(event.dataTransfer)) return;
    event.preventDefault();
    const canDrop = !submitting && !mediaRequestRef.current;
    event.dataTransfer.dropEffect = canDrop ? "copy" : "none";
    setIsImageDragActive(canDrop);
  };

  const handleImageDragLeave = (event) => {
    if (!event.currentTarget.contains(event.relatedTarget)) setIsImageDragActive(false);
  };

  const handleImageDrop = (event) => {
    if (!isFileDrag(event.dataTransfer)) return;
    event.preventDefault();
    setIsImageDragActive(false);

    if (submitting || mediaRequestRef.current) return;
    const files = event.dataTransfer.files;
    if (useMediaLibrary && files.length > 1) {
      setMediaFeedback("");
      setImageError("Drop one image at a time.");
      return;
    }
    processImageFile(files[0]);
  };

  const imageDropHandlers = {
    onDragOver: handleImageDragOver,
    onDragLeave: handleImageDragLeave,
    onDrop: handleImageDrop,
  };

  const removeImage = () => {
    setFormData((prev) => ({
      ...prev,
      imageUrl: "",
    }));
    setImagePreview(null);
    setImageError(null);
    setMediaFeedback("");
  };

  const handleSubmit = (e) => {
    e.preventDefault();
    if (submitting || mediaRequestRef.current || channelDialogMode) return;

    const form = e.currentTarget;
    if (validateForm({ requireChannel: !confirmChannelsBeforeSave })) {
      if (confirmChannelsBeforeSave) setChannelDialogMode("save");
      else submitAdUnit(formData.inventoryIds);
    } else if (standalone) {
      window.requestAnimationFrame(() => {
        form?.querySelector(".form-group .error-message")?.scrollIntoView?.({ block: "center" });
      });
    }
  };

  const submitAdUnit = (inventoryIds) => {
    const normalizedInventoryIds = [...new Set(inventoryIds)];
    const submitData = {
      name: formData.name,
      imageUrl: formData.imageUrl,
      clickUrl: formData.clickUrl,
    };
    if (showAltText && formData.altText.trim() !== (adUnit?.altText ?? "")) {
      submitData.altText = formData.altText.trim();
    }
    if (!isEditingAdUnit || JSON.stringify(normalizedInventoryIds) !== JSON.stringify(inventoryOrdering)) {
      submitData.inventoryIds = normalizedInventoryIds;
    }
    if (!isEditingAdUnit || formData.endDate !== initialEndDateValue) {
      submitData.endDate = new Date(formData.endDate).toISOString();
    }
    if (adUnit?.updatedAt) submitData._expectedUpdatedAt = adUnit.updatedAt;
    if (!isEditingAdUnit || (startDateTouched && formData.startDate !== initialStartDateValue)) {
      submitData.startDate = formData.startDate ? new Date(formData.startDate).toISOString() : "";
    }
    onSubmit(submitData);
  };

  const confirmChannels = (inventoryIds) => {
    setFormData((draft) => ({ ...draft, inventoryIds }));
    setChannelDialogMode(null);
    if (channelDialogMode === "save" && validateForm({ inventoryIds })) {
      submitAdUnit(inventoryIds);
    }
  };

  const inventorySelectorContent = (
    <div className={`assignment-popup-list ${visibleInventories.length > 20 ? "is-scrollable" : ""}`}>
      <div className="inventory-selector-search-wrap">
        <input
          type="search"
          className="inventory-selector-search"
          placeholder="Search ad channels..."
          value={inventorySearchQuery}
          onChange={(event) => setInventorySearchQuery(event.target.value)}
        />
      </div>
      {inventoryLoading ? (
        <p className="inventory-selection-state">
          Loading ad channels...
        </p>
      ) : inventories.length === 0 ? (
        <p className="inventory-selection-state">
          No ad channels available.
        </p>
      ) : visibleInventories.length === 0 ? (
        <p className="inventory-selection-state">
          No Ad Channels found.
        </p>
      ) : (
        <div
          className="selectable-checkbox-list inventory-checkbox-list"
          role="group"
          aria-label="Select ad channels"
        >
          {visibleInventories.map((inventory) => {
            const inventoryId = String(inventory._id);
            const isSelected =
              formData.inventoryIds.includes(inventoryId);
            const checkboxId = `adunit-inventory-${inventoryId}`;
            const metaItems = [];
            if (inventory.key) metaItems.push(`Key: ${inventory.key}`);
            if (inventory.isActive !== undefined)
              metaItems.push(
                inventory.isActive ? "Active" : "Inactive",
              );

            return (
              <label
                key={inventoryId}
                htmlFor={checkboxId}
                className={`selectable-checkbox-item inventory-checkbox-item ${isSelected ? "selected" : ""}`}
              >
                <input
                  id={checkboxId}
                  type="checkbox"
                  checked={isSelected}
                  onChange={() => toggleInventory(inventoryId)}
                  disabled={submitting}
                />
                <span className="inventory-checkbox-content">
                  <span className="inventory-checkbox-title">
                    {inventory.name}
                  </span>
                  {metaItems.length > 0 && (
                    <span className="inventory-checkbox-meta">
                      {metaItems.join(" • ")}
                    </span>
                  )}
                </span>
              </label>
            );
          })}
        </div>
      )}
    </div>
  );

  const bannerLibraryContent = (
    <div className="banner-library-panel" aria-label="Banner Library">
      <div className="banner-library-header">
        <div>
          <span className="banner-library-title">Banner Library</span>
          <span className="banner-library-helper">
            Choose an existing uploaded banner, or close this window and upload new material.
          </span>
        </div>
        {bannerLibrary.length > 0 && (
          <input
            type="search"
            className="banner-library-search"
            placeholder="Search banners..."
            value={bannerLibrarySearch}
            onChange={(event) => setBannerLibrarySearch(event.target.value)}
            disabled={submitting}
          />
        )}
      </div>
      {bannerLibraryStatus === "loading" ? (
        <p className="banner-library-state">Loading banner library...</p>
      ) : bannerLibraryStatus === "error" ? (
        <div className="banner-library-state banner-library-state-error">
          <p>{bannerLibraryError}</p>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={loadBannerLibrary}
            disabled={submitting}
          >
            Retry
          </button>
        </div>
      ) : bannerLibrary.length === 0 ? (
        <p className="banner-library-state">
          No saved banners yet. Upload a new banner to add one.
        </p>
      ) : visibleBannerLibrary.length === 0 ? (
        <p className="banner-library-state">No banners found.</p>
      ) : (
        <div className="banner-library-list">
          {visibleBannerLibrary.map((banner) => {
            const bannerId = String(banner._id || banner.imageUrl);
            const isSelected = formData.imageUrl === banner.imageUrl;
            return (
              <button
                key={bannerId}
                type="button"
                className={`banner-library-item${isSelected ? " is-selected" : ""}`}
                onClick={() => applyImageSelection(banner.imageUrl)}
                disabled={submitting}
              >
                <span className="banner-library-thumb">
                  <img
                    src={banner.imageUrl}
                    alt={banner.name ? `${banner.name} banner` : "Saved banner"}
                  />
                </span>
                <span className="banner-library-info">
                  <span className="banner-library-name">
                    {banner.name || "Untitled banner"}
                  </span>
                  <span className="banner-library-meta">
                    {banner.mimeType || "Image"}
                  </span>
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );

  const libraryButton = (
    <button
      type="button"
      className="btn btn-secondary btn-sm banner-library-open-button"
      ref={libraryButtonRef}
      onClick={() => {
        if (isBannerLibraryOpen) {
          setIsBannerLibraryOpen(false);
        } else {
          openBannerLibrary();
        }
      }}
      disabled={submitting}
      aria-expanded={isBannerLibraryOpen}
      aria-haspopup={useMediaLibrary ? "dialog" : undefined}
      aria-controls={useMediaLibrary ? undefined : "banner-library-inline"}
    >
      {useMediaLibrary && <UiIcon name="images" />}
      {useMediaLibrary ? "Media Library" : isBannerLibraryOpen ? "Hide Library" : "Banner Library"}
    </button>
  );

  const imageField = (
    <div className="form-group ad-unit-image-field">
      <label htmlFor="image">Ad Image (1:1 Square) *</label>
      <div className="image-upload-container">
        {!standalone && <div className="image-upload-actions">{libraryButton}</div>}
        {imagePreview ? (
          <div className="image-preview" {...(useMediaLibrary ? imageDropHandlers : {})}>
            <img src={imagePreview} alt="Ad preview" draggable={useMediaLibrary ? false : undefined} />
            {useMediaLibrary && isImageDragActive && !submitting && (
              <span className="image-preview-drop-hint" aria-hidden="true">Drop image to replace</span>
            )}
            <button
              type="button"
              className="btn-remove-image"
              onClick={removeImage}
              disabled={submitting}
            >
              <UiIcon name="close" size={14} />
              <span>Remove</span>
            </button>
          </div>
        ) : (
          <label
            htmlFor="image"
            className={`image-upload-box${isImageDragActive ? " is-drag-active" : ""}`}
            {...imageDropHandlers}
          >
            <div className="upload-icon"><UiIcon name="image" size={28} /></div>
            <div className="upload-text">Drag and drop image here, or click to upload</div>
            <div className="upload-hint">PNG, JPG, WebP up to 1MB. GIF up to 10MB.</div>
          </label>
        )}
        <input
          ref={uploadInputRef}
          type="file"
          id="image"
          accept={mediaImageAccept}
          onChange={handleImageUpload}
          disabled={submitting}
          className={standalone ? "new-ad-file-input" : undefined}
          style={standalone ? undefined : { display: "none" }}
        />
        {imageControls}
        {standalone && (
          <div className="image-upload-actions">
            {useMediaLibrary && (
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => uploadInputRef.current?.click()}>
                <UiIcon name="upload" />
                Upload Image
              </button>
            )}
            {libraryButton}
          </div>
        )}
      </div>
      {isUploadingMedia && <p role="status">Saving image to Media Library…</p>}
      {mediaFeedback && <p role="status">{mediaFeedback}</p>}
      {imageError && <span className="error-message" role="alert">{imageError}</span>}
      {errors.imageUrl && (
        <span className="error-message">{errors.imageUrl}</span>
      )}
    </div>
  );

  const destinationField = (
    <div className="form-group ad-unit-url-field">
      <label htmlFor="clickUrl">Click-Through URL *</label>
      <input
        type="url"
        id="clickUrl"
        name="clickUrl"
        value={formData.clickUrl}
        onChange={handleChange}
        placeholder="e.g., https://example.com"
        className={errors.clickUrl ? "error" : ""}
      />
      {errors.clickUrl && (
        <span className="error-message">{errors.clickUrl}</span>
      )}
    </div>
  );

  const libraryPanel = isBannerLibraryOpen && !useMediaLibrary && (
    <div id="banner-library-inline" className="banner-library-inline form-group form-full-width">{bannerLibraryContent}</div>
  );

  const selectedChannelNames = standalone
    ? inventories.filter((channel) => formData.inventoryIds.includes(String(channel._id))).map((channel) => channel.name).join(", ")
    : "";
  const channelPickerSummary = (
    <>
      <span className="new-ad-channel-label">{channelPickerLabel}</span>
      <span className="new-ad-channel-control">
        <span className="new-ad-channel-summary">{selectedChannelNames || inventorySummaryLabel}</span>
        <UiIcon name="chevron-down" size={16} />
      </span>
    </>
  );

  return (
    <>
    <form onSubmit={handleSubmit} className="ad-unit-form">
      <fieldset disabled={submitting} style={{ display: "contents" }}>
      {standalone && imageField}
      {standalone && libraryPanel}

      <div className="form-group form-full-width ad-unit-name-field">
        <label htmlFor="name">Banner Ad Name *</label>
        <input
          type="text"
          id="name"
          name="name"
          value={formData.name}
          onChange={handleChange}
          placeholder="e.g., Homepage Banner"
          className={errors.name ? "error" : ""}
        />
        {errors.name && <span className="error-message">{errors.name}</span>}
      </div>

      <div className="form-row ad-unit-date-fields">
        <div className="form-group">
          <label htmlFor="startDate">Start Date & Time *</label>
          <input
            type="datetime-local"
            id="startDate"
            name="startDate"
            value={formData.startDate}
            onChange={handleChange}
            step="1800"
            className={errors.startDate ? "error" : ""}
          />
          {errors.startDate && (
            <span className="error-message">{errors.startDate}</span>
          )}
        </div>

        <div className="form-group">
          <label htmlFor="endDate">End Date & Time *</label>
          <input
            type="datetime-local"
            id="endDate"
            name="endDate"
            value={formData.endDate}
            onChange={handleChange}
            step="1800"
            className={errors.endDate ? "error" : ""}
          />
          {errors.endDate && (
            <span className="error-message">{errors.endDate}</span>
          )}
        </div>
      </div>

      {standalone ? destinationField : (
        <>
          <div className="form-row">
            {imageField}
            {destinationField}
          </div>
          {libraryPanel}
        </>
      )}

      {showAltText && (
        <div className="form-group ad-unit-alt-text-field">
          <label htmlFor="altText">ALT-TEXT</label>
          <textarea id="altText" name="altText" rows={2} value={formData.altText} onChange={handleChange} />
        </div>
      )}

      <div className="form-group form-full-width ad-unit-channel-field">
        {standalone ? (
          <div className="new-ad-channel-picker">
            <button
              type="button"
              className="new-ad-channel-trigger"
              aria-haspopup="dialog"
              aria-expanded={channelDialogMode !== null}
              onClick={() => setChannelDialogMode("field")}
            >
              {channelPickerSummary}
            </button>
          </div>
        ) : (
          <div className="inventory-selector-panel inventory-selector-summary-panel">
            <div className="inventory-selector-toggle inventory-selector-toggle-static">
              <span className="inventory-selector-title-wrap">
                <span className="inventory-selector-title">Ad Channels *</span>
                <span className="inventory-selector-summary">
                  {inventorySummaryLabel}
                </span>
              </span>
              <span className="inventory-selector-order-note">Selected items are shown first</span>
            </div>
            <div className="ad-unit-inline-assignment-panel">
              {inventorySelectorContent}
            </div>
          </div>
        )}
        {inventoryError && (
          <span className="error-message">{inventoryError}</span>
        )}
        {errors.inventoryIds && (
          <span className="error-message">{errors.inventoryIds}</span>
        )}
      </div>

      {children}
      <div className="form-actions" data-app-fixed-footer={fixedFooter || undefined}>
        <button type="submit" className="btn btn-primary" disabled={submitting}>
          {saving
            ? "Saving..."
            : standalone
              ? "Save"
              : adUnit ? "Update Banner Ad" : "Create Banner Ad"}
        </button>
        <button
          type="button"
          className="btn btn-secondary"
          onClick={onCancel}
          disabled={submitting}
        >
          Cancel
        </button>
        {onDelete && (
          <button type="button" className="btn banner-edit-delete" onClick={onDelete} disabled={submitting}>
            {deleting ? "Deleting…" : "Delete Banner Ad"}
          </button>
        )}
      </div>
      </fieldset>
    </form>
    {useMediaLibrary && isBannerLibraryOpen && (
      <MediaLibrary onSelect={selectMediaAsset} onCancel={() => setIsBannerLibraryOpen(false)} />
    )}
    {channelDialogMode && (
      <AdUnitChannelDialog
        inventories={inventories}
        loading={inventoryLoading}
        error={inventoryError}
        selectedIds={formData.inventoryIds}
        requireSelection={channelDialogMode === "save"}
        onSelect={confirmChannels}
        onCancel={() => setChannelDialogMode(null)}
      />
    )}
    </>
  );
}

export default AdUnitForm;
