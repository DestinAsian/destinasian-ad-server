import React, { useEffect, useRef, useState } from "react";
import { useToast } from "../contexts/ToastContext";
import { adUnitAPI } from "../services/api";
import UiIcon from "./UiIcon";

const imageExtensions = new Map([
  ["image/png", "png"],
  ["image/jpeg", "jpg"],
  ["image/webp", "webp"],
  ["image/gif", "gif"],
]);

function bannerFilename(name, extension) {
  const stem = name?.replace(/[<>:"/\\|?*]/g, "-").replace(/\.(png|jpe?g|webp|gif)$/i, "").trim();
  return `${stem || "banner"}.${extension}`;
}

function getHostedImageUrl(source) {
  if (!source) return null;

  try {
    const url = new URL(source, window.location.href);
    return ["http:", "https:"].includes(url.protocol) ? url : null;
  } catch {
    return null;
  }
}

function getInlineExtension(source) {
  const mimeType = /^data:(image\/[\w.+-]+);base64,/i.exec(source)?.[1].toLowerCase();
  return imageExtensions.get(mimeType);
}

function startDownload(url, filename) {
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  try {
    link.click();
  } finally {
    link.remove();
  }
}

export default function BannerDownload({ adUnit, disabled, iconOnly = false, loadCreative = adUnitAPI.getById }) {
  const { notifyError } = useToast();
  const [downloading, setDownloading] = useState(false);
  const [fallbackUrl, setFallbackUrl] = useState(null);
  const request = useRef(null);

  useEffect(() => () => request.current?.abort(), []);

  const { name, imageUrl } = adUnit;
  const inlineExtension = getInlineExtension(imageUrl);
  const className = iconOnly ? "banner-download-icon" : "btn btn-secondary btn-sm banner-download";
  const label = iconOnly ? `Download ${name || "banner"}` : undefined;
  const buttonContent = iconOnly ? <UiIcon name="download" size={18} /> : "Download";
  const title = "Download the saved banner file";

  if (inlineExtension) {
    return disabled ? (
      <button type="button" className={className} aria-label={label} disabled>{buttonContent}</button>
    ) : (
      <a className={className} title={title} aria-label={label} href={imageUrl} download={bannerFilename(name, inlineExtension)}>
        {buttonContent}
      </a>
    );
  }

  const hostedImage = getHostedImageUrl(imageUrl);
  const needsCreative = !imageUrl && adUnit.hasImageCreative && adUnit._id;
  if (!hostedImage && !needsCreative) return null;

  const downloadImage = async () => {
    if (request.current) return;

    const controller = new AbortController();
    request.current = controller;
    setDownloading(true);
    setFallbackUrl(null);
    let source = hostedImage;
    let bannerName = name;

    try {
      if (needsCreative) {
        const { data } = await loadCreative(adUnit._id, { signal: controller.signal });
        if (controller.signal.aborted) return;

        bannerName = data.name || name;
        const extension = getInlineExtension(data.imageUrl);
        if (extension) {
          startDownload(data.imageUrl, bannerFilename(bannerName, extension));
          return;
        }

        source = getHostedImageUrl(data.imageUrl);
        if (!source) throw new Error("The Banner Ad has no downloadable image.");
      }

      const response = await fetch(source, {
        signal: controller.signal,
        referrerPolicy: "no-referrer",
      });
      if (!response.ok) throw new Error("The image host returned an error.");

      const file = await response.blob();
      if (controller.signal.aborted) return;

      const extension = imageExtensions.get(file.type.split(";", 1)[0]);
      if (!file.size || !extension) throw new Error("The image host returned an unsupported file.");

      const objectUrl = URL.createObjectURL(file);
      try {
        startDownload(objectUrl, bannerFilename(bannerName, extension));
      } finally {
        window.setTimeout(() => URL.revokeObjectURL(objectUrl), 60000);
      }
    } catch {
      if (!controller.signal.aborted) {
        setFallbackUrl(source?.href ?? null);
        notifyError(source
          ? "Unable to download from the image host. Open the original image to save it directly."
          : "Unable to download the saved banner image.");
      }
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setDownloading(false);
    }
  };

  return (
    <>
      {fallbackUrl && !disabled && (
        <a className="btn btn-secondary btn-sm banner-download-original" href={fallbackUrl} target="_blank" rel="noreferrer">
          Open original
        </a>
      )}
      <button
        type="button"
        className={className}
        title={title}
        aria-label={label}
        aria-busy={downloading}
        disabled={disabled || downloading}
        onClick={downloadImage}
      >
        {downloading && !iconOnly ? "Downloading…" : buttonContent}
      </button>
    </>
  );
}
