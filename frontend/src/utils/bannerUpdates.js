export function applySavedBanner(banners, saved) {
  const { _id, campaign } = saved;
  return banners.map((banner) => {
    if (banner._id === _id) {
      return {
        ...banner,
        ...saved,
        crmAdId: saved.crmAdId,
        hasImageCreative: Boolean(saved.imageUrl),
      };
    }
    // Extending a banner's schedule can update its shared campaign.
    return campaign?._id && banner.campaign?._id === campaign._id
      ? { ...banner, campaign }
      : banner;
  });
}
