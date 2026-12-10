const withinWindow = (entity, now) => {
  if (!entity) return false;
  const start = new Date(entity.startDate).getTime();
  const end = entity.endDate ? new Date(entity.endDate).getTime() : Infinity;
  return Number.isFinite(start) && start <= now && end >= now;
};

export const isAdUnitRunning = (unit, now = Date.now()) =>
  unit?.status === 'active' && unit?.campaign?.status === 'active'
  && withinWindow(unit, now) && withinWindow(unit.campaign, now);

export const isAdUnitEnded = (unit, now = Date.now()) =>
  [unit?.endDate, unit?.campaign?.endDate].some((endDate) => endDate && new Date(endDate).getTime() < now);

export const getBannerDeliveryStatus = (banner, now = Date.now()) => {
  if (banner?.status !== 'active') return 'Paused';
  if (!banner.campaign || banner.campaign.status !== 'active') return 'Blocked by existing delivery status';
  if (isAdUnitRunning(banner, now)) return 'Running';
  if (isAdUnitEnded(banner, now)) return 'Ended';
  if ([banner, banner.campaign].some((entry) => new Date(entry.startDate).getTime() > now)) {
    return 'Scheduled';
  }
  return 'Unavailable';
};

export const getBannerDeliveryStatusBySchedule = (banner, now = Date.now()) =>
  isAdUnitEnded(banner, now) ? 'Ended' : getBannerDeliveryStatus(banner, now);
