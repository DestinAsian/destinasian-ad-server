const { createHmac, timingSafeEqual } = require('node:crypto');
const mongoose = require('mongoose');
const AdDailyStat = require('../models/AdDailyStat');
const AdUnit = require('../models/AdUnit');
const Campaign = require('../models/Campaign');
const Inventory = require('../models/Inventory');
const ReportSnapshot = require('../models/ReportSnapshot');
const { isAdUnitDeliverable } = require('./deliveryEligibilityService');
const { PERIOD_TABS, BANNER_STATUSES, DEFAULT_SORT_ORDER, SORT_ORDERS, SELECTABLE_COLUMNS, formatSheetPage } = require('./reportSheetResponse');
const PERIODS = Object.keys(PERIOD_TABS);
const DAY = 86400000;
const REPORT_LAYOUT_VERSION = 3;
const MAX_ROWS_PER_DAY = 10000;
const MAX_ROWS_PER_REQUEST = 50000;
const objectId = /^[a-f\d]{24}$/i;

const reportError = (statusCode, code, message) => Object.assign(new Error(message), { statusCode, code });

function dateTime(value) {
  const date = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
    ? new Date(value + 'T00:00:00.000Z')
    : new Date(NaN);
  if (!Number.isFinite(+date) || date.toISOString().slice(0, 10) !== value) {
    throw reportError(400, 'INVALID_REPORT_DATE', 'Use valid start and end dates in YYYY-MM-DD format.');
  }
  return +date;
}

const utcDate = (value) => new Date(value).toISOString().slice(0, 10);

function utcMonthRange(value) {
  const date = new Date(value);
  date.setUTCDate(1);
  const startDate = utcDate(date);
  date.setUTCMonth(date.getUTCMonth() + 1);
  return { startDate, endDate: utcDate(+date - DAY) };
}

function parseList(value, valid, normalize, code, message) {
  if (value === undefined || value === '') return [];
  const items = typeof value === 'string' ? value.split(',').map((item) => normalize(item.trim())) : [];
  if (!items.length || items.some((item) => !valid(item))) {
    throw reportError(400, code, message);
  }
  return [...new Set(items)].sort();
}

function parseReportQuery(query, now = new Date()) {
  const { startDate, endDate, period = 'daily' } = query;
  const start = dateTime(startDate);
  const end = dateTime(endDate);
  const days = (end - start) / DAY + 1;
  if (!PERIODS.includes(period) || days < 1 || end >= dateTime(utcDate(now))) {
    throw reportError(400, 'INVALID_REPORT_RANGE', 'Select a closed UTC date range.');
  }
  if (period === 'monthly') {
    const month = utcMonthRange(start);
    if (startDate !== month.startDate || endDate !== month.endDate) {
      throw reportError(400, 'INVALID_REPORT_RANGE', 'Select one complete UTC calendar month.');
    }
  } else if (days > (period === 'daily' ? 31 : 84)
    || (period === 'weekly' && (new Date(start).getUTCDay() !== 1 || days % 7 !== 0))) {
    throw reportError(400, 'INVALID_REPORT_RANGE', 'Select up to 31 days or up to 12 full Monday–Sunday weeks.');
  }
  const parseIds = (singular, plural, allowUnattributed) => {
    const valid = (id) => objectId.test(id) || (allowUnattributed && id === 'unattributed');
    const normalize = (id) => id.toLowerCase();
    const message = 'Use valid banner or channel IDs.';
    const many = parseList(plural, valid, normalize, 'INVALID_REPORT_FILTER', message);
    if (singular === undefined) return many;
    if (typeof singular !== 'string' || !valid(normalize(singular))) {
      throw reportError(400, 'INVALID_REPORT_FILTER', message);
    }
    return [...new Set([...many, normalize(singular)])].sort();
  };
  const filters = {
    bannerIds: parseIds(query.bannerId, query.bannerIds, false),
    channelIds: parseIds(query.channelId, query.channelIds, true),
    bannerStatuses: parseList(query.bannerStatuses, (status) => BANNER_STATUSES.includes(status),
      (status) => BANNER_STATUSES.find((value) => value.toLowerCase() === status.toLowerCase()),
      'INVALID_REPORT_FILTER', 'Use valid banner statuses.')
  };
  const columns = query.columns === undefined ? undefined : parseList(query.columns,
    (column) => SELECTABLE_COLUMNS.includes(column), (column) => column, 'INVALID_REPORT_COLUMNS',
    'Use valid report column keys.');
  const sortOrder = query.sortBy ?? DEFAULT_SORT_ORDER;
  if (typeof sortOrder !== 'string' || !Object.hasOwn(SORT_ORDERS, sortOrder)) {
    throw reportError(400, 'INVALID_REPORT_SORT', 'Use a valid report sort order.');
  }
  const format = query.format ?? 'json';
  if (format !== 'json' && format !== 'sheet') {
    throw reportError(400, 'INVALID_REPORT_FORMAT', 'Choose json or sheet.');
  }
  const limit = query.limit === undefined ? 250 : Number(query.limit);
  if ((query.limit !== undefined && typeof query.limit !== 'string') || !Number.isInteger(limit) || limit < 1 || limit > 1000) {
    throw reportError(400, 'INVALID_REPORT_LIMIT', 'Limit must be between 1 and 1000.');
  }
  if (query.cursor !== undefined && (typeof query.cursor !== 'string' || query.cursor.length > 512)) {
    throw reportError(400, 'INVALID_REPORT_CURSOR', 'The report cursor is invalid.');
  }
  return {
    period, startDate, endDate, filters, columns, sortOrder, format, limit, cursor: query.cursor,
    dates: Array.from({ length: days }, (_, i) => utcDate(start + i * DAY))
  };
}

