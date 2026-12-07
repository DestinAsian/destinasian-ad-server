import React, { useEffect, useRef, useState } from "react";
import { adUnitAPI } from "../services/api";

export default function BannerPreview({
  adUnit,
  className = "",
  deferUntilVisible = false,
}) {
  const directPreviewSource = adUnit?.imageUrl || null;
  const [previewSource, setPreviewSource] = useState(directPreviewSource);
  const [canLoadPreview, setCanLoadPreview] = useState(
    !deferUntilVisible || Boolean(directPreviewSource),
  );
  const previewRef = useRef(null);

  useEffect(() => {
    if (!deferUntilVisible || directPreviewSource) {
      setCanLoadPreview(true);
    }
  }, [deferUntilVisible, directPreviewSource]);

  useEffect(() => {
    if (!deferUntilVisible || canLoadPreview) return undefined;

    const previewElement = previewRef.current;
    if (!previewElement || typeof IntersectionObserver === "undefined") {
      setCanLoadPreview(true);
      return undefined;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setCanLoadPreview(true);
          observer.disconnect();
        }
      },
      { rootMargin: "120px" },
    );
    observer.observe(previewElement);
    return () => observer.disconnect();
  }, [canLoadPreview, deferUntilVisible]);

  useEffect(() => {
    if (directPreviewSource) {
      setPreviewSource(directPreviewSource);
      return undefined;
    }

    if (!canLoadPreview || !adUnit?._id || !adUnit?.hasImageCreative) {
      setPreviewSource(null);
      return undefined;
    }

    const controller = new AbortController();
    let objectUrl = null;
    let isCurrent = true;

    adUnitAPI.getCreative(adUnit._id, controller.signal)
      .then((response) => {
        if (!isCurrent || !response.data) return;
        objectUrl = URL.createObjectURL(response.data);
        setPreviewSource(objectUrl);
      })
      .catch((error) => {
        if (error?.code !== "ERR_CANCELED" && isCurrent) {
          setPreviewSource(null);
        }
      });

    return () => {
      isCurrent = false;
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [
    adUnit?._id,
    adUnit?.hasImageCreative,
    canLoadPreview,
    directPreviewSource,
  ]);

  const previewClassName = ["campaign-table-preview", className]
    .filter(Boolean)
    .join(" ");

  return previewSource ? (
    <img
      ref={previewRef}
      className={previewClassName}
      src={previewSource}
      alt=""
      aria-hidden="true"
      loading="lazy"
    />
  ) : (
    <span
      ref={previewRef}
      className={`campaign-table-preview-empty${className ? ` ${className}` : ""}`}
    >
      No preview
    </span>
  );
}
