import { isAdUnitRunning } from './deliveryEligibility';

test('Running requires valid Ad Unit and Campaign date windows and statuses', () => {
  const active = { status: 'active', startDate: '2026-01-01Z', endDate: '2030-01-01Z' };
  const unit = { ...active, campaign: { ...active } };
  const now = +new Date('2026-10-07Z');
  expect(isAdUnitRunning(unit, now)).toBe(true);
  expect(isAdUnitRunning({ ...unit, startDate: '2027-01-01Z' }, now)).toBe(false);
  expect(isAdUnitRunning({ ...unit, campaign: { ...active, status: 'paused' } }, now)).toBe(false);
  expect(isAdUnitRunning({ ...unit, endDate: '2026-01-02Z' }, now)).toBe(false);
});