function buildTotals(rows) {
  let impressions = 0;
  let clicks = 0;
  for (const row of rows) {
    impressions += row.impressions;
    clicks += row.clicks;
  }
  return { impressions, clicks, ctrRatio: impressions ? clicks / impressions : 0 };
}

const rowKey = (period, start, account, banner, channel, relationship) =>
  [period, start, account, banner || (relationship === 'No banner linked' ? 'no-banner' : 'unknown-banner'),
    channel || 'unattributed'].join('|');

async function loadActivity(account, date) {
  const start = dateTime(date);
  const entries = await AdDailyStat.aggregate([
    { $match: { account: new mongoose.Types.ObjectId(account._id), statDate: { $gte: new Date(start), $lt: new Date(start + DAY) } } },
    { $group: {
      _id: { banner: { $ifNull: ['$adUnit', null] }, channel: { $ifNull: ['$inventory', null] } },
      impressions: { $sum: '$impressions' },
      clicks: { $sum: '$clicks' }
    } },
    { $match: { $or: [{ impressions: { $ne: 0 } }, { clicks: { $ne: 0 } }] } },
    { $sort: { '_id.banner': 1, '_id.channel': 1 } },
    { $limit: MAX_ROWS_PER_DAY + 1 }
  ]).option({ maxTimeMS: 20000 });
  if (entries.length > MAX_ROWS_PER_DAY) {
    throw reportError(422, 'REPORT_DAY_TOO_LARGE', 'This day is too large for a single report snapshot.');
  }
  return entries.map(({ _id, impressions, clicks }) => ({
    bannerId: _id.banner?.toString() ?? null, channelId: _id.channel?.toString() ?? null, impressions, clicks
  }));
}

async function loadCatalog(account) {
  const [banners, channels] = await Promise.all([
    AdUnit.find({ account: account._id }).select('name crmAdId clickUrl status campaign startDate endDate inventory inventories')
      .populate({ path: 'campaign', model: Campaign, match: { account: account._id }, select: 'name status startDate endDate' })
      .limit(MAX_ROWS_PER_DAY + 1).lean(),
    Inventory.find({ account: account._id }).select('name key isActive').limit(MAX_ROWS_PER_DAY + 1).lean()
  ]);
  if (banners.length > MAX_ROWS_PER_DAY || channels.length > MAX_ROWS_PER_DAY) {
    throw reportError(422, 'REPORT_DAY_TOO_LARGE', 'The account catalog is too large for a single report snapshot.');
  }
  return { banners, channels, capturedAt: new Date() };
}

