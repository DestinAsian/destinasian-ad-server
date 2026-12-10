import React, { useEffect, useRef, useState } from "react";
import AdUnitForm from "../components/AdUnitForm";
import { useAuth } from "../contexts/AuthContext";
import { useToast } from "../contexts/ToastContext";
import { adUnitAPI } from "../services/api";
import { getApiErrorMessage } from "../utils/apiError";
import "../styles/NewAd.css";

function NewAdEditor({ onReturn, onCancel, switchingAccount, onStatusChange }) {
  const { notifyError, notifySuccess } = useToast();
  const [submitting, setSubmitting] = useState(false);
  const saveRequest = useRef(null);

  useEffect(() => () => saveRequest.current?.abort(), []);

  const createAdUnit = async (payload) => {
    if (switchingAccount || saveRequest.current) return;

    const controller = new AbortController();
    saveRequest.current = controller;
    setSubmitting(true);

    try {
      await adUnitAPI.create(payload, { signal: controller.signal });
      if (controller.signal.aborted) return;

      notifySuccess("Banner Ad created.");
      onReturn();
    } catch (error) {
      if (!controller.signal.aborted) {
        notifyError(getApiErrorMessage(error, "Unable to create Banner Ad."));
      }
    } finally {
      saveRequest.current = null;
      if (!controller.signal.aborted) setSubmitting(false);
    }
  };

  return (
    <AdUnitForm
      standalone
      fixedFooter
      useMediaLibrary
      showAltText
      channelPickerLabel="Channels *"
      submitting={submitting}
      disabled={switchingAccount}
      onDraftStatusChange={onStatusChange}
      onSubmit={createAdUnit}
      onCancel={onCancel}
    />
  );
}

export default function NewAd({ onReturn, onCancel = onReturn, switchingAccount, onStatusChange }) {
  const { currentAccount } = useAuth();

  return (
    <main className="new-ad-page" aria-label="New Banner Ad">
      {currentAccount?.id ? (
        <NewAdEditor
          key={currentAccount.id}
          switchingAccount={switchingAccount}
          onStatusChange={onStatusChange}
          onReturn={onReturn}
          onCancel={onCancel}
        />
      ) : (
        <p className="no-data">No account is available.</p>
      )}
    </main>
  );
}
