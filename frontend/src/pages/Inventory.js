import React, { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { adUnitAPI, inventoryAPI, API_BASE_URL } from "../services/api";
import BannerDeliveryMarker from "../components/BannerDeliveryMarker";
import BannerPreview from "../components/BannerPreview";
import ChannelPicker from "../components/ChannelPicker";
import Modal from "../components/Modal";
import ReportingFilters from "../components/ReportingFilters";
import UiIcon from "../components/UiIcon";
import { useAuth } from "../contexts/AuthContext";
import { useToast } from "../contexts/ToastContext";
import { useConfirm } from "../contexts/ConfirmContext";
import { getApiErrorMessage } from "../utils/apiError";
import { channelFormFailure, channelSaveConfirmation, emptyChannelForm, sameBannerSelection, slugifyChannelKey, validateChannelForm } from "../utils/channelFormGuards";
import {
  doesInventoryMatchSearch,
  filterBannersForInventorySearch,
  getBannerChannelIds,
} from "../utils/inventorySearch";
import { sortAlphabetically, sortSelectedFirst } from "../utils/listOrdering";
import { getBannerDeliveryStatus, isAdUnitRunning } from "../utils/deliveryEligibility";
import { buildCmsScriptTag } from "../utils/cmsScript";
import "../styles/Inventory.css";

const isAdUnitLinkedToChannel = (adUnit, channelId) =>
  Boolean(channelId) && getBannerChannelIds(adUnit).has(String(channelId));

const formatMetric = (value) => new Intl.NumberFormat("en-US").format(Number(value) || 0);

const emptyChannelDetails = {
  linkedCount: 0,
  runningCount: 0,
  linkedAdUnits: [],
  runningAdUnits: [],
};

function ChannelMetrics({ stats }) {
  return (
    <span className="inventory-inline-metrics">
      <span title="Lifetime impressions delivered on this channel">
        Impressions: {formatMetric(stats?.impressions)}
      </span>
      <span>Clicks: {formatMetric(stats?.clicks)}</span>
      <span>CTR: {Number(stats?.ctr || 0).toFixed(2)}%</span>
    </span>
  );
}

function ChannelBannerPicker({ banners, selectedIds, onToggle, disabled = false, showEmptyHint = false }) {
  const selection = new Set(selectedIds);
  const orderedBanners = useMemo(() => {
    const remaining = new Map(banners.map((banner) => [String(banner._id), banner]));
    const selected = [];
    for (const id of selectedIds) {
      const banner = remaining.get(id);
      if (banner) {
        selected.push(banner);
        remaining.delete(id);
      }
    }
    return [...selected, ...remaining.values()];
  }, [banners, selectedIds]);

  return (
    <div className="inventory-form-adunits">
      <div className="inventory-form-adunits-header">
        <div className="inventory-form-adunits-label">Banner Ads</div>
        <span>{selection.size} selected</span>
      </div>
      {showEmptyHint && selection.size === 0 && (
        <p className="inventory-form-note">This channel can show ads once banners are linked.</p>
      )}
      {banners.length === 0 ? (
        <p className="no-data">No banner ads available.</p>
      ) : (
        <div className="selectable-checkbox-list inventory-adunit-list">
          {orderedBanners.map((banner) => {
            const bannerId = String(banner._id);
            const checked = selection.has(bannerId);
            return (
              <label key={bannerId} className={`selectable-checkbox-item ${checked ? "selected" : ""}`}>
                <span className="inventory-banner-thumbnail" aria-hidden="true">
                  <BannerPreview adUnit={banner} className="inventory-banner-thumbnail-image" deferUntilVisible />
                </span>
                <span className="inventory-adunit-choice-text">
                  <span className="inventory-adunit-choice-name">{banner.name}</span>
                  <span className="inventory-adunit-choice-meta">CRM Ad ID {banner.crmAdId || "Pending"}</span>
                  <span className="inventory-adunit-choice-meta">
                    <BannerDeliveryMarker status={getBannerDeliveryStatus(banner)} showOtherStatuses />
                  </span>
                </span>
                <input
                  type="checkbox"
                  checked={checked}
                  disabled={disabled}
                  onChange={(event) => onToggle(bannerId, event.target.checked)}
                />
              </label>
            );
          })}
        </div>
      )}
    </div>
  );
}

function updateChannelBannerSelection(fields, id, checked) {
  const otherIds = fields.adUnitIds.filter((selectedId) => selectedId !== id);
  return { ...fields, adUnitIds: checked ? [id, ...otherIds] : otherIds };
}

function Inventory({
  searchQuery = "",
  standalone = false,
  createOnly = false,
  channelOpenRequest,
  onChannelOpenHandled,
  onCloseSearchChannel,
  onOpenCreate,
  onReturnToList,
  onCreated,
  onStatusChange,
  onBeforeLeave,
}) {
  const { currentAccount, user, accounts } = useAuth();
  const channelFormId = useId();
  const [inventories, setInventories] = useState([]);
  const [adUnits, setAdUnits] = useState([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [pendingAction, setPendingAction] = useState(null);
  const [formError, setFormError] = useState(null);
  const { notifyError: setError, notifySuccess: setSuccessMessage } = useToast();
  const confirmAction = useConfirm();
  const [runningAdsOnly, setRunningAdsOnly] = useState(false);
  const [sortMode, setSortMode] = useState("name");
  const [isCmsSetupOpen, setIsCmsSetupOpen] = useState(false);
  const [selectedInventoryFilterIds, setSelectedInventoryFilterIds] = useState(
    [],
  );
  const [showChannelPicker, setShowChannelPicker] = useState(standalone);
  const [expandedSnippets, setExpandedSnippets] = useState({});
  const [selectedChannelId, setSelectedChannelId] = useState(null);
  const [inventorySummaryViewById, setInventorySummaryViewById] = useState({});
  const [form, setForm] = useState(emptyChannelForm);
  const [editingId, setEditingId] = useState(null);
  const [editingInventory, setEditingInventory] = useState(null);
  const [editBaseline, setEditBaseline] = useState({ adUnitIds: [] });
  const [editForm, setEditForm] = useState({
    name: "",
    key: "",
    description: "",
    isActive: true,
    adUnitIds: [],
  });
  const cmsScriptTag = buildCmsScriptTag(
    API_BASE_URL,
    window.location.origin,
    process.env.REACT_APP_DELIVERY_URL,
  );
  const editSessionRef = useRef(0);
  const loadRequestIdRef = useRef(0);
  const loadAbortControllerRef = useRef(null);
  const loadedAccountRef = useRef(null);
  const createPageAccount = useRef(null);
  const formErrorRef = useRef(null);
  const channelSearchOrigin = useRef(null);

  const editDirty = Boolean(editingId && editingInventory && (
    editForm.name.trim() !== (editingInventory.name || "").trim() ||
    slugifyChannelKey(editForm.key) !== (editingInventory.key || "") ||
    editForm.description.trim() !== (editingInventory.description || "").trim() ||
    editForm.isActive !== (editingInventory.isActive !== false) ||
    !sameBannerSelection(editForm.adUnitIds, editBaseline.adUnitIds)
  ));
  const dirty = createOnly
    ? Boolean(form.name.trim() || form.key.trim() || form.description.trim() || form.adUnitIds.length)
    : editDirty;
  const saving = Boolean(pendingAction);
  const leaveMessage = createOnly
    ? "This channel hasn’t been created. Your entries will be cleared."
    : `Your unsaved changes to ${editingInventory?.name || "this channel"} will be lost.`;

  useLayoutEffect(() => {
    onStatusChange?.({ dirty, saving, leaveMessage });
  }, [dirty, saving, leaveMessage, onStatusChange]);

  useLayoutEffect(() => () => onStatusChange?.({ dirty: false, saving: false }), [onStatusChange]);

  useEffect(() => {
    if (!formError) return;
    const target = formError.field
      ? document.getElementById(`${channelFormId}-${formError.field}`)
      : formErrorRef.current;
    target?.focus();
  }, [channelFormId, formError]);

  const isRunningAdUnit = useCallback((adUnit) => isAdUnitRunning(adUnit), []);

  const loadData = useCallback(async ({ silent = false } = {}) => {
    const requestId = loadRequestIdRef.current + 1;
    loadRequestIdRef.current = requestId;
    loadAbortControllerRef.current?.abort();
    const controller = new AbortController();
    loadAbortControllerRef.current = controller;
    const accountId = currentAccount?.id || null;

    if (!accountId) {
      setInventories([]);
      setAdUnits([]);
      setLoading(false);
      setRefreshing(false);
      loadedAccountRef.current = null;
      return;
    }

    const isInitialLoad = loadedAccountRef.current !== accountId;
    if (isInitialLoad && !silent) {
      setLoading(true);
    } else {
      setRefreshing(true);
    }
    try {
      const [inventoryResponse, adUnitResponse] = await Promise.all([
        inventoryAPI.getAll({ runningAdsOnly, includeStats: true }, { signal: controller.signal }),
        adUnitAPI.getAll({ view: "summary" }, { signal: controller.signal }),
      ]);

      if (loadRequestIdRef.current !== requestId) return;

      const inventoryList = inventoryResponse.data || [];
      const adUnitList = adUnitResponse.data || [];
      const uniqueInventories = Array.from(
        new Map(inventoryList.map((item) => [item._id, item])).values(),
      );
      const uniqueAdUnits = Array.from(
        new Map(adUnitList.map((item) => [item._id, item])).values(),
      );
      setInventories(uniqueInventories);
      setAdUnits(uniqueAdUnits);
      loadedAccountRef.current = accountId;
      setLoading(false);
      setRefreshing(false);
    } catch (err) {
      if (loadRequestIdRef.current !== requestId) return;
      if (err?.code === "ERR_CANCELED") return;
      setError("Failed to load channels");
      setLoading(false);
      setRefreshing(false);
    }
  }, [currentAccount?.id, runningAdsOnly, setError]);

  useEffect(() => () => loadAbortControllerRef.current?.abort(), []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  useEffect(() => {
    createPageAccount.current = createOnly ? currentAccount?.id : null;
    setIsCmsSetupOpen(false);
    setSelectedChannelId(null);
    channelSearchOrigin.current = null;
    setFormError(null);
    if (!createOnly) setForm(emptyChannelForm);
    if (createOnly) {
      editSessionRef.current += 1;
      setEditingId(null);
      setEditingInventory(null);
    }
    return () => { createPageAccount.current = null; };
  }, [createOnly, currentAccount?.id]);

  useEffect(() => {
    setLoading(true);
    setError(null);
    setInventories([]);
    setAdUnits([]);
    setSelectedInventoryFilterIds([]);
    setExpandedSnippets({});
    setInventorySummaryViewById({});
    editSessionRef.current += 1;
    setEditingId(null);
    setEditingInventory(null);
    setPendingAction(null);
    setEditForm({
      name: "",
      key: "",
      description: "",
      isActive: true,
      adUnitIds: [],
    });
    setForm(emptyChannelForm);
  }, [currentAccount?.id, setError]);

  const inventoryDetailsById = useMemo(() => {
    const detailsMap = new Map();

    inventories.forEach((inventory) => {
      const linkedAdUnits = adUnits.filter((adUnit) =>
        isAdUnitLinkedToChannel(adUnit, inventory._id),
      );
      const runningAdUnits = inventory.isActive ? linkedAdUnits.filter(isRunningAdUnit) : [];

      detailsMap.set(String(inventory._id), {
        linkedCount: linkedAdUnits.length,
        runningCount: runningAdUnits.length,
        linkedAdUnits,
        runningAdUnits,
      });
    });

    return detailsMap;
  }, [inventories, adUnits, isRunningAdUnit]);

  const sortedAdUnits = useMemo(() => sortAlphabetically(adUnits), [adUnits]);

  const inventoryFilterOptions = useMemo(
    () =>
      [...inventories]
        .map((inventory) => ({
          id: String(inventory?._id || ""),
          name: String(inventory?.name || "Untitled Channel"),
        }))
        .sort((a, b) =>
          a.name.localeCompare(b.name, undefined, { sensitivity: "base" }),
        ),
    [inventories],
  );

  useEffect(() => {
    const optionIds = new Set(inventoryFilterOptions.map((entry) => entry.id));
    setSelectedInventoryFilterIds((prev) => {
      const next = prev.filter((id) => optionIds.has(String(id)));
      return next.length === prev.length ? prev : next;
    });
  }, [inventoryFilterOptions]);

  const selectedInventoryFilterSet = useMemo(
    () => new Set(selectedInventoryFilterIds.map((id) => String(id))),
    [selectedInventoryFilterIds],
  );

  const hasInventorySelectionFilter = selectedInventoryFilterIds.length > 0;
  const orderedInventoryFilterOptions = useMemo(
    () =>
      sortSelectedFirst(
        inventoryFilterOptions,
        (option) => selectedInventoryFilterSet.has(option.id),
      ),
    [inventoryFilterOptions, selectedInventoryFilterSet],
  );

  const sortedInventories = useMemo(() => {
    const normalizedSearch = String(searchQuery || "")
      .trim()
      .toLowerCase();
    const hasSelectionFilter = selectedInventoryFilterIds.length > 0;
    const rows = [...inventories];
    // Keep the active editor mounted even when a successful save removes the
    // channel from the running-only result or from the current title filter.
    if (editingInventory && !rows.some((row) => row._id === editingId)) {
      rows.push(editingInventory);
    }
    return rows
      .map((inventory, index) => ({ inventory, index }))
      .filter(({ inventory }) => {
        if (inventory._id === editingId) return true;
        if (!normalizedSearch) return true;
        const details = inventoryDetailsById.get(String(inventory?._id));
        if (!details) return false;
        const summaryView =
          inventorySummaryViewById[inventory?._id] || "linked";
        const currentBanners =
          summaryView === "running"
            ? details.runningAdUnits
            : details.linkedAdUnits;

        return doesInventoryMatchSearch(
          inventory,
          currentBanners,
          normalizedSearch,
        );
      })
      .filter(({ inventory }) => {
        if (inventory._id === editingId) return true;
        if (!hasSelectionFilter) return true;
        const inventoryId = String(inventory?._id || "");
        return selectedInventoryFilterSet.has(inventoryId);
      })
      .sort((a, b) => {
        if (sortMode === "mostActiveAdUnits") {
          const aDetails = inventoryDetailsById.get(String(a.inventory?._id));
          const bDetails = inventoryDetailsById.get(String(b.inventory?._id));
          const runningDelta =
            Number(bDetails?.runningCount || 0) -
            Number(aDetails?.runningCount || 0);
          if (runningDelta !== 0) return runningDelta;
        }
        const nameA = (a.inventory?.name || "").toLowerCase();
        const nameB = (b.inventory?.name || "").toLowerCase();
        if (nameA < nameB) return -1;
        if (nameA > nameB) return 1;
        return a.index - b.index;
      })
      .map(({ inventory }) => inventory);
  }, [
    inventories,
    editingId,
    editingInventory,
    searchQuery,
    sortMode,
    selectedInventoryFilterIds,
    selectedInventoryFilterSet,
    inventoryDetailsById,
    inventorySummaryViewById,
  ]);

  const selectedInventoryFilterSummary = useMemo(() => {
    const selectedOptions = inventoryFilterOptions.filter((entry) =>
      selectedInventoryFilterSet.has(entry.id),
    );
    if (
      selectedOptions.length === 0 ||
      selectedOptions.length === inventoryFilterOptions.length
    ) {
      return "All Channels";
    }
    if (selectedOptions.length === 1) {
      return selectedOptions[0].name;
    }
    if (selectedOptions.length === 2) {
      return `${selectedOptions[0].name}, ${selectedOptions[1].name}`;
    }
    return `${selectedOptions[0].name} +${selectedOptions.length - 1}`;
  }, [inventoryFilterOptions, selectedInventoryFilterSet]);

  const showCopiedFeedback = () => {
    setSuccessMessage("Copied to the clipboard");
  };

  const toggleSnippetExpanded = (inventoryId) => {
    setExpandedSnippets((prev) => ({
      ...prev,
      [inventoryId]: !prev[inventoryId],
    }));
  };

  const getSummaryView = (inventoryId) =>
    inventorySummaryViewById[inventoryId] || "linked";

  const setSummaryView = (inventoryId, view) => {
    setInventorySummaryViewById((prev) => ({
      ...prev,
      [inventoryId]: view,
    }));
  };

  const toggleInventoryFilterSelection = (inventoryId) => {
    const normalizedId = String(inventoryId || "");
    setSelectedInventoryFilterIds((prev) => {
      const next = new Set(prev.map((id) => String(id)));
      if (next.has(normalizedId)) {
        next.delete(normalizedId);
      } else {
        next.add(normalizedId);
      }
      return [...next];
    });
  };

  const selectAllInventoryFilters = () => {
    setSelectedInventoryFilterIds(
      inventoryFilterOptions.map((option) => option.id),
    );
  };

  const clearInventoryFilters = () => {
    setSelectedInventoryFilterIds([]);
  };

  const copyToClipboard = async (text) => {
    try {
      if (!navigator.clipboard?.writeText) {
        throw new Error("Clipboard API unavailable");
      }
      await navigator.clipboard.writeText(text);
      showCopiedFeedback();
      return true;
    } catch (copyError) {
      setError("Failed to copy");
      return false;
    }
  };

  const generateCopyName = (baseName, existingNames) => {
    const clean = baseName.trim();
    const match = clean.match(/^(.*?)(?:\s+(\d+))$/);
    let base = clean;
    let num = null;

    if (match) {
      base = (match[1] || clean).trim();
      num = parseInt(match[2], 10);
    }

    if (num !== null) {
      const candidate = `${base} ${num + 1}`;
      if (!existingNames.has(candidate)) return candidate;
    }

    let i = 2;
    let candidate = `${clean} ${i}`;
    while (existingNames.has(candidate)) {
      i += 1;
      candidate = `${clean} ${i}`;
    }

    return candidate;
  };

  const generateCopyKey = (baseKey, existingKeys) => {
    const clean = slugifyChannelKey(baseKey);
    const match = clean.match(/^(.*?)-(\d+)$/);
    let base = clean;
    let num = null;

    if (match) {
      base = match[1];
      num = parseInt(match[2], 10);
    }

    if (num !== null) {
      const candidate = `${base}-${num + 1}`;
      if (!existingKeys.has(candidate)) return candidate;
    }

    let i = 2;
    let candidate = `${clean}-${i}`;
    while (existingKeys.has(candidate)) {
      i += 1;
      candidate = `${clean}-${i}`;
    }

    return candidate;
  };

  const handleCreate = async (e) => {
    e.preventDefault();
    if (pendingAction) return;
    const validation = validateChannelForm(form, inventories);
    setFormError(validation);
    if (validation) return;
    setError(null);
    setPendingAction({ type: "create", id: "new" });

    try {
      await inventoryAPI.create({
        expectedAccountId: createPageAccount.current,
        name: form.name,
        key: form.key,
        description: form.description,
        adUnitIds: form.adUnitIds,
      });

      setForm(emptyChannelForm);
      setSuccessMessage("Channel created");
      await loadData({ silent: true });
      if (createOnly && createPageAccount.current === currentAccount?.id) {
        (onCreated || onReturnToList)?.();
      }
    } catch (err) {
      setFormError(channelFormFailure(err, "create", form.name.trim()));
    } finally {
      setPendingAction(null);
    }
  };

  const startEdit = (inventory) => {
    if (pendingAction) return;
    setFormError(null);
    editSessionRef.current += 1;
    const linkedIds = sortedAdUnits
      .filter((unit) => isAdUnitLinkedToChannel(unit, inventory._id))
      .map((unit) => String(unit._id));
    setEditBaseline({ updatedAt: inventory.updatedAt, adUnitIds: linkedIds });
    setEditingId(inventory._id);
    setEditingInventory(inventory);
    setEditForm({
      name: inventory.name || "",
      key: inventory.key || "",
      description: inventory.description || "",
      isActive: inventory.isActive !== false,
      adUnitIds: linkedIds,
    });
  };

  const cancelEdit = useCallback(() => {
    editSessionRef.current += 1;
    setEditingId(null);
    setEditingInventory(null);
    setFormError(null);
    setEditForm({
      name: "",
      key: "",
      description: "",
      isActive: true,
      adUnitIds: [],
    });
  }, []);

  useEffect(() => {
    if (!channelOpenRequest || createOnly) return;
    const { id } = channelOpenRequest;
    if (runningAdsOnly && !inventories.some((channel) => String(channel._id) === id)) {
      setRunningAdsOnly(false);
    }
    cancelEdit();
    setIsCmsSetupOpen(false);
    setShowChannelPicker(false);
    channelSearchOrigin.current = channelOpenRequest;
    setSelectedChannelId(id);
    onChannelOpenHandled?.();
  }, [cancelEdit, channelOpenRequest, createOnly, inventories, onChannelOpenHandled, runningAdsOnly]);

  const confirmLeave = () => {
    if (saving) return false;
    if (!dirty) return true;
    return onBeforeLeave ? onBeforeLeave() : confirmAction({
      title: "Leave without saving?",
      message: leaveMessage,
      cancelLabel: "Keep editing",
      confirmLabel: "Close",
      compactActions: true,
    });
  };

  const cancelEditing = async () => {
    if (await confirmLeave()) cancelEdit();
  };

  const closeChannelDetails = async () => {
    if (!await confirmLeave()) return;
    const origin = channelSearchOrigin.current;
    channelSearchOrigin.current = null;
    cancelEdit();
    setSelectedChannelId(null);
    if (origin?.id === selectedChannelId) onCloseSearchChannel?.(origin);
  };

  const openListedChannel = (id) => {
    channelSearchOrigin.current = null;
    setSelectedChannelId(String(id));
  };

  const handleUpdate = async (e) => {
    e.preventDefault();
    if (pendingAction) return;
    const validation = validateChannelForm(editForm, inventories, editingId);
    setFormError(validation);
    if (validation) return;
    setError(null);
    const targetId = editingId;
    const editSession = editSessionRef.current;
    const { adUnitIds, ...metadata } = editForm;
    const removedBannerIds = editBaseline.adUnitIds.filter((id) => !adUnitIds.includes(id));
    const review = channelSaveConfirmation(editingInventory, editForm, removedBannerIds,
      (id) => editingInventory.isActive !== false && adUnits.some((unit) => String(unit._id) === id && isRunningAdUnit(unit)));

    try {
      if (review) {
        setPendingAction({ type: "reviewUpdate", id: targetId });
        if (!await confirmAction(review) || editSession !== editSessionRef.current) return;
      }
      setPendingAction({ type: "update", id: targetId });
      const changed = !sameBannerSelection(adUnitIds, editBaseline.adUnitIds);
      const response = await inventoryAPI.update(targetId, {
        ...metadata, _expectedUpdatedAt: editBaseline.updatedAt,
        ...(changed ? { adUnitIds, _expectedAdUnitIds: editBaseline.adUnitIds } : {}),
      });
      if (editSession !== editSessionRef.current) return;
      setEditingInventory((previous) => ({ ...previous, ...response.data }));
      // Rebase on the successful write so a second save does not send a stale
      // revision or replay old assignments. Only Cancel exits edit mode.
      setEditBaseline({ updatedAt: response.data.updatedAt, adUnitIds: [...adUnitIds] });
      setEditForm({
        name: response.data.name || "",
        key: response.data.key || "",
        description: response.data.description || "",
        isActive: response.data.isActive !== false,
        adUnitIds: [...adUnitIds],
      });
      setSuccessMessage("Channel updated");
      await loadData({ silent: true });
    } catch (err) {
      if (editSession === editSessionRef.current) setFormError(channelFormFailure(err, "update", editForm.name));
    } finally {
      setPendingAction((pending) => pending?.id === targetId ? null : pending);
    }
  };

  const handleDelete = async (inventory) => {
    if (pendingAction) return;
    const linkedAdUnits = adUnits.filter((adUnit) =>
      isAdUnitLinkedToChannel(adUnit, inventory._id),
    );
    if (linkedAdUnits.length > 0) {
      const count = linkedAdUnits.length;
      setError(`Cannot delete ${inventory.name}. Unlink ${count} banner${count === 1 ? "" : "s"} in Edit first.`);
      return;
    }

    setPendingAction({ type: "delete", id: inventory._id });
    try {
      if (!await confirmAction({
        title: `Delete ${inventory.name}?`,
        message: "This is permanent. Existing CMS placements for this channel will stop working.",
        confirmLabel: "Delete channel",
        compactActions: true,
      })) return;
      setError(null);
      await inventoryAPI.delete(inventory._id);
      setSelectedChannelId((selectedId) => selectedId === String(inventory._id) ? null : selectedId);
      setSuccessMessage("Channel deleted");
      await loadData({ silent: true });
    } catch (err) {
      setError(getApiErrorMessage(err, "Failed to delete channel"));
    } finally {
      setPendingAction(null);
    }
  };

  const handleDuplicate = async (inventory) => {
    if (pendingAction) return;
    const existingNames = new Set(inventories.map((item) => item.name));
    const existingKeys = new Set(inventories.map((item) => item.key));
    const name = generateCopyName(inventory.name, existingNames);
    const key = generateCopyKey(inventory.key, existingKeys);
    setPendingAction({ type: "duplicate", id: inventory._id });

    try {
      if (!await confirmAction({
        title: `Duplicate ${inventory.name}?`,
        message: `Creates “${name}” without linked banners.`,
        confirmLabel: "Duplicate",
        compactActions: true,
      })) return;
      setError(null);
      await inventoryAPI.create({
        expectedAccountId: currentAccount?.id,
        name,
        key,
        description: inventory.description || "",
      });

      setSuccessMessage("Channel duplicated");
      await loadData({ silent: true });
    } catch (err) {
      setError(channelFormFailure(err, "duplicate", name).message);
    } finally {
      setPendingAction(null);
    }
  };

  const generalFormError = formError && !formError.field && (
    <p className="inventory-form-error" ref={formErrorRef} role="alert" tabIndex={-1}>
      {formError.message}
    </p>
  );

  const fieldErrorProps = (field) => ({
    id: `${channelFormId}-${field}`,
    "aria-labelledby": `${channelFormId}-${field}-label`,
    "aria-invalid": formError?.field === field || undefined,
    "aria-describedby": formError?.field === field ? `${channelFormId}-${field}-error` : undefined,
  });

  const fieldErrorMessage = (field) => formError?.field === field && (
    <span className="inventory-field-error" id={`${channelFormId}-${field}-error`} role="alert">
      {formError.message}
    </span>
  );

  const changeTextField = (setFields, field, value) => {
    setFields((current) => ({ ...current, [field]: value }));
    if (formError?.field === field) setFormError(null);
  };

  if (
    user?.role === "editor" &&
    (!Array.isArray(accounts) || accounts.length === 0 || !currentAccount?.id)
  ) {
    return (
      <div className="inventory-page">
        <div className="no-data">
          No account has been shared with you yet. Please contact the account
          owner.
        </div>
      </div>
    );
  }

  if (loading) return <div className="loading">Loading channels...</div>;

  if (standalone && showChannelPicker) {
    const options = inventoryFilterOptions.flatMap((option) => {
      const details = inventoryDetailsById.get(option.id);
      return doesInventoryMatchSearch(option, details?.linkedAdUnits || [], searchQuery)
        ? [{ ...option, linkedCount: details?.linkedCount || 0 }]
        : [];
    });

    return (
      <ChannelPicker
        key={currentAccount?.id}
        options={options}
        selectedIds={selectedInventoryFilterIds}
        onSelect={(ids) => {
          setSelectedInventoryFilterIds(ids);
          if (ids.length === 1) {
            openListedChannel(ids[0]);
          }
          setShowChannelPicker(false);
          window.scrollTo(0, 0);
        }}
        onCancel={() => {
          setShowChannelPicker(false);
          window.scrollTo(0, 0);
        }}
      />
    );
  }

  if (createOnly) {
    return (
      <main className="inventory-page inventory-create-page" aria-label="Create Channel Ad">
        <header className="inventory-header">
          <h1>Create Channel Ad</h1>
        </header>
        <section aria-label="Channel details">
          <form id={channelFormId} onSubmit={handleCreate} className="inventory-form" noValidate>
            {generalFormError}
            <label className="inventory-field">
              <span id={`${channelFormId}-name-label`}>Name</span>
              <input
                {...fieldErrorProps("name")}
                type="text"
                placeholder="e.g., Homepage Banner"
                value={form.name}
                onChange={(e) => changeTextField(setForm, "name", e.target.value)}
                disabled={saving}
                required
              />
              {fieldErrorMessage("name")}
            </label>
            <label className="inventory-field">
              <span id={`${channelFormId}-key-label`}>Key <small>Optional</small></span>
              <input
                {...fieldErrorProps("key")}
                type="text"
                placeholder="e.g., homepage-banner"
                value={form.key}
                onChange={(e) => changeTextField(setForm, "key", e.target.value)}
                disabled={saving}
              />
              {fieldErrorMessage("key")}
            </label>
            <label className="inventory-field inventory-description-field">
              <span>Description <small>Optional</small></span>
              <input
                type="text"
                placeholder="Where this channel is used"
                value={form.description}
                onChange={(e) => changeTextField(setForm, "description", e.target.value)}
                disabled={saving}
              />
            </label>
            <ChannelBannerPicker
              banners={sortedAdUnits}
              selectedIds={form.adUnitIds}
              disabled={saving}
              showEmptyHint
              onToggle={(id, checked) => setForm((prev) => updateChannelBannerSelection(prev, id, checked))}
            />
          </form>
        </section>
        <footer className="form-actions" data-app-fixed-footer>
          <button
            type="button"
            className="btn btn-secondary inventory-back-button"
            onClick={onReturnToList}
            disabled={saving}
          >
            <UiIcon name="arrow-left" size={20} />
            Back to Channel Management
          </button>
          <button
            type="submit"
            form={channelFormId}
            className="btn btn-primary"
            disabled={saving}
          >
            {saving ? "Creating…" : "Save"}
          </button>
        </footer>
      </main>
    );
  }

  const selectedChannel = inventories.find((inventory) => String(inventory._id) === selectedChannelId);
  const activeChannel = editingInventory || selectedChannel;
  const details = inventoryDetailsById.get(String(activeChannel?._id)) || emptyChannelDetails;
  const summaryView = getSummaryView(activeChannel?._id);
  const currentBanners = filterBannersForInventorySearch(
    summaryView === "running" ? details.runningAdUnits : details.linkedAdUnits,
    searchQuery,
    activeChannel?.name,
  );
  const isSnippetExpanded = Boolean(expandedSnippets[activeChannel?._id]);
  const channelTag = activeChannel &&
    `<div data-inventory="${activeChannel.key}" data-inventory-id="${activeChannel._id}" data-width="100%"></div>`;

  const channelFilters = [
    {
      key: "running-ads",
      label: "Running Ads",
      value: runningAdsOnly ? "yes" : "no",
      onChange: (value) => setRunningAdsOnly(value === "yes"),
      options: [
        { _id: "no", name: "All Channels" },
        { _id: "yes", name: "Show only running ads" },
      ],
    },
    {
      key: "channel-sort",
      label: "Sort By",
      value: sortMode,
      onChange: setSortMode,
      options: [
        { _id: "name", name: "Channel Name" },
        { _id: "mostActiveAdUnits", name: "Most Active Banner Ads" },
      ],
    },
    {
      key: "channel-selection",
      label: "Filter Channels",
      disabled: standalone && Boolean(pendingAction),
      onOpen: standalone ? () => {
        setShowChannelPicker(true);
        window.scrollTo(0, 0);
      } : undefined,
      renderControl: (firstControlRef) => (
        <>
          <div className="inventory-filter-actions">
            <button
              type="button"
              ref={firstControlRef}
              className="btn btn-secondary btn-sm"
              onClick={selectAllInventoryFilters}
            >
              Select All
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={clearInventoryFilters}
            >
              Clear
            </button>
          </div>
          <p className="inventory-filter-summary" role="status">{selectedInventoryFilterSummary}</p>
          {orderedInventoryFilterOptions.length === 0 ? (
            <p className="no-data">No channels available.</p>
          ) : (
            <div className="inventory-filter-options" role="group" aria-label="Channels">
              {orderedInventoryFilterOptions.map(({ id, name }) => (
                <label key={id} className="inventory-filter-option">
                  <input
                    type="checkbox"
                    checked={selectedInventoryFilterSet.has(id)}
                    onChange={() => toggleInventoryFilterSelection(id)}
                  />
                  <span>{name}</span>
                </label>
              ))}
            </div>
          )}
        </>
      ),
    },
  ];

  return (
    <div className="inventory-page inventory-with-filters">
      <header className="inventory-header">
        <div className="inventory-header-copy">
          <h1>Channel Management</h1>
          <span
            className={`background-refresh-status${refreshing ? " is-visible" : ""}`}
            role="status"
            aria-live="polite"
          >
            {refreshing ? "Refreshing…" : ""}
          </span>
        </div>
        <div className="inventory-header-actions">
          <button
            type="button"
            className="btn btn-secondary inventory-list-action inventory-cms-button"
            aria-haspopup="dialog"
            onClick={() => setIsCmsSetupOpen(true)}
          >
            CMS Setup
          </button>
          {onOpenCreate && (
            <button type="button" className="btn btn-primary inventory-list-action inventory-create-button" onClick={onOpenCreate}>
              Create Channel Ad
            </button>
          )}
        </div>
      </header>

      <Modal
        isOpen={isCmsSetupOpen}
        title="CMS Setup"
        fullScreen={false}
        contentClassName="editor-panel-modal cms-setup-modal"
        onClose={() => setIsCmsSetupOpen(false)}
      >
        <div className="ad-unit-cms-description">
          Add this script inside the {`<Head>`} element of your website or
          CMS template.
        </div>
        {cmsScriptTag ? (
          <code className="ad-unit-cms-code">{cmsScriptTag}</code>
        ) : (
          <p role="alert">The public delivery URL is not configured correctly. Configure REACT_APP_API_URL or REACT_APP_DELIVERY_URL before copying the CMS tag.</p>
        )}
        <div className="ad-unit-cms-actions">
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={!cmsScriptTag}
            onClick={async () => {
              await copyToClipboard(`${cmsScriptTag}\n`);
            }}
          >
            Copy CMS Tag
          </button>
        </div>
      </Modal>

      <section className="inventory-list-card" aria-label="Available channels">
        <div className="inventory-list">
          {sortedInventories.length === 0 && (
            <p className="no-data">
              {hasInventorySelectionFilter
                ? "No channels match the selected filters."
                : String(searchQuery || "").trim()
                  ? "No channels found for this search."
                : runningAdsOnly
                  ? "No channels with running ads found."
                  : "No channels found for this account."}
            </p>
          )}
          {sortedInventories.map((inventory) => {
            const channelDetails = inventoryDetailsById.get(String(inventory._id)) || emptyChannelDetails;
            return (
              <article key={inventory._id} className="inventory-channel-card">
                <button
                  type="button"
                  className="inventory-channel-open"
                  aria-haspopup="dialog"
                  onClick={() => openListedChannel(inventory._id)}
                >
                  <span className="ad-unit-cms-label inventory-channel-card-heading">
                    <span className="inventory-name">{inventory.name}</span>
                    <ChannelMetrics stats={inventory.deliveryStats} />
                  </span>
                  <span className="inventory-collapsed-summary">
                    <span>Linked Banner Ads: {channelDetails.linkedCount}</span>
                    <span>Running Banner Ads: {channelDetails.runningCount}</span>
                  </span>
                </button>
                <button
                  type="button"
                  className="btn btn-primary inventory-list-action inventory-channel-duplicate"
                  aria-label={`Duplicate ${inventory.name}`}
                  disabled={Boolean(pendingAction)}
                  onClick={() => handleDuplicate(inventory)}
                >
                  Duplicate
                </button>
              </article>
            );
          })}
        </div>
      </section>

      <ReportingFilters
        key={currentAccount?.id}
        fields={channelFilters}
        groupLabel="Channel filters"
        singleRow
      />

      {activeChannel && (
        <Modal
          key={editingId ? "edit-channel" : "channel-details"}
          isOpen
          title={editingId ? "Edit Channel" : activeChannel.name}
          fullScreen={false}
          contentClassName="editor-panel-modal inventory-channel-modal"
          onClose={closeChannelDetails}
          headerActions={!editingId && <ChannelMetrics stats={activeChannel.deliveryStats} />}
          footerActions={editingId ? (
            <>
              <button
                type="submit"
                form={channelFormId}
                className="btn btn-primary btn-sm"
                disabled={Boolean(pendingAction)}
              >
                {pendingAction?.type === "update" &&
                pendingAction?.id === activeChannel._id
                  ? "Saving…"
                  : "Save Changes"}
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={cancelEditing}
                disabled={Boolean(pendingAction)}
              >
                Cancel
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={Boolean(pendingAction)}
                onClick={() => startEdit(activeChannel)}
              >
                Edit
              </button>
              <button
                type="button"
                className="btn btn-danger btn-sm"
                disabled={Boolean(pendingAction)}
                onClick={() => handleDelete(activeChannel)}
              >
                Delete
              </button>
            </>
          )}
        >
          {editingId ? (
            <form
              id={channelFormId}
              onSubmit={handleUpdate}
              className="inventory-edit-form"
              noValidate
            >
              <fieldset disabled={Boolean(pendingAction)} style={{ display: "contents" }}>
                {generalFormError}
                <label className="inventory-field inventory-edit-compact-field">
                  <span id={`${channelFormId}-name-label`}>Name</span>
                  <input
                    {...fieldErrorProps("name")}
                    type="text"
                    value={editForm.name}
                    onChange={(e) => changeTextField(setEditForm, "name", e.target.value)}
                    required
                  />
                  {fieldErrorMessage("name")}
                </label>
                <label className="inventory-field inventory-edit-compact-field">
                  <span id={`${channelFormId}-key-label`}>Key</span>
                  <input
                    {...fieldErrorProps("key")}
                    type="text"
                    value={editForm.key}
                    onChange={(e) => changeTextField(setEditForm, "key", e.target.value)}
                  />
                  {fieldErrorMessage("key")}
                </label>
                <label className="inventory-toggle">
                  <input
                    type="checkbox"
                    checked={editForm.isActive}
                    onChange={(e) =>
                      setEditForm({
                        ...editForm,
                        isActive: e.target.checked,
                      })
                    }
                  />
                  Active
                </label>
                <label className="inventory-field inventory-edit-description-field">
                  <span>Description</span>
                  <input
                    type="text"
                    value={editForm.description}
                    onChange={(e) =>
                      setEditForm({
                        ...editForm,
                        description: e.target.value,
                      })
                    }
                  />
                </label>
                <ChannelBannerPicker
                  banners={sortedAdUnits}
                  selectedIds={editForm.adUnitIds}
                  onToggle={(id, checked) => setEditForm((prev) => updateChannelBannerSelection(prev, id, checked))}
                />
              </fieldset>
            </form>
          ) : (
            <div className="inventory-channel-body">
              <div className="inventory-channel-summary">
                <div className="inventory-channel-meta">
                  <span className="inventory-key">Key: {activeChannel.key}</span>
                  <span className={`inventory-status ${activeChannel.isActive ? "active" : "inactive"}`}>
                    {activeChannel.isActive ? "Active" : "Inactive"}
                  </span>
                </div>
                <div
                  className="inventory-performance-summary"
                  role="tablist"
                  aria-label="Banner ad scope"
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={summaryView === "linked"}
                    className={`inventory-summary-toggle ${summaryView === "linked" ? "is-active" : ""}`}
                    onClick={() => setSummaryView(activeChannel._id, "linked")}
                  >
                    Linked Banner Ads: {details.linkedCount}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={summaryView === "running"}
                    className={`inventory-summary-toggle ${summaryView === "running" ? "is-active" : ""}`}
                    onClick={() => setSummaryView(activeChannel._id, "running")}
                  >
                    Running Banner Ads: {details.runningCount}
                  </button>
                </div>
              </div>
              {activeChannel.description && (
                <div className="inventory-desc">{activeChannel.description}</div>
              )}
              {currentBanners.length === 0 ? (
                <div className="inventory-performance-empty">
                  {summaryView === "running"
                    ? "No running Banner Ads in this channel."
                    : "No linked Banner Ads in this channel."}
                </div>
              ) : (
                <div className="inventory-banner-list">
                  {currentBanners.map((banner) => (
                    <div key={banner._id} className="inventory-adunit-line">
                      <strong>{banner.name}</strong>
                      <span><BannerDeliveryMarker status={getBannerDeliveryStatus(banner)} showOtherStatuses /></span>
                      <span className="inventory-banner-metric">Impressions {formatMetric(banner.impressions)}</span>
                      <span className="inventory-banner-metric">Clicks {formatMetric(banner.clicks)}</span>
                      <span className="inventory-banner-metric">CTR {(Number(banner.ctr) || 0).toFixed(2)}%</span>
                    </div>
                  ))}
                </div>
              )}

              <div
                className={`inventory-snippet ${isSnippetExpanded ? "is-expanded" : ""}`}
              >
                <button
                  type="button"
                  className="inventory-snippet-toggle"
                  aria-expanded={isSnippetExpanded}
                  onClick={() =>
                    toggleSnippetExpanded(activeChannel._id)
                  }
                >
                  <span className="inventory-snippet-label">
                    CMS Tag
                  </span>
                  <span
                    className="inventory-snippet-toggle-icon"
                    aria-hidden="true"
                  >
                    {isSnippetExpanded ? "▾" : "▸"}
                  </span>
                </button>
                {isSnippetExpanded && (
                  <div className="inventory-snippet-body">
                    <code>{channelTag}</code>
                    <div className="inventory-snippet-actions">
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => copyToClipboard(channelTag)}
                      >
                        Copy Tag
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}
        </Modal>
      )}

    </div>
  );
}

export default Inventory;
