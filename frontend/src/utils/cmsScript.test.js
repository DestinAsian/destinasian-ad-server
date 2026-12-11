import { buildCmsScriptTag } from './cmsScript';

test.each([
  ['https://ads-staging.destinasian.com/api', 'https://admin-staging.destinasian.com', '', 'https://ads-staging.destinasian.com/ad-client.js'],
  ['https://delivery.destinasian.com/api/', 'https://adserver.destinasian.com', '', 'https://delivery.destinasian.com/ad-client.js'],
  ['/api', 'http://localhost:3001', '', 'http://localhost:3001/api/ad-client.js'],
  ['/api', 'https://admin-staging.destinasian.com', '', 'https://admin-staging.destinasian.com/api/ad-client.js'],
  ['https://admin-staging.destinasian.com/api', 'https://admin-staging.destinasian.com', '', 'https://admin-staging.destinasian.com/api/ad-client.js'],
  ['/api', 'https://admin.example.com', 'https://delivery.example.com/', 'https://delivery.example.com/ad-client.js'],
  ['/api', 'https://admin.example.com', 'https://delivery.example.com/prefix', 'https://delivery.example.com/prefix/ad-client.js'],
])('CMS SDK uses the correct environment: %s', (api, origin, delivery, source) => {
  expect(buildCmsScriptTag(api, origin, delivery)).toBe(`<script src="${source}"></script>`);
});

test.each([
  ['javascript:alert(1)', 'https://admin.example.com', ''],
  ['https://user:secret@example.com/api', 'https://admin.example.com', ''],
  ['https://example.com/api?token=secret', 'https://admin.example.com', ''],
  ['/unknown', 'https://admin.example.com', ''],
  ['/api', 'https://admin.example.com', 'not a url'],
  ['/api', 'https://admin.example.com', 'file:///tmp'],
])('invalid CMS configuration fails closed: %s', (api, origin, delivery) => {
  expect(buildCmsScriptTag(api, origin, delivery)).toBeNull();
});
