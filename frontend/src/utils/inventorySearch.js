import { sortAlphabetically, sortSelectedFirst } from "./listOrdering";

const normalizeSearch = (value) => String(value || "").trim().toLowerCase();

const getBannerChannels = (banner) => [
  banner?.inventory,
  ...(Array.isArray(banner?.inventories) ? banner.inventories : []),
].filter(Boolean);

export const getBannerChannelIds = (banner) => new Set(
  getBannerChannels(banner).map((channel) => String(channel._id || channel)),
);

export function countBannersByChannel(banners) {
  const counts = new Map();
  for (const banner of banners) {
    for (const id of getBannerChannelIds(banner)) {
      counts.set(id, (counts.get(id) || 0) + 1);
    }
  }
  return counts;
}

export const getBannerChannelNames = (banner) => [...new Set(
  getBannerChannels(banner).map((channel) => channel.name).filter(Boolean),
)];

export const matchesBannerSearch = (banner, query) => {
  const search = normalizeSearch(query);
  return !search || [banner?.name, banner?.description, banner?.adCode, banner?.crmAdId]
    .some((value) => normalizeSearch(value).includes(search));
};

const matchesChannelName = (name, query) =>
  normalizeSearch(name).includes(normalizeSearch(query));

export const doesInventoryMatchSearch = (inventory, banners, query) =>
  matchesChannelName(inventory?.name, query) ||
  banners.some((banner) => matchesBannerSearch(banner, query));

export const filterBannersForInventorySearch = (banners, query, inventoryName) =>
  matchesChannelName(inventoryName, query)
    ? banners
    : banners.filter((banner) => matchesBannerSearch(banner, query));

export function groupBannerSearchResults(banners, channels, query) {
  const search = normalizeSearch(query);
  if (!search) return [];

  const makeGroup = (id, name) => ({ id, name, matchesChannel: matchesChannelName(name, search), banners: [] });
  const groups = new Map(channels.map(({ _id, name }) => [String(_id), makeGroup(String(_id), name)]));

  for (const banner of banners) {
    for (const channel of getBannerChannels(banner)) {
      const id = channel._id && String(channel._id);
      if (id && channel.name && !groups.has(id)) groups.set(id, makeGroup(id, channel.name));
    }
  }

  const unassigned = { id: null, name: "No Channel", banners: [] };
  const unavailable = { id: null, name: "Channel Unavailable", banners: [] };
  for (const banner of sortAlphabetically(banners)) {
    const matchesBanner = matchesBannerSearch(banner, search);
    const channelIds = getBannerChannelIds(banner);
    const linkedGroups = [...channelIds].map((id) => groups.get(id)).filter(Boolean);

    for (const group of linkedGroups) {
      if (group.matchesChannel || matchesBanner) group.banners.push(banner);
    }

    if (matchesBanner && linkedGroups.length === 0) {
      const group = channelIds.size ? unavailable : unassigned;
      group.banners.push(banner);
    }
  }

  const matchingGroups = sortSelectedFirst(
    [...groups.values()].filter((group) => group.matchesChannel || group.banners.length),
    (group) => group.matchesChannel,
  );
  if (unassigned.banners.length) matchingGroups.push(unassigned);
  if (unavailable.banners.length) matchingGroups.push(unavailable);
  return matchingGroups;
}
