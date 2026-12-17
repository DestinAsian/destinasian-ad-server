import { getApiErrorMessage } from "./apiError";

export const emptyChannelForm = { name: "", key: "", description: "", adUnitIds: [] };

export const slugifyChannelKey = (value) => String(value || "")
  .trim()
  .toLowerCase()
  .replace(/[^a-z0-9]+/g, "-")
  .replace(/(^-|-$)/g, "");

export const sameBannerSelection = (left, right) =>
  left.length === right.length && left.every((id) => right.includes(id));

export function validateChannelForm(form, channels, editingId) {
  const name = form.name.trim();
  const key = slugifyChannelKey(form.key.trim() || (!editingId ? name : ""));
  if (!name) return { field: "name", message: "Enter a channel name." };
  if (!key) return { field: "key", message: "Enter a key with letters or numbers." };

  const otherChannels = channels.filter((channel) => channel._id !== editingId);
  if (otherChannels.some((channel) => channel.name === name)) {
    return { field: "name", message: "This name is already in use." };
  }
  if (otherChannels.some((channel) => channel.key === key)) {
    return { field: "key", message: "This key is already in use." };
  }
  return null;
}

export function channelSaveConfirmation(channel, form, removedBannerIds, isRunning) {
  const changes = [];
  const name = channel.name;

  if (form.isActive !== (channel.isActive !== false)) {
    changes.push(form.isActive ? {
      title: `Activate ${name}?`,
      message: "Eligible banners can start showing in this channel.",
      confirmLabel: "Activate",
    } : {
      title: `Deactivate ${name}?`,
      message: "Banners will stop showing in this channel.",
      confirmLabel: "Deactivate",
    });
  }

  if (removedBannerIds.length && (!form.adUnitIds.length || removedBannerIds.some(isRunning))) {
    const count = removedBannerIds.length;
    const banners = count === 1 ? "1 banner" : `${count} banners`;
    changes.push({
      title: `Remove ${banners} from ${name}?`,
      message: `${banners} will be unlinked.${form.adUnitIds.length ? "" : " This channel will have no linked banners."}`,
      confirmLabel: "Remove and save",
    });
  }

  if (slugifyChannelKey(form.key) !== channel.key) {
    changes.push({
      title: "Change channel key?",
      message: "CMS placements using the old key may need updating.",
      confirmLabel: "Change key",
    });
  }

  if (changes.length === 0) return null;
  if (changes.length === 1) return { ...changes[0], compactActions: true };
  return {
    title: `Save changes to ${name}?`,
    message: changes.map(({ message }) => message).join(" "),
    confirmLabel: "Save changes",
    compactActions: true,
  };
}

export function channelFormFailure(error, action, name) {
  const message = getApiErrorMessage(error, "Something went wrong. Try again.");
  if (error?.response?.data?.code === "CHANNEL_ACCOUNT_CHANGED") {
    return { message };
  }
  if (/name (?:is required|already exists)/i.test(message)) {
    return { field: "name", message: /required/i.test(message) ? "Enter a channel name." : "This name is already in use." };
  }
  if (/key is required/i.test(message)) {
    return { field: "key", message: "Enter a key with letters or numbers." };
  }
  if (/name or key already exists/i.test(message)) {
    return { message: "This name or key is already in use." };
  }
  if (error?.response?.status === 409 && /(?:changed|conflicts with an existing record)/i.test(message)) {
    return { message: "This channel changed while you were editing. Reopen it to review the latest version." };
  }
  if (action !== "update" && !error?.response &&
    (error?.code === "ECONNABORTED" || /network|timed out|timeout/i.test(error?.message || ""))) {
    return { message: `Connection lost. Check for “${name}” in Channels before trying again.` };
  }
  return { message: `Could not ${action === "update" ? "save" : action} channel. ${message}` };
}
