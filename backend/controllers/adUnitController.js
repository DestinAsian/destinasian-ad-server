const mongoose = require('mongoose');
const { randomUUID } = require('crypto');
const AdUnit = require('../models/AdUnit');
const Campaign = require('../models/Campaign');
const Inventory = require('../models/Inventory');
const Impression = require('../models/Impression');
const Click = require('../models/Click');
const { getTableStatsByIds } = require('../services/tableStatsService');
const {
  applyAdUnitSummaryProjection,
  getImageCreativeIdSet,
  isAdUnitSummaryView
} = require('../services/adUnitSummaryService');
const { isCampaignDeliverable } = require('../services/deliveryEligibilityService');
const { assignCrmAdIdToAdUnit } = require('../utils/crmAdIdAssignment');
const { applySession, runAtomicMutation } = require('../services/transactionService');
const { guardMediaUsage } = require('../services/mediaLibraryService');
const { pickFields, adUnitUpdateFields, duplicateKeyMessage } = require('../utils/mutationPayload');
const { resolveServingInventory } = require('../services/servingInventoryService');
const { getLegacyServingAccountId } = require('../config/stagingPublicAds');
const { assertExpectedRevision, scopedRevisionFilter } = require('../utils/mutationGuards');

const toObjectIdString = (value) => {
  if (!value) {
    return null;
  }

  if (typeof value === 'object' && value !== null) {
    if (value._id) return toObjectIdString(value._id);
    if (value.id) return toObjectIdString(value.id);
  }

  const stringValue = String(value).trim();
  return mongoose.Types.ObjectId.isValid(stringValue) ? stringValue : null;
};

const normalizeString = (value) => {
  if (typeof value !== 'string') {
    return null;
  }

  const trimmed = value.trim();
  return trimmed || null;
};

const getImageMimeType = (value) => {
  if (typeof value !== 'string') return null;
  const match = value.match(/^data:([^;,]+);base64,/i);
  return match ? match[1].toLowerCase() : null;
};

const parseDateInput = (value) => {
  if (value === undefined) {
    return { provided: false, value: null, error: null };
  }

  if (value === null || value === '') {
    return { provided: true, value: null, error: 'Date is required' };
  }

  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    return { provided: true, value: null, error: 'Invalid date format' };
  }

  return { provided: true, value: parsed, error: null };
};

exports.isCampaignDeliverable = isCampaignDeliverable;

const escapeRegExp = (value) => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const ensureUniqueAdUnitName = async ({ accountId, campaignId, name, excludeAdUnitId, session = null }) => {
  const normalizedName = String(name || '').trim();
  if (!normalizedName) return;

  const duplicateFilter = {
    account: accountId,
    campaign: campaignId,
    name: new RegExp(`^${escapeRegExp(normalizedName)}$`, 'i')
  };

  if (excludeAdUnitId) {
    duplicateFilter._id = { $ne: excludeAdUnitId };
  }

  const duplicateExists = await applySession(AdUnit.exists(duplicateFilter), session);
  if (duplicateExists) {
    const error = new Error('An Ad Unit with this name already exists in the selected Campaign');
    error.statusCode = 409;
    throw error;
  }
};

exports.ensureUniqueAdUnitName = ensureUniqueAdUnitName;

const normalizeInventoryInputList = (payload = {}) => {
  const ids = [];
  const aliases = [];

  const pushValue = (value) => {
    if (value === null || value === undefined || value === '') return;

    const objectId = toObjectIdString(value);
    if (objectId) {
      ids.push(objectId);
      return;
    }

    const normalized = normalizeString(value);
    if (normalized) {
      aliases.push(normalized);
    }
  };

  const pushList = (list) => {
    if (!Array.isArray(list)) return;
    list.forEach((item) => pushValue(item));
  };

  pushList(payload.inventoryIds);
  pushList(payload.inventories);
  pushValue(payload.inventory);
  pushValue(payload.inventoryId);
  pushValue(payload.inventoryGroupId);
  pushValue(payload.inventory_group_id);
  pushValue(payload.inventoryGroup);

  return {
    idList: [...new Set(ids)],
    aliasList: [...new Set(aliases)]
  };
};

