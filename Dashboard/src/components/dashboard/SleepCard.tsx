import type { Range, SleepActivityData } from "../../types/clock";
import { RangeSelector } from "../RangeSelector";
import { MetricAreaChart } from "./MetricAreaChart";
import { formatHeadline } from "./metricConfig";

export function SleepCard({
  sleepActivity,
  range,
  setRange,
}: {
  sleepActivity: SleepActivityData;
  range: Range;
  setRange: (range: Range) => void;
}) {
  const rangeData = sleepActivity.ranges[range];
  const headlineText = formatHeadline(rangeData.headline);
  const statusText = sleepActivity.status;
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
        <RangeSelector value={range} onChange={setRange} sleep />
        <div className="wide-chart">
          <MetricAreaChart metric="Sleep Activity" range={range} dataset={rangeData} />
        </div>
      </div>
      <div className="sleep-summary">
        <span className="summary-label">Summary</span>
        <dl>
          <div>
            <dt>Sleep Onset Latency</dt>
            <dd>
              {rangeData.summary.sleepOnsetLatencyMinutes === null ? (
                <strong>N/A</strong>
              ) : (
                <>
                  <strong>{rangeData.summary.sleepOnsetLatencyMinutes}</strong> Minutes Average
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
                  <strong>{rangeData.summary.totalSleepTime}</strong> Hours Average
                </>
              )}
            </dd>
          </div>
          <div>
            <dt>Wake After Sleep Onset</dt>
            <dd>
              {rangeData.summary.wakeAfterSleepOnsetMinutes === null ? (
                <strong>N/A</strong>
              ) : (
                <>
                  <strong>{rangeData.summary.wakeAfterSleepOnsetMinutes}</strong> Minutes Average
                </>
              )}
            </dd>
          </div>
        </dl>
      </div>
    </article>
  );
}
