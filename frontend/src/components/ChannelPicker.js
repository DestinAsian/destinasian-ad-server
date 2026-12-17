import React, { useState } from "react";
import "../styles/Channels.css";

export default function ChannelPicker({
  options,
  selectedIds,
  onSelect,
  onCancel,
  confirmLabel = "Select",
  inDialog = false,
  requireSelection = false,
  loading = false,
  error,
}) {
  const [draftIds, setDraftIds] = useState(() => new Set(selectedIds));

  const toggleChannel = (id, checked) => {
    setDraftIds((current) => {
      const next = new Set(current);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  return (
    <section className="channels-picker" aria-label={inDialog ? "Channels" : "Ad Channels"}>
      {!inDialog && <h1>Ad Channels</h1>}
      {loading || error || !options.length ? (
        <p className="channels-picker-empty" role={error ? "alert" : "status"}>
          {error || (loading ? "Loading ad channels..." : "No Ad Channels to show.")}
        </p>
      ) : (
        <div className="channels-picker-options" role="group" aria-label="Select ad channels">
          {options.map(({ id, name, linkedCount }) => (
            <label className="channels-picker-option" key={id}>
              <input
                type="checkbox"
                checked={draftIds.has(id)}
                onChange={(event) => toggleChannel(id, event.target.checked)}
              />
              <span className="channels-picker-count" title={linkedCount == null ? undefined : `${linkedCount} linked Banner ${linkedCount === 1 ? "Ad" : "Ads"}`}>
                {linkedCount == null ? "" : `(${linkedCount})`}
              </span>
              <span>{name}</span>
            </label>
          ))}
        </div>
      )}

      <div className="channels-picker-footer" data-app-fixed-footer>
        <div className="channels-picker-actions">
          <button
            type="button"
            disabled={loading || Boolean(error) || (requireSelection && draftIds.size === 0)}
            onClick={() => onSelect([...draftIds])}
          >
            {confirmLabel}
          </button>
          <button type="button" onClick={onCancel}>Cancel</button>
        </div>
      </div>
    </section>
  );
}