function deliveryStatus(banner, now) {
  if (!banner) return null;
  if ([banner, banner.campaign].some((item) => item?.endDate && new Date(item.endDate) < now)) return 'Ended';
  if (banner.status === 'paused') return 'Paused';
  if (isAdUnitDeliverable(banner, now)) return 'Running';
  if (!banner.campaign || banner.campaign.status !== 'active') return 'Blocked';
  if ([banner, banner.campaign].some((item) => item.startDate && new Date(item.startDate) > now)) return 'Scheduled';
  return 'Unavailable';
}

function compareCatalogRows(a, b) {
  return a.channelName.localeCompare(b.channelName) || a.bannerName.localeCompare(b.bannerName) || a.rowKey.localeCompare(b.rowKey);
}

function buildDailyRows(account, date, catalog, activity) {
  const bannerById = new Map(catalog.banners.map((item) => [String(item._id), item]));
  const channelById = new Map(catalog.channels.map((item) => [String(item._id), item]));
  const accountId = String(account._id);
  const rows = new Map();
  const linkedChannels = new Set();
  const put = (bannerId, channelId, relationship, impressions = 0, clicks = 0, previous = {}) => {
    const banner = bannerById.get(bannerId);
    const channel = channelById.get(channelId);
    const key = rowKey('daily', date, accountId, bannerId, channelId, relationship);
    rows.set(key, {
      rowKey: key,
      periodStart: date, periodEnd: date, accountId, accountName: account.name,
      bannerId, bannerName: banner?.name ?? previous.bannerName
        ?? (relationship === 'No banner linked' ? 'No banner linked' : 'Unknown Banner'),
      crmAdId: banner?.crmAdId ?? previous.crmAdId ?? null,
      clickThroughUrl: banner?.clickUrl ?? null,
      channelId, channelName: channel?.name ?? previous.channelName
        ?? (channelId ? 'Unknown Channel' : relationship === 'Unassigned' ? 'Unassigned' : 'Unattributed'),
      channelKey: channel?.key ?? null,
      channelStatus: channel ? (channel.isActive === false ? 'Inactive' : 'Active') : null,
      bannerStatus: deliveryStatus(banner, catalog.capturedAt),
      bannerStartDate: banner?.startDate ? utcDate(banner.startDate) : null,
      bannerEndDate: banner?.endDate ? utcDate(banner.endDate) : null,
      campaignName: banner?.campaign?.name ?? null,
      relationship,
      catalogCapturedAt: catalog.capturedAt.toISOString(),
      impressions, clicks, ctrRatio: impressions ? clicks / impressions : 0,
      snapshotRevision: previous.snapshotRevision ? previous.snapshotRevision + 1 : 1
    });
    if (rows.size > MAX_ROWS_PER_DAY) {
      throw reportError(422, 'REPORT_DAY_TOO_LARGE', 'This day is too large for a single report snapshot.');
    }
  };
  for (const [bannerId, banner] of bannerById) {
    const assignments = banner.inventories?.length ? banner.inventories : [banner.inventory];
    const channels = [...new Set(assignments.filter(Boolean).map(String))].filter((id) => channelById.has(id));
    if (!channels.length) put(bannerId, null, 'Unassigned');
    for (const channelId of channels) {
      linkedChannels.add(channelId);
      put(bannerId, channelId, 'Linked');
    }
  }
  for (const channelId of channelById.keys()) {
    if (!linkedChannels.has(channelId)) put(null, channelId, 'No banner linked');
  }
  for (const stats of activity) {
    const { bannerId, channelId, impressions, clicks } = stats;
    const prior = rows.get(rowKey('daily', date, accountId, bannerId, channelId));
    put(bannerId, channelId, prior?.relationship ?? (channelId ? 'Historical activity' : 'Unattributed'),
      impressions, clicks, stats);
  }
  return [...rows.values()].sort(compareCatalogRows);
}

