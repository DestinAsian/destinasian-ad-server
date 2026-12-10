const express = require('express');
const mongoose = require('mongoose');
const MediaAsset = require('../models/MediaAsset');
const { protect, requireAccountAccess } = require('../middleware/auth');
const { parseInlineImage, findMediaAsset, storeMediaAsset, fitsUploadLimit, getMediaUsage } = require('../services/mediaLibraryService');
const { applySession, runAtomicMutation } = require('../services/transactionService');

const router = express.Router();
const pageSizes = new Set(['25', '50', '100', 'full']);
const escapeRegex = (value) => value.replace(/[|\\{}()[\]^$+*?.]/g, '\\$&');

router.use(protect, requireAccountAccess);

function validateUploadImage(req, res, next) {
  const { imageUrl } = req.body ?? {};
  const image = typeof imageUrl === 'string' ? parseInlineImage(imageUrl) : null;
  if (!image) return res.status(400).json({ error: 'Choose a valid PNG, JPEG, WebP, or GIF image.' });
  if (!fitsUploadLimit(image)) return res.status(413).json({ error: 'Images must be at most 1 MB, or 10 MB for GIFs.' });
  req.mediaImage = image;
  return next();
}

router.get('/', async (req, res, next) => {
  try {
    const requestedPage = Number(req.query.page ?? 1);
    if (!Number.isSafeInteger(requestedPage) || requestedPage < 1) {
      return res.status(400).json({ error: 'Invalid page.' });
    }
    const pageSizeOption = req.query.pageSize ?? '25';
    if (!pageSizes.has(pageSizeOption)) {
      return res.status(400).json({ error: 'Invalid page size.' });
    }
    const search = String(req.query.search || '').trim().slice(0, 255);
    const filter = { account: req.user.accountId };
    if (req.query.assetId !== undefined) {
      if (!mongoose.isObjectIdOrHexString(req.query.assetId)) {
        return res.status(400).json({ error: 'Invalid image.' });
      }
      filter._id = req.query.assetId;
    }
    if (search) filter.name = new RegExp(escapeRegex(search), 'i');
    const assetsQuery = MediaAsset.find(filter)
      .select('_id name mimeType externalUrl')
      .sort({ createdAt: -1, _id: -1 })
      .lean();
    if (pageSizeOption === 'full') {
      const assets = await assetsQuery;
      return res.json({ assets, page: 1, totalPages: assets.length ? 1 : 0, hasMore: false });
    }

    const pageSize = Number(pageSizeOption);
    const totalPages = Math.ceil(await MediaAsset.countDocuments(filter) / pageSize);
    const page = Math.min(requestedPage, Math.max(1, totalPages));
    const assets = await assetsQuery.skip((page - 1) * pageSize).limit(pageSize);
    return res.json({ assets, page, totalPages, hasMore: page < totalPages });
  } catch (error) {
    return next(error);
  }
});

router.post('/check-duplicate', validateUploadImage, async (req, res, next) => {
  try {
    const asset = await findMediaAsset({ account: req.user.accountId, image: req.mediaImage });
    return res.json({ asset });
  } catch (error) {
    return next(error);
  }
});

router.post('/', validateUploadImage, async (req, res, next) => {
  try {
    const { name, rejectDuplicate } = req.body;
    const { asset, inserted } = await storeMediaAsset({
      account: req.user.accountId,
      name,
      image: req.mediaImage
    });
    if (!inserted && rejectDuplicate === true) {
      return res.status(409).json({ error: 'This image is already in Media Library.', asset });
    }
    return res.status(inserted ? 201 : 200).json(asset);
  } catch (error) {
    return next(error);
  }
});

router.get('/:id/usage', async (req, res, next) => {
  try {
    if (!mongoose.isObjectIdOrHexString(req.params.id)) return res.sendStatus(404);
    const asset = await MediaAsset.findOne({ _id: req.params.id, account: req.user.accountId })
      .select('account externalUrl +digest').lean();
    if (!asset) return res.sendStatus(404);

    res.set('Cache-Control', 'private, no-store');
    return res.json(await getMediaUsage(asset));
  } catch (error) {
    return next(error);
  }
});

router.delete('/:id', async (req, res, next) => {
  try {
    if (!mongoose.isObjectIdOrHexString(req.params.id)) return res.sendStatus(404);
    const filter = { _id: req.params.id, account: req.user.accountId };
    const result = await runAtomicMutation(async (session) => {
      const asset = await applySession(MediaAsset.findOne(filter)
        .select('account externalUrl +digest').lean(), session);
      if (!asset) return { status: 404 };

      const usage = await getMediaUsage(asset, session);
      if (!usage.canDelete) return { status: 409, usage };

      await MediaAsset.deleteOne(filter, { session });
      return { status: 204 };
    }, { requireTransaction: true });

    if (result.status === 409) {
      return res.status(409).json({ error: 'This image is still used by a banner ad.', usage: result.usage });
    }
    return res.sendStatus(result.status);
  } catch (error) {
    return next(error);
  }
});

router.get('/:id/:representation(preview)?', async (req, res, next) => {
  try {
    if (!mongoose.isObjectIdOrHexString(req.params.id)) return res.sendStatus(404);
    const asset = await MediaAsset.findOne({ _id: req.params.id, account: req.user.accountId }).select('+data');
    if (!asset) return res.sendStatus(404);

    res.set('Cache-Control', 'private, no-store');
    if (req.params.representation === 'preview') {
      if (!asset.data || !asset.mimeType) return res.sendStatus(404);
      return res.type(asset.mimeType).send(Buffer.from(asset.data));
    }
    return res.json({
      imageUrl: asset.externalUrl || `data:${asset.mimeType};base64,${asset.data.toString('base64')}`
    });
  } catch (error) {
    return next(error);
  }
});

module.exports = router;
