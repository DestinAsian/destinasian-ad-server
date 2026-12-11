import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import Reporting from './Reporting';
import { adUnitAPI, inventoryAPI, trackingAPI } from '../services/api';

jest.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ currentAccount: { id: 'account', name: 'QA Account' } }),
}));
jest.mock('../components/BannerPreview', () => () => null);
jest.mock('react-chartjs-2', () => ({
  Bar: ({ data, 'aria-label': label }) => (
    <canvas aria-label={label} data-points={JSON.stringify(data.datasets.map((series) => series.data))} />
  ),
}));
jest.mock('../services/api', () => ({
  adUnitAPI: { getAll: jest.fn() },
  inventoryAPI: { getAll: jest.fn() },
  trackingAPI: { getAnalytics: jest.fn() },
}));

test('a channel report shows previously linked banners with history and currently linked banners with zero activity', async () => {
  global.IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);

  const historical = { _id: 'historical', name: 'Previously linked banner', inventories: ['other'] };
  const linked = { _id: 'linked', name: 'Currently linked banner', inventories: ['homepage'] };
  const unrelated = { _id: 'unrelated', name: 'Unrelated banner', inventories: [] };
  const metrics = { impressions: 12, clicks: 3, ctr: 25 };
  const history = {
    ...metrics,
    topAdUnits: [{ ...metrics, adUnitId: historical._id }],
    daily: [{ ...metrics, date: '2026-10-07' }],
  };

  adUnitAPI.getAll.mockResolvedValue({ data: [historical, linked, unrelated] });
  inventoryAPI.getAll.mockResolvedValue({ data: [
    { _id: 'homepage', name: 'Homepage' },
    { _id: 'other', name: 'Travel Guides' },
  ] });
  trackingAPI.getAnalytics.mockImplementation(async ({ inventoryId }) => ({
    data: inventoryId === 'other' ? { impressions: 0, clicks: 0, ctr: 0, topAdUnits: [], daily: [] } : history,
  }));

  const selectChannel = async (label) => {
    await act(async () => host.querySelector('[aria-label="Select Channel"]').click());
    await act(async () => host.querySelector(`[aria-label="${label}, 1 linked banner"]`).click());
  };
  const listedBanners = () => [...host.querySelectorAll('.dashboard-breakdown-name')]
    .map((name) => name.textContent);

  try {
    await act(async () => root.render(<Reporting />));
    await selectChannel('Homepage');

    expect(trackingAPI.getAnalytics).toHaveBeenLastCalledWith(expect.objectContaining({
      inventoryId: 'homepage', includeReportItems: true,
    }), expect.any(Object));
    expect(listedBanners()).toEqual([linked.name, historical.name]);
    expect(host.querySelector('#reporting-impressions-historical').textContent).toBe('Impressions 12');
    expect(host.querySelector('#reporting-clicks-historical').textContent).toBe('Clicks 3');
    expect(host.querySelector('#reporting-impressions-linked').textContent).toBe('Impressions 0');
    expect(host.querySelector('[aria-label="Daily impressions and clicks"]').dataset.points).toBe('[[12],[3]]');

    await selectChannel('Travel Guides');
    expect(listedBanners()).toEqual([historical.name]);
    expect(host.querySelector('#reporting-impressions-historical').textContent).toBe('Impressions 0');
    expect(host.querySelector('#reporting-clicks-historical').textContent).toBe('Clicks 0');
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
