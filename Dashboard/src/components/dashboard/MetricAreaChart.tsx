import { useEffect, useMemo, useRef } from "react";
import {
  Area,
  AreaChart,
  CartesianGrid,
  Line,
  ReferenceArea,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { ChartPoint, MetricKey, MetricRangeDataset, SleepRange } from "../../types/clock";
import { metricConfigs, type MetricChartConfig } from "./metricConfig";

function isPointMissing(point: ChartPoint | undefined): boolean {
  if (!point) return true;
  return Boolean(point.missing) || point.value === null || !Number.isFinite(point.value);
}

function computeDynamicScale(
  minVal: number,
  maxVal: number,
  options: {
    steps: number[];
    minPad: number;
    decimals: number;
    clampMin?: number;
    clampMax?: number;
  },
): { domain: [number, number]; ticks: number[] } {
  const span = Math.max(0, maxVal - minVal);
  const pad = span === 0 ? options.minPad : Math.max(span * 0.12, options.minPad * 0.35);
  let rawLow = minVal - pad;
  let rawHigh = maxVal + pad;
  if (options.clampMin !== undefined) rawLow = Math.max(options.clampMin, rawLow);
  if (options.clampMax !== undefined) rawHigh = Math.min(options.clampMax, rawHigh);

  const targetSpan = Math.max(rawHigh - rawLow, options.minPad);
  let step = options.steps[options.steps.length - 1];
  for (const candidate of options.steps) {
    if (targetSpan / candidate <= 4) {
      step = candidate;
      break;
    }
  }

  let low = Math.floor(rawLow / step) * step;
  let high = Math.ceil(rawHigh / step) * step;
  if (options.clampMin !== undefined) low = Math.max(options.clampMin, low);
  if (options.clampMax !== undefined) high = Math.min(options.clampMax, high);
  if (high <= low) {
    high = low + step * 2;
    if (options.clampMax !== undefined && high > options.clampMax) {
      high = options.clampMax;
      low = Math.max(options.clampMin ?? -Infinity, high - step * 2);
    }
  }

  const factor = 10 ** options.decimals;
  low = Math.round(low * factor) / factor;
  high = Math.round(high * factor) / factor;
  const mid = Math.round(((low + high) / 2) * factor) / factor;

  return {
    domain: [low, high],
    ticks: low === mid || mid === high ? [low, high] : [low, mid, high],
  };
}

export function MetricAreaChart({
  metric,
  range,
  dataset,
}: {
  metric: MetricKey;
  range: SleepRange;
  dataset: MetricRangeDataset;
}) {
  const config = metricConfigs[metric];
  const { points: data, xTicks, xLabel } = dataset;
  const prevRangeRef = useRef<SleepRange | null>(null);
  const shouldAnimate = prevRangeRef.current !== range;

  useEffect(() => {
    prevRangeRef.current = range;
  }, [range]);

  const validData = useMemo(
    () =>
      data.filter((point) => {
        const hasPrimary = !isPointMissing(point);
        const hasSec =
          metric === "Sleep Activity" &&
          point.secondaryValue !== undefined &&
          point.secondaryValue !== null &&
          Number.isFinite(Number(point.secondaryValue));
        return hasPrimary || hasSec;
      }),
    [data, metric],
  );

  const chartData = useMemo(() => {
    let firstValid = -1;
    let lastValid = -1;
    for (let i = 0; i < data.length; i += 1) {
      const point = data[i];
      const hasPrimary = !isPointMissing(point);
      const hasSec =
        metric === "Sleep Activity" &&
        point.secondaryValue !== undefined &&
        point.secondaryValue !== null &&
        Number.isFinite(Number(point.secondaryValue));
      if (hasPrimary || hasSec) {
        if (firstValid === -1) firstValid = i;
        lastValid = i;
      }
    }
    if (firstValid === -1) return [];
    return data.slice(firstValid, lastValid + 1);
  }, [data, metric]);

  const missingIntervals = useMemo(() => {
    const spans: Array<{ key: string; x1: string; x2: string }> = [];
    let startIdx: number | null = null;
    for (let i = 0; i <= chartData.length; i += 1) {
      const point = chartData[i];
      const hasSec =
        point &&
        metric === "Sleep Activity" &&
        point.secondaryValue !== undefined &&
        point.secondaryValue !== null &&
        Number.isFinite(Number(point.secondaryValue));
      const missing = i < chartData.length && isPointMissing(point) && !hasSec;
      if (missing && startIdx === null) {
        startIdx = i;
      } else if (!missing && startIdx !== null) {
        const leftIdx = Math.max(0, startIdx - 1);
        const rightIdx = Math.min(chartData.length - 1, i);
        const x1 = chartData[leftIdx]?.label;
        const x2 = chartData[rightIdx]?.label;
        if (x1 && x2 && x1 !== x2) {
          spans.push({ key: `${startIdx}-${i - 1}`, x1, x2 });
        }
        startIdx = null;
      }
    }
    return spans;
  }, [chartData, metric]);

  const visibleXTicks = useMemo(() => {
    const labelSet = new Set(validData.map((pt) => pt.label));
    const kept = xTicks.filter((tick) => labelSet.has(tick));
    if (kept.length > 0) return kept;
    if (validData.length <= 5) return validData.map((pt) => pt.label);
    return [];
  }, [validData, xTicks]);

  const stats = useMemo(() => {
    const values = validData
      .map((point) => point.value)
      .filter((v): v is number => v !== null && Number.isFinite(v));
    if (!values.length) {
      return { hasData: false, avg: 0, min: config.domain[0], max: config.domain[1] };
    }
    const sum = values.reduce((acc, current) => acc + current, 0);
    return {
      hasData: true,
      avg: sum / values.length,
      min: Math.min(...values),
      max: Math.max(...values),
    };
  }, [validData, config.domain]);

  const yScale = useMemo(() => {
    if (!stats.hasData) {
      return { domain: config.domain, ticks: config.yTicks };
    }
    if (config.unit === "°C") {
      return computeDynamicScale(stats.min, stats.max, {
        steps: [0.5, 1, 2, 5, 10],
        minPad: 0.5,
        decimals: 1,
      });
    }
    if (config.unit === "%") {
      return computeDynamicScale(stats.min, stats.max, {
        steps: [2, 5, 10, 20, 25, 50],
        minPad: 4,
        decimals: 0,
        clampMin: 0,
        clampMax: 100,
      });
    }
    return computeDynamicScale(stats.min, stats.max, {
      steps: [5, 10, 20, 50, 100, 200, 500, 1000],
      minPad: 5,
      decimals: 0,
      clampMin: 0,
    });
  }, [stats.hasData, stats.min, stats.max, config.domain, config.yTicks, config.unit]);

  const hasSecondary = useMemo(
    () =>
      metric === "Sleep Activity" &&
      validData.some(
        (point) =>
          point.secondaryValue !== undefined &&
          point.secondaryValue !== null &&
          Number.isFinite(point.secondaryValue),
      ),
    [validData, metric],
  );

  const secondaryScale = useMemo(() => {
    const secValues = validData
      .map((point) => point.secondaryValue)
      .filter((v): v is number => v !== undefined && v !== null && Number.isFinite(v));
    if (!secValues.length) {
      return { domain: [0, 50] as [number, number], ticks: [0, 25, 50] };
    }
    return computeDynamicScale(Math.min(...secValues), Math.max(...secValues), {
      steps: [5, 10, 20, 25, 50, 100, 200, 500],
      minPad: 5,
      decimals: 0,
      clampMin: 0,
    });
  }, [validData]);

  const slug = metric.toLowerCase().replace(/\s+/g, "-");
  const gradientId = `chart-fill-${slug}`;
  const missingPatternId = `chart-missing-${slug}`;

  return (
    <div className="chart-plot">
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart
          data={chartData}
          margin={{ top: 10, right: hasSecondary ? 8 : 20, bottom: 18, left: 8 }}
        >
          <defs>
            <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={config.fillStart} stopOpacity={0.58} />
              <stop offset="100%" stopColor={config.fillEnd} stopOpacity={0.12} />
            </linearGradient>
            <pattern
              id={missingPatternId}
              width="8"
              height="8"
              patternUnits="userSpaceOnUse"
              patternTransform="rotate(45)"
            >
              <rect width="8" height="8" fill="rgba(181, 170, 164, 0.1)" />
              <line x1="0" y1="0" x2="0" y2="8" stroke="rgba(255, 255, 255, 0.22)" strokeWidth="2" />
            </pattern>
          </defs>
          <CartesianGrid
            vertical={false}
            stroke="rgba(255, 255, 255, 0.08)"
            strokeDasharray="3 3"
          />
          {missingIntervals.map((span) => (
            <ReferenceArea
              key={span.key}
              yAxisId="left"
              x1={span.x1}
              x2={span.x2}
              fill={`url(#${missingPatternId})`}
              stroke="rgba(255, 255, 255, 0.24)"
              strokeDasharray="3 3"
              ifOverflow="extendDomain"
            />
          ))}
          <XAxis
            dataKey="label"
            ticks={visibleXTicks}
            interval={0}
            height={26}
            tickMargin={3}
            tick={{
              fill: "#d9d9d9",
              fontSize: 11,
              fontFamily: '"Chivo Mono:Regular", monospace',
            }}
            tickLine={{ stroke: "#777" }}
            axisLine={{ stroke: "#777" }}
            label={{
              value: xLabel,
              position: "insideBottom",
              offset: -12,
              style: {
                textAnchor: "middle",
                fill: "#b5aaa4",
                fontSize: 11,
                fontFamily: '"Google Sans Flex:Regular", Arial, sans-serif',
              },
            }}
          />
          <YAxis
            yAxisId="left"
            domain={yScale.domain}
            ticks={yScale.ticks}
            width={48}
            tickMargin={3}
            tickFormatter={(tick) => config.formatTick(Number(tick))}
            tick={{
              fill: "#d9d9d9",
              fontSize: 11,
              fontFamily: '"Chivo Mono:Regular", monospace',
            }}
            tickLine={{ stroke: "#777" }}
            axisLine={{ stroke: "#777" }}
            label={{
              value: config.yLabel,
              angle: -90,
              position: "insideLeft",
              offset: -2,
              style: {
                textAnchor: "middle",
                fill: "#b5aaa4",
                fontSize: 11,
                fontFamily: '"Google Sans Flex:Regular", Arial, sans-serif',
              },
            }}
          />
          {hasSecondary && (
            <YAxis
              yAxisId="right"
              orientation="right"
              domain={secondaryScale.domain}
              ticks={secondaryScale.ticks}
              width={48}
              tickMargin={3}
              tickFormatter={(tick) => `${Math.round(Number(tick))}`}
              tick={{
                fill: "#3eceee",
                fontSize: 11,
                fontFamily: '"Chivo Mono:Regular", monospace',
              }}
              tickLine={{ stroke: "#3eceee" }}
              axisLine={{ stroke: "rgba(62, 206, 238, 0.55)" }}
              label={{
                value: "ToF SD (mm)",
                angle: 90,
                position: "insideRight",
                offset: 2,
                style: {
                  textAnchor: "middle",
                  fill: "#3eceee",
                  fontSize: 11,
                  fontFamily: '"Google Sans Flex:Regular", Arial, sans-serif',
                },
              }}
            />
          )}
          {stats.hasData && (
            <ReferenceLine
              yAxisId="left"
              y={stats.avg}
              stroke={config.stroke}
              strokeOpacity={0.38}
              strokeDasharray="4 4"
            />
          )}
          <Tooltip
            cursor={{
              stroke: "rgba(255, 255, 255, 0.28)",
              strokeWidth: 1,
              strokeDasharray: "3 3",
            }}
            allowEscapeViewBox={{ x: false, y: false }}
            wrapperStyle={{ zIndex: 20, pointerEvents: "none" }}
            content={
              <ChartTooltip
                data={chartData}
                metric={metric}
                config={config}
                hasData={stats.hasData}
                average={stats.avg}
                hasSecondary={hasSecondary}
              />
            }
          />
          <Area
            yAxisId="left"
            type="monotone"
            dataKey="value"
            connectNulls={false}
            stroke={config.stroke}
            strokeWidth={3}
            fill={`url(#${gradientId})`}
            dot={
              range === "Week" || validData.length === 1
                ? { r: 3, fill: config.stroke, stroke: "#111", strokeWidth: 1.5 }
                : false
            }
            activeDot={{
              r: 5,
              fill: config.stroke,
              stroke: "#ffffff",
              strokeWidth: 2,
            }}
            isAnimationActive={shouldAnimate}
            animationDuration={450}
            animationEasing="ease-out"
          />
          {hasSecondary && (
            <Line
              yAxisId="right"
              type="monotone"
              dataKey="secondaryValue"
              connectNulls={false}
              stroke="#3eceee"
              strokeWidth={2}
              dot={
                range === "Week" || validData.length === 1
                  ? { r: 2.5, fill: "#3eceee", stroke: "#111", strokeWidth: 1 }
                  : false
              }
              activeDot={{
                r: 4,
                fill: "#3eceee",
                stroke: "#ffffff",
                strokeWidth: 1.5,
              }}
              isAnimationActive={shouldAnimate}
              animationDuration={450}
              animationEasing="ease-out"
            />
          )}
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

function ChartTooltip({
  active,
  label,
  payload,
  data,
  metric,
  config,
  hasData,
  average,
  hasSecondary,
}: {
  active?: boolean;
  label?: string | number;
  payload?: Array<{ value?: number | string | null; payload?: ChartPoint }>;
  data: ChartPoint[];
  metric: MetricKey;
  config: MetricChartConfig;
  hasData: boolean;
  average: number;
  hasSecondary: boolean;
}) {
  if (!active) return null;
  const matchedPoint =
    payload?.[0]?.payload ?? data.find((item) => item.label === String(label ?? ""));
  if (!matchedPoint) return null;

  const primaryLabel = hasSecondary ? "AI Confidence" : metric;
  const secVal = matchedPoint.secondaryValue;
  const hasPointSecondary =
    secVal !== undefined && secVal !== null && Number.isFinite(Number(secVal));
  const isMissing = isPointMissing(matchedPoint);
  if (isMissing && !hasPointSecondary) {
    return null;
  }

  const rawValue = isMissing ? null : Number(matchedPoint.value);
  const formattedValue = rawValue !== null ? config.formatValue(rawValue) : "N/A";
  const formattedAvg = config.formatValue(average);
  const diff = rawValue !== null ? rawValue - average : 0;
  const formattedDiff = `${diff >= 0 ? "+" : ""}${
    config.unit === "°C" ? diff.toFixed(1) : Math.round(diff)
  }${config.unit === "LX" ? " LX" : config.unit}`;
  const unitText = rawValue !== null ? (config.unit === "LX" ? " LX" : config.unit) : "";
  const avgUnitText = config.unit === "LX" ? " LX" : config.unit;

  return (
    <div className="chart-tooltip">
      {matchedPoint.detailLabel && (
        <div className="chart-tooltip-time">{matchedPoint.detailLabel}</div>
      )}
      <div className="chart-tooltip-main">
        <span className="chart-tooltip-dot" style={{ backgroundColor: config.stroke }} />
        <span className="chart-tooltip-name">{primaryLabel}</span>
        <strong>
          {formattedValue}
          {unitText}
        </strong>
      </div>
      {hasSecondary && (
        <div className="chart-tooltip-main">
          <span className="chart-tooltip-dot" style={{ backgroundColor: "#3eceee" }} />
          <span className="chart-tooltip-name">Bed ToF SD</span>
          <strong>{hasPointSecondary ? `${Math.round(Number(secVal))} mm` : "N/A"}</strong>
        </div>
      )}
      {hasData && rawValue !== null && (
        <div className="chart-tooltip-meta">
          {formattedDiff} vs avg ({formattedAvg}
          {avgUnitText})
        </div>
      )}
    </div>
  );
}
