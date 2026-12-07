import type {
  ChartPoint,
  DashboardData,
  DatabaseData,
  DatabaseRecord,
  DeviceData,
  MetricRangeDataset,
  NetpieConfig,
  Range,
  SensorKey,
  SleepRangeDataset,
} from "../types/clock";
import { addMinutesToTime } from "./mockFeed";

const NETPIE_API_BASE = "https://api.netpie.io/v2/device";
const NETPIE_FEED_QUERY_URL = "https://api.netpie.io/v2/feed/api/v1/datapoints/query";
const SESSION_STORAGE_PREFIX = "clock.netpieSession.v1.";
const WEEK_DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const TWELVE_HOURS_MS = 12 * 3600_000;
const HOUR_GAP_THRESHOLD_MS = 10 * 60_000;
const NETPIE_EPOCH_START_MS = 1577836800000; // 2020-01-01T00:00:00Z
const MAX_HOUR_POINTS = 1500;
const MAX_DB_RECORDS = 5000;

export const DEFAULT_NETPIE_CONFIG: NetpieConfig = {
  clientId: (import.meta.env.VITE_NETPIE_CLIENT_ID as string | undefined)?.trim() || "",
  token: (import.meta.env.VITE_NETPIE_TOKEN as string | undefined)?.trim() || "",
  secret: (import.meta.env.VITE_NETPIE_SECRET as string | undefined)?.trim() || "",
};

interface NetpieShadowData {
  action?: string;
  time_local?: string;
  phoneInserted?: boolean | number;
  bed_fresh?: boolean | number;
  link_rx?: number;
  link_lost?: number;
  link_dup?: number;
  link_pdr?: number;
  tempCelsius?: number;
  humidityPercent?: number;
  lightIntensity?: number;
  bed_imu_n?: number;
  bed_move_count?: number;
  bed_age_s?: number;
  bed_jerk_mg?: number;
  bed_jerk_max_mg?: number;
  bed_tof_mm?: number;
  bed_tof_std_mm?: number;
  up_min?: number;
  wake_rel_min?: number;
  alarm_time?: string;
  wake_time?: string;
  lock_duration_min?: number;
  state?: string;
  ai?: string;
  ai_src?: string;
  ai_conf?: number;
  label?: string;
  note?: string;
}

interface NetpieShadowEnvelope {
  deviceid: string;
  data?: NetpieShadowData;
  rev?: number;
  timestamp?: number;
  modified?: number;
}

interface NetpieDeviceStatusEnvelope {
  deviceid: string;
  alias?: string;
  projectid?: string;
  status?: number;
  enabled?: boolean;
}

interface KairosQueryResponse {
  queries?: Array<{
    results?: Array<{
      name?: string;
      tags?: { attr?: string[] };
      values?: Array<[number, number]>;
    }>;
  }>;
}

type FeedPoint = { epochMs: number; value: number };
type FeedSeriesMap = Map<string, FeedPoint[]>;

interface SessionNetpieCache {
  seededAtMs: number;
  lastRev: number;
  hourSeries: Record<string, FeedPoint[]>;
  monthSeries: Record<string, FeedPoint[]>;
}

