import { useState } from "react";
import type { Range, SleepRange } from "../types/clock";
import { DateRangeModal } from "./AppModal";
import { TabIcon } from "./TabIcon";

export function RangeSelector<T extends SleepRange = Range>({
  value,
  onChange,
  sleep = false,
  includeOneHour = false,
}: {
  value: T;
  onChange: (value: T) => void;
  sleep?: boolean;
  includeOneHour?: boolean;
}) {
  const [customSelected, setCustomSelected] = useState(false);
  const [dateModalOpen, setDateModalOpen] = useState(false);
  const [customDates, setCustomDates] = useState<{ start: string; end: string } | null>(null);
  const options = (
    sleep
      ? includeOneHour
        ? ["OneHour", "Hour", "Day", "Week", "Month"]
        : ["Hour", "Day", "Week", "Month"]
      : ["Hour", "Day", "Week"]
  ) as T[];

  function optionLabel(option: T): string {
    if (option === "OneHour") return "1 Hour";
    if (sleep && option === "Hour") return "12 Hour";
    return option;
  }

  return (
    <>
      <div className="range-selector">
        {options.map((option) => (
          <button
            key={option}
            className={!customSelected && value === option ? "selected" : ""}
            onClick={() => {
              setCustomSelected(false);
              onChange(option);
            }}
          >
            {optionLabel(option)}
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
            const mapped: Range =
              durationDays <= 1
                ? "Hour"
                : durationDays <= 7
                  ? "Day"
                  : durationDays <= 31
                    ? "Week"
                    : "Month";
            onChange(mapped as T);
          }}
        />
      )}
    </>
  );
}
