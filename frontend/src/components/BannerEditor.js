import React, { useCallback, useEffect, useRef, useState } from "react";
import { useConfirm, useConfirmBannerLeave, useConfirmBannerStatusChange } from "../contexts/ConfirmContext";
import { useToast } from "../contexts/ToastContext";
import { adUnitAPI } from "../services/api";
import { getApiErrorMessage } from "../utils/apiError";
import { getBannerDeliveryStatus } from "../utils/deliveryEligibility";
import AdUnitForm from "./AdUnitForm";
import { getReportTotals } from "./AdUnitReport";
import BannerDeliveryMarker from "./BannerDeliveryMarker";
import BannerDownload from "./BannerDownload";
import Modal from "./Modal";
import UiIcon from "./UiIcon";

export default function BannerEditor({ adUnitId, summary, now, onDismiss, onSaved, onSaveComplete, onDeleted, onEditStatusChange }) {
  const { notifyError, notifySuccess } = useToast();
  const confirmAction = useConfirm();
  const confirmBannerLeave = useConfirmBannerLeave();
  const confirmBannerStatusChange = useConfirmBannerStatusChange();
  const [result, setResult] = useState({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [pendingAction, setPendingAction] = useState(null);
  const [formStatus, setFormStatus] = useState({ dirty: false, saving: false });
  const mutationRequest = useRef(null);
  const reportFormStatus = useCallback((status) => {
    setFormStatus(status);
    onEditStatusChange?.(status);
  }, [onEditStatusChange]);

  useEffect(() => {
    const controller = new AbortController();

    adUnitAPI.getById(adUnitId, { signal: controller.signal })
      .then(({ data }) => {
        if (!controller.signal.aborted) setResult({ status: "ready", adUnit: data });
      })
      .catch((error) => {
        if (!controller.signal.aborted) {
          setResult({
            status: "error",
            message: getApiErrorMessage(error, "Unable to load Banner Ad."),
          });
        }
      });

    return () => controller.abort();
  }, [adUnitId, attempt]);

  useEffect(() => () => mutationRequest.current?.abort(), []);

  const closeEditor = async () => {
    if (!mutationRequest.current && await confirmBannerLeave(formStatus, true)) onDismiss();
  };

  const mutateAdUnit = async (action, payload) => {
    if (mutationRequest.current) return;

    const controller = new AbortController();
    const config = { signal: controller.signal };
    mutationRequest.current = controller;

    try {
      if (action === "delete") {
        const confirmed = await confirmAction({
          title: "Delete Banner Ad?",
          message: `“${result.adUnit.name}” will be permanently deleted and can no longer run.`,
          confirmLabel: "Delete Banner Ad",
          footerAction: true,
          compactActions: true,
        });
        if (!confirmed || controller.signal.aborted) return;

        setPendingAction(action);
        await adUnitAPI.delete(adUnitId, config);
        if (controller.signal.aborted) return;

        notifySuccess("Banner Ad deleted.");
        onDeleted(adUnitId);
      } else {
        setPendingAction(action);
        if (action === "pause" || action === "activate") {
          const confirmed = await confirmBannerStatusChange(payload.status);
          if (!confirmed || controller.signal.aborted) return;
        }
        const { data } = await adUnitAPI.update(adUnitId, payload, config);
        if (controller.signal.aborted) return;

        onSaved(data);
        if (action === "update") {
          notifySuccess("Banner Ad updated.");
          onSaveComplete(data);
          return;
        }

        setResult(({ adUnit }) => ({
          status: "ready",
          adUnit: { ...adUnit, ...data, crmAdId: data.crmAdId },
        }));
        if (action === "pause") {
          notifySuccess("Banner Ad paused.");
        } else {
          const deliveryStatus = getBannerDeliveryStatus(data);
          notifySuccess(deliveryStatus === "Running"
            ? "Banner Ad is now running."
            : `Banner Ad activated. Delivery status: ${deliveryStatus}.`);
        }
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        notifyError(getApiErrorMessage(error, `Unable to ${action} Banner Ad.`));
      }
    } finally {
      mutationRequest.current = null;
      if (!controller.signal.aborted) setPendingAction(null);
    }
  };

  const banner = result.adUnit;
  const deliveryStatus = banner && getBannerDeliveryStatus(banner, now);
  const isActive = banner?.status === "active";
  const isRunning = deliveryStatus === "Running";
  const statusAction = isActive ? "Pause Banner Ad" : "Activate Banner Ad";
  const changingStatus = pendingAction === "pause" || pendingAction === "activate";
  const metrics = banner && getReportTotals({
    impressions: summary?.impressions ?? banner.impressions,
    clicks: summary?.clicks ?? banner.clicks,
    ctr: summary?.ctr ?? banner.ctr,
  });

  const toggleStatus = () => {
    mutateAdUnit(isActive ? "pause" : "activate", {
      status: isActive ? "paused" : "active",
      _expectedUpdatedAt: banner.updatedAt,
    });
  };

  return (
    <Modal
      isOpen
      title="Edit Banner Ad"
      onClose={closeEditor}
      contentClassName="editor-panel-modal banner-edit-modal"
      fullScreen={false}
    >
      {result.status === "loading" && <p className="banner-library-status" role="status">Loading Banner Ad…</p>}
      {result.status === "error" && (
        <div className="banner-library-status">
          <p role="alert">{result.message}</p>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => {
              setResult({ status: "loading" });
              setAttempt((previous) => previous + 1);
            }}
          >
            Retry
          </button>
        </div>
      )}
      {result.status === "ready" && (
        <AdUnitForm
          adUnit={banner}
          standalone
          useMediaLibrary
          showAltText
          channelPickerLabel="Channels *"
          submitting={pendingAction === "update"}
          deleting={pendingAction === "delete"}
          disabled={changingStatus}
          onDraftStatusChange={reportFormStatus}
          onSubmit={(payload) => mutateAdUnit("update", payload)}
          onCancel={closeEditor}
          onDelete={() => mutateAdUnit("delete")}
          imageControls={
            <div className="banner-edit-image-controls">
              <button
                type="button"
                className="banner-edit-toggle"
                data-state={isRunning ? "running" : banner.status}
                aria-label={statusAction}
                aria-busy={changingStatus}
                title={statusAction}
                onClick={toggleStatus}
                disabled={Boolean(pendingAction)}
              >
                <UiIcon name={isActive ? "pause" : "play"} size={20} />
              </button>
              <div className="banner-edit-delivery-info">
                <span className="banner-status" aria-live="polite">
                  <BannerDeliveryMarker status={deliveryStatus} showOtherStatuses />
                </span>
                <span className="banner-edit-crm">CRM Ad ID {banner.crmAdId || "Pending"}</span>
              </div>
              <div className="banner-edit-download">
                <BannerDownload adUnit={banner} iconOnly disabled={Boolean(pendingAction)} />
              </div>
            </div>
          }
        >
          <dl className="banner-edit-metrics" aria-label="Banner Ad performance">
            {metrics.map(([label, value]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
        </AdUnitForm>
      )}
    </Modal>
  );
}