function loadSessionCache(clientId: string): SessionNetpieCache | null {
  try {
    const raw = window.sessionStorage.getItem(`${SESSION_STORAGE_PREFIX}${clientId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SessionNetpieCache>;
    if (!parsed || typeof parsed.hourSeries !== "object" || typeof parsed.monthSeries !== "object") {
      return null;
    }
    return {
      seededAtMs: Number(parsed.seededAtMs ?? 0),
      lastRev: Number(parsed.lastRev ?? 0),
      hourSeries: parsed.hourSeries ?? {},
      monthSeries: parsed.monthSeries ?? {},
    };
  } catch {
    return null;
  }
}

function saveSessionCache(clientId: string, cache: SessionNetpieCache): void {
  try {
    window.sessionStorage.setItem(`${SESSION_STORAGE_PREFIX}${clientId}`, JSON.stringify(cache));
  } catch {
    // Ignore sessionStorage quota / private browsing errors
  }
}

function seriesMapToRecord(map: FeedSeriesMap): Record<string, FeedPoint[]> {
  const out: Record<string, FeedPoint[]> = {};
  for (const [k, v] of map.entries()) {
    out[k] = v;
  }
  return out;
}

function recordToSeriesMap(rec: Record<string, FeedPoint[]>): FeedSeriesMap {
  const map: FeedSeriesMap = new Map();
  for (const [k, v] of Object.entries(rec)) {
    if (Array.isArray(v) && v.length) {
      map.set(k, v);
    }
  }
  return map;
}

function appendLivePoint(
  series: FeedPoint[],
  epochMs: number,
  value: number | null,
  cutoffMs: number,
): FeedPoint[] {
  const pruned = series.filter((pt) => pt.epochMs >= cutoffMs);
  if (value === null || !Number.isFinite(value)) {
    return pruned;
  }
  const last = pruned[pruned.length - 1];
  if (last && last.epochMs >= epochMs) {
    return pruned;
  }
  return [...pruned, { epochMs, value }].slice(-MAX_HOUR_POINTS);
}

function clamp(val: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, val));
}

function authHeader(netpie: NetpieConfig): string {
  return `Device ${netpie.clientId.trim()}:${netpie.token.trim()}`;
}

function assertNetpieCredentials(netpie: NetpieConfig): void {
  if (!netpie.clientId.trim() || !netpie.token.trim()) {
    throw new Error(
      "NETPIE credentials are not configured. Open Data Provider settings to enter your Client ID and Token.",
    );
  }
}

async function netpieGet<T>(path: string, netpie: NetpieConfig, signal?: AbortSignal): Promise<T> {
  assertNetpieCredentials(netpie);
  const response = await fetch(`${NETPIE_API_BASE}${path}`, {
    headers: {
      Accept: "application/json",
      Authorization: authHeader(netpie),
    },
    cache: "no-store",
    signal,
  });
  if (!response.ok) {
    throw new Error(`NETPIE HTTP ${response.status} on ${path}`);
  }
  return (await response.json()) as T;
}

async function queryNetpieFeed(
  netpie: NetpieConfig,
  attrs: string[],
  options: {
    startRelative?: { value: number; unit: "hours" | "days" };
    startAbsolute?: number;
    endAbsolute?: number;
    limit?: number;
    aggregateHours?: number;
  },
  signal?: AbortSignal,
): Promise<FeedSeriesMap> {
  assertNetpieCredentials(netpie);
  const metric: Record<string, unknown> = {
    name: netpie.clientId.trim(),
    tags: { attr: attrs },
    group_by: [{ name: "tag", tags: ["attr"] }],
  };
  if (options.aggregateHours) {
    metric.aggregators = [
      { name: "avg", sampling: { value: String(options.aggregateHours), unit: "hours" } },
    ];
  }
  if (options.limit) {
    metric.limit = options.limit;
  }

  const body: Record<string, unknown> = { metrics: [metric] };
  if (options.startAbsolute !== undefined) {
    body.start_absolute = options.startAbsolute;
  } else if (options.startRelative) {
    body.start_relative = options.startRelative;
  }
  if (options.endAbsolute !== undefined) {
    body.end_absolute = options.endAbsolute;
  }

  const response = await fetch(NETPIE_FEED_QUERY_URL, {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
      Authorization: authHeader(netpie),
    },
    body: JSON.stringify(body),
    cache: "no-store",
    signal,
  });

  if (!response.ok) {
    throw new Error(`NETPIE Feed HTTP ${response.status}`);
  }

  const payload = (await response.json()) as KairosQueryResponse;
  const map: FeedSeriesMap = new Map();
  for (const query of payload.queries ?? []) {
    for (const result of query.results ?? []) {
      const attrName = result.tags?.attr?.[0];
      if (!attrName) continue;
      const points: FeedPoint[] = (result.values ?? [])
        .filter(
          (entry): entry is [number, number] =>
            Array.isArray(entry) &&
            entry.length >= 2 &&
            typeof entry[0] === "number" &&
            typeof entry[1] === "number" &&
            Number.isFinite(entry[1]),
        )
        .map(([epochMs, value]) => ({ epochMs, value }))
        .sort((a, b) => a.epochMs - b.epochMs);
      if (points.length) {
        map.set(attrName, points);
      }
    }
  }
  return map;
}

function parseLocalTimeParts(timeLocal?: string, fallbackMs?: number) {
  if (timeLocal) {
    const isoMatch = timeLocal.match(/^(\d{4})-(\d{2})-(\d{2})[T\s](\d{2}):(\d{2}):(\d{2})/);
    if (isoMatch) {
      const [, yyyy, mm, dd, hh, min, ss] = isoMatch;
      const parsedDate = new Date(timeLocal);
      const dayIdx = Number.isNaN(parsedDate.getTime()) ? new Date().getDay() : parsedDate.getDay();
      return {
        clockHHMM: `${hh}:${min}`,
        hms: `${hh}:${min}:${ss}`,
        hourLabel: `${hh}:00`,
        dayOfWeek: WEEK_DAYS[dayIdx] ?? "Thu",
        dayOfMonth: String(Number(dd)),
        fullTimestamp: `${dd}/${mm}/${yyyy} ${hh}:${min}:${ss}`,
      };
    }

    const timeOnly = timeLocal.match(/(\d{2}):(\d{2})(?::(\d{2}))?/);
    if (timeOnly) {
      const [, hh, min, ss = "00"] = timeOnly;
      const now = new Date();
      const dd = String(now.getDate()).padStart(2, "0");
      const mm = String(now.getMonth() + 1).padStart(2, "0");
      const yyyy = now.getFullYear();
      return {
        clockHHMM: `${hh}:${min}`,
        hms: `${hh}:${min}:${ss}`,
        hourLabel: `${hh}:00`,
        dayOfWeek: WEEK_DAYS[now.getDay()],
        dayOfMonth: String(now.getDate()),
        fullTimestamp: `${dd}/${mm}/${yyyy} ${hh}:${min}:${ss}`,
      };
    }
  }

  const d = new Date(fallbackMs ?? Date.now());
  const hh = String(d.getHours()).padStart(2, "0");
  const min = String(d.getMinutes()).padStart(2, "0");
  const ss = String(d.getSeconds()).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const yyyy = d.getFullYear();
  return {
    clockHHMM: `${hh}:${min}`,
    hms: `${hh}:${min}:${ss}`,
    hourLabel: `${hh}:00`,
    dayOfWeek: WEEK_DAYS[d.getDay()],
    dayOfMonth: String(d.getDate()),
    fullTimestamp: `${dd}/${mm}/${yyyy} ${hh}:${min}:${ss}`,
  };
}

const LOCKED_STATES = new Set(["LOCKED", "SLEEPING", "ALARM", "UP"]);
const STILL_JERK_MAX_MG = 6;
const PEAK_JERK_MAX_MG = 800;

function finiteOrNull(
  value: unknown,
  transform: (n: number) => number = (n) => n,
): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return transform(value);
}

function jerkMaxToPercent(jerkMaxMg: number): number {
  const lo = Math.log1p(STILL_JERK_MAX_MG);
  const hi = Math.log1p(PEAK_JERK_MAX_MG);
  const norm = (Math.log1p(Math.max(0, jerkMaxMg)) - lo) / (hi - lo);
  return clamp(Math.round(norm * 100), 0, 100);
}

function formatAiStatus(ai?: string): string {
  const normalized = ai?.trim().toUpperCase();
  if (normalized === "ASLEEP") return "Asleep";
  if (normalized === "AWAKE_IN_BED") return "Awake in bed";
  if (normalized === "UP") return "Up";
  return "N/A";
}

function resolveLockStatus(data: NetpieShadowData): "Locked" | "Unlocked" | "N/A" {
  const state = data.state?.trim().toUpperCase();
  if (state && state !== "UNKNOWN") {
    return LOCKED_STATES.has(state) ? "Locked" : "Unlocked";
  }
  if (typeof data.phoneInserted === "boolean" || typeof data.phoneInserted === "number") {
    return data.phoneInserted ? "Locked" : "Unlocked";
  }
  return "N/A";
}

function computeSleepActivityPercent(data: NetpieShadowData): number | null {
  if (typeof data.bed_jerk_max_mg === "number" && Number.isFinite(data.bed_jerk_max_mg)) {
    return jerkMaxToPercent(data.bed_jerk_max_mg);
  }
  const ai = data.ai?.trim().toUpperCase();
  const conf =
    typeof data.ai_conf === "number" && Number.isFinite(data.ai_conf) ? data.ai_conf : undefined;
  if (ai === "UP") {
    return conf !== undefined ? clamp(Math.round(conf * 100), 75, 100) : 100;
  }
  if (ai === "AWAKE_IN_BED") {
    return conf !== undefined ? clamp(Math.round(conf * 100), 40, 100) : 65;
  }
  if (ai === "ASLEEP") {
    return conf !== undefined ? clamp(Math.round((1 - conf) * 100), 0, 50) : 10;
  }
  if (
    typeof data.bed_move_count === "number" &&
    Number.isFinite(data.bed_move_count) &&
    typeof data.bed_imu_n === "number" &&
    Number.isFinite(data.bed_imu_n) &&
    data.bed_imu_n > 0
  ) {
    return clamp(Math.round((data.bed_move_count / data.bed_imu_n) * 100), 0, 100);
  }
  if (typeof data.bed_move_count === "number" && Number.isFinite(data.bed_move_count)) {
    return clamp(Math.round((data.bed_move_count / 250) * 100), 0, 100);
  }
  if (typeof data.bed_jerk_mg === "number" && Number.isFinite(data.bed_jerk_mg)) {
    return clamp(Math.round(data.bed_jerk_mg / 10), 0, 100);
  }
  return null;
}

function pickTicks(points: ChartPoint[], maxTicks: number): string[] {
  if (points.length <= maxTicks) {
    return points.map((p) => p.label);
  }
  const ticks: string[] = [];
  const steps = maxTicks - 1;
  for (let i = 0; i <= steps; i += 1) {
    const idx = Math.round((i / steps) * (points.length - 1));
    const label = points[idx]?.label;
    if (label && !ticks.includes(label)) {
      ticks.push(label);
    }
  }
  return ticks;
}

function ensureMinimumTwoPoints(
  points: ChartPoint[],
  fallbackPrevLabel: string,
  detailPrefix: string,
): ChartPoint[] {
  if (points.length >= 2) return points;
  if (points.length === 1) {
    const only = points[0];
    const prevLabel = only.label === fallbackPrevLabel ? "prev" : fallbackPrevLabel;
    return [
      {
        label: prevLabel,
        detailLabel: `${detailPrefix} · ${prevLabel}`,
        value: only.value,
        missing: only.missing,
      },
      only,
    ];
  }
  return [
    { label: fallbackPrevLabel, detailLabel: fallbackPrevLabel, value: null, missing: true },
    { label: "now", detailLabel: "Now", value: null, missing: true },
  ];
}

function buildHourSeriesFromFeed(
  feedPoints: FeedPoint[],
  transform: (v: number) => number,
  headlineFallback: number | null,
  fallbackPrevLabel: string,
  maxTicks: number,
  aiLabel: string,
): MetricRangeDataset {
  const rawPoints: ChartPoint[] = [];
  for (let i = 0; i < feedPoints.length; i += 1) {
    const pt = feedPoints[i];
    const prev = feedPoints[i - 1];
    if (prev && pt.epochMs - prev.epochMs > HOUR_GAP_THRESHOLD_MS) {
      const midMs = Math.round((prev.epochMs + pt.epochMs) / 2);
      const midParts = parseLocalTimeParts(undefined, midMs);
      rawPoints.push({
        label: midParts.hms,
        detailLabel: `NETPIE Feed · ${midParts.hms} · N/A`,
        value: null,
        missing: true,
      });
    }
    const parts = parseLocalTimeParts(undefined, pt.epochMs);
    rawPoints.push({
      label: parts.hms,
      detailLabel: `NETPIE Feed · ${parts.hms}${aiLabel ? ` · ${aiLabel}` : ""}`,
      value: transform(pt.value),
      missing: false,
    });
  }

  const latestFeedVal = feedPoints.length ? transform(feedPoints[feedPoints.length - 1].value) : null;
  const headline = headlineFallback ?? latestFeedVal;
  const seedPoints =
    rawPoints.length > 0
      ? rawPoints
      : headlineFallback !== null
        ? [
            {
              label: fallbackPrevLabel,
              detailLabel: `NETPIE · ${fallbackPrevLabel}`,
              value: headlineFallback,
              missing: false,
            },
            {
              label: "now",
              detailLabel: "NETPIE · Now",
              value: headlineFallback,
              missing: false,
            },
          ]
        : [];

  const points = ensureMinimumTwoPoints(seedPoints, fallbackPrevLabel, "NETPIE Feed");
  return {
    headline,
    xLabel: "Time",
    xTicks: pickTicks(points, maxTicks),
    points,
  };
}

function buildAggregatedFeedSeries(
  feedPoints: FeedPoint[],
  transform: (v: number) => number,
  sinceMs: number,
  keyFn: (parts: ReturnType<typeof parseLocalTimeParts>) => string,
  detailPrefix: string,
  fallbackPrevLabel: string,
  xLabel: string,
  maxTicks: number,
  decimals: number,
  headlineFallback: number | null,
): MetricRangeDataset {
  const filtered = feedPoints.filter((pt) => pt.epochMs >= sinceMs);
  const buckets = new Map<string, { sum: number; count: number }>();
  for (const pt of filtered) {
    const parts = parseLocalTimeParts(undefined, pt.epochMs);
    const k = keyFn(parts);
    const prev = buckets.get(k) ?? { sum: 0, count: 0 };
    const val = transform(pt.value);
    if (Number.isFinite(val)) {
      buckets.set(k, { sum: prev.sum + val, count: prev.count + 1 });
    }
  }

  const factor = 10 ** decimals;
  const rawPoints: ChartPoint[] = Array.from(buckets.entries()).map(([label, agg]) => ({
    label,
    detailLabel: `${detailPrefix} · ${label}`,
    value: Math.round((agg.sum / agg.count) * factor) / factor,
    missing: false,
  }));

  const latestFeedVal = filtered.length ? transform(filtered[filtered.length - 1].value) : null;
  const points = ensureMinimumTwoPoints(rawPoints, fallbackPrevLabel, detailPrefix);

  return {
    headline: headlineFallback ?? latestFeedVal,
    xLabel,
    xTicks: pickTicks(points, maxTicks),
    points,
  };
}

function pickSleepFeedSeries(feedMap: FeedSeriesMap): {
  points: FeedPoint[];
  transform: (v: number) => number;
} {
  const jerkMax = feedMap.get("bed_jerk_max_mg");
  if (jerkMax?.length) {
    return { points: jerkMax, transform: jerkMaxToPercent };
  }
  const moveCount = feedMap.get("bed_move_count");
  if (moveCount?.length) {
    return { points: moveCount, transform: (v) => clamp(Math.round((v / 250) * 100), 0, 100) };
  }
  const jerkMean = feedMap.get("bed_jerk_mg");
  if (jerkMean?.length) {
    return { points: jerkMean, transform: (v) => clamp(Math.round(v / 10), 0, 100) };
  }
  return { points: [], transform: (v) => v };
}

function buildDashboardFromNetpie(
  envelope: NetpieShadowEnvelope,
  statusEnvelope: NetpieDeviceStatusEnvelope | null,
  hourFeed: FeedSeriesMap,
  monthFeed: FeedSeriesMap,
): DashboardData {
  const d = envelope.data ?? {};
  const hasTimestamp = Boolean(d.time_local?.trim() || envelope.modified || envelope.timestamp);
  const timeParts = parseLocalTimeParts(d.time_local, envelope.modified ?? envelope.timestamp);

  let alarmDisplay = d.alarm_time?.trim() || d.wake_time?.trim() || "";
  if (!alarmDisplay && typeof d.wake_rel_min === "number" && Number.isFinite(d.wake_rel_min)) {
    alarmDisplay = addMinutesToTime(timeParts.clockHHMM, -Math.round(d.wake_rel_min));
  }
  if (!alarmDisplay || /^unknown$/i.test(alarmDisplay)) {
    alarmDisplay = "N/A";
  }

  const isMqttOnline = statusEnvelope?.status === 1;
  const bedFresh = Boolean(d.bed_fresh);
  const connected = isMqttOnline || bedFresh;
  const connectionLabel = isMqttOnline
    ? "NETPIE Online"
    : bedFresh
      ? `Shadow #${envelope.rev ?? 0}`
      : "Offline";

  const aiStatus = formatAiStatus(d.ai);
  const aiLabel = aiStatus !== "N/A" ? aiStatus : `Rev #${envelope.rev ?? 0}`;

  const nowMs = Date.now();
  const daySinceMs = nowMs - 24 * 3600_000;
  const weekSinceMs = nowMs - 7 * 24 * 3600_000;
  const monthSinceMs = nowMs - 30 * 24 * 3600_000;

  const prevMinuteFallback = addMinutesToTime(timeParts.clockHHMM, -1) + ":00";
  const prevHourFallback = addMinutesToTime(timeParts.clockHHMM, -60).slice(0, 2) + ":00";
  const prevWeekFallback = WEEK_DAYS[(WEEK_DAYS.indexOf(timeParts.dayOfWeek) + 6) % 7] ?? "Wed";
  const prevMonthFallback = String(Math.max(1, Number(timeParts.dayOfMonth) - 1));

  const sleepHourFeed = pickSleepFeedSeries(hourFeed);
  const sleepMonthFeed = pickSleepFeedSeries(monthFeed);
  const sleepHeadline = computeSleepActivityPercent(d);

  const sleepCount = sleepHourFeed.points.filter(
    (pt) => sleepHourFeed.transform(pt.value) <= 25,
  ).length;
  const totalSleepMin = sleepCount * 5;
  const summary = {
    sleepOnsetLatencyMinutes: finiteOrNull(d.up_min, (n) => Math.round(n)),
    totalSleepTime:
      sleepCount > 0
        ? `${Math.floor(totalSleepMin / 60)}:${String(totalSleepMin % 60).padStart(2, "0")}`
        : null,
    wakeAfterSleepOnsetMinutes:
      finiteOrNull(d.wake_rel_min, (n) => Math.abs(Math.round(n))) ??
      finiteOrNull(d.bed_age_s, (n) => Math.abs(Math.round(n))),
  };

  const sleepRanges: Record<Range, SleepRangeDataset> = {
    Hour: {
      ...buildHourSeriesFromFeed(
        sleepHourFeed.points,
        sleepHourFeed.transform,
        sleepHeadline,
        prevMinuteFallback,
        5,
        aiLabel,
      ),
      summary,
    },
    Day: {
      ...buildAggregatedFeedSeries(
        sleepMonthFeed.points,
        sleepMonthFeed.transform,
        daySinceMs,
        (p) => p.hourLabel,
        "Hourly Avg",
        prevHourFallback,
        "Time",
        6,
        0,
        sleepHeadline,
      ),
      summary,
    },
    Week: {
      ...buildAggregatedFeedSeries(
        sleepMonthFeed.points,
        sleepMonthFeed.transform,
        weekSinceMs,
        (p) => p.dayOfWeek,
        "Daily Avg",
        prevWeekFallback,
        "Day",
        7,
        0,
        sleepHeadline,
      ),
      summary,
    },
    Month: {
      ...buildAggregatedFeedSeries(
        sleepMonthFeed.points,
        sleepMonthFeed.transform,
        monthSinceMs,
        (p) => p.dayOfMonth,
        "Day of Month",
        prevMonthFallback,
        "Date",
        6,
        0,
        sleepHeadline,
      ),
      summary,
    },
  };

  function buildSensorRanges(
    attr: string,
    transform: (v: number) => number,
    decimals: number,
    headlineFallback: number | null,
  ): Record<Range, MetricRangeDataset> {
    const hourPoints = hourFeed.get(attr) ?? [];
    const monthPoints = monthFeed.get(attr) ?? [];
    return {
      Hour: buildHourSeriesFromFeed(
        hourPoints,
        transform,
        headlineFallback,
        prevMinuteFallback,
        3,
        aiLabel,
      ),
      Day: buildAggregatedFeedSeries(
        monthPoints,
        transform,
        daySinceMs,
        (p) => p.hourLabel,
        "Hourly Avg",
        prevHourFallback,
        "Time",
        4,
        decimals,
        headlineFallback,
      ),
      Week: buildAggregatedFeedSeries(
        monthPoints,
        transform,
        weekSinceMs,
        (p) => p.dayOfWeek,
        "Daily Avg",
        prevWeekFallback,
        "Day",
        7,
        decimals,
        headlineFallback,
      ),
      Month: buildAggregatedFeedSeries(
        monthPoints,
        transform,
        monthSinceMs,
        (p) => p.dayOfMonth,
        "Day of Month",
        prevMonthFallback,
        "Date",
        5,
        decimals,
        headlineFallback,
      ),
    };
  }

  const sensors: Record<SensorKey, DashboardData["sensors"][SensorKey]> = {
    Temperature: {
      name: "Temperature",
      unit: "°C",
      ranges: buildSensorRanges(
        "tempCelsius",
        (v) => Number(v.toFixed(1)),
        1,
        finiteOrNull(d.tempCelsius, (n) => Number(n.toFixed(1))),
      ),
    },
    Humidity: {
      name: "Humidity",
      unit: "%",
      ranges: buildSensorRanges(
        "humidityPercent",
        (v) => Math.round(v),
        0,
        finiteOrNull(d.humidityPercent, (n) => Math.round(n)),
      ),
    },
    Luminosity: {
      name: "Luminosity",
      unit: "LX",
      ranges: buildSensorRanges(
        "lightIntensity",
        (v) => Math.round(v),
        0,
        finiteOrNull(d.lightIntensity, (n) => Math.round(n)),
      ),
    },
  };

  return {
    alarm: {
      currentTime: hasTimestamp ? timeParts.clockHHMM : "--:--",
      alarmTime: alarmDisplay,
      lockDurationMinutes:
        finiteOrNull(d.lock_duration_min, (n) => Math.round(n)) ??
        finiteOrNull(d.up_min, (n) => Math.round(n)),
      lockStatus: resolveLockStatus(d),
      connected,
      connectionLabel,
    },
    sleepActivity: {
      title: "Sleep Activity",
      unit: "%",
      status: aiStatus,
      ranges: sleepRanges,
    },
    sensors,
  };
}

const FEED_ATTRS = [
  "tempCelsius",
  "humidityPercent",
  "lightIntensity",
  "bed_jerk_max_mg",
  "bed_move_count",
  "bed_jerk_mg",
];

function appendShadowToHourSeries(
  hourFeed: FeedSeriesMap,
  shadowEnvelope: NetpieShadowEnvelope,
  nowMs: number,
  isNewPoint: boolean,
): FeedSeriesMap {
  const d = shadowEnvelope.data ?? {};
  const cutoffMs = nowMs - TWELVE_HOURS_MS;
  const rawTs = shadowEnvelope.modified ?? shadowEnvelope.timestamp;
  const pointMs =
    typeof rawTs === "number" && Number.isFinite(rawTs) && rawTs > cutoffMs ? rawTs : nowMs;
  const next = new Map<string, FeedPoint[]>();

  const shadowValues: Record<string, number | null> = {
    tempCelsius: finiteOrNull(d.tempCelsius),
    humidityPercent: finiteOrNull(d.humidityPercent),
    lightIntensity: finiteOrNull(d.lightIntensity),
    bed_jerk_max_mg: finiteOrNull(d.bed_jerk_max_mg),
    bed_move_count: finiteOrNull(d.bed_move_count),
    bed_jerk_mg: finiteOrNull(d.bed_jerk_mg),
  };

  for (const attr of FEED_ATTRS) {
    const existing = (hourFeed.get(attr) ?? []).filter((pt) => pt.epochMs >= cutoffMs);
    const val = shadowValues[attr] ?? null;
    const last = existing[existing.length - 1];
    const shouldAppend =
      isNewPoint &&
      val !== null &&
      (!last || pointMs > last.epochMs || (pointMs === last.epochMs && last.value !== val));
    const updated = shouldAppend
      ? appendLivePoint(existing, last && pointMs <= last.epochMs ? nowMs : pointMs, val, cutoffMs)
      : existing;
    if (updated.length) {
      next.set(attr, updated);
    }
  }
  return next;
}

export async function fetchNetpieSnapshot(
  netpie: NetpieConfig,
  appendStreamTick: boolean,
  signal?: AbortSignal,
): Promise<DashboardData> {
  const nowMs = Date.now();
  const cached = loadSessionCache(netpie.clientId);

  if (appendStreamTick && cached) {
    const [shadowEnvelope, statusEnvelope] = await Promise.all([
      netpieGet<NetpieShadowEnvelope>("/shadow/data", netpie, signal),
      netpieGet<NetpieDeviceStatusEnvelope>("/status", netpie, signal).catch(() => null),
    ]);
    const rev = Number(shadowEnvelope.rev ?? 0);
    const isNewRev = rev !== cached.lastRev;
    const hourFeed = appendShadowToHourSeries(
      recordToSeriesMap(cached.hourSeries),
      shadowEnvelope,
      nowMs,
      isNewRev || Boolean(shadowEnvelope.modified),
    );
    const monthFeed = recordToSeriesMap(cached.monthSeries);
    saveSessionCache(netpie.clientId, {
      seededAtMs: cached.seededAtMs,
      lastRev: rev || cached.lastRev,
      hourSeries: seriesMapToRecord(hourFeed),
      monthSeries: cached.monthSeries,
    });
    return buildDashboardFromNetpie(shadowEnvelope, statusEnvelope, hourFeed, monthFeed);
  }

  const [shadowEnvelope, statusEnvelope, rawHourFeed, monthFeed] = await Promise.all([
    netpieGet<NetpieShadowEnvelope>("/shadow/data", netpie, signal),
    netpieGet<NetpieDeviceStatusEnvelope>("/status", netpie, signal).catch(() => null),
    queryNetpieFeed(
      netpie,
      FEED_ATTRS,
      { startAbsolute: nowMs - TWELVE_HOURS_MS, endAbsolute: nowMs, limit: MAX_HOUR_POINTS },
      signal,
    ).catch((): FeedSeriesMap => new Map()),
    queryNetpieFeed(
      netpie,
      FEED_ATTRS,
      { startRelative: { value: 30, unit: "days" }, aggregateHours: 1 },
      signal,
    ).catch((): FeedSeriesMap => new Map()),
  ]);

  const hourFeed = appendShadowToHourSeries(rawHourFeed, shadowEnvelope, nowMs, true);
  saveSessionCache(netpie.clientId, {
    seededAtMs: nowMs,
    lastRev: Number(shadowEnvelope.rev ?? 0),
    hourSeries: seriesMapToRecord(hourFeed),
    monthSeries: seriesMapToRecord(monthFeed),
  });

  return buildDashboardFromNetpie(shadowEnvelope, statusEnvelope, hourFeed, monthFeed);
}

export async function fetchNetpieDeviceData(
  netpie: NetpieConfig,
  signal?: AbortSignal,
): Promise<DeviceData> {
  const [shadowEnvelope, statusEnvelope] = await Promise.all([
    netpieGet<NetpieShadowEnvelope>("/shadow/data", netpie, signal),
    netpieGet<NetpieDeviceStatusEnvelope>("/status", netpie, signal).catch(() => null),
  ]);
  const d = shadowEnvelope.data ?? {};
  const hasTimestamp = Boolean(
    d.time_local?.trim() || shadowEnvelope.modified || shadowEnvelope.timestamp,
  );
  const timeParts = parseLocalTimeParts(
    d.time_local,
    shadowEnvelope.modified ?? shadowEnvelope.timestamp,
  );
  const isOnline = statusEnvelope?.status === 1;
  const pdr = d.link_pdr !== undefined ? ` · PDR ${d.link_pdr}%` : "";

  return {
    name: statusEnvelope?.alias ? `Gateway (${statusEnvelope.alias})` : "Gateway",
    lastUpdate: hasTimestamp ? timeParts.hms : "N/A",
    connected: isOnline || Boolean(d.bed_fresh),
    connectionLabel: isOnline ? `NETPIE Online${pdr}` : `Shadow #${shadowEnvelope.rev ?? 0}${pdr}`,
  };
}

function rangeForEpoch(epochMs: number, nowMs: number): Range {
  const ageMs = nowMs - epochMs;
  if (ageMs <= TWELVE_HOURS_MS) return "Hour";
  if (ageMs <= 24 * 3600_000) return "Day";
  if (ageMs <= 7 * 24 * 3600_000) return "Week";
  return "Month";
}

export async function fetchNetpieDatabaseData(
  netpie: NetpieConfig,
  signal?: AbortSignal,
): Promise<DatabaseData> {
  const nowMs = Date.now();
  const [shadowEnvelope, statusEnvelope, feedMap] = await Promise.all([
    netpieGet<NetpieShadowEnvelope>("/shadow/data", netpie, signal),
    netpieGet<NetpieDeviceStatusEnvelope>("/status", netpie, signal).catch(() => null),
    queryNetpieFeed(
      netpie,
      ["tempCelsius", "lightIntensity", "humidityPercent", "bed_jerk_max_mg", "ai_conf"],
      { startAbsolute: NETPIE_EPOCH_START_MS, endAbsolute: nowMs, limit: MAX_DB_RECORDS },
      signal,
    ).catch((): FeedSeriesMap => new Map()),
  ]);

  const byEpoch = new Map<
    number,
    {
      temp: number | null;
      light: number | null;
      humid: number | null;
      jerkMax: number | null;
      aiConf: number | null;
    }
  >();

  const ensureRow = (epochMs: number) => {
    const bucket = Math.round(epochMs / 1000) * 1000;
    let row = byEpoch.get(bucket);
    if (!row) {
      row = { temp: null, light: null, humid: null, jerkMax: null, aiConf: null };
      byEpoch.set(bucket, row);
    }
    return row;
  };

  for (const pt of feedMap.get("tempCelsius") ?? []) {
    ensureRow(pt.epochMs).temp = Number(pt.value.toFixed(1));
  }
  for (const pt of feedMap.get("lightIntensity") ?? []) {
    ensureRow(pt.epochMs).light = Math.round(pt.value);
  }
  for (const pt of feedMap.get("humidityPercent") ?? []) {
    ensureRow(pt.epochMs).humid = Math.round(pt.value);
  }
  for (const pt of feedMap.get("bed_jerk_max_mg") ?? []) {
    ensureRow(pt.epochMs).jerkMax = jerkMaxToPercent(pt.value);
  }
  for (const pt of feedMap.get("ai_conf") ?? []) {
    ensureRow(pt.epochMs).aiConf = clamp(Math.round(pt.value * 100), 0, 100);
  }

  let records: DatabaseRecord[] = Array.from(byEpoch.entries())
    .sort((a, b) => b[0] - a[0])
    .slice(0, MAX_DB_RECORDS)
    .map(([epochMs, row]) => {
      const parts = parseLocalTimeParts(undefined, epochMs);
      return {
        id: `feed-${epochMs}`,
        timestamp: parts.fullTimestamp,
        range: rangeForEpoch(epochMs, nowMs),
        temp: row.temp,
        light: row.light,
        humid: row.humid,
        prediction: row.aiConf ?? row.jerkMax,
      };
    });

  if (records.length === 0) {
    const d = shadowEnvelope.data ?? {};
    const timeParts = parseLocalTimeParts(
      d.time_local,
      shadowEnvelope.modified ?? shadowEnvelope.timestamp,
    );
    records = [
      {
        id: `shadow-${shadowEnvelope.rev ?? 0}`,
        timestamp: timeParts.fullTimestamp,
        range: "Hour",
        temp: finiteOrNull(d.tempCelsius, (n) => Number(n.toFixed(1))),
        light: finiteOrNull(d.lightIntensity, (n) => Math.round(n)),
        humid: finiteOrNull(d.humidityPercent, (n) => Math.round(n)),
        prediction:
          finiteOrNull(d.ai_conf, (n) => clamp(Math.round(n * 100), 0, 100)) ??
          computeSleepActivityPercent(d),
      },
    ];
  }

  const isOnline = statusEnvelope?.status === 1;
  return {
    connection: {
      engine: "NETPIE 2020",
      address: netpie.clientId,
      secret: netpie.token,
      connected: isOnline || Boolean(shadowEnvelope.data?.bed_fresh),
      connectionLabel: isOnline ? "NETPIE Connected" : `Shadow #${shadowEnvelope.rev ?? 0}`,
    },
    columns: ["Time Stamp", "Temp", "Light", "Humid", "Prediction"],
    totalResults: records.length,
    pageSize: 10,
    records,
  };
}
