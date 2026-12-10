import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import AdUnitForm from "../components/AdUnitForm";
import BannerPreview from "../components/BannerPreview";
import Modal from "../components/Modal";
import UiIcon from "../components/UiIcon";
import { useAuth } from "../contexts/AuthContext";
import { useConfirmBannerLeave, useConfirmBannerStatusChange } from "../contexts/ConfirmContext";
import { useToast } from "../contexts/ToastContext";
import { adUnitAPI, inventoryAPI } from "../services/api";
import { getApiErrorMessage } from "../utils/apiError";
import { getBannerDeliveryStatus } from "../utils/deliveryEligibility";
import { getDuplicateDateWindow } from "../utils/editorState";
import { getBannerChannelIds, matchesBannerSearch } from "../utils/inventorySearch";
import "../styles/Dashboard.css";

const columns = [
  ["startDate", "Start / End"],
  ["name", "Name"],
  ["impressions", "Total Impressions"],
  ["impressionsToday", "Impressions Today"],
  ["clicks", "Clicks"],
  ["clicksToday", "Clicks Today"],
  ["ctr", "CTR"],
];

const numbers = new Intl.NumberFormat("en-US");
const formatDate = (date) => date ? new Date(date).toLocaleDateString() : "—";

function nextCopyName(name, banners) {
  const usedNames = new Set(banners.map((banner) => banner.name.trim().toLowerCase()));
  const base = name.trim();
  let candidate = `${base} (Copy)`;
  for (let number = 2; usedNames.has(candidate.toLowerCase()); number++) {
    candidate = `${base} (Copy ${number})`;
  }
  return candidate;
}

