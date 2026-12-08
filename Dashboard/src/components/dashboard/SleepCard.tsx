import type { SleepActivityData, SleepRange } from "../../types/clock";
import { RangeSelector } from "../RangeSelector";
import { MetricAreaChart } from "./MetricAreaChart";
import { formatHeadline } from "./metricConfig";

export function SleepCard({
  sleepActivity,
  range,
  setRange,
}: {
  sleepActivity: SleepActivityData;
  range: SleepRange;
  setRange: (range: SleepRange) => void;
}) {
  const rangeData =
    range === "OneHour"
      ? (sleepActivity.ranges.OneHour ?? sleepActivity.ranges.Hour)
      : sleepActivity.ranges[range];
  const headlineText = formatHeadline(rangeData.headline);
  const statusText = sleepActivity.status;
  const latestTofSd = [...rangeData.points]
    .reverse()
    .find((pt) => pt.secondaryValue !== undefined && pt.secondaryValue !== null)?.secondaryValue;
  const hasSecondary = rangeData.points.some(
    (pt) => pt.secondaryValue !== undefined && pt.secondaryValue !== null,
  );
  return (
    <article className="glass-card sleep-card">
      <div className="sleep-chart-card">
        <div className="card-heading">
          <h2>{sleepActivity.title}</h2>
          {statusText ? (
            <div className="metric metric-status">{statusText}</div>
          ) : (
            <div className="metric">
              {headlineText}
              {headlineText !== "N/A" && <sup>{sleepActivity.unit}</sup>}
            </div>
          )}
        </div>
        <div className="sleep-controls-row">
          <RangeSelector value={range} onChange={setRange} sleep includeOneHour />
          {hasSecondary && (
            <div className="sleep-chart-legend">
              <span>
                <i style={{ backgroundColor: "#4c47d9" }} />
                AI Conf {headlineText !== "N/A" ? `${headlineText}%` : ""}
              </span>
              <span>
                <i style={{ backgroundColor: "#3eceee" }} />
                ToF SD{" "}
                {latestTofSd !== undefined && latestTofSd !== null
                  ? `${Math.round(latestTofSd)} mm`
                  : ""}
              </span>
            </div>
          )}
        </div>
        <div className="wide-chart">
          <MetricAreaChart metric="Sleep Activity" range={range} dataset={rangeData} />
        </div>
      </div>
      <div className="sleep-summary">
        <span className="summary-label">Summary</span>
        <dl>
          <div>
            <dt>Out of Bed Time</dt>
            <dd>
              {rangeData.summary.upMinutes === null ? (
                <strong>N/A</strong>
              ) : (
                <>
                  <strong>{rangeData.summary.upMinutes}</strong> Minutes
                </>
              )}
            </dd>
          </div>
          <div>
            <dt>Total Sleep Time</dt>
            <dd>
              {rangeData.summary.totalSleepTime === null ? (
                <strong>N/A</strong>
              ) : (
                <>
                  <strong>{rangeData.summary.totalSleepTime}</strong> Hours
                </>
              )}
            </dd>
          </div>
          <div>
            <dt>Time Relative to Alarm</dt>
            <dd>
              {rangeData.summary.wakeRelMinutes === null ? (
                <strong>N/A</strong>
              ) : rangeData.summary.wakeRelMinutes === 0 ? (
                <strong>At alarm time</strong>
              ) : (
                <>
                  <strong>{Math.abs(rangeData.summary.wakeRelMinutes)}</strong>{" "}
                  {rangeData.summary.wakeRelMinutes < 0 ? "min before alarm" : "min after alarm"}
                </>
              )}
            </dd>
          </div>
        </dl>
      </div>
    </article>
  );
}
