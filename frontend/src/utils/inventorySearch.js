const normalizeSearch = (value) => String(value || "").trim().toLowerCase();

export const getBannerChannelIds = (banner) => new Set([
  banner?.inventory,
  ...(Array.isArray(banner?.inventories) ? banner.inventories : []),
].filter(Boolean).map((channel) => String(channel._id || channel)));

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
