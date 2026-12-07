const withinWindow = (entity, now) => {
  if (!entity) return false;
  const start = new Date(entity.startDate).getTime();
  const end = entity.endDate ? new Date(entity.endDate).getTime() : Infinity;
  return Number.isFinite(start) && start <= now && end >= now;
};

export const isAdUnitRunning = (unit, now = Date.now()) =>
  unit?.status === 'active' && unit?.campaign?.status === 'active'
  && withinWindow(unit, now) && withinWindow(unit.campaign, now);

export const getBannerDeliveryStatus = (banner, now = Date.now()) => {
  if (banner?.status !== 'active') return 'Paused';
  if (!banner.campaign || banner.campaign.status !== 'active') return 'Blocked by existing delivery status';
  if (isAdUnitRunning(banner, now)) return 'Running';
  if ([banner, banner.campaign].some((entry) => entry.endDate && new Date(entry.endDate).getTime() < now)) {
    return 'Ended';
  }
  if ([banner, banner.campaign].some((entry) => new Date(entry.startDate).getTime() > now)) {
    return 'Scheduled';
  }
  return 'Unavailable';
};