const resolveInventoryDocs = async ({ accountId, payload = {} }) => {
  const { idList, aliasList } = normalizeInventoryInputList(payload);
  if (idList.length === 0 && aliasList.length === 0) {
    return [];
  }

  const aliasKeyList = aliasList.map((value) => value.toLowerCase());
  const match = {
    account: accountId
  };

  const orConditions = [];
  if (idList.length > 0) {
    orConditions.push({
      _id: { $in: idList.map((id) => new mongoose.Types.ObjectId(id)) }
    });
  }
  if (aliasList.length > 0) {
    orConditions.push({ key: { $in: aliasKeyList } });
    orConditions.push({ name: { $in: aliasList } });
    orConditions.push({ groupName: { $in: aliasList } });
  }

  if (orConditions.length > 0) {
    match.$or = orConditions;
  }

  const inventories = await Inventory.find(match);
  const inventoryById = new Map(inventories.map((inventory) => [inventory._id.toString(), inventory]));
  const inventoryByKey = new Map(inventories.map((inventory) => [inventory.key, inventory]));
  const inventoryByName = new Map(inventories.map((inventory) => [inventory.name, inventory]));
  const inventoryByGroupName = new Map(
    inventories
      .filter((inventory) => normalizeString(inventory.groupName))
      .map((inventory) => [inventory.groupName, inventory])
  );

  const resolved = [];
  const seen = new Set();
  const unresolved = [];

  idList.forEach((id) => {
    const inventory = inventoryById.get(id);
    if (!inventory) {
      unresolved.push(id);
      return;
    }
    if (!seen.has(inventory._id.toString())) {
      seen.add(inventory._id.toString());
      resolved.push(inventory);
    }
  });

  aliasList.forEach((alias) => {
    const inventory = inventoryByKey.get(alias.toLowerCase()) || inventoryByName.get(alias) || inventoryByGroupName.get(alias);
    if (!inventory) {
      unresolved.push(alias);
      return;
    }
    if (!seen.has(inventory._id.toString())) {
      seen.add(inventory._id.toString());
      resolved.push(inventory);
    }
  });

  if (unresolved.length > 0) {
    const error = new Error(`Inventory not found: ${unresolved.join(', ')}`);
    error.statusCode = 404;
    throw error;
  }

  return resolved;
};

const getInventoryAssignmentUpdate = (inventoryDocs = []) => {
  if (!Array.isArray(inventoryDocs) || inventoryDocs.length === 0) {
    return {
      inventory: null,
      inventories: [],
      clearCrmAssignment: true
    };
  }

  return {
    inventory: inventoryDocs[0]._id,
    inventories: inventoryDocs.map((inventoryDoc) => inventoryDoc._id),
    clearCrmAssignment: false
  };
};

exports.getInventoryAssignmentUpdate = getInventoryAssignmentUpdate;

const resolveInventoryFilterIds = async ({ accountId, query = {} }) => {
  const payload = {
    inventoryIds: query.inventoryIds,
    inventories: query.inventories,
    inventory: query.inventory || query.inventoryId,
    inventoryGroup: query.inventoryGroup || query.groupName,
    inventoryGroupId: query.inventoryGroupId,
    inventory_group_id: query.inventory_group_id
  };

  const { idList, aliasList } = normalizeInventoryInputList(payload);
  if (idList.length === 0 && aliasList.length === 0) {
    return null;
  }

  const inventories = await resolveInventoryDocs({ accountId, payload });
  return inventories.map((inventory) => inventory._id);
};

const normalizeAdUnitInventories = (adUnit) => {
  const inventoryIds = [];
  if (Array.isArray(adUnit.inventories)) {
    adUnit.inventories.forEach((inventoryId) => {
      const normalized = toObjectIdString(inventoryId);
      if (normalized) {
        inventoryIds.push(normalized);
      }
    });
  }

  if (inventoryIds.length === 0 && adUnit.inventory) {
    const normalizedLegacy = toObjectIdString(adUnit.inventory);
    if (normalizedLegacy) {
      inventoryIds.push(normalizedLegacy);
    }
  }

  return [...new Set(inventoryIds)];
};

/**
 * Calculate ad unit stats from tracking data
 */
const calculateAdUnitStats = async (adUnitId) => {
  try {
    const impressionCount = await Impression.countDocuments({ adUnit: adUnitId });
    const clickCount = await Click.countDocuments({ adUnit: adUnitId });
    return {
      impressions: impressionCount,
      clicks: clickCount,
      ctr: impressionCount > 0 ? ((clickCount / impressionCount) * 100).toFixed(2) : 0
    };
  } catch (error) {
    console.error(`Error calculating stats for ad unit ${adUnitId}:`, error);
    return { impressions: 0, clicks: 0, ctr: 0 };
  }
};

