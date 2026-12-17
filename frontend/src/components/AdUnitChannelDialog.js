import React, { useEffect, useState } from "react";
import ChannelPicker from "./ChannelPicker";
import Modal from "./Modal";
import { adUnitAPI } from "../services/api";
import { countBannersByChannel } from "../utils/inventorySearch";

export default function AdUnitChannelDialog({ inventories, loading, error, ...pickerProps }) {
  const [counts, setCounts] = useState(null);

  useEffect(() => {
    const controller = new AbortController();
    adUnitAPI.getAll({ view: "summary" }, { signal: controller.signal })
      .then(({ data }) => {
        if (controller.signal.aborted) return;
        setCounts(countBannersByChannel(data || []));
      })
      .catch(() => {
        // Counts supplement the channel list and may be omitted if unavailable.
      });
    return () => controller.abort();
  }, []);

  const options = inventories.map(({ _id, name }) => ({
    id: String(_id),
    name,
    linkedCount: counts ? counts.get(String(_id)) || 0 : undefined,
  })).sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));

  return (
    <Modal isOpen title="Channels" fullScreen={false} contentClassName="editor-panel-modal ad-unit-channel-modal" onClose={pickerProps.onCancel}>
      <ChannelPicker {...pickerProps} options={options} loading={loading} error={error} confirmLabel="Save" inDialog />
    </Modal>
  );
}
