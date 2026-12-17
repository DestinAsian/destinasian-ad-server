import React, { useEffect, useId, useRef, useState } from 'react';
import Modal from './Modal';
import { getApiErrorMessage } from '../utils/apiError';
import '../styles/OwnerTwoFactorDialog.css';

export default function OwnerTwoFactorDialog({ request, onClose, contentClassName = '', isOwner = true }) {
  const [code, setCode] = useState('');
  const [error, setError] = useState(null);
  const [submitting, setSubmitting] = useState(false);
  const inFlight = useRef(false);
  const codeInput = useRef(null);
  const errorId = useId();

  useEffect(() => {
    if (error && !submitting) codeInput.current?.focus();
  }, [error, submitting]);

  const cancel = () => {
    if (!inFlight.current) onClose();
  };

  const submit = async (event) => {
    event.preventDefault();
    if (code.length !== 6 || inFlight.current) return;
    inFlight.current = true;
    setSubmitting(true);
    setError(null);
    setCode('');
    try {
      await request.onVerify(code);
      onClose();
    } catch (error) {
      const reason = error?.response?.data?.code;
      setError({
        invalidCode: ['OWNER_2FA_INVALID', 'OWNER_2FA_REUSED'].includes(reason),
        message: reason === 'OWNER_2FA_INVALID' ? `Incorrect ${isOwner ? 'owner ' : ''}2FA code. Enter the current code from your authenticator.`
          : getApiErrorMessage(error, request.failure || 'Unable to complete this action.')
      });
    } finally {
      inFlight.current = false;
      setSubmitting(false);
    }
  };

  return (
    <Modal isOpen title={request.title ?? 'Owner 2FA Verification'}
      contentClassName={`owner-two-factor-modal ${contentClassName}`.trim()} fullScreen={false}
      onClose={cancel} closeDisabled={submitting} closeOnOverlay={!submitting} initialFocusRef={codeInput}>
      <form className="owner-two-factor-form" onSubmit={submit} aria-busy={submitting}>
        <p>{request.message}</p>
        <label className="form-group">
          <span>{isOwner ? 'Owner 2FA code' : 'Authenticator code'}</span>
          <input ref={codeInput} type="password" inputMode="numeric" autoComplete="one-time-code" maxLength={6}
            pattern="[0-9]{6}" required disabled={submitting} value={code}
            aria-invalid={error?.invalidCode || undefined} aria-describedby={error ? errorId : undefined}
            onChange={(event) => setCode(event.target.value.replace(/\D/g, '').slice(0, 6))} />
        </label>
        {error && <p id={errorId} role="alert" className="owner-two-factor-error">{error.message}</p>}
        <div className="owner-two-factor-actions">
          <button type="button" className="confirm-dialog-button" onClick={cancel} disabled={submitting}>Cancel</button>
          <button type="submit" className={`confirm-dialog-button confirm-dialog-button-primary${request.danger ? ' confirm-dialog-button-danger' : ''}`}
            disabled={submitting || code.length !== 6}>{submitting ? 'Verifying…' : request.confirmLabel}</button>
        </div>
      </form>
    </Modal>
  );
}
