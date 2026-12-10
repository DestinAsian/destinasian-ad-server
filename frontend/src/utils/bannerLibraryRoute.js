export const bannerLibraryPath = "/banner-library";

export const getBannerLibraryPath = (channelId) => channelId
  ? `${bannerLibraryPath}?${new URLSearchParams({ channel: channelId })}`
  : bannerLibraryPath;

export const getBannerLibraryChannel = (search) => new URLSearchParams(search).get("channel") || "";