const validateDateWindowForCreate = (payload = {}) => {
  const startDate = parseDateInput(payload.startDate);
  const endDate = parseDateInput(payload.endDate);
  const now = new Date();
  const oldStartCutoff = new Date(now.getTime() - 24 * 60 * 60 * 1000);

  if (!endDate.provided || !endDate.value) {
    return { valid: false, statusCode: 400, error: 'End date is required' };
  }

  if (startDate.provided && startDate.error) {
    return { valid: false, statusCode: 400, error: 'Invalid start date' };
  }

  if (startDate.value && startDate.value < oldStartCutoff) {
    return { valid: false, statusCode: 400, error: 'Start date cannot be more than 1 day in the past for new ad units' };
  }

  const normalizedStartDate = (!startDate.value || startDate.value < now)
    ? now
    : startDate.value;

  if (endDate.value <= normalizedStartDate) {
    return { valid: false, statusCode: 400, error: 'End date must be after start date' };
  }

  return { valid: true, startDate: normalizedStartDate, endDate: endDate.value };
};

const validateDateWindowForUpdate = ({ payload = {}, adUnit }) => {
  const nextStart = parseDateInput(payload.startDate);
  const nextEnd = parseDateInput(payload.endDate);

  if (nextStart.error) {
    return { valid: false, statusCode: 400, error: 'Invalid start date' };
  }

  if (nextEnd.error) {
    return { valid: false, statusCode: 400, error: 'Invalid end date' };
  }

  if (adUnit.status === 'active' && nextStart.provided && nextStart.value) {
    const isChanged = new Date(adUnit.startDate).getTime() !== nextStart.value.getTime();
    if (isChanged) {
      return {
        valid: false,
        statusCode: 400,
        error: 'Active ad units cannot change start date. Pause the ad unit first.'
      };
    }
  }

  const effectiveStart = nextStart.provided ? nextStart.value : adUnit.startDate;
  const effectiveEnd = nextEnd.provided ? nextEnd.value : adUnit.endDate;

  if (!effectiveStart || !effectiveEnd) {
    return { valid: false, statusCode: 400, error: 'Start date and end date are required' };
  }

  if (new Date(effectiveEnd).getTime() <= new Date(effectiveStart).getTime()) {
    return { valid: false, statusCode: 400, error: 'End date must be after start date' };
  }

  return { valid: true, startDate: effectiveStart, endDate: effectiveEnd };
};

const linkCreatedAdUnitToCampaign = async ({ adUnit, campaignId, accountId, session = null }) => {
  let linkedCampaign;

  try {
    const query = Campaign.findOneAndUpdate(
      {
        _id: campaignId,
        account: accountId
      },
      {
        $addToSet: { adUnits: adUnit._id }
      }
    );
    linkedCampaign = await applySession(query, session);
  } catch (error) {
    if (!session) {
      await AdUnit.findByIdAndDelete(adUnit._id);
    }
    throw error;
  }

  if (!linkedCampaign) {
    if (!session) {
      await AdUnit.findByIdAndDelete(adUnit._id);
    }
    return false;
  }

  return true;
};

exports.linkCreatedAdUnitToCampaign = linkCreatedAdUnitToCampaign;

