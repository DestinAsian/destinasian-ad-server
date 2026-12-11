const { createHash } = require('node:crypto');
const MediaAsset = require('../models/MediaAsset');
const AdUnit = require('../models/AdUnit');
const Inventory = require('../models/Inventory');
const { applySession } = require('./transactionService');

const MB = 1024 * 1024;
const imageSignatures = {
  'image/png': (bytes) => bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')),
  'image/jpeg': (bytes) => bytes.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex')),
  'image/webp': (bytes) => bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP',
  'image/gif': (bytes) => ['GIF87a', 'GIF89a'].includes(bytes.toString('ascii', 0, 6))
};

function parseInlineImage(value, detectMimeType = false) {
  const match = /^data:(image\/[a-z0-9.+-]+);base64,([a-z0-9+/]+={0,2})$/i.exec(value);
  if (!match) return null;
  const data = Buffer.from(match[2], 'base64');
  const declaredType = match[1].toLowerCase();
  const mimeType = detectMimeType
    ? Object.keys(imageSignatures).find((type) => imageSignatures[type](data))
    : (imageSignatures[declaredType]?.(data) ? declaredType : null);
  return mimeType ? { mimeType, data } : null;
}

function parseLegacyImage(value) {
  const inlineImage = parseInlineImage(value, true);
  if (inlineImage) return inlineImage;
  try {
    const url = new URL(value);
    if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password) {
      return { externalUrl: value };
    }
  } catch {
    // A malformed value is skipped by the import and remains on the original banner.
  }
  return null;
}

function imageDigest(image) {
  return createHash('sha256')
    .update(image.mimeType || 'external-url')
    .update('\0')
    .update(image.data || image.externalUrl)
    .digest('hex');
}

function findMediaAsset({ account, image }) {
  return MediaAsset.findOne({ account, digest: imageDigest(image) })
    .select('_id name mimeType externalUrl')
    .lean();
}

async function storeMediaAsset({ account, name, image }) {
  const digest = imageDigest(image);
  const filter = { account, digest };
  const now = new Date();
  const fields = {
    ...filter,
    name: String(name || '').trim().slice(0, 255) || 'Untitled image',
    ...image,
    createdAt: now,
    updatedAt: now
  };

  try {
    const result = await MediaAsset.findOneAndUpdate(filter, { $setOnInsert: fields }, {
      upsert: true,
      new: true,
      includeResultMetadata: true,
      timestamps: false,
      projection: '_id name mimeType externalUrl'
    });
    return { asset: result.value, inserted: !result.lastErrorObject.updatedExisting };
  } catch (error) {
    if (error.code !== 11000) throw error;
    const asset = await MediaAsset.findOne(filter).select('_id name mimeType externalUrl');
    if (!asset) throw error;
    return { asset, inserted: false };
  }
}

async function guardMediaUsage({ account, imageUrl, session }) {
  if (!session || typeof imageUrl !== 'string' || !imageUrl) return;
  const image = parseLegacyImage(imageUrl);
  if (!image) return;

  // A concurrent delete must conflict with a banner save that uses this asset.
  await MediaAsset.updateOne(
    { account, digest: imageDigest(image) },
    { $inc: { usageRevision: 1 } },
    { session, timestamps: false }
  );
}

async function getMediaUsage(asset, session) {
  const { account, digest, externalUrl } = asset;
  const banners = [];
  const channelIds = new Set();
  const query = AdUnit.find({ account, imageUrl: externalUrl || /^data:/i })
    .select('_id name inventory inventories imageUrl')
    .lean();

  for await (const banner of applySession(query, session).cursor({ batchSize: 4 })) {
    if (!externalUrl) {
      const image = parseInlineImage(banner.imageUrl, true);
      if (!image || imageDigest(image) !== digest) continue;
    }

    banners.push({ _id: banner._id, name: banner.name });
    for (const channelId of [banner.inventory, ...(banner.inventories || [])]) {
      if (channelId) channelIds.add(String(channelId));
    }
  }

  const channels = channelIds.size
    ? await applySession(Inventory.find({ account, _id: { $in: [...channelIds] } })
      .select('_id name').sort({ name: 1, _id: 1 }).lean(), session)
    : [];
  banners.sort((a, b) => a.name.localeCompare(b.name));
  return { banners, channels, canDelete: banners.length === 0 };
}

function fitsUploadLimit({ mimeType, data }) {
  return data.length <= (mimeType === 'image/gif' ? 10 * MB : MB);
}

module.exports = { parseInlineImage, parseLegacyImage, imageDigest, findMediaAsset, storeMediaAsset, fitsUploadLimit, getMediaUsage, guardMediaUsage };
