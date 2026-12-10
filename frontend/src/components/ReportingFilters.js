import React, { useEffect, useRef, useState } from "react";
import UiIcon from "./UiIcon";

export default function ReportingFilters({ fields, groupLabel = "Report filters", singleRow = false }) {
  const [openFilter, setOpenFilter] = useState(null);
  const barRef = useRef(null);
  const triggerRef = useRef(null);
  const fieldRef = useRef(null);
  const openField = fields.find((field) => field.key === openFilter);

  const closeFilter = () => {
    setOpenFilter(null);
    triggerRef.current?.focus();
  };

  useEffect(() => {
    if (!openFilter) return undefined;

    fieldRef.current?.focus();
    const handleOutsidePress = (event) => {
      if (!barRef.current?.contains(event.target)) setOpenFilter(null);
    };

    const handleEscape = (event) => {
      if (event.key !== "Escape") return;
      if (barRef.current?.contains(document.activeElement)) triggerRef.current?.focus();
      setOpenFilter(null);
    };

    document.addEventListener("pointerdown", handleOutsidePress);
    document.addEventListener("keydown", handleEscape);
    return () => {
      document.removeEventListener("pointerdown", handleOutsidePress);
      document.removeEventListener("keydown", handleEscape);
    };
  }, [openFilter]);

  return (
    <div className={`reporting-filter-bar${singleRow ? " is-single-row" : ""}`} ref={barRef} data-app-fixed-footer>
      <div className="reporting-filter-inner" role="group" aria-label={groupLabel}>
        {fields.map((field) => (
          <div className="reporting-filter" key={field.key}>
            <button
              type="button"
              className="reporting-filter-trigger"
              aria-label={field.shortLabel ? field.label : undefined}
              aria-haspopup={field.renderPopover ? "dialog" : undefined}
              aria-expanded={field.onOpen ? undefined : openFilter === field.key}
              aria-controls={field.onOpen || (field.renderPopover && openFilter !== field.key)
                ? undefined : `reporting-filter-${field.key}`}
              disabled={field.disabled}
              onClick={(event) => {
                if (field.onOpen) {
                  field.onOpen();
                  return;
                }
                triggerRef.current = event.currentTarget;
                setOpenFilter((current) => current === field.key ? null : field.key);
              }}
            >
              {field.shortLabel ? (
                <>
                  <span className="reporting-filter-label">{field.label}</span>
                  <span className="reporting-filter-short-label">{field.shortLabel}</span>
                </>
              ) : field.label}
            </button>

            {!field.renderPopover && <div
              className="reporting-filter-popover filter-popover"
              id={`reporting-filter-${field.key}`}
              hidden={openFilter !== field.key}
            >
              {openFilter === field.key && (
                <>
                  <div className="filter-popover-header">
                    {field.renderControl
                      ? <span>{field.label}</span>
                      : <label htmlFor={`reporting-value-${field.key}`}>{field.label}</label>}
                    <button
                      type="button"
                      className="filter-popover-close"
                      aria-label={`Close ${field.label}`}
                      onClick={closeFilter}
                    >
                      <UiIcon name="close" size={18} />
                    </button>
                  </div>
                  {field.renderControl ? field.renderControl(fieldRef) : field.options ? (
                    <select
                      ref={fieldRef}
                      id={`reporting-value-${field.key}`}
                      value={field.value}
                      onChange={(event) => field.onChange(event.target.value)}
                    >
                      {field.allLabel != null && <option value="">{field.allLabel}</option>}
                      {field.options.map(({ _id, name, crmAdId }) => (
                        <option value={_id} key={_id}>{name}{crmAdId ? ` · ${crmAdId}` : ""}</option>
                      ))}
                    </select>
                  ) : (
                    <input
                      ref={fieldRef}
                      id={`reporting-value-${field.key}`}
                      type="date"
                      value={field.value}
                      onChange={(event) => field.onChange(event.target.value)}
                    />
                  )}
                </>
              )}
            </div>}
          </div>
        ))}
      </div>
      {openField?.renderPopover?.({
        id: `reporting-filter-${openField.key}`,
        focusRef: fieldRef,
        onClose: closeFilter,
      })}
    </div>
  );
}
