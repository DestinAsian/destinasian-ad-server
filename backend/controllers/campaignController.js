const mongoose = require('mongoose');
const Campaign = require('../models/Campaign');
const AdUnit = require('../models/AdUnit');
const Inventory = require('../models/Inventory');
const { calculateCampaignStats } = require('../jobs/updateCampaignStats');
const { assignCrmAdIdToAdUnit, ensureCampaignCode } = require('../utils/crmAdIdAssignment');
const { getTableStatsByIds } = require('../services/tableStatsService');
const {
  applyAdUnitSummaryProjection,
  getImageCreativeIdSet,
  isAdUnitSummaryView
} = require('../services/adUnitSummaryService');
const { applySession, runAtomicMutation } = require('../services/transactionService');
const { pickFields, campaignUpdateFields, duplicateKeyMessage } = require('../utils/mutationPayload');
const { assertExpectedRevision, scopedRevisionFilter } = require('../utils/mutationGuards');

const normalizeString = (value) => {
  if (typeof value !== 'string') {
    return null;
  }

  const trimmed = value.trim();
  return trimmed || null;
};

const toObjectId = (value) => {
  if (!value) return null;
  if (value instanceof mongoose.Types.ObjectId) return value;
  if (typeof value === 'object' && value !== null) {
    if (value._id && value._id !== value) return toObjectId(value._id);
    if (value.id && value.id !== value) return toObjectId(value.id);
  }
  const normalized = String(value).trim();
  return mongoose.Types.ObjectId.isValid(normalized) ? new mongoose.Types.ObjectId(normalized) : null;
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

const parsePositiveInt = (value, fallback) => {
  const parsed = Number.parseInt(String(value || ''), 10);
  if (Number.isFinite(parsed) && parsed > 0) {
    return parsed;
  }
  return fallback;
};

const CAMPAIGN_SORT_FIELDS = new Set([
  'startDate',
  'name',
  'impressions',
  'impressionsToday',
  'clicks',
  'clicksToday',
  'ctr'
]);

const getCampaignSortValue = (campaign, stats, sortBy) => {
  switch (sortBy) {
    case 'name':
      return String(campaign.name || '').toLocaleLowerCase();
    case 'impressions':
      return Number(stats.impressions || 0);
    case 'impressionsToday':
      return Number(stats.impressionsToday || 0);
    case 'clicks':
      return Number(stats.clicks || 0);
    case 'clicksToday':
      return Number(stats.clicksToday || 0);
    case 'ctr':
      return Number(stats.ctr || 0);
    case 'startDate':
    default: {
      const timestamp = new Date(campaign.startDate).getTime();
      return Number.isFinite(timestamp) ? timestamp : null;
    }
  }
};

const sortCampaigns = ({ campaigns, statsById, sortBy, sortDirection }) => {
  const direction = sortDirection === 'asc' ? 1 : -1;
  return [...campaigns].sort((left, right) => {
    const leftStats = statsById.get(String(left._id)) || {};
    const rightStats = statsById.get(String(right._id)) || {};
    const leftValue = getCampaignSortValue(left, leftStats, sortBy);
    const rightValue = getCampaignSortValue(right, rightStats, sortBy);

    if (leftValue === null && rightValue !== null) return 1;
    if (rightValue === null && leftValue !== null) return -1;

    let comparison = 0;
    if (typeof leftValue === 'string' || typeof rightValue === 'string') {
      comparison = String(leftValue).localeCompare(String(rightValue), undefined, {
        sensitivity: 'base'
      });
    } else {
      comparison = Number(leftValue || 0) - Number(rightValue || 0);
    }

    if (comparison !== 0) return comparison * direction;
    return String(left._id).localeCompare(String(right._id)) * direction;
  });
};

exports.sortCampaigns = sortCampaigns;

const escapeRegex = (value = '') => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const getAdUnitTextSearch = (searchRegex) => ({
  $or: [
    { name: searchRegex },
    { description: searchRegex },
    { adCode: searchRegex },
    { status: searchRegex }
  ]
});

const getCampaignSearchFilter = (searchRegex, searchScope) => (
  searchScope === 'title'
    ? { name: searchRegex }
    : {
        $or: [
          { name: searchRegex },
          { description: searchRegex },
          { status: searchRegex }
        ]
      }
);

const getAdUnitSearchFilter = (searchRegex, searchScope) => (
  searchScope === 'title'
    ? { name: searchRegex }
    : getAdUnitTextSearch(searchRegex)
);

const buildCampaignAdUnitFilter = ({
  accountId,
  campaignIds,
  inventoryFilterIds,
  searchRegex,
  searchScope
}) => {
  const filter = {
    account: accountId,
    campaign: { $in: campaignIds }
  };
  const intersections = [];

  if (inventoryFilterIds) {
    intersections.push({
      $or: [
        { inventory: { $in: inventoryFilterIds } },
        { inventories: { $in: inventoryFilterIds } }
      ]
    });
  }

  if (searchRegex && searchScope === 'adunit') {
    intersections.push(getAdUnitSearchFilter(searchRegex, searchScope));
  }

  if (intersections.length > 0) {
    filter.$and = intersections;
  }

  return filter;
};

exports.buildCampaignAdUnitFilter = buildCampaignAdUnitFilter;
exports.getCampaignSearchFilter = getCampaignSearchFilter;
exports.getAdUnitSearchFilter = getAdUnitSearchFilter;

const resolveInventoryFilterIds = async ({ accountId, query = {} }) => {
  const inventoryTokens = [];
  const pushToken = (value) => {
    const normalized = normalizeString(value);
    if (normalized) inventoryTokens.push(normalized);
  };

  pushToken(query.inventory);
  pushToken(query.inventoryId);
  pushToken(query.inventoryGroup);
  pushToken(query.groupName);
  pushToken(query.inventoryGroupId);
  pushToken(query.inventory_group_id);

  if (inventoryTokens.length === 0) {
    return null;
  }

  const orConditions = [];
  inventoryTokens.forEach((token) => {
    const objectId = toObjectId(token);
    if (objectId) {
      orConditions.push({ _id: objectId });
    }
    orConditions.push({ key: token.toLowerCase() });
    orConditions.push({ name: token });
    orConditions.push({ groupName: token });
  });

  const inventories = await Inventory.find({
    account: accountId,
    $or: orConditions
  }).select('_id');

  return inventories.map((inventory) => inventory._id);
};

const normalizeAdUnitInventoryIds = (adUnit) => {
  const ids = [];
  if (Array.isArray(adUnit.inventories)) {
    adUnit.inventories.forEach((value) => {
      const objectId = toObjectId(value);
      if (objectId) ids.push(objectId.toString());
    });
  }

  if (ids.length === 0 && adUnit.inventory) {
    const objectId = toObjectId(adUnit.inventory);
    if (objectId) ids.push(objectId.toString());
  }

  return [...new Set(ids)];
};

const validateCampaignCreateDates = (payload = {}) => {
  const startDate = parseDateInput(payload.startDate);
  const endDate = parseDateInput(payload.endDate);
  const now = new Date();

  if (!startDate.provided || !startDate.value) {
    return { valid: false, statusCode: 400, error: 'Start date is required' };
  }
  if (!endDate.provided || !endDate.value) {
    return { valid: false, statusCode: 400, error: 'End date is required' };
  }
  if (startDate.value.getTime() < now.getTime()) {
    return { valid: false, statusCode: 400, error: 'Start date cannot be in the past for new campaigns' };
  }
  if (endDate.value <= startDate.value) {
    return { valid: false, statusCode: 400, error: 'End date must be after start date' };
  }

  return { valid: true, startDate: startDate.value, endDate: endDate.value };
};

const validateCampaignUpdateDates = ({ payload = {}, campaign }) => {
  const startDate = parseDateInput(payload.startDate);
  const endDate = parseDateInput(payload.endDate);

  if (startDate.error) {
    return { valid: false, statusCode: 400, error: 'Invalid start date' };
  }
  if (endDate.error) {
    return { valid: false, statusCode: 400, error: 'Invalid end date' };
  }

  if (campaign.status === 'active' && startDate.provided && startDate.value) {
    const isChanged = new Date(campaign.startDate).getTime() !== startDate.value.getTime();
    if (isChanged) {
      return {
        valid: false,
        statusCode: 400,
        error: 'Active campaigns cannot change start date. Pause the campaign first.'
      };
    }
  }

  const effectiveStart = startDate.provided ? startDate.value : campaign.startDate;
  const effectiveEnd = endDate.provided ? endDate.value : campaign.endDate;

  if (!effectiveStart || !effectiveEnd) {
    return { valid: false, statusCode: 400, error: 'Start date and end date are required' };
  }

  if (new Date(effectiveEnd).getTime() <= new Date(effectiveStart).getTime()) {
    return { valid: false, statusCode: 400, error: 'End date must be after start date' };
  }

  return { valid: true, startDate: effectiveStart, endDate: effectiveEnd };
};

exports.validateCampaignUpdateDates = validateCampaignUpdateDates;

const applyAdUnitInventoryMappings = async ({ accountId, campaignId, mappings, session = null }) => {
  if (!Array.isArray(mappings)) {
    return;
  }

  const adUnitQuery = AdUnit.find({
    account: accountId,
    campaign: campaignId
  }).select('_id name account campaign inventory inventories crmAdId sourceCode inventoryCode campaignCode adUnitCode updatedAt');
  const adUnits = await applySession(adUnitQuery, session);

  const adUnitById = new Map(adUnits.map((adUnit) => [adUnit._id.toString(), adUnit]));
  const requestedAdUnitIds = mappings.map((mapping) => String(mapping.adUnitId || '').trim()).filter(Boolean);

  if (new Set(requestedAdUnitIds).size !== requestedAdUnitIds.length) {
    const error = new Error('Each ad unit may only appear once in assignment mappings');
    error.statusCode = 400;
    throw error;
  }

  const invalidAdUnits = requestedAdUnitIds.filter((adUnitId) => !adUnitById.has(adUnitId));
  if (invalidAdUnits.length > 0) {
    const error = new Error(`Ad unit not found in campaign: ${invalidAdUnits.join(', ')}`);
    error.statusCode = 404;
    throw error;
  }

  const normalizedMappings = mappings
    .filter((mapping) => String(mapping.adUnitId || '').trim())
    .map((mapping) => {
      const adUnitId = String(mapping.adUnitId).trim();
      assertExpectedRevision(adUnitById.get(adUnitId), mapping._expectedUpdatedAt);
      if (mapping._expectedInventoryIds !== undefined && JSON.stringify(mapping._expectedInventoryIds)
        !== JSON.stringify(normalizeAdUnitInventoryIds(adUnitById.get(adUnitId)))) {
        const error = new Error('Ad Unit assignments changed since you opened this editor. Reopen it to review the latest data.');
        error.statusCode = 409;
        throw error;
      }
      const rawInventoryIds = Array.isArray(mapping.inventoryIds)
        ? mapping.inventoryIds
        : (mapping.inventories || []);
      const requestedInventoryIds = rawInventoryIds
        .map((inventoryId) => String(inventoryId || '').trim())
        .filter(Boolean);
      const normalizedInventoryObjectIds = requestedInventoryIds
        .map((inventoryId) => toObjectId(inventoryId));

      if (normalizedInventoryObjectIds.some((inventoryId) => !inventoryId)) {
        const error = new Error(`One or more inventories are invalid for ad unit ${adUnitId}`);
        error.statusCode = 400;
        throw error;
      }

      return {
        adUnitId,
        inventoryIds: [...new Set(
          normalizedInventoryObjectIds.map((inventoryId) => inventoryId.toString())
        )]
      };
    });

  const allInventoryIds = [...new Set(
    normalizedMappings.flatMap((mapping) => mapping.inventoryIds)
  )];
  if (allInventoryIds.length > 0) {
    const inventoryQuery = Inventory.find({
      account: accountId,
      _id: { $in: allInventoryIds.map((id) => new mongoose.Types.ObjectId(id)) }
    }).select('_id');
    const validInventories = await applySession(inventoryQuery, session);
    const validInventoryIds = new Set(validInventories.map((inventory) => String(inventory._id)));
    const invalidInventoryIds = allInventoryIds.filter((id) => !validInventoryIds.has(id));
    if (invalidInventoryIds.length > 0) {
      const error = new Error(`One or more inventories are invalid: ${invalidInventoryIds.join(', ')}`);
      error.statusCode = 400;
      throw error;
    }
  }

  const unlinkOperations = normalizedMappings
    .filter((mapping) => mapping.inventoryIds.length === 0)
    .map((mapping) => ({
      updateOne: {
        filter: {
          ...scopedRevisionFilter(adUnitById.get(mapping.adUnitId), { account: accountId, campaign: campaignId })
        },
        update: {
          $set: { inventory: null, inventories: [] },
          $unset: { inventoryCode: '', adUnitCode: '', crmAdId: '' }
        }
      }
    }));

  if (unlinkOperations.length > 0) {
    const result = await AdUnit.bulkWrite(
      unlinkOperations,
      session ? { session, ordered: true } : { ordered: true }
    );
    if (typeof result.matchedCount === 'number' && result.matchedCount !== unlinkOperations.length) {
      const error = new Error('Ad unit relationships changed during assignment update');
      error.statusCode = 409;
      throw error;
    }
  }

  for (const mapping of normalizedMappings) {
    const adUnitId = String(mapping.adUnitId || '').trim();
    if (mapping.inventoryIds.length === 0) continue;

    const adUnitQuery = AdUnit.findOne({
      _id: adUnitById.get(adUnitId)._id,
      account: accountId,
      campaign: campaignId
    });
    const adUnit = await applySession(adUnitQuery, session);
    if (!adUnit) {
      const error = new Error(`Ad unit relationship changed during assignment update: ${adUnitId}`);
      error.statusCode = 409;
      throw error;
    }

    const previousInventoryId = adUnit.inventory;
    adUnit.inventories = mapping.inventoryIds.map((id) => new mongoose.Types.ObjectId(id));
    adUnit.inventory = adUnit.inventories[0];
    await assignCrmAdIdToAdUnit(adUnit, { previousInventoryId, session });
    await adUnit.validate();
    const saved = await AdUnit.updateOne(
      scopedRevisionFilter(adUnitById.get(adUnitId), { account: accountId, campaign: campaignId }),
      adUnit.getChanges(),
      { runValidators: true, ...(session ? { session } : {}) }
    );
    if (saved.matchedCount !== 1) {
      const error = new Error('Ad Unit assignment changed during update. Reopen the editor and retry.');
      error.statusCode = 409;
      throw error;
    }
  }
};

exports.createCampaign = async (req, res) => {
  try {
    const { name, description } = req.body;
    const dateValidation = validateCampaignCreateDates(req.body);
    if (!dateValidation.valid) {
      return res.status(dateValidation.statusCode).json({ error: dateValidation.error });
    }

    const fields = {
      user: req.user.id,
      account: req.user.accountId,
      name,
      description,
      startDate: dateValidation.startDate,
      endDate: dateValidation.endDate
    };

    const campaign = await runAtomicMutation(async (session) => {
      const campaign = new Campaign(fields);
      await campaign.save(session ? { session } : undefined);
      await ensureCampaignCode(campaign, { session });
      return campaign;
    }, { requireTransaction: true });
    res.status(201).json(campaign);
  } catch (error) {
    if (error.code === 11000) {
      return res.status(409).json({ error: duplicateKeyMessage(error, 'Campaign') });
    }
    res.status(error.statusCode || 400).json({ error: error.message });
  }
};

exports.getAllCampaigns = async (req, res) => {
  try {
    const filter = { account: req.user.accountId, managedByBanner: { $ne: true } };
    const summaryView = isAdUnitSummaryView(req.query.view);
    const searchTerm = normalizeString(req.query.search);
    const requestedSearchScope = String(req.query.searchScope || 'all').trim().toLowerCase();
    const searchScope = ['all', 'campaign', 'adunit', 'adchannel', 'title'].includes(requestedSearchScope)
      ? requestedSearchScope
      : 'all';
    const pageProvided = req.query.page !== undefined;
    const limitProvided = req.query.limit !== undefined;
    const page = parsePositiveInt(req.query.page, 1);
    const limit = Math.min(parsePositiveInt(req.query.limit, 20), 100);
    const requestedSortBy = normalizeString(req.query.sortBy);
    const sortBy = CAMPAIGN_SORT_FIELDS.has(requestedSortBy)
      ? requestedSortBy
      : null;
    const sortDirection = String(req.query.sortDirection || '').toLowerCase() === 'asc'
      ? 'asc'
      : 'desc';

    const sendEmptyCampaigns = () => {
      if (pageProvided || limitProvided) {
        return res.json({
          data: [],
          pagination: {
            page,
            limit,
            total: 0,
            hasMore: false
          }
        });
      }
      return res.json([]);
    };

    const inventoryFilterIds = await resolveInventoryFilterIds({
      accountId: req.user.accountId,
      query: req.query
    });

    let inventoryFilteredCampaignIds = null;

    if (inventoryFilterIds) {
      if (inventoryFilterIds.length === 0) {
        return sendEmptyCampaigns();
      }

      const groupedAdUnits = await AdUnit.find({
        account: req.user.accountId,
        $or: [
          { inventory: { $in: inventoryFilterIds } },
          { inventories: { $in: inventoryFilterIds } }
        ]
      }).select('campaign');

      inventoryFilteredCampaignIds = [...new Set(groupedAdUnits.map((adUnit) => adUnit.campaign?.toString()).filter(Boolean))];
      if (inventoryFilteredCampaignIds.length === 0) {
        return sendEmptyCampaigns();
      }
    }

    if (searchTerm) {
      const searchRegex = new RegExp(escapeRegex(searchTerm), 'i');
      const campaignMatches = searchScope === 'all' || searchScope === 'campaign' || searchScope === 'title'
        ? await Campaign.find({
            account: req.user.accountId,
            ...getCampaignSearchFilter(searchRegex, searchScope)
          }).select('_id')
        : [];

      const adUnitSearchFilter = {
        account: req.user.accountId,
        ...getAdUnitSearchFilter(searchRegex, searchScope)
      };
      if (inventoryFilterIds) {
        adUnitSearchFilter.$and = [
          getAdUnitSearchFilter(searchRegex, searchScope),
          {
            $or: [
              { inventory: { $in: inventoryFilterIds } },
              { inventories: { $in: inventoryFilterIds } }
            ]
          }
        ];
        delete adUnitSearchFilter.$or;
      }
      const adUnitMatches = searchScope === 'all' || searchScope === 'adunit' || searchScope === 'title'
        ? await AdUnit.find(adUnitSearchFilter).select('campaign')
        : [];

      const matchingInventories = searchScope === 'all' || searchScope === 'adchannel'
        ? await Inventory.find({
            account: req.user.accountId,
            $or: [
              { name: searchRegex },
              { key: searchRegex },
              { groupName: searchRegex }
            ]
          }).select('_id')
        : [];

      let adUnitMatchesByInventory = [];
      if (matchingInventories.length > 0) {
        const matchingInventoryIds = matchingInventories.map((inventory) => inventory._id);
        adUnitMatchesByInventory = await AdUnit.find({
          account: req.user.accountId,
          $or: [
            { inventory: { $in: matchingInventoryIds } },
            { inventories: { $in: matchingInventoryIds } }
          ]
        }).select('campaign');
      }

      const searchCampaignIdSet = new Set(campaignMatches.map((campaign) => campaign._id.toString()));
      adUnitMatches.forEach((adUnit) => {
        if (adUnit.campaign) {
          searchCampaignIdSet.add(adUnit.campaign.toString());
        }
      });
      adUnitMatchesByInventory.forEach((adUnit) => {
        if (adUnit.campaign) {
          searchCampaignIdSet.add(adUnit.campaign.toString());
        }
      });

      if (searchCampaignIdSet.size === 0) {
        return sendEmptyCampaigns();
      }

      const searchCampaignIds = [...searchCampaignIdSet];
      if (inventoryFilteredCampaignIds) {
        const inventorySet = new Set(inventoryFilteredCampaignIds);
        const intersection = searchCampaignIds.filter((campaignId) => inventorySet.has(campaignId));
        if (intersection.length === 0) {
          return sendEmptyCampaigns();
        }
        filter._id = { $in: intersection };
      } else {
        filter._id = { $in: searchCampaignIds };
      }
    } else if (inventoryFilteredCampaignIds) {
      filter._id = { $in: inventoryFilteredCampaignIds };
    }

    if (searchTerm && !filter._id) {
      return sendEmptyCampaigns();
    }

    let total = null;
    let campaigns;
    let campaignStatsById = null;

    if ((pageProvided || limitProvided) && sortBy) {
      const matchingCampaigns = await Campaign.find(filter);
      total = matchingCampaigns.length;
      campaignStatsById = await getTableStatsByIds({
        accountId: req.user.accountId,
        dimension: 'campaign',
        ids: matchingCampaigns.map((campaign) => campaign._id)
      });
      campaigns = sortCampaigns({
        campaigns: matchingCampaigns,
        statsById: campaignStatsById,
        sortBy,
        sortDirection
      }).slice((page - 1) * limit, page * limit);
    } else {
      total = (pageProvided || limitProvided)
        ? await Campaign.countDocuments(filter)
        : null;
      let campaignQuery = Campaign.find(filter);
      if (pageProvided || limitProvided) {
        campaignQuery = campaignQuery
          .sort({ createdAt: -1, _id: -1 })
          .skip((page - 1) * limit)
          .limit(limit);
      }
      campaigns = await campaignQuery;
    }
    const campaignIds = campaigns.map((campaignDoc) => campaignDoc._id);
    const nestedSearchRegex = searchTerm
      ? new RegExp(escapeRegex(searchTerm), 'i')
      : null;
    const campaignAdUnitQuery = applyAdUnitSummaryProjection(AdUnit.find(
      buildCampaignAdUnitFilter({
        accountId: req.user.accountId,
        campaignIds,
        inventoryFilterIds,
        searchRegex: nestedSearchRegex,
        searchScope
      })
    ), summaryView);
    const campaignAdUnits = campaignIds.length > 0
      ? await campaignAdUnitQuery.populate('inventory').populate('inventories')
      : [];

    const campaignAdUnitIds = campaignAdUnits.map((adUnitDoc) => adUnitDoc._id);
    const [resolvedCampaignStatsById, adUnitStatsById, imageCreativeIds] = await Promise.all([
      campaignStatsById || getTableStatsByIds({
        accountId: req.user.accountId,
        dimension: 'campaign',
        ids: campaignIds
      }),
      getTableStatsByIds({
        accountId: req.user.accountId,
        dimension: 'adUnit',
        ids: campaignAdUnitIds
      }),
      summaryView
        ? getImageCreativeIdSet({ accountId: req.user.accountId, adUnitIds: campaignAdUnitIds })
        : Promise.resolve(new Set())
    ]);
    const adUnitsByCampaignId = campaignAdUnits.reduce((acc, adUnitDoc) => {
      const campaignId = adUnitDoc.campaign?.toString();
      if (!campaignId) return acc;
      if (!acc.has(campaignId)) acc.set(campaignId, []);
      const adUnitObj = adUnitDoc.toObject();
      acc.get(campaignId).push({
        ...adUnitObj,
        ...(summaryView ? { hasImageCreative: imageCreativeIds.has(String(adUnitDoc._id)) } : {}),
        ...(adUnitStatsById.get(String(adUnitDoc._id)) || {})
      });
      return acc;
    }, new Map());

    const enrichedCampaigns = campaigns.map((campaign) => {
      const stats = resolvedCampaignStatsById.get(String(campaign._id)) || {
        impressions: 0,
        impressionsToday: 0,
        clicks: 0,
        clicksToday: 0,
        ctr: 0
      };
      const campaignObj = campaign.toObject();
      const mappedAdUnits = adUnitsByCampaignId.get(String(campaign._id)) || [];
      return {
        ...campaignObj,
        adUnits: mappedAdUnits,
        totalImpressions: stats.impressions,
        impressionsToday: stats.impressionsToday,
        totalClicks: stats.clicks,
        clicksToday: stats.clicksToday,
        ctr: stats.ctr
      };
    });

    if (pageProvided || limitProvided) {
      return res.json({
        data: enrichedCampaigns,
        pagination: {
          page,
          limit,
          total: total || 0,
          hasMore: page * limit < (total || 0)
        }
      });
    }

    res.json(enrichedCampaigns);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

exports.getCampaign = async (req, res) => {
  try {
    const campaign = await Campaign.findById(req.params.id).populate({
      path: 'adUnits',
      populate: [{ path: 'inventory' }, { path: 'inventories' }]
    });
    if (!campaign) return res.status(404).json({ error: 'Campaign not found' });

    if (!campaign.account || campaign.account.toString() !== req.user.accountId) {
      return res.status(403).json({ error: 'Not authorized to access this campaign' });
    }

    const stats = await calculateCampaignStats(campaign._id);
    const campaignObj = campaign.toObject();

    res.json({
      ...campaignObj,
      totalImpressions: stats.totalImpressions,
      totalClicks: stats.totalClicks,
      ctr: stats.ctr
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

exports.updateCampaign = async (req, res) => {
  try {
    const campaign = await Campaign.findById(req.params.id);
    if (!campaign) return res.status(404).json({ error: 'Campaign not found' });

    if (!campaign.account || campaign.account.toString() !== req.user.accountId) {
      return res.status(403).json({ error: 'Not authorized to update this campaign' });
    }
    if (campaign.managedByBanner) {
      return res.status(409).json({ error: 'Manage this record from its Ad Unit.' });
    }
    assertExpectedRevision(campaign, req.body._expectedUpdatedAt);

    const dateValidation = validateCampaignUpdateDates({ payload: req.body, campaign });
    if (!dateValidation.valid) {
      return res.status(dateValidation.statusCode).json({ error: dateValidation.error });
    }

    const latestAdUnit = await AdUnit.findOne({
      account: req.user.accountId,
      campaign: campaign._id,
      endDate: { $gt: dateValidation.endDate }
    }).sort({ endDate: -1 }).select('endDate');

    if (latestAdUnit) {
      return res.status(400).json({
        error: 'Campaign end date cannot be earlier than an existing ad unit end date'
      });
    }

    const updatePayload = pickFields(req.body, campaignUpdateFields);
    updatePayload.startDate = dateValidation.startDate;
    updatePayload.endDate = dateValidation.endDate;

    delete updatePayload.adUnitInventoryMappings;

    const updatedCampaignId = await runAtomicMutation(async (session) => {
      if (Array.isArray(req.body.adUnitInventoryMappings)) {
        await applyAdUnitInventoryMappings({
          accountId: req.user.accountId,
          campaignId: campaign._id,
          mappings: req.body.adUnitInventoryMappings,
          session
        });
      }

      const updatedCampaign = await Campaign.findOneAndUpdate(
        scopedRevisionFilter(campaign, { account: req.user.accountId }),
        updatePayload,
        {
          new: true,
          runValidators: true,
          ...(session ? { session } : {})
        }
      );
      if (!updatedCampaign) {
        const conflictError = new Error('Campaign changed during update. Refresh and try again.');
        conflictError.statusCode = 409;
        throw conflictError;
      }
      return updatedCampaign._id;
    }, { requireTransaction: Array.isArray(req.body.adUnitInventoryMappings) && req.body.adUnitInventoryMappings.length > 0 });

    const refreshedCampaign = await Campaign.findById(updatedCampaignId).populate({
      path: 'adUnits',
      populate: [{ path: 'inventory' }, { path: 'inventories' }]
    });

    res.json(refreshedCampaign);
  } catch (error) {
    if (error.code === 11000) {
      return res.status(409).json({ error: duplicateKeyMessage(error, 'Campaign') });
    }
    res.status(error.statusCode || 400).json({ error: error.message });
  }
};

exports.deleteCampaign = async (req, res) => {
  try {
    const campaign = await Campaign.findById(req.params.id);
    if (!campaign) return res.status(404).json({ error: 'Campaign not found' });

    if (campaign.account.toString() !== req.user.accountId) {
      return res.status(403).json({ error: 'Not authorized to delete this campaign' });
    }

    if (campaign.managedByBanner) {
      return res.status(409).json({ error: 'Manage this record from its Ad Unit.' });
    }
    const linkedAdUnitCount = await AdUnit.countDocuments({
      account: req.user.accountId,
      campaign: campaign._id
    });

    if (linkedAdUnitCount > 0) {
      return res.status(409).json({
        error: 'Campaign cannot be deleted while it still contains Ad Units. Move or delete the Ad Units first.',
        adUnitCount: linkedAdUnitCount
      });
    }

    const deletedCampaign = await Campaign.findOneAndDelete({
      _id: campaign._id,
      account: req.user.accountId,
      adUnits: { $size: 0 }
    });

    if (!deletedCampaign) {
      return res.status(409).json({
        error: 'Campaign cannot be deleted because its Ad Unit relationships changed. Refresh and try again.'
      });
    }

    res.json({ message: 'Campaign deleted' });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

exports.getCampaignStats = async (req, res) => {
  try {
    const campaign = await Campaign.findById(req.params.id);
    if (!campaign) return res.status(404).json({ error: 'Campaign not found' });

    if (campaign.account.toString() !== req.user.accountId) {
      return res.status(403).json({ error: 'Not authorized to access this campaign' });
    }

    const stats = await calculateCampaignStats(req.params.id);

    res.json({
      campaignId: campaign._id,
      campaignName: campaign.name,
      impressions: stats.totalImpressions,
      clicks: stats.totalClicks,
      ctr: `${stats.ctr}%`,
      lastUpdated: new Date()
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

exports.getCampaignAdUnitInventories = async (req, res) => {
  try {
    const campaignId = toObjectId(req.params.id);
    if (!campaignId) {
      return res.status(400).json({ error: 'Invalid campaign id' });
    }

    const campaign = await Campaign.findById(campaignId);
    if (!campaign) return res.status(404).json({ error: 'Campaign not found' });

    if (campaign.account.toString() !== req.user.accountId) {
      return res.status(403).json({ error: 'Not authorized to access this campaign' });
    }

    const adUnits = await AdUnit.find({
      account: req.user.accountId,
      campaign: campaign._id
    }).populate('inventories').populate('inventory');

    const mappings = adUnits.map((adUnit) => ({
      adUnitId: adUnit._id,
      adUnitName: adUnit.name,
      updatedAt: adUnit.updatedAt,
      inventoryIds: normalizeAdUnitInventoryIds(adUnit),
      inventories: Array.isArray(adUnit.inventories) ? adUnit.inventories : []
    }));

    res.json({ mappings });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

exports.updateCampaignAdUnitInventories = async (req, res) => {
  try {
    const campaignId = toObjectId(req.params.id);
    if (!campaignId) {
      return res.status(400).json({ error: 'Invalid campaign id' });
    }

    const campaign = await Campaign.findById(campaignId);
    if (!campaign) return res.status(404).json({ error: 'Campaign not found' });

    if (campaign.account.toString() !== req.user.accountId) {
      return res.status(403).json({ error: 'Not authorized to update this campaign' });
    }

    if (campaign.managedByBanner) {
      return res.status(409).json({ error: 'Manage this record from its Ad Unit.' });
    }
    const mappings = Array.isArray(req.body.mappings) ? req.body.mappings : [];
    await runAtomicMutation(async (session) => {
      await applyAdUnitInventoryMappings({
        accountId: req.user.accountId,
        campaignId: campaign._id,
        mappings,
        session
      });
    }, { requireTransaction: mappings.length > 0 });

    const adUnits = await AdUnit.find({
      account: req.user.accountId,
      campaign: campaign._id
    }).populate('inventories').populate('inventory');

    res.json({
      message: 'Ad unit inventory mappings updated',
      mappings: adUnits.map((adUnit) => ({
        adUnitId: adUnit._id,
        adUnitName: adUnit.name,
        inventoryIds: normalizeAdUnitInventoryIds(adUnit)
      }))
    });
  } catch (error) {
    res.status(error.statusCode || 400).json({ error: error.message });
  }
};

// Exported for focused regression tests. Campaign routes remain the only
// production callers, so this does not change the public HTTP API.
exports.applyAdUnitInventoryMappings = applyAdUnitInventoryMappings;
