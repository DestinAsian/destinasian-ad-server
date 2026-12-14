const { createHash } = require('node:crypto');

const PERIOD_TABS = { daily: 'Daily Detail', weekly: 'Weekly Summary', monthly: 'Monthly Summary' };
const DEFAULT_SORT_ORDER = 'channel';
const SORT_ORDERS = {
  [DEFAULT_SORT_ORDER]: null,
  'impressions-desc': { metric: 'impressions', secondary: 'clicks', direction: -1 },
  'impressions-asc': { metric: 'impressions', secondary: 'clicks', direction: 1 },
  'clicks-desc': { metric: 'clicks', secondary: 'impressions', direction: -1 },
  'clicks-asc': { metric: 'clicks', secondary: 'impressions', direction: 1 }
};
const BANNER_STATUSES = ['Running', 'Scheduled', 'Paused', 'Blocked', 'Ended', 'Unavailable'];

const columns = [
  ['rowKey', 'Row Key', { required: true, hidden: true }],
  ['periodStart', 'Period Start', { required: true }],
  ['periodEnd', 'Period End', { required: true }],
  ['accountId', 'Account ID', { required: true, hidden: true }],
  ['accountName', 'Account', { required: true }],
  ['channelId', 'Channel ID', { required: true, hidden: true }],
  ['channelName', 'Channel'],
  ['bannerId', 'Banner ID', { required: true, hidden: true }],
  ['bannerName', 'Banner Ad'],
  ['crmAdId', 'CRM Ad ID'],
  ['impressions', 'Impressions'],
  ['clicks', 'Clicks'],
  ['ctrRatio', 'CTR', { numberFormat: '0.00%' }],
  ['snapshotRevision', 'Snapshot Revision', { required: true }],
  ['channelKey', 'Channel Key'],
  ['channelStatus', 'Channel Status'],
  ['bannerStatus', 'Banner Status'],
  ['bannerStartDate', 'Banner Start (UTC)'],
  ['bannerEndDate', 'Banner End (UTC)'],
  ['campaignName', 'Campaign'],
  ['relationship', 'Relationship'],
  ['catalogCapturedAt', 'Catalog Captured At (UTC)'],
  ['clickThroughUrl', 'Click-Through URL'],
  ['reportVersion', 'Report Version', { required: true }],
  ['appendedAt', 'Appended At (UTC)', { required: true, source: 'n8n' }]
].map(([key, header, attributes]) => ({ key, header, ...attributes }));

const SELECTABLE_COLUMNS = columns.filter(({ required }) => !required).map(({ key }) => key);
const sourceColumns = columns.slice(0, -2);

function emptyRow(report, selectedColumns) {
  const enabled = (key) => selectedColumns?.includes(key) ?? true;
  return {
    rowKey: [report.period, report.startDate, report.accountId, 'no-report-rows', 'unattributed'].join('|'),
    periodStart: report.startDate, periodEnd: report.endDate, accountId: report.accountId, accountName: report.accountName,
    impressions: enabled('impressions') ? 0 : '', clicks: enabled('clicks') ? 0 : '', ctrRatio: enabled('ctrRatio') ? 0 : '',
    snapshotRevision: 1, relationship: 'No report rows'
  };
}

function formatSheetPage(report, query, offset) {
  const rows = report.rows.length ? report.rows : [emptyRow(report, query.columns)];
  const sourceValues = rows.map((row) => sourceColumns.map(({ key }) => row[key] ?? ''));
  const versionInput = query.sortOrder === DEFAULT_SORT_ORDER
    ? [...sourceValues].sort(([left], [right]) => left.localeCompare(right))
    : [query.sortOrder, sourceValues];
  const reportVersion = createHash('sha256').update(JSON.stringify(versionInput)).digest('hex');
  return {
    columns,
    defaultTab: PERIOD_TABS[report.period],
    reportVersion,
    rowCount: sourceValues.length,
    values: sourceValues.slice(offset, offset + query.limit).map((row) => [...row, reportVersion, ''])
  };
}

module.exports = { PERIOD_TABS, BANNER_STATUSES, DEFAULT_SORT_ORDER, SORT_ORDERS, SELECTABLE_COLUMNS, formatSheetPage };