async function snapshotRows(account, date, catalog, existing) {
  if (existing?.layoutVersion === 2) {
    const urls = new Map(catalog.banners.map((banner) => [String(banner._id), banner.clickUrl]));
    return existing.rows.map((row) => ({ ...row, clickThroughUrl: urls.get(row.bannerId) ?? null }));
  }
  return buildDailyRows(account, date, catalog, existing?.rows ?? await loadActivity(account, date));
}

async function prepareSnapshots(account, dates, snapshots) {
  const byDate = new Map(snapshots.map((snapshot) => [snapshot.date, snapshot]));
  const catalog = await loadCatalog(account);
  let rowCount = snapshots.reduce((total, snapshot) =>
    total + (snapshot.layoutVersion === REPORT_LAYOUT_VERSION ? snapshot.rowCount : 0), 0);
  const pending = [];
  for (const date of dates) {
    const existing = byDate.get(date);
    const rows = await snapshotRows(account, date, catalog, existing);
    rowCount += rows.length;
    if (rowCount > MAX_ROWS_PER_REQUEST) {
      throw reportError(422, 'REPORT_RANGE_TOO_LARGE', 'Narrow the date range to load this report.');
    }
    pending.push({ date, rows, existing });
  }

  for (const { date, rows, existing } of pending) {
    const _id = String(account._id) + '|' + date;
    const layout = { rows, rowCount: rows.length, layoutVersion: REPORT_LAYOUT_VERSION };
    if (existing) {
      await ReportSnapshot.updateOne({ _id, account: account._id, layoutVersion: existing.layoutVersion ?? { $exists: false } }, { $set: layout });
      continue;
    }
    try {
      await ReportSnapshot.updateOne(
        { _id, account: account._id }, { $setOnInsert: { account: account._id, date, ...layout, generatedAt: new Date() } }, { upsert: true }
      );
    } catch (error) {
      if (error.code !== 11000) throw error;
    }
  }
}

function assembleRows(snapshots, query) {
  const bannerIds = new Set(query.filters.bannerIds);
  const channelIds = new Set(query.filters.channelIds);
  const rows = snapshots.flatMap(({ rows }) => rows).filter((row) =>
    (!bannerIds.size || bannerIds.has(row.bannerId))
    && (!channelIds.size || channelIds.has(row.channelId ?? 'unattributed'))
  );
  if (query.period === 'daily') return rows;

  const periods = new Map();
  for (const row of rows) {
    const { periodStart, periodEnd } = query.period === 'monthly'
      ? { periodStart: query.startDate, periodEnd: query.endDate } : weekBounds(row.periodStart);
    const key = rowKey(query.period, periodStart, row.accountId, row.bannerId, row.channelId, row.relationship);
    const previous = periods.get(key);
    const impressions = (previous?.impressions || 0) + row.impressions;
    const clicks = (previous?.clicks || 0) + row.clicks;
    periods.set(key, {
      ...row, rowKey: key, periodStart, periodEnd,
      impressions, clicks, ctrRatio: impressions ? clicks / impressions : 0,
      snapshotRevision: Math.max(previous?.snapshotRevision || 0, row.snapshotRevision)
    });
  }
  return [...periods.values()];
}

function weekBounds(date) {
  const day = dateTime(date);
  const start = day - ((new Date(day).getUTCDay() + 6) % 7) * DAY;
  return { periodStart: utcDate(start), periodEnd: utcDate(start + 6 * DAY) };
}

async function findSnapshots(account, query) {
  const accountId = String(account._id);
  const match = {
    account: account._id, _id: { $in: query.dates.map((date) => accountId + '|' + date) }
  };
  const metadata = await ReportSnapshot.find(match).select('rowCount').lean();
  if (metadata.reduce((total, snapshot) => total + snapshot.rowCount, 0) > MAX_ROWS_PER_REQUEST) {
    throw reportError(422, 'REPORT_RANGE_TOO_LARGE', 'Narrow the date range to load this report.');
  }
  return ReportSnapshot.find({ ...match, _id: { $in: metadata.map(({ _id }) => _id) } }).sort({ date: 1 }).lean();
}