exports.createAdUnit = async (req, res) => {
  try {
    const { name, description, campaign, imageUrl, altText, htmlCreative, iframeUrl, clickUrl, width, aspectRatio } = req.body;
    if (altText !== undefined && typeof altText !== 'string') {
      return res.status(400).json({ error: 'Alt text must be text.' });
    }
    const dateValidation = validateDateWindowForCreate(req.body);
    if (!dateValidation.valid) {
      return res.status(dateValidation.statusCode).json({ error: dateValidation.error });
    }

    const campaignId = toObjectIdString(campaign);
    if (campaign !== undefined && !campaignId) {
      return res.status(400).json({ error: 'Invalid Campaign ID' });
    }

    const inventoryDocs = await resolveInventoryDocs({
      accountId: req.user.accountId,
      payload: req.body
    });

    if (inventoryDocs.length === 0) {
      return res.status(400).json({ error: 'At least one inventory is required' });
    }

    const adCode = `ad-${randomUUID()}`;
    const adUnit = await runAtomicMutation(async (session) => {
      let campaignDoc;
      if (campaignId) {
        campaignDoc = await applySession(Campaign.findById(campaignId), session);
        if (!campaignDoc) {
          throw Object.assign(new Error('Campaign not found'), { statusCode: 404 });
        }
        if (String(campaignDoc.account) !== String(req.user.accountId)) {
          throw Object.assign(new Error('Not authorized to use this campaign'), { statusCode: 403 });
        }
        if (campaignDoc.managedByBanner) {
          throw Object.assign(new Error('Create this Ad Unit without an existing Campaign.'), { statusCode: 409 });
        }
        await ensureUniqueAdUnitName({
          accountId: req.user.accountId,
          campaignId: campaignDoc._id,
          name,
          session
        });
      } else {
        // New banners own their schedule. The internal record keeps the
        // existing delivery, tracking and CRM references intact.
        campaignDoc = new Campaign({
          user: req.user.id,
          account: req.user.accountId,
          name: `Banner ${adCode}`,
          startDate: new Date(0),
          managedByBanner: true
        });
        await campaignDoc.save({ session });
      }

      const adUnit = new AdUnit({
        user: req.user.id,
        account: req.user.accountId,
        name,
        description,
        campaign: campaignDoc._id,
        inventory: inventoryDocs[0]._id,
        inventories: inventoryDocs.map((inventoryDoc) => inventoryDoc._id),
        startDate: dateValidation.startDate,
        endDate: dateValidation.endDate,
        adCode,
        imageUrl,
        altText,
        htmlCreative,
        iframeUrl,
        clickUrl,
        width: width || '100%',
        aspectRatio
      });
      await assignCrmAdIdToAdUnit(adUnit, { campaignDoc, session });
      await guardMediaUsage({ account: req.user.accountId, imageUrl: adUnit.imageUrl, session });
      await adUnit.save({ session });

      const campaignLinked = await linkCreatedAdUnitToCampaign({
        adUnit,
        campaignId: campaignDoc._id,
        accountId: req.user.accountId,
        session
      });
      if (!campaignLinked) {
        throw Object.assign(new Error('The Ad Unit could not be linked. Try again.'), { statusCode: 409 });
      }
      return adUnit;
    }, { requireTransaction: true });

    const populated = await AdUnit.findById(adUnit._id)
      .populate('campaign')
      .populate('inventory')
      .populate('inventories');

    res.status(201).json(populated);
  } catch (error) {
    res.status(error.statusCode || 400).json({ error: error.message });
  }
};

