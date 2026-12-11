import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Simulate } from 'react-dom/test-utils';
import AdUnitForm from './AdUnitForm';
import { inventoryAPI } from '../services/api';

jest.mock('../services/api', () => ({
  inventoryAPI: { getAll: jest.fn() },
  adUnitAPI: { getBannerLibrary: jest.fn() },
}));

global.IS_REACT_ACT_ENVIRONMENT = true;
const channels = [{ _id: 'a', name: 'Bali' }, { _id: 'b', name: 'Homepage' }];
const campaign = { _id: 'campaign', name: 'Audit', status: 'active', startDate: '2026-01-01T04:00:37.123Z', endDate: '2030-01-01T04:00:37.123Z', updatedAt: '2026-10-07T04:00:00Z', adUnits: [{ _id: 'unit', name: 'Unit A', inventories: ['a'], inventory: 'a' }] };
let host; let root;
beforeEach(() => {
  inventoryAPI.getAll.mockResolvedValue({ data: channels });
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); jest.clearAllMocks(); });
const render = async (element) => { await act(async () => root.render(element)); };
const checkbox = (name) => [...host.querySelectorAll('label')].find((label) => label.textContent.includes(name)).querySelector('input[type="checkbox"]');
const change = async (input, value) => { await act(async () => Simulate.change(input, { target: { name: input.name, value } })); };
const toggle = async (name) => { const input = checkbox(name); await act(async () => Simulate.change(input, { target: { checked: !input.checked } })); };
const submit = async () => { await act(async () => Simulate.submit(host.querySelector('form'))); };

test('Ad Unit draft survives parent refresh and acknowledged save establishes correct checkbox baseline', async () => {
  const unit = { _id: 'unit', name: 'Unit A', campaign: campaign._id, inventories: ['a'], startDate: campaign.startDate, endDate: campaign.endDate, status: 'active', imageUrl: 'https://example.com/banner.png', clickUrl: 'https://example.com/', updatedAt: campaign.updatedAt };
  const onSubmit = jest.fn();
  await render(<AdUnitForm adUnit={unit} campaignId={campaign._id} campaign={campaign} onSubmit={onSubmit} />);
  await toggle('Homepage');
  await render(<AdUnitForm adUnit={{ ...unit }} campaignId={campaign._id} campaign={{ ...campaign }} onSubmit={onSubmit} />);
  expect(checkbox('Homepage').checked).toBe(true);
  await submit();
  expect(onSubmit.mock.calls[0][0].inventoryIds).toEqual(['a', 'b']);
  expect(onSubmit.mock.calls[0][0]).not.toHaveProperty('startDate');
  expect(onSubmit.mock.calls[0][0]).not.toHaveProperty('endDate');
  await render(<AdUnitForm adUnit={{ ...unit, inventories: ['a', 'b'] }} saveRevision={1} campaignId={campaign._id} campaign={campaign} onSubmit={onSubmit} />);
  expect(checkbox('Homepage').checked).toBe(true);
  await submit();
  expect(onSubmit.mock.calls[1][0]).not.toHaveProperty('inventoryIds');
});

test('unlink all remains empty after acknowledged save and unrelated background refresh', async () => {
  const unit = { _id: 'unit', name: 'Unit A', inventories: ['a'], startDate: campaign.startDate, endDate: campaign.endDate, status: 'active', imageUrl: 'https://example.com/banner.png', clickUrl: 'https://example.com/' };
  const onSubmit = jest.fn();
  await render(<AdUnitForm adUnit={unit} campaignId="campaign" campaign={campaign} onSubmit={onSubmit} />);
  await toggle('Bali'); await submit();
  expect(onSubmit.mock.calls[0][0].inventoryIds).toEqual([]);
  const saved = { ...unit, inventories: [], inventory: null };
  await render(<AdUnitForm adUnit={saved} saveRevision={1} campaignId="campaign" campaign={campaign} onSubmit={onSubmit} />);
  await render(<AdUnitForm adUnit={{ ...saved }} saveRevision={1} campaignId="campaign" campaign={{ ...campaign }} onSubmit={onSubmit} />);
  expect([...host.querySelectorAll('input[type="checkbox"]')].every((input) => !input.checked)).toBe(true);
});

test('create form does not reset entered values during parent refresh', async () => {
  await render(<AdUnitForm campaignId="campaign" campaign={campaign} onSubmit={jest.fn()} />);
  await change(host.querySelector('input[name="name"]'), 'New draft name');
  await render(<AdUnitForm campaignId="campaign" campaign={{ ...campaign }} onSubmit={jest.fn()} />);
  expect(host.querySelector('input[name="name"]').value).toBe('New draft name');
});

test.each(['paused', 'active'])('saving a changed start date respects %s banner status', async (status) => {
  const unit = {
    _id: 'unit',
    name: 'Unit A',
    inventories: ['a'],
    startDate: '2026-02-01T04:00:37.123Z',
    endDate: campaign.endDate,
    status,
    imageUrl: 'https://example.invalid/banner.png',
    clickUrl: 'https://example.invalid/',
    updatedAt: campaign.updatedAt,
  };
  const onSubmit = jest.fn();
  const localStart = '2026-04-01T09:30';

  await render(<AdUnitForm adUnit={unit} campaign={campaign} onSubmit={onSubmit} />);
  await change(host.querySelector('input[name="startDate"]'), localStart);
  await submit();

  if (status === 'active') {
    expect(host.textContent).toContain('Pause the Banner Ad before changing its start date.');
    expect(onSubmit).not.toHaveBeenCalled();
    return;
  }

  expect(onSubmit).toHaveBeenCalledTimes(1);
  const [payload] = onSubmit.mock.calls[0];
  expect(payload.startDate).toBe(new Date(localStart).toISOString());
  expect(payload).not.toHaveProperty('endDate');
  expect(payload._expectedUpdatedAt).toBe(unit.updatedAt);
});
