import { useEffect, useMemo, useRef } from "react";
import {
  Area,
  AreaChart,
  CartesianGrid,
  ReferenceArea,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { ChartPoint, MetricKey, MetricRangeDataset, Range } from "../../types/clock";
import { metricConfigs, type MetricChartConfig } from "./metricConfig";

function isPointMissing(point: ChartPoint | undefined): boolean {
  if (!point) return true;
  return Boolean(point.missing) || point.value === null || !Number.isFinite(point.value);
}

export function MetricAreaChart({
  metric,
  range,
  dataset,
}: {
  metric: MetricKey;
  range: Range;
  dataset: MetricRangeDataset;
}) {
  const config = metricConfigs[metric];
  const { points: data, xTicks, xLabel } = dataset;
  const prevRangeRef = useRef<Range | null>(null);
  const shouldAnimate = prevRangeRef.current !== range;

  useEffect(() => {
    prevRangeRef.current = range;
  }, [range]);

  const stats = useMemo(() => {
    const values = data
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
  }, [data, config.domain]);

  const missingIntervals = useMemo(() => {
    const spans: Array<{ key: string; x1: string; x2: string }> = [];
    let startIdx: number | null = null;
    for (let i = 0; i <= data.length; i += 1) {
      const point = data[i];
      const missing = i < data.length && isPointMissing(point);
      if (missing && startIdx === null) {
        startIdx = i;
      } else if (!missing && startIdx !== null) {
        const leftIdx = Math.max(0, startIdx - 1);
        const rightIdx = Math.min(data.length - 1, i);
        const x1 = data[leftIdx]?.label;
        const x2 = data[rightIdx]?.label;
        if (x1 && x2 && x1 !== x2) {
          spans.push({ key: `${startIdx}-${i - 1}`, x1, x2 });
        }
        startIdx = null;
      }
    }
    return spans;
  }, [data]);

  const yScale = useMemo(() => {
    if (stats.min >= config.domain[0] && stats.max <= config.domain[1]) {
      return { domain: config.domain, ticks: config.yTicks };
    }
    const step = config.unit === "LX" ? 100 : config.unit === "%" ? 10 : 2;
    const rawLow = Math.min(stats.min, config.domain[0]);
    const rawHigh = Math.max(stats.max * 1.08, config.domain[1]);
    const low = Math.floor(rawLow / step) * step;
    const high = Math.ceil(rawHigh / step) * step;
    const mid = Number(((low + high) / 2).toFixed(config.unit === "°C" ? 1 : 0));
    return {
      domain: [low, high] as [number, number],
      ticks: [low, mid, high],
    };
  }, [stats.min, stats.max, config.domain, config.yTicks, config.unit]);

  const slug = metric.toLowerCase().replace(/\s+/g, "-");
  const gradientId = `chart-fill-${slug}`;
  const missingPatternId = `chart-missing-${slug}`;

  return (
    <div className="chart-plot">
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={data} margin={{ top: 10, right: 20, bottom: 18, left: 8 }}>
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
              <rect width="8" height="8" fill="rgba(181, 170, 164, 0.08)" />
              <line x1="0" y1="0" x2="0" y2="8" stroke="rgba(255, 255, 255, 0.16)" strokeWidth="2" />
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
              x1={span.x1}
              x2={span.x2}
              fill={`url(#${missingPatternId})`}
              stroke="rgba(255, 255, 255, 0.2)"
              strokeDasharray="3 3"
              ifOverflow="extendDomain"
            />
          ))}
          <XAxis
            dataKey="label"
            ticks={xTicks}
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
          {stats.hasData && (
            <ReferenceLine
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
                data={data}
                metric={metric}
                config={config}
                hasData={stats.hasData}
                average={stats.avg}
              />
            }
          />
          <Area
            type="monotone"
            dataKey="value"
            connectNulls={false}
            stroke={config.stroke}
            strokeWidth={3}
            fill={`url(#${gradientId})`}
            dot={
              range === "Week"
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
}: {
  active?: boolean;
  label?: string | number;
  payload?: Array<{ value?: number | string | null; payload?: ChartPoint }>;
  data: ChartPoint[];
  metric: MetricKey;
  config: MetricChartConfig;
  hasData: boolean;
  average: number;
}) {
  if (!active) return null;
  const matchedPoint =
    payload?.[0]?.payload ?? data.find((item) => item.label === String(label ?? ""));
  if (!matchedPoint) return null;

  const isMissing = isPointMissing(matchedPoint);
  if (isMissing) {
    return (
      <div className="chart-tooltip">
        {(matchedPoint.detailLabel || matchedPoint.label) && (
          <div className="chart-tooltip-time">{matchedPoint.detailLabel || matchedPoint.label}</div>
        )}
        <div className="chart-tooltip-main">
          <span className="chart-tooltip-dot" style={{ backgroundColor: "#8f8580" }} />
          <span className="chart-tooltip-name">{metric}</span>
          <strong>N/A</strong>
        </div>
        <div className="chart-tooltip-meta">Missing / Unknown data</div>
      </div>
    );
  }

  const rawValue = Number(matchedPoint.value);
  const formattedValue = config.formatValue(rawValue);
  const formattedAvg = config.formatValue(average);
  const diff = rawValue - average;
  const formattedDiff = `${diff >= 0 ? "+" : ""}${
    config.unit === "°C" ? diff.toFixed(1) : Math.round(diff)
  }${config.unit === "LX" ? " LX" : config.unit}`;
  const unitText = config.unit === "LX" ? " LX" : config.unit;
  const avgUnitText = config.unit === "LX" ? " LX" : config.unit;

  return (
    <div className="chart-tooltip">
      {matchedPoint.detailLabel && (
        <div className="chart-tooltip-time">{matchedPoint.detailLabel}</div>
      )}
      <div className="chart-tooltip-main">
        <span className="chart-tooltip-dot" style={{ backgroundColor: config.stroke }} />
        <span className="chart-tooltip-name">{metric}</span>
        <strong>
          {formattedValue}
          {unitText}
        </strong>
      </div>
      {hasData && (
        <div className="chart-tooltip-meta">
          {formattedDiff} vs avg ({formattedAvg}
          {avgUnitText})
        </div>
      )}
    </div>
  );
}
