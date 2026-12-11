const fs = require('node:fs');
const path = require('node:path');
const dotenv = require('dotenv');
const { MongoClient, ObjectId } = require('mongoose').mongo;
const { parseLegacyImage, imageDigest } = require('../services/mediaLibraryService');

const localTarget = '127.0.0.1:27019/ad-server-test';
const localReplicaSet = 'adserver-local-rs';

class ConfigurationError extends Error {}

function createClient(environment) {
  const isLocal = environment === 'local';
  const localConfig = isLocal
    ? dotenv.parse(fs.readFileSync(path.join(__dirname, '..', '.env')))
    : {};
  const uri = isLocal
    ? localConfig.MONGO_URI || localConfig.MONGODB_URI
    : process.env.MEDIA_BACKFILL_STAGING_URI;
  const expectedTarget = isLocal ? localTarget : process.env.MEDIA_BACKFILL_STAGING_TARGET;
  if (!uri || !expectedTarget) {
    throw new ConfigurationError(isLocal
      ? 'Configure the local replica set in backend/.env.'
      : 'Set MEDIA_BACKFILL_STAGING_URI and MEDIA_BACKFILL_STAGING_TARGET for the verified staging database.');
  }

  const client = new MongoClient(uri, { retryWrites: false, serverSelectionTimeoutMS: 8000 });
  const { hosts, srvHost, dbName, replicaSet } = client.options;
  const target = `${srvHost || hosts.map(String).sort().join(',')}/${dbName}`;

  if (target !== expectedTarget || (isLocal && replicaSet !== localReplicaSet)
    || (!isLocal && (target === localTarget || replicaSet === localReplicaSet))) {
    throw new ConfigurationError('The MongoDB target does not match the selected environment.');
  }
  return client;
}

function bannerCounts() {
  return {
    bannersScanned: 0,
    newAssets: 0,
    duplicates: 0,
    skipped: 0,
    duplicateReasons: { alreadyInLibrary: 0, repeatedAmongBanners: 0 },
    skippedReasons: { missingImage: 0, unsupportedImage: 0, missingOrInvalidAccount: 0, unknownAccount: 0 }
  };
}

async function planBackfill(accounts, mediaAssets, banners) {
  const knownAccounts = new Map();
  for await (const { _id, name } of accounts) {
    const accountId = String(_id);
    knownAccounts.set(accountId, {
      result: { accountId, account: name, ...bannerCounts() },
      storedDigests: new Set(),
      pendingDigests: new Set()
    });
  }

  for await (const { account, digest } of mediaAssets) {
    if (account instanceof ObjectId && typeof digest === 'string') {
      knownAccounts.get(String(account))?.storedDigests.add(digest);
    }
  }

  const unassigned = { accountId: null, account: 'Unassigned', ...bannerCounts() };
  for await (const { account, imageUrl } of banners) {
    const hasAccount = account instanceof ObjectId;
    const bucket = hasAccount ? knownAccounts.get(String(account)) : undefined;
    if (!bucket) {
      unassigned.bannersScanned += 1;
      unassigned.skipped += 1;
      unassigned.skippedReasons[hasAccount ? 'unknownAccount' : 'missingOrInvalidAccount'] += 1;
      continue;
    }

    const { result, storedDigests, pendingDigests } = bucket;
    result.bannersScanned += 1;
    const imageValue = typeof imageUrl === 'string' ? imageUrl.trim() : imageUrl;
    if (imageValue == null || imageValue === '') {
      result.skipped += 1;
      result.skippedReasons.missingImage += 1;
      continue;
    }

    const image = typeof imageValue === 'string' ? parseLegacyImage(imageValue) : null;
    if (!image) {
      result.skipped += 1;
      result.skippedReasons.unsupportedImage += 1;
      continue;
    }

    const digest = imageDigest(image);
    if (storedDigests.has(digest)) {
      result.duplicates += 1;
      result.duplicateReasons.alreadyInLibrary += 1;
    } else if (pendingDigests.has(digest)) {
      result.duplicates += 1;
      result.duplicateReasons.repeatedAmongBanners += 1;
    } else {
      result.newAssets += 1;
      pendingDigests.add(digest);
    }
  }

  return {
    accounts: [...knownAccounts.values()].map(({ result }) => result),
    unassigned
  };
}

async function main(args) {
  const [target, dryRun] = args;
  if (!['--local', '--staging'].includes(target)
    || (dryRun !== undefined && dryRun !== '--dry-run') || args.length > 2) {
    throw new ConfigurationError('Usage: node backend/migrations/20261211_backfill_staging_media_library.js (--local | --staging) [--dry-run]');
  }

  const environment = target.slice(2);
  const client = createClient(environment);
  try {
    // Use the native driver so connecting never initializes models or creates indexes.
    const db = (await client.connect()).db();
    if (environment === 'local') {
      const { setName } = await db.admin().command({ hello: 1 });
      if (setName !== localReplicaSet) {
        throw new ConfigurationError('The server did not identify itself as the local replica set.');
      }
    }
    const accounts = db.collection('accounts').find({}, { projection: { name: 1 } })
      .sort({ name: 1, _id: 1 });
    const mediaAssets = db.collection('mediaassets').find({}, { projection: { _id: 0, account: 1, digest: 1 } });
    const banners = db.collection('adunits').find({}, { projection: { _id: 0, account: 1, imageUrl: 1 }, batchSize: 8 });
    const report = await planBackfill(accounts, mediaAssets, banners);
    console.log(JSON.stringify({ mode: 'dry-run', environment, ...report }, null, 2));
  } finally {
    await client.close();
  }
}

if (require.main === module) {
  main(process.argv.slice(2)).catch((error) => {
    const message = error instanceof ConfigurationError ? error.message : error.name;
    console.error(`Media backfill dry run failed: ${message}`);
    process.exitCode = 1;
  });
}

module.exports = { planBackfill };