function AdUnitList({ searchQuery, onEditStatusChange }) {
  const { notifyError, notifySuccess } = useToast();
  const confirmBannerLeave = useConfirmBannerLeave();
  const confirmBannerStatusChange = useConfirmBannerStatusChange();
  const [banners, setBanners] = useState([]);
  const [channels, setChannels] = useState([]);
  const [channelId, setChannelId] = useState("");
  const [sort, setSort] = useState({ field: "startDate", direction: -1 });
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [revision, setRevision] = useState(0);
  const [editor, setEditor] = useState(null);
  const [formStatus, setFormStatus] = useState({ dirty: false, saving: false });
  const [action, setAction] = useState(null);
  const actionRef = useRef(null);
  const reportFormStatus = useCallback((status) => {
    setFormStatus(status);
    onEditStatusChange?.(status);
  }, [onEditStatusChange]);

  useEffect(() => () => actionRef.current?.abort(), []);

  useEffect(() => {
    const controller = new AbortController();
    const config = { signal: controller.signal };
    setRefreshing(true);
    Promise.all([
      adUnitAPI.getAll({ view: "summary" }, config),
      inventoryAPI.getAll(undefined, config),
    ]).then(([bannerResponse, channelResponse]) => {
      if (controller.signal.aborted) return;
      setBanners(bannerResponse.data || []);
      setChannels((channelResponse.data || []).sort((a, b) => a.name.localeCompare(b.name)));
      setLoadError("");
    }).catch((error) => {
      if (!controller.signal.aborted) setLoadError(getApiErrorMessage(error, "Unable to load Banner Ads."));
    }).finally(() => {
      if (!controller.signal.aborted) {
        setLoading(false);
        setRefreshing(false);
      }
    });
    return () => controller.abort();
  }, [revision]);

  const visibleBanners = useMemo(() => banners
    .filter((banner) => matchesBannerSearch(banner, searchQuery)
      && (!channelId || getBannerChannelIds(banner).has(channelId)))
    .sort((a, b) => {
      let order;
      if (sort.field === "name") order = a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
      else if (sort.field === "startDate") order = (Date.parse(a.startDate) || 0) - (Date.parse(b.startDate) || 0);
      else order = (Number(a[sort.field]) || 0) - (Number(b[sort.field]) || 0);
      return order * sort.direction || a.name.localeCompare(b.name);
    }), [banners, channelId, searchQuery, sort]);

  const runAction = async (type, perform) => {
    if (actionRef.current) return;
    const controller = new AbortController();
    actionRef.current = controller;
    setAction(type);
    try {
      await perform(controller.signal);
    } catch (error) {
      if (!controller.signal.aborted) notifyError(getApiErrorMessage(error, "Unable to update Banner Ad."));
    } finally {
      actionRef.current = null;
      if (!controller.signal.aborted) setAction(null);
    }
  };

  const openEditor = (banner) => runAction("load", async (signal) => {
    const response = await adUnitAPI.getById(banner._id, { signal });
    if (!signal.aborted) setEditor({ banner: response.data });
  });

  const submitBanner = (payload) => runAction("save", async (signal) => {
    const { data } = editor.banner
      ? await adUnitAPI.update(editor.banner._id, payload, { signal })
      : await adUnitAPI.create(payload, { signal });
    if (signal.aborted) return;
    setBanners((items) => editor.banner
      ? items.map((item) => item._id === data._id ? { ...item, ...data } : item)
      : [...items, data]);
    notifySuccess(editor.banner ? "Banner Ad updated." : "Banner Ad created.");
    setEditor(null);
    setRevision((value) => value + 1);
  });

  const duplicateBanner = (banner) => runAction("duplicate", async (signal) => {
    const { data } = await adUnitAPI.getById(banner._id, { signal });
    if (signal.aborted) return;
    const campaign = data.campaign?.managedByBanner ? undefined : data.campaign?._id || data.campaign;
    const copy = await adUnitAPI.create({
      name: nextCopyName(data.name, banners),
      campaign,
      inventoryIds: Array.from(getBannerChannelIds(data)),
      ...getDuplicateDateWindow(data),
      description: data.description,
      imageUrl: data.imageUrl,
      htmlCreative: data.htmlCreative,
      iframeUrl: data.iframeUrl,
      clickUrl: data.clickUrl,
      width: data.width,
      aspectRatio: data.aspectRatio,
    }, { signal });
    if (signal.aborted) return;
    setBanners((items) => [...items, copy.data]);
    notifySuccess("Banner Ad duplicated.");
    setRevision((value) => value + 1);
  });

  const toggleStatus = (banner) => runAction("status", async (signal) => {
    const status = banner.status === "active" ? "paused" : "active";
    if (!await confirmBannerStatusChange(status) || signal.aborted) return;
    const { data } = await adUnitAPI.update(banner._id, { status, _expectedUpdatedAt: banner.updatedAt }, { signal });
    if (signal.aborted) return;
    setBanners((items) => items.map((item) => item._id === banner._id
      ? { ...item, status: data.status, updatedAt: data.updatedAt }
      : item));
    setEditor((current) => current?.banner?._id === banner._id
      ? { banner: { ...current.banner, ...data } }
      : current);
    notifySuccess(status === "paused" ? "Banner Ad paused." : "Banner Ad activated.");
    setRevision((value) => value + 1);
  });

  const closeEditor = async () => {
    if (!actionRef.current && await confirmBannerLeave(formStatus, Boolean(editor?.banner))) setEditor(null);
  };

  const editedUnit = editor?.banner;
  const statusAction = editedUnit?.status === "active" ? "Pause Banner Ad" : "Activate Banner Ad";

  return (
    <div className="dashboard">
      <header className="dashboard-header campaigns-header-row">
        <div>
          <h1>Banner Ads</h1>
          <p className="dashboard-header-copy">Overview of delivery, engagement, and account-level performance.</p>
        </div>
        <div className="dashboard-header-actions campaigns-header-controls">
          <button type="button" className="btn btn-primary campaigns-new-button" onClick={() => setEditor({ banner: null })} disabled={Boolean(action)}>
            <span aria-hidden="true">+</span> New Banner Ad
          </button>
          <div className="dashboard-filter-field campaigns-header-filter">
            <label htmlFor="ad-unit-channel-filter" className="account-list-label">Ad Channel Filter</label>
            <select id="ad-unit-channel-filter" className="account-select dashboard-filter-select" value={channelId} onChange={(event) => setChannelId(event.target.value)}>
              <option value="">All Ad Channels</option>
              {channels.map((channel) => <option key={channel._id} value={channel._id}>{channel.name}</option>)}
            </select>
          </div>
          <span className={`background-refresh-status${refreshing && !loading ? " is-visible" : ""}`} role="status" aria-live="polite">
            Refreshing…
          </span>
        </div>
      </header>
      <div className="main-content campaigns-main-content">
        <div className="campaigns-page">
          <div className="campaigns-section-panel ad-units-table-panel">
            {loadError && (
              <div className="dashboard-analytics-error" role="alert">
                {loadError} <button type="button" className="btn btn-secondary btn-sm" onClick={() => setRevision((value) => value + 1)}>Retry</button>
              </div>
            )}
            {loading ? <p className="no-data" role="status">Loading Banner Ads…</p> : (
              <>
                <p className="ad-units-scroll-hint" id="ad-units-scroll-hint">Scroll the table horizontally to see more columns.</p>
                <div className="campaign-table-wrap ad-units-scroll-region" tabIndex={0} role="region" aria-label="Banner Ads table" aria-describedby="ad-units-scroll-hint">
                  <table className="campaign-table ad-unit-management-table" aria-label="Banner Ads">
                    <thead>
                      <tr>
                        {columns.map(([field, label]) => {
                          const active = field === sort.field;
                          return (
                            <th key={field} scope="col" aria-sort={active ? (sort.direction === 1 ? "ascending" : "descending") : "none"}>
                              <button
                                type="button"
                                className={`campaign-table-sort-button${active ? " is-active" : ""}`}
                                onClick={() => setSort((previous) => ({
                                  field,
                                  direction: previous.field === field ? -previous.direction : (field === "name" ? 1 : -1),
                                }))}
                              >
                                <span>{label}</span>
                                <span className="campaign-table-sort-icon" aria-hidden="true">
                                  {active ? (sort.direction === 1 ? "▲" : "▼") : "↕"}
                                </span>
                              </button>
                            </th>
                          );
                        })}
                      </tr>
                    </thead>
                    <tbody>
                      {visibleBanners.map((unit) => {
                        const names = [...getBannerChannelIds(unit)]
                          .map((id) => channels.find((channel) => channel._id === id)?.name).filter(Boolean);
                        const channelLabel = `Ad Channels: ${names.join(", ") || "None"}`;
                        return (
                          <tr key={unit._id} className="campaign-table-row campaign-table-adunit-row" onClick={() => openEditor(unit)}>
                            <td>
                              <span>{formatDate(unit.startDate)}</span>
                              <span className="campaign-table-end-date">{formatDate(unit.endDate)}</span>
                            </td>
                            <td className="campaign-table-name campaign-table-adunit-name">
                              <div className="campaign-table-adunit-cell">
                                <BannerPreview adUnit={unit} deferUntilVisible />
                                <div className="campaign-table-adunit-copy">
                                  <span className="campaign-table-row-label">Banner Ad</span>
                                  <button
                                    type="button"
                                    className="campaign-table-name-button campaign-table-adunit-name-button"
                                    aria-label={`Edit ${unit.name}`}
                                    onClick={(event) => {
                                      event.stopPropagation();
                                      openEditor(unit);
                                    }}
                                    disabled={Boolean(action)}
                                  >
                                    {unit.name}
                                  </button>
                                  <span className="campaign-table-channel-line" title={channelLabel}>{channelLabel}</span>
                                </div>
                              </div>
                            </td>
                            {columns.slice(2).map(([field]) => (
                              <td key={field}>{field === "ctr" ? `${(Number(unit.ctr) || 0).toFixed(2)}%` : numbers.format(Number(unit[field]) || 0)}</td>
                            ))}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                {visibleBanners.length === 0 && <p className="no-data">No Banner Ads match the current filters.</p>}
              </>
            )}
          </div>
        </div>
      </div>
      {editor && (
        <Modal
          isOpen
          title={editedUnit ? "Edit Banner Ad" : "New Banner Ad"}
          onClose={closeEditor}
          contentClassName="campaign-editor-modal ad-unit-editor-modal"
          fullScreen={false}
          closeOnEscape={!action}
          closeOnOverlay={!action}
        >
          {editedUnit && (
            <div className="campaign-editor-adunit-row">
              <div className="campaign-editor-adunit-summary">
                <strong>{getBannerDeliveryStatus(editedUnit)}</strong>
                <span>CRM Ad ID {editedUnit.crmAdId || "Pending"}</span>
              </div>
              <div className="campaign-editor-adunit-actions">
                <button
                  type="button"
                  className={`btn-icon btn-status ${editedUnit.status}`}
                  title={statusAction}
                  aria-label={statusAction}
                  disabled={Boolean(action)}
                  onClick={() => toggleStatus(editedUnit)}
                >
                  <UiIcon name={editedUnit.status === "active" ? "pause" : "play"} />
                </button>
                <button
                  type="button"
                  className="btn-icon btn-edit"
                  title="Duplicate Banner Ad"
                  aria-label="Duplicate Banner Ad"
                  disabled={Boolean(action)}
                  onClick={() => duplicateBanner(editedUnit)}
                >
                  <UiIcon name="duplicate" />
                </button>
              </div>
            </div>
          )}
          <AdUnitForm
            adUnit={editedUnit}
            campaign={editedUnit?.campaign}
            submitting={Boolean(action)}
            onDraftStatusChange={reportFormStatus}
            onSubmit={submitBanner}
            onCancel={closeEditor}
          />
        </Modal>
      )}
    </div>
  );
}

export default function AdUnits({ searchQuery, onEditStatusChange }) {
  const { currentAccount } = useAuth();
  return currentAccount?.id
    ? <AdUnitList key={currentAccount.id} searchQuery={searchQuery} onEditStatusChange={onEditStatusChange} />
    : (
      <div className="dashboard">
        <header className="dashboard-header campaigns-header-row"><h1>Banner Ads</h1></header>
        <p className="no-data">No account is available.</p>
      </div>
    );
}
