import React from "react";
import UiIcon from "./UiIcon";
import "../styles/BannerDeliveryMarker.css";

const deliveryMarkers = {
  Paused: "Paused",
  Scheduled: "Scheduled",
  "Blocked by existing delivery status": "Blocked",
};

export const getBannerDeliveryMarker = (status, { includeRunningAndEnded = false } = {}) => {
  if (includeRunningAndEnded && (status === "Running" || status === "Ended")) return status;
  return deliveryMarkers[status];
};

export default function BannerDeliveryMarker({
  status, id, showOtherStatuses = false, includeRunningAndEnded = false, onClick, pressed,
}) {
  const marker = getBannerDeliveryMarker(status, { includeRunningAndEnded });
  if (!marker) return showOtherStatuses ? status : null;

  const Element = onClick ? "button" : "span";
  return (
    <Element
      id={id}
      type={onClick ? "button" : undefined}
      className="banner-delivery-marker"
      data-status={marker.toLowerCase()}
      aria-label={onClick ? `Filter by ${marker}` : undefined}
      aria-pressed={pressed}
      onClick={onClick}
    >
      {marker === "Paused" && <UiIcon name="play" size={14} className="banner-delivery-marker-icon" />}
      {marker}
    </Element>
  );
}
