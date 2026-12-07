import { useEffect, useId, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

export function AppModal({
  title,
  subtitle,
  onClose,
  children,
}: {
  title: string;
  subtitle?: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const titleId = useId();

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  return createPortal(
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="glass-card modal-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="modal-header">
          <h2 id={titleId}>{title}</h2>
          <button type="button" className="pill-button" onClick={onClose}>
            Close
          </button>
        </div>
        {subtitle && <p className="modal-subtitle">{subtitle}</p>}
        {children}
      </div>
    </div>,
    document.body,
  );
}

export function TextInputModal({
  title,
  subtitle,
  label,
  initialValue,
  placeholder,
  inputType = "text",
  confirmLabel = "Save",
  onConfirm,
  onClose,
}: {
  title: string;
  subtitle?: string;
  label: string;
  initialValue: string;
  placeholder?: string;
  inputType?: "text" | "password";
  confirmLabel?: string;
  onConfirm: (value: string) => void;
  onClose: () => void;
}) {
  const [value, setValue] = useState(initialValue);
  const [error, setError] = useState<string | null>(null);

  function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    const trimmed = value.trim();
    if (!trimmed) {
      setError(`${label} cannot be empty.`);
      return;
    }
    onConfirm(trimmed);
  }

  return (
    <AppModal title={title} subtitle={subtitle} onClose={onClose}>
      <form className="modal-fields" onSubmit={handleSubmit}>
        <label className="modal-field">
          <span>{label}</span>
          <input
            type={inputType}
            value={value}
            placeholder={placeholder}
            autoFocus
            onChange={(event) => {
              setValue(event.target.value);
              if (error) setError(null);
            }}
          />
        </label>
        {error && <p className="modal-error">{error}</p>}
        <div className="modal-actions">
          <button type="button" className="pill-button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="pill-button selected-action">
            {confirmLabel}
          </button>
        </div>
      </form>
    </AppModal>
  );
}

export function DateRangeModal({
  initialStart,
  initialEnd,
  onConfirm,
  onClose,
}: {
  initialStart?: string;
  initialEnd?: string;
  onConfirm: (range: { start: string; end: string; durationDays: number }) => void;
  onClose: () => void;
}) {
  const today = new Date().toISOString().slice(0, 10);
  const [start, setStart] = useState(initialStart || today);
  const [end, setEnd] = useState(initialEnd || today);
  const [error, setError] = useState<string | null>(null);

  function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end)) {
      setError("Please select both a start date and an end date.");
      return;
    }
    const startDate = new Date(`${start}T00:00:00`);
    const endDate = new Date(`${end}T00:00:00`);
    const durationDays = Math.ceil((endDate.getTime() - startDate.getTime()) / 86_400_000);
    if (Number.isNaN(durationDays) || durationDays < 0) {
      setError("End date must be on or after the start date.");
      return;
    }
    onConfirm({ start, end, durationDays });
  }

  return (
    <AppModal
      title="Custom Date Range"
      subtitle="Select a start and end date to view aggregated sleep and sensor telemetry."
      onClose={onClose}
    >
      <form className="modal-fields" onSubmit={handleSubmit}>
        <div className="modal-date-row">
          <label className="modal-field">
            <span>Start Date</span>
            <input
              type="date"
              value={start}
              max={end || undefined}
              onChange={(event) => {
                setStart(event.target.value);
                if (error) setError(null);
              }}
            />
          </label>
          <label className="modal-field">
            <span>End Date</span>
            <input
              type="date"
              value={end}
              min={start || undefined}
              onChange={(event) => {
                setEnd(event.target.value);
                if (error) setError(null);
              }}
            />
          </label>
        </div>
        {error && <p className="modal-error">{error}</p>}
        <div className="modal-actions">
          <button type="button" className="pill-button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="pill-button selected-action">
            Apply Range
          </button>
        </div>
      </form>
    </AppModal>
  );
}

export function ConfirmModal({
  title,
  message,
  confirmLabel = "Confirm",
  cancelLabel = "Cancel",
  tone = "default",
  onConfirm,
  onClose,
}: {
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: "default" | "danger";
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <AppModal title={title} subtitle={message} onClose={onClose}>
      <div className="modal-actions">
        <button type="button" className="pill-button" onClick={onClose}>
          {cancelLabel}
        </button>
        <button
          type="button"
          className={`pill-button ${tone === "danger" ? "modal-danger-action" : "selected-action"}`}
          onClick={onConfirm}
        >
          {confirmLabel}
        </button>
      </div>
    </AppModal>
  );
}
