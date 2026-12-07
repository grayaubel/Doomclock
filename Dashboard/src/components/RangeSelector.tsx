import { useState } from "react";
import type { Range } from "../types/clock";
import { DateRangeModal } from "./AppModal";
import { TabIcon } from "./TabIcon";

export function RangeSelector({
  value,
  onChange,
  sleep = false,
}: {
  value: Range;
  onChange: (value: Range) => void;
  sleep?: boolean;
}) {
  const [customSelected, setCustomSelected] = useState(false);
  const [dateModalOpen, setDateModalOpen] = useState(false);
  const [customDates, setCustomDates] = useState<{ start: string; end: string } | null>(null);
  const options: Range[] = sleep ? ["Hour", "Day", "Week", "Month"] : ["Hour", "Day", "Week"];
  return (
    <>
      <div className="range-selector">
        {options.map((option, index) => (
          <button
            key={option}
            className={!customSelected && value === option ? "selected" : ""}
            onClick={() => {
              setCustomSelected(false);
              onChange(option);
            }}
          >
            {sleep && index === 0 ? "12 Hour" : option}
          </button>
        ))}
        <button
          className={customSelected ? "selected" : ""}
          aria-label="Select custom date range"
          title={
            customDates
              ? `Custom range: ${customDates.start} to ${customDates.end}`
              : "Select custom date range"
          }
          onClick={() => setDateModalOpen(true)}
        >
          <TabIcon name="calendar" />
        </button>
      </div>
      {dateModalOpen && (
        <DateRangeModal
          initialStart={customDates?.start}
          initialEnd={customDates?.end}
          onClose={() => setDateModalOpen(false)}
          onConfirm={({ start, end, durationDays }) => {
            setCustomDates({ start, end });
            setCustomSelected(true);
            setDateModalOpen(false);
            onChange(
              durationDays <= 1
                ? "Hour"
                : durationDays <= 7
                  ? "Day"
                  : durationDays <= 31
                    ? "Week"
                    : "Month",
            );
          }}
        />
      )}
    </>
  );
}
