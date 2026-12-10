import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import "../styles/ConfirmDialog.css";

const ConfirmContext = createContext(null);

export function ConfirmProvider({ children }) {
  const [dialog, setDialog] = useState(null);
  const resolverRef = useRef(null);
  const cancelButtonRef = useRef(null);
  const confirmButtonRef = useRef(null);

  const closeDialog = useCallback((confirmed) => {
    const resolve = resolverRef.current;
    resolverRef.current = null;
    setDialog(null);
    if (resolve) resolve(confirmed);
  }, []);

  const confirmAction = useCallback((options = {}) => {
    if (resolverRef.current) {
      resolverRef.current(false);
    }

    setDialog({
      title: options.title || "Confirm action",
      message: options.message || "Are you sure you want to continue?",
      confirmLabel: options.confirmLabel || "Confirm",
      cancelLabel: options.cancelLabel || "Cancel",
      footerAction: options.footerAction,
      compactActions: options.compactActions,
      danger: options.danger,
    });

    return new Promise((resolve) => {
      resolverRef.current = resolve;
    });
  }, []);

  useEffect(() => {
    if (!dialog) return undefined;

    const previousOverflow = document.body.style.overflow;
    const previousFocus = document.activeElement;
    document.body.style.overflow = "hidden";
    cancelButtonRef.current?.focus();

    return () => {
      document.body.style.overflow = previousOverflow;
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected) previousFocus.focus();
    };
  }, [dialog]);

  useEffect(() => {
    return () => {
      if (resolverRef.current) resolverRef.current(false);
    };
  }, []);

  const handleDialogKeyDown = (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeDialog(false);
    }

    if (event.key === "Tab") {
      event.stopPropagation();
      const first = cancelButtonRef.current;
      const last = confirmButtonRef.current;
      if (event.shiftKey && event.target === first) {
        event.preventDefault();
        last?.focus();
      } else if (!event.shiftKey && event.target === last) {
        event.preventDefault();
        first?.focus();
      }
    }
  };

  return (
    <ConfirmContext.Provider value={confirmAction}>
      {children}
      {dialog &&
        createPortal(
          <div
            className="confirm-dialog-backdrop"
            onMouseDown={(event) => {
              if (event.target === event.currentTarget) closeDialog(false);
            }}
          >
            <div
              className={`confirm-dialog${dialog.footerAction ? " confirm-dialog-footer-action" : ""}`}
              role="alertdialog"
              aria-modal="true"
              aria-labelledby="confirm-dialog-title"
              aria-describedby="confirm-dialog-message"
              onKeyDown={handleDialogKeyDown}
            >
              <div className="confirm-dialog-marker" aria-hidden="true">
                !
              </div>
              <div className="confirm-dialog-content">
                <h2 id="confirm-dialog-title">{dialog.title}</h2>
                <p id="confirm-dialog-message">{dialog.message}</p>
              </div>
              <div className="confirm-dialog-actions">
                <button
                  ref={cancelButtonRef}
                  type="button"
                  className={dialog.compactActions ? "confirm-dialog-button" : "app-nav-button is-active"}
                  onClick={() => closeDialog(false)}
                >
                  {dialog.cancelLabel}
                </button>
                <button
                  ref={confirmButtonRef}
                  type="button"
                  className={dialog.compactActions
                    ? `confirm-dialog-button confirm-dialog-button-primary${dialog.danger ? " confirm-dialog-button-danger" : ""}`
                    : "app-logout-button"}
                  onClick={() => closeDialog(true)}
                >
                  {dialog.confirmLabel}
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </ConfirmContext.Provider>
  );
}

export function useConfirm() {
  const context = useContext(ConfirmContext);
  if (!context) {
    throw new Error("useConfirm must be used within ConfirmProvider");
  }
  return context;
}

export function useConfirmBannerLeave() {
  const confirmAction = useConfirm();
  const pending = useRef(false);

  return useCallback(async ({ dirty, saving, leaveMessage }, editing) => {
    if (saving || pending.current) return false;
    if (!dirty) return true;

    pending.current = true;
    try {
      return await confirmAction({
        title: "Leave without saving?",
        message: leaveMessage || (editing
          ? "Your unsaved changes will be lost."
          : "Your banner hasn’t been created. You’ll need to start over."),
        cancelLabel: "Keep editing",
        confirmLabel: "Close",
        compactActions: true,
      });
    } finally {
      pending.current = false;
    }
  }, [confirmAction]);
}

export function useConfirmBannerStatusChange() {
  const confirmAction = useConfirm();

  return (nextStatus) => {
    const pausing = nextStatus === "paused";
    return confirmAction({
      title: pausing ? "Pause banner?" : "Activate banner?",
      message: pausing ? "Pausing stops this banner’s delivery." : "This banner will serve when eligible.",
      confirmLabel: pausing ? "Pause" : "Activate",
      compactActions: true,
    });
  };
}
