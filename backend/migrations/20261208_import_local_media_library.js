require('dotenv').config();
const { createHash } = require('node:crypto');
const { connectDatabase, getMongoUri } = require('../config/database');
const AdUnit = require('../models/AdUnit');
const MediaAsset = require('../models/MediaAsset');
const { parseLegacyImage, storeMediaAsset } = require('../services/mediaLibraryService');

async function fingerprintBanners() {
  const hash = createHash('sha256');
  let count = 0;
  for await (const banner of AdUnit.collection.find().sort({ _id: 1 }).batchSize(8)) {
    hash.update(JSON.stringify(banner));
    count += 1;
  }
  return { count, hash: hash.digest('hex') };
}

async function main() {
  const uri = new URL(getMongoUri());
  const replicaSet = 'adserver-local-rs';
  if (uri.protocol !== 'mongodb:' || uri.hostname !== '127.0.0.1' || uri.port !== '27019'
    || uri.pathname !== '/ad-server-test' || uri.searchParams.get('replicaSet') !== replicaSet) {
    throw new Error('This import requires the local ad-server-test replica set on 127.0.0.1:27019.');
  }

  const connection = await connectDatabase();
  try {
    const topology = await connection.db.admin().command({ hello: 1 });
    if (topology.setName !== replicaSet || !topology.isWritablePrimary) {
      throw new Error('The local replica set is not the writable primary.');
    }
    await MediaAsset.init();
    const before = await fingerprintBanners();
    const banners = AdUnit.find({ imageUrl: { $type: 'string', $ne: '' } })
      .sort({ updatedAt: -1, _id: 1 })
      .select('account name imageUrl')
      .lean()
      .cursor({ batchSize: 8 });
    const totals = { imported: 0, existing: 0, skipped: 0 };

    for await (const banner of banners) {
      const image = parseLegacyImage(banner.imageUrl.trim());
      if (!image || !banner.account) {
        totals.skipped += 1;
        continue;
      }
      const { inserted } = await storeMediaAsset({ account: banner.account, name: banner.name, image });
      totals[inserted ? 'imported' : 'existing'] += 1;
    }

    const after = await fingerprintBanners();
    if (before.hash !== after.hash || before.count !== after.count) {
      throw new Error('Banner data changed during the import. Review concurrent changes before rerunning.');
    }
    console.log(JSON.stringify({ ...totals, bannersVerified: after.count, mediaAssets: await MediaAsset.countDocuments() }));
  } finally {
    await connection.close();
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
