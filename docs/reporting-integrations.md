# Reporting API for n8n

Open **Reporting Integrations** from the owner menu. Select an account and generate an API token with Owner 2FA. Save the token in an n8n **Bearer Auth** credential. Addy displays it once, stores its hash, and enforces its 90-day expiration. Revocation takes effect on the next request.

## API URL

The page builds the API URL from the dashboard origin and the selected account. The prefix `/api/v1/reports/accounts/` is the same in each environment.

| Environment | API URL for the example account |
| --- | --- |
| Local | `http://localhost:3001/api/v1/reports/accounts/6a549e0dc4fbcb19f745d900/performance` |
| Staging | `https://admin-staging.destinasian.com/api/v1/reports/accounts/6a549e0dc4fbcb19f745d900/performance` |

Use the URL and token issued for the actual staging account when running hosted n8n. A local token and the local hostname belong to the development environment. The `test` deploy job targets staging. The legacy path `/api/v1/reports/performance` still derives its account from the token.

```http
GET /api/v1/reports/accounts/6a549e0dc4fbcb19f745d900/performance?format=sheet&period=daily&startDate=2026-09-25&endDate=2026-09-25&limit=250
Authorization: Bearer <reporting-token>
```

## Filters and periods

| Parameter | Behavior |
| --- | --- |
| `period=daily` | Up to 31 completed days |
| `period=weekly` | Up to 12 complete Monday–Sunday weeks |
| `period=monthly` | One complete UTC calendar month |
| `startDate`, `endDate` | Inclusive UTC dates in YYYY-MM-DD format |
| `channelId`, `channelIds` | One ID or a comma-separated list. Use `unattributed` for rows without a recorded channel ID. |
| `bannerId`, `bannerIds` | One ID or a comma-separated list |
| `bannerStatuses` | Comma-separated Running, Scheduled, Paused, Blocked, Ended, Unavailable. Weekly and monthly filtering uses the aggregated row status. |
| `sortBy` | `channel` by default. Also `impressions-desc`, `impressions-asc`, `clicks-desc`, `clicks-asc`. Sorting applies within each period. |
| `columns` | Optional comma-separated keys. Omitting it returns all columns. Sending `columns=` keeps only the required fields. The Sheets headers remain in the same order, and omitted cells are blank. |
| `format` | `json` by default. `sheet` adds the 25-column payload for n8n. |
| `limit`, `cursor` | Page size 1–1000, default 250. Send `nextCursor` as `cursor` with the same selection until it is `null`. |

Values within one filter category are combined with OR. Channel, banner, and status categories are combined with AND. Missing filters include all matching account data. Totals, coverage, and `rowCount` cover the full filtered report before pagination and column selection.

On the first request, Addy prepares missing daily snapshots from the account's tracking rollups and catalog. Subsequent pages use those same snapshots. When the API returns `REPORT_NOT_READY`, start again without a cursor. Historical counts stay with their recorded channel. Empty channels, unassigned banners, and linked banners without activity are included. Historical rows retain their IDs and counts when catalog details are unavailable.

## Google Sheets column order

With `format=sheet`, each response includes `sheet.columns` for the column metadata and `sheet.values` for this page's rows. The following columns use the same header, order, and value conventions as the original direct export.

| # | Header | Key | Behavior |
| --- | --- | --- | --- |
| 1 | Row Key | `rowKey` | Required. Hidden in the sheet. |
| 2 | Period Start | `periodStart` | Required. UTC date. |
| 3 | Period End | `periodEnd` | Required. UTC date. |
| 4 | Account ID | `accountId` | Required. Hidden in the sheet. |
| 5 | Account | `accountName` | Required. |
| 6 | Channel ID | `channelId` | Required column. Hidden in the sheet. |
| 7 | Channel | `channelName` | Selectable. |
| 8 | Banner ID | `bannerId` | Required column. Hidden in the sheet. |
| 9 | Banner Ad | `bannerName` | Selectable. |
| 10 | CRM Ad ID | `crmAdId` | Selectable. Text preserves leading zeroes. |
| 11 | Impressions | `impressions` | Selectable. Number. |
| 12 | Clicks | `clicks` | Selectable. Number. |
| 13 | CTR | `ctrRatio` | Selectable. Numeric ratio with percentage formatting. |
| 14 | Snapshot Revision | `snapshotRevision` | Required. |
| 15 | Channel Key | `channelKey` | Selectable. |
| 16 | Channel Status | `channelStatus` | Selectable. |
| 17 | Banner Status | `bannerStatus` | Selectable. |
| 18 | Banner Start (UTC) | `bannerStartDate` | Selectable. |
| 19 | Banner End (UTC) | `bannerEndDate` | Selectable. |
| 20 | Campaign | `campaignName` | Selectable. |
| 21 | Relationship | `relationship` | Selectable. |
| 22 | Catalog Captured At (UTC) | `catalogCapturedAt` | Selectable. |
| 23 | Click-Through URL | `clickThroughUrl` | Selectable. Blank when no destination was recorded. |
| 24 | Report Version | `reportVersion` | Required. Computed for the entire filtered report using the original SHA-256 input. |
| 25 | Appended At (UTC) | `appendedAt` | Required column. Returned blank for n8n to replace at append time. |

`sheet.defaultTab` uses the original period names **Daily Detail**, **Weekly Summary**, and **Monthly Summary**. n8n can choose its own destination tab. If a selection has no report rows, `rowCount` is zero and `sheet.values` contains the original **No report rows** marker. In that case `sheet.rowCount` is one.

## n8n delivery

1. Read the account URL with **HTTP Request** and a Bearer credential. Pass `format=sheet` and the period filters. Paginate by updating the query parameter `cursor` from `$response.body.nextCursor` and stop when it is `null`.
2. Read `sheet.columns[].header` and combine `sheet.values` from all pages. Preserve the column order and numeric types. Hide the columns marked `hidden` and format CTR as a percentage.
3. Verify the destination headers and account before appending after the existing rows. Use **Report Version + Row Key** to skip previously written rows. Set one UTC **Appended At** timestamp for the version when appending, and reuse the stored timestamp if retrying a partially written version. Leave existing rows intact.

Addy supplies the report and version. n8n controls the Google credentials, target workbook, destination tab, schedule, and append step. Direct Google Sheets export remains available in the local `new-design-test` commit.