exports.getAllAdUnits = async (req, res) => {
  try {
    const filter = { account: req.user.accountId };
    const summaryView = isAdUnitSummaryView(req.query.view);
    const inventoryFilterIds = await resolveInventoryFilterIds({
      accountId: req.user.accountId,
      query: req.query
    });

    if (inventoryFilterIds) {
      if (inventoryFilterIds.length === 0) {
        return res.json([]);
      }

      filter.$or = [
        { inventory: { $in: inventoryFilterIds } },
        { inventories: { $in: inventoryFilterIds } }
      ];
    }

    const adUnitQuery = applyAdUnitSummaryProjection(AdUnit.find(filter), summaryView);
    const adUnits = await adUnitQuery
      .populate('campaign')
      .populate('inventory')
      .populate('inventories');

    const adUnitIds = adUnits.map((adUnit) => adUnit._id);
    const [statsById, imageCreativeIds] = await Promise.all([
      getTableStatsByIds({
        accountId: req.user.accountId,
        dimension: 'adUnit',
        ids: adUnitIds
      }),
      summaryView
        ? getImageCreativeIdSet({ accountId: req.user.accountId, adUnitIds })
        : Promise.resolve(new Set())
    ]);

    const enrichedAdUnits = adUnits.map((adUnit) => {
      const stats = statsById.get(String(adUnit._id)) || {
        impressions: 0,
        impressionsToday: 0,
        clicks: 0,
        clicksToday: 0,
        ctr: 0
      };
      const adUnitObj = adUnit.toObject();
      return {
        ...adUnitObj,
        ...(summaryView ? { hasImageCreative: imageCreativeIds.has(String(adUnit._id)) } : {}),
        impressions: stats.impressions,
        impressionsToday: stats.impressionsToday,
        clicks: stats.clicks,
        clicksToday: stats.clicksToday,
        ctr: stats.ctr
      };
    });

    res.json(enrichedAdUnits);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

exports.getBannerLibrary = async (req, res) => {
  try {
    const adUnits = await AdUnit.find({
      account: req.user.accountId,
      imageUrl: { $exists: true, $ne: '' }
    })
      .sort({ updatedAt: -1 })
      .limit(100)
      .select('_id name imageUrl campaign updatedAt createdAt')
      .populate('campaign', 'name status');

    const seenImageUrls = new Set();
    const banners = [];

    adUnits.forEach((adUnit) => {
      const imageUrl = normalizeString(adUnit.imageUrl);
      if (!imageUrl || seenImageUrls.has(imageUrl)) {
        return;
      }

      seenImageUrls.add(imageUrl);
      banners.push({
        _id: adUnit._id,
        name: adUnit.name || 'Untitled banner',
        imageUrl,
        mimeType: getImageMimeType(imageUrl),
        campaign: adUnit.campaign
          ? {
              _id: adUnit.campaign._id,
              name: adUnit.campaign.name,
              status: adUnit.campaign.status
            }
          : null,
        updatedAt: adUnit.updatedAt,
        createdAt: adUnit.createdAt
      });
    });

    res.json({ banners });
  } catch (error) {
    res.status(500).json({ error: error.message || 'Failed to load banner library' });
  }
};

exports.getAdUnit = async (req, res) => {
  try {
    const adUnit = await AdUnit.findById(req.params.id)
      .populate('campaign')
      .populate('inventory')
      .populate('inventories');
    if (!adUnit) return res.status(404).json({ error: 'Ad unit not found' });

    if (adUnit.account.toString() !== req.user.accountId) {
      return res.status(403).json({ error: 'Not authorized to access this ad unit' });
    }

    const stats = await calculateAdUnitStats(adUnit._id);
    const adUnitObj = adUnit.toObject();

    res.json({
      ...adUnitObj,
      impressions: stats.impressions,
      clicks: stats.clicks,
      ctr: stats.ctr
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

exports.getAdUnitCreative = async (req, res) => {
  try {
    const adUnit = await AdUnit.findOne({
      _id: req.params.id,
      account: req.user.accountId
    }).select('imageUrl');

    if (!adUnit) return res.status(404).json({ error: 'Ad unit not found' });
    if (!adUnit.imageUrl) return res.status(204).end();

    const imageMatch = adUnit.imageUrl.match(/^data:([^;,]+);base64,(.*)$/i);
    if (!imageMatch) {
      if (/^https?:\/\//i.test(adUnit.imageUrl)) {
        return res.redirect(adUnit.imageUrl);
      }
      return res.status(204).end();
    }

    const mimeType = imageMatch[1].toLowerCase();
    if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(mimeType)) {
      return res.status(415).json({ error: 'Unsupported creative image type' });
    }

    const imageBuffer = Buffer.from(imageMatch[2], 'base64');
    res.set({
      'Content-Type': mimeType,
      'Content-Length': imageBuffer.length,
      'Cache-Control': 'private, max-age=3600'
    });
    return res.send(imageBuffer);
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
};

exports.updateAdUnit = async (req, res) => {
  try {
    let adUnit = await AdUnit.findById(req.params.id);
    if (!adUnit) return res.status(404).json({ error: 'Ad unit not found' });

    if (adUnit.account.toString() !== req.user.accountId) {
      return res.status(403).json({ error: 'Not authorized to update this ad unit' });
    }
    assertExpectedRevision(adUnit, req.body._expectedUpdatedAt);

    const dateValidation = validateDateWindowForUpdate({ payload: req.body, adUnit });
    if (!dateValidation.valid) {
      return res.status(dateValidation.statusCode).json({ error: dateValidation.error });
    }

    const updatePayload = pickFields(req.body, adUnitUpdateFields);
    if (updatePayload.altText !== undefined && typeof updatePayload.altText !== 'string') {
      return res.status(400).json({ error: 'Alt text must be text.' });
    }
    const previousInventoryId = adUnit.inventory;
    const previousCampaignId = adUnit.campaign;
    const hasInventoryInput = [
      req.body.inventory,
      req.body.inventoryId,
      req.body.inventoryGroup,
      req.body.inventoryGroupId,
      req.body.inventory_group_id,
      req.body.inventoryIds,
      req.body.inventories
    ].some((value) => value !== undefined);

    let shouldClearInventoryAssignment = false;
    if (hasInventoryInput) {
      const inventoryDocs = await resolveInventoryDocs({
        accountId: req.user.accountId,
        payload: req.body
      });
      const assignmentUpdate = getInventoryAssignmentUpdate(inventoryDocs);
      shouldClearInventoryAssignment = assignmentUpdate.clearCrmAssignment;
      updatePayload.inventories = assignmentUpdate.inventories;
      updatePayload.inventory = assignmentUpdate.inventory;
    }

    let nextCampaignDoc = null;
    if (updatePayload.campaign !== undefined) {
      nextCampaignDoc = await Campaign.findById(updatePayload.campaign);
      if (!nextCampaignDoc) {
        return res.status(404).json({ error: 'Campaign not found' });
      }

      if (nextCampaignDoc.account.toString() !== req.user.accountId) {
        return res.status(403).json({ error: 'Not authorized to use this campaign' });
      }
      if (nextCampaignDoc.managedByBanner && String(nextCampaignDoc._id) !== String(previousCampaignId)) {
        return res.status(409).json({ error: 'This delivery record belongs to a different Ad Unit.' });
      }
    }

    const parentCampaignDoc = nextCampaignDoc || await Campaign.findById(adUnit.campaign);
    if (!parentCampaignDoc) {
      return res.status(404).json({ error: 'Parent campaign not found' });
    }

    if (parentCampaignDoc.account.toString() !== req.user.accountId) {
      return res.status(403).json({ error: 'Not authorized to update parent campaign' });
    }

    if (req.body.name !== undefined || req.body.campaign !== undefined) {
      await ensureUniqueAdUnitName({
        accountId: req.user.accountId,
        campaignId: parentCampaignDoc._id,
        name: req.body.name !== undefined ? req.body.name : adUnit.name,
        excludeAdUnitId: adUnit._id
      });
    }

    updatePayload.startDate = dateValidation.startDate;
    updatePayload.endDate = dateValidation.endDate;

    delete updatePayload.crmAdId;
    delete updatePayload.sourceCode;
    delete updatePayload.inventoryCode;
    delete updatePayload.campaignCode;
    delete updatePayload.adUnitCode;
    delete updatePayload.inventoryId;
    delete updatePayload.inventoryIds;
    delete updatePayload.inventoryGroup;
    delete updatePayload.inventoryGroupId;
    delete updatePayload.inventory_group_id;

    const originalAdUnit = adUnit.toObject();
    await runAtomicMutation(async (session) => {
      // A retry must not reuse dirty fields or identifiers from an aborted
      // attempt. Parent identifiers are also read inside the active session.
      if (session) adUnit = AdUnit.hydrate(originalAdUnit);
      if (
        parentCampaignDoc.endDate &&
        new Date(dateValidation.endDate).getTime() > new Date(parentCampaignDoc.endDate).getTime()
      ) {
        await Campaign.updateOne(
          { _id: parentCampaignDoc._id, account: req.user.accountId },
          { $max: { endDate: dateValidation.endDate } },
          session ? { session } : undefined
        );
      }

      Object.entries(updatePayload).forEach(([key, value]) => {
        if (value !== undefined) {
          adUnit[key] = value;
        }
      });

      if (shouldClearInventoryAssignment || !adUnit.inventory) {
        adUnit.inventory = null;
        adUnit.inventories = [];
        adUnit.inventoryCode = undefined;
        adUnit.adUnitCode = undefined;
        adUnit.crmAdId = undefined;
      } else if (hasInventoryInput || String(previousCampaignId) !== String(adUnit.campaign) || !adUnit.crmAdId) {
        await assignCrmAdIdToAdUnit(adUnit, {
          previousCampaignId,
          previousInventoryId,
          session
        });
      }
      await adUnit.validate();
      if (adUnit.isModified('imageUrl')) {
        await guardMediaUsage({ account: req.user.accountId, imageUrl: adUnit.imageUrl, session });
      }
      const saved = await AdUnit.updateOne(
        scopedRevisionFilter(adUnit, { account: req.user.accountId, campaign: previousCampaignId }),
        adUnit.getChanges(),
        { runValidators: true, ...(session ? { session } : {}) }
      );
      if (saved.matchedCount !== 1) {
        const error = new Error('Ad Unit changed during update. Reopen the editor and retry.');
        error.statusCode = 409;
        throw error;
      }

      if (String(previousCampaignId) !== String(adUnit.campaign)) {
        await Campaign.updateOne(
          { _id: previousCampaignId, account: req.user.accountId },
          { $pull: { adUnits: adUnit._id } },
          session ? { session } : undefined
        );
        const relationResult = await Campaign.updateOne(
          { _id: adUnit.campaign, account: req.user.accountId },
          { $addToSet: { adUnits: adUnit._id } },
          session ? { session } : undefined
        );
        if (typeof relationResult.matchedCount === 'number' && relationResult.matchedCount !== 1) {
          const error = new Error('Campaign relationship changed while updating the Ad Unit');
          error.statusCode = 409;
          throw error;
        }
      }
    }, { requireTransaction: hasInventoryInput && Boolean(updatePayload.inventory)
      || Boolean(adUnit.inventory && !adUnit.crmAdId)
      || String(previousCampaignId) !== String(parentCampaignDoc._id)
      || new Date(dateValidation.endDate) > new Date(parentCampaignDoc.endDate) });

    const updated = await AdUnit.findById(adUnit._id)
      .populate('campaign')
      .populate('inventory')
      .populate('inventories');

    res.json(updated);
  } catch (error) {
    if (error.code === 11000) return res.status(409).json({ error: duplicateKeyMessage(error, 'Ad Unit') });
    res.status(error.statusCode || 400).json({ error: error.message });
  }
};

exports.deleteAdUnit = async (req, res) => {
  try {
    const adUnit = await AdUnit.findById(req.params.id);
    if (!adUnit) return res.status(404).json({ error: 'Ad unit not found' });

    if (adUnit.account.toString() !== req.user.accountId) {
      return res.status(403).json({ error: 'Not authorized to delete this ad unit' });
    }

    await runAtomicMutation(async (session) => {
      await Campaign.updateOne(
        { _id: adUnit.campaign, account: req.user.accountId },
        { $pull: { adUnits: adUnit._id } },
        session ? { session } : undefined
      );
      const deleteResult = await AdUnit.deleteOne(
        { _id: adUnit._id, account: req.user.accountId },
        session ? { session } : undefined
      );
      if (typeof deleteResult.deletedCount === 'number' && deleteResult.deletedCount !== 1) {
        const error = new Error('Ad Unit changed before it could be deleted');
        error.statusCode = 409;
        throw error;
      }
    }, { requireTransaction: true });
    res.json({ message: 'Ad unit deleted' });
  } catch (error) {
    res.status(error.statusCode || 500).json({ error: error.message });
  }
};

exports.getAdUnitStats = async (req, res) => {
  try {
    const adUnit = await AdUnit.findById(req.params.id);
    if (!adUnit) return res.status(404).json({ error: 'Ad unit not found' });

    if (adUnit.account.toString() !== req.user.accountId) {
      return res.status(403).json({ error: 'Not authorized to access this ad unit' });
    }

    const stats = await calculateAdUnitStats(req.params.id);

    res.json({
      adUnitId: adUnit._id,
      crmAdId: adUnit.crmAdId,
      adUnitName: adUnit.name,
      impressions: stats.impressions,
      clicks: stats.clicks,
      ctr: `${stats.ctr}%`,
      lastUpdated: new Date()
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

exports.getAdUnitByCampaign = async (req, res) => {
  try {
    const summaryView = isAdUnitSummaryView(req.query.view);
    const filter = {
      account: req.user.accountId,
      campaign: req.params.campaignId
    };

    const inventoryFilterIds = await resolveInventoryFilterIds({
      accountId: req.user.accountId,
      query: req.query
    });

    if (inventoryFilterIds) {
      if (inventoryFilterIds.length === 0) {
        return res.json([]);
      }

      filter.$or = [
        { inventory: { $in: inventoryFilterIds } },
        { inventories: { $in: inventoryFilterIds } }
      ];
    }

    const adUnitQuery = applyAdUnitSummaryProjection(AdUnit.find(filter), summaryView);
    const adUnits = await adUnitQuery
      .populate('inventory')
      .populate('inventories');

    const adUnitIds = adUnits.map((adUnit) => adUnit._id);
    const [statsById, imageCreativeIds] = await Promise.all([
      getTableStatsByIds({
        accountId: req.user.accountId,
        dimension: 'adUnit',
        ids: adUnitIds
      }),
      summaryView
        ? getImageCreativeIdSet({ accountId: req.user.accountId, adUnitIds })
        : Promise.resolve(new Set())
    ]);

    const enrichedAdUnits = adUnits.map((adUnit) => {
      const stats = statsById.get(String(adUnit._id)) || {
        impressions: 0,
        impressionsToday: 0,
        clicks: 0,
        clicksToday: 0,
        ctr: 0
      };
      const adUnitObj = adUnit.toObject();
      return {
        ...adUnitObj,
        ...(summaryView ? { hasImageCreative: imageCreativeIds.has(String(adUnit._id)) } : {}),
        impressions: stats.impressions,
        impressionsToday: stats.impressionsToday,
        clicks: stats.clicks,
        clicksToday: stats.clicksToday,
        ctr: stats.ctr
      };
    });

    res.json(enrichedAdUnits);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

/**
 * Public ad serving endpoint by inventory key or ad code
 * GET /api/serve?inventory=homepage-top
 * GET /api/serve?adCode=ad-xxxx
 */
exports.serveAd = async (req, res) => {
  try {
    const { inventory, inventoryId, adCode, exclude } = req.query;
    const accountId = getLegacyServingAccountId({
      ...req.query,
      origin: req.get?.('origin') || req.headers?.origin
    });

    if (!inventory && !inventoryId && !adCode) {
      return res.status(400).json({ error: 'inventory or adCode is required' });
    }

    let adUnit;
    let servedInventory = null;
    const now = new Date();

    if (adCode) {
      adUnit = await AdUnit.findOne({
        adCode,
        status: 'active',
        startDate: { $lte: now },
        endDate: { $gte: now }
      }).populate('campaign');
      if (adUnit && !isCampaignDeliverable(adUnit.campaign, now)) {
        adUnit = null;
      }
    } else {
      const inventoryDoc = await resolveServingInventory({ inventory, inventoryId, accountId });
      if (!inventoryDoc) {
        return res.status(204).end();
      }
      servedInventory = inventoryDoc;

      const activeCampaignIds = await Campaign.find({
        account: inventoryDoc.account,
        status: 'active',
        startDate: { $lte: now },
        $or: [{ endDate: { $exists: false } }, { endDate: null }, { endDate: { $gte: now } }]
      }).select('_id');

      const adQuery = {
        account: inventoryDoc.account,
        $or: [
          { inventory: inventoryDoc._id },
          { inventories: inventoryDoc._id }
        ],
        status: 'active',
        startDate: { $lte: now },
        endDate: { $gte: now },
        campaign: { $in: activeCampaignIds.map((campaignDoc) => campaignDoc._id) }
      };

      const candidates = await AdUnit.find(adQuery).populate('campaign');
      if (candidates.length > 0) {
        const excludedAdCodes = new Set(
          (Array.isArray(exclude) ? exclude.join(',') : String(exclude || ''))
            .split(',')
            .map((value) => value.trim())
            .filter(Boolean)
        );
        const availableCandidates =
          excludedAdCodes.size > 0 && candidates.length > 1
            ? candidates.filter((candidate) => !excludedAdCodes.has(candidate.adCode))
            : candidates;
        const candidatePool = availableCandidates.length > 0 ? availableCandidates : candidates;

        adUnit = candidatePool[Math.floor(Math.random() * candidatePool.length)];
      }
    }

    if (!adUnit) {
      return res.status(204).end();
    }

    res.json({
      adCode: adUnit.adCode,
      crmAdId: adUnit.crmAdId,
      name: adUnit.name,
      imageUrl: adUnit.imageUrl,
      htmlCreative: adUnit.htmlCreative,
      iframeUrl: adUnit.iframeUrl,
      clickUrl: adUnit.clickUrl,
      width: adUnit.width,
      aspectRatio: adUnit.aspectRatio,
      campaignId: adUnit.campaign?._id,
      inventoryId: servedInventory?._id,
      inventoryKey: servedInventory?.key
    });
  } catch (error) {
    console.error('[AdServer] Failed to serve ad:', error);
    res.status(error.statusCode || 500).json({ error: error.statusCode ? error.message : 'Internal Server Error' });
  }
};