function summarizeRows(rows) {
  return {
    totals: buildTotals(rows),
    coverage: {
      channels: new Set(rows.map(({ channelId }) => channelId).filter(Boolean)).size,
      banners: new Set(rows.map(({ bannerId }) => bannerId).filter(Boolean)).size
    }
  };
}

function formatReport(account, query, snapshots) {
  const statuses = new Set(query.filters.bannerStatuses);
  const rows = assembleRows(snapshots, query).filter((row) => !statuses.size || statuses.has(row.bannerStatus));
  const order = SORT_ORDERS[query.sortOrder];
  const metricOrder = order ? (a, b) => order.direction *
    (a[order.metric] - b[order.metric] || a[order.secondary] - b[order.secondary]) : null;
  rows.sort((a, b) => a.periodStart.localeCompare(b.periodStart) || metricOrder?.(a, b) || compareCatalogRows(a, b));
  const selected = query.columns && new Set(query.columns);
  const omitted = selected && SELECTABLE_COLUMNS.filter((column) => !selected.has(column));
  const projected = omitted?.length ? rows.map((row) => {
    const values = { ...row };
    for (const key of omitted) delete values[key];
    return values;
  }) : rows;

  return {
    schemaVersion: REPORT_LAYOUT_VERSION, period: query.period, timezone: 'UTC',
    startDate: query.startDate, endDate: query.endDate, accountId: String(account._id), accountName: account.name,
    ...summarizeRows(rows), rowCount: rows.length, rows: projected
  };
}

async function loadReport(account, query) {
  let snapshots = await findSnapshots(account, query);
  const unpreparedDates = () => {
    const ready = new Set(snapshots.filter(({ layoutVersion }) => layoutVersion === REPORT_LAYOUT_VERSION)
      .map(({ date }) => date));
    return query.dates.filter((date) => !ready.has(date));
  };

  let missingDates = unpreparedDates();
  if (missingDates.length && !query.cursor) {
    await prepareSnapshots(account, missingDates, snapshots);
    snapshots = await findSnapshots(account, query);
    missingDates = unpreparedDates();
  }
  if (missingDates.length) {
    throw Object.assign(reportError(409, 'REPORT_NOT_READY', 'Restart the report request without a cursor.'), { missingDates });
  }
  return formatReport(account, query, snapshots);
}

function paginate(report, query, secret) {
  const sign = (offset) => createHmac('sha256', secret)
    .update(JSON.stringify(['report-cursor', report.schemaVersion, report.accountId, report.period, report.startDate,
      report.endDate, query.filters, query.columns, query.sortOrder, query.format, query.limit, offset]))
    .digest('base64url');
  let offset = 0;
  if (query.cursor) {
    const parts = query.cursor.split('.');
    offset = Number(parts[0]);
    const signature = Buffer.from(parts[1] || '');
    const expected = Buffer.from(sign(offset));
    if (parts.length !== 2 || !Number.isSafeInteger(offset) || offset < 1 || offset >= report.rows.length
        || signature.length !== expected.length || !timingSafeEqual(signature, expected)) {
      throw reportError(400, 'INVALID_REPORT_CURSOR', 'The report cursor does not match this request.');
    }
  }
  const rows = report.rows.slice(offset, offset + query.limit);
  const next = offset + rows.length;
  const useSheetFormat = query.format === 'sheet';
  if (useSheetFormat && new Set(report.rows.map(({ rowKey: key }) => key)).size !== report.rows.length) {
    throw reportError(409, 'REPORT_SHEET_ROW_CONFLICT', 'The report has duplicate row keys.');
  }
  return {
    ...report, rows, nextCursor: next < report.rows.length ? next + '.' + sign(next) : null,
    ...(useSheetFormat ? { sheet: formatSheetPage(report, query, offset) } : {})
  };
}

module.exports = { parseReportQuery, loadReport, paginate, reportError, utcDate, DAY };
