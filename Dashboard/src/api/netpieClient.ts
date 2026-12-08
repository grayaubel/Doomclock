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
  SleepRange,
  SleepRangeDataset,
} from "../types/clock";
import { addMinutesToTime } from "./mockFeed";

const NETPIE_API_BASE = "https://api.netpie.io/v2/device";
const NETPIE_FEED_QUERY_URL = "https://ds.netpie.io/feed/api/v1/datapoints/query";
const SESSION_STORAGE_PREFIX = "clock.netpieSession.v3.";
const LOCAL_CAPTURE_STORAGE_PREFIX = "clock.netpieLocalCapture.v1.";
const WEEK_DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const ONE_HOUR_MS = 3600_000;
const TWELVE_HOURS_MS = 12 * 3600_000;
const THIRTY_DAYS_MS = 30 * 24 * 3600_000;
const HOUR_GAP_THRESHOLD_MS = 10 * 60_000;
const NETPIE_EPOCH_START_MS = 1577836800000; // 2020-01-01T00:00:00Z
const MAX_HOUR_POINTS = 5000;
const MAX_DB_RECORDS = 5000;

export const DEFAULT_NETPIE_CONFIG: NetpieConfig = {
  clientId: (import.meta.env.VITE_NETPIE_CLIENT_ID as string | undefined)?.trim() || "",
  token: (import.meta.env.VITE_NETPIE_TOKEN as string | undefined)?.trim() || "",
  secret: (import.meta.env.VITE_NETPIE_SECRET as string | undefined)?.trim() || "",
  feedAccessToken:
    (import.meta.env.VITE_NETPIE_FEED_ACCESS_TOKEN as string | undefined)?.trim() || "",
  useRealFeed: (import.meta.env.VITE_NETPIE_USE_REAL_FEED as string | undefined) !== "false",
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
  feedTokenHash?: string;
  hourSeries: Record<string, FeedPoint[]>;
  monthSeries: Record<string, FeedPoint[]>;
}

interface LocalCaptureCache {
  updatedAtMs: number;
  lastRev: number;
  series: Record<string, FeedPoint[]>;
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
      feedTokenHash: typeof parsed.feedTokenHash === "string" ? parsed.feedTokenHash : "",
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

function loadLocalCaptureCache(clientId: string): LocalCaptureCache {
  try {
    const raw = window.localStorage.getItem(`${LOCAL_CAPTURE_STORAGE_PREFIX}${clientId}`);
    if (!raw) {
      return { updatedAtMs: 0, lastRev: 0, series: {} };
    }
    const parsed = JSON.parse(raw) as Partial<LocalCaptureCache>;
    return {
      updatedAtMs: Number(parsed.updatedAtMs ?? 0),
      lastRev: Number(parsed.lastRev ?? 0),
      series: parsed.series && typeof parsed.series === "object" ? parsed.series : {},
    };
  } catch {
    return { updatedAtMs: 0, lastRev: 0, series: {} };
  }
}

function saveLocalCaptureCache(clientId: string, cache: LocalCaptureCache): void {
  try {
    window.localStorage.setItem(`${LOCAL_CAPTURE_STORAGE_PREFIX}${clientId}`, JSON.stringify(cache));
  } catch {
    // Ignore localStorage quota / private browsing errors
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

function clamp(val: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, val));
}

function authHeader(netpie: NetpieConfig): string {
  return `Device ${netpie.clientId.trim()}:${netpie.token.trim()}`;
}

function resolveFeedAuthHeaders(netpie: NetpieConfig): string[] {
  const rawAccessToken = netpie.feedAccessToken?.trim() || "";
  if (rawAccessToken) {
    if (/^(Bearer|Token|Device|Basic)\s+/i.test(rawAccessToken)) {
      return [rawAccessToken];
    }
    return [`Bearer ${rawAccessToken}`, `Token ${rawAccessToken}`];
  }
  return [authHeader(netpie)];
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
  if (!netpie.clientId.trim()) {
    throw new Error("NETPIE Client ID is required to query Feed Data API.");
  }
  if (!netpie.feedAccessToken?.trim() && !netpie.token.trim()) {
    throw new Error("NETPIE Feed Access Token or Device Token is required to query Feed Data API.");
  }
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

  const authCandidates = resolveFeedAuthHeaders(netpie);
  let response: Response | null = null;
  for (let i = 0; i < authCandidates.length; i += 1) {
    response = await fetch(NETPIE_FEED_QUERY_URL, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        Authorization: authCandidates[i],
      },
      body: JSON.stringify(body),
      cache: "no-store",
      signal,
    });
    if (response.ok || response.status !== 401 || i === authCandidates.length - 1) {
      break;
    }
  }

  if (!response || !response.ok) {
    throw new Error(`NETPIE Feed HTTP ${response?.status ?? "Error"}`);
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

function ensureValidPoints(points: ChartPoint[]): ChartPoint[] {
  return points.filter(
    (pt) =>
      (pt.value !== null && Number.isFinite(pt.value) && !pt.missing) ||
      (pt.secondaryValue !== undefined &&
        pt.secondaryValue !== null &&
        Number.isFinite(pt.secondaryValue)),
  );
}

function findNearestSecondaryValue(
  secondaryPoints: FeedPoint[],
  targetEpochMs: number,
  maxDeltaMs: number,
  transform: (v: number) => number,
): number | null {
  if (!secondaryPoints.length) return null;
  let lo = 0;
  let hi = secondaryPoints.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (secondaryPoints[mid].epochMs < targetEpochMs) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  let best = secondaryPoints[lo];
  if (lo > 0) {
    const prev = secondaryPoints[lo - 1];
    if (Math.abs(prev.epochMs - targetEpochMs) < Math.abs(best.epochMs - targetEpochMs)) {
      best = prev;
    }
  }
  if (Math.abs(best.epochMs - targetEpochMs) > maxDeltaMs) {
    return null;
  }
  const val = transform(best.value);
  return Number.isFinite(val) ? val : null;
}

function buildHourSeriesFromFeed(
  feedPoints: FeedPoint[],
  transform: (v: number) => number,
  headlineFallback: number | null,
  fallbackPrevLabel: string,
  maxTicks: number,
  aiLabel: string,
  secondary?: {
    points: FeedPoint[];
    transform: (v: number) => number;
    fallback?: number | null;
  },
): MetricRangeDataset {
  const secPoints = secondary?.points ?? [];
  const secTransform = secondary?.transform ?? ((v: number) => v);
  const rawPoints: ChartPoint[] = [];

  if (feedPoints.length > 0) {
    for (let i = 0; i < feedPoints.length; i += 1) {
      const pt = feedPoints[i];
      const prev = feedPoints[i - 1];
      if (prev && pt.epochMs - prev.epochMs > HOUR_GAP_THRESHOLD_MS) {
        const midMs = Math.round((prev.epochMs + pt.epochMs) / 2);
        const midParts = parseLocalTimeParts(undefined, midMs);
        rawPoints.push({
          label: midParts.hms,
          detailLabel: `NETPIE Feed · ${midParts.hms} · Null interval`,
          value: null,
          ...(secondary ? { secondaryValue: null } : {}),
          missing: true,
        });
      }
      const parts = parseLocalTimeParts(undefined, pt.epochMs);
      const secVal = secondary
        ? findNearestSecondaryValue(secPoints, pt.epochMs, 20_000, secTransform)
        : undefined;
      rawPoints.push({
        label: parts.hms,
        detailLabel: `NETPIE Feed · ${parts.hms}${aiLabel ? ` · ${aiLabel}` : ""}`,
        value: transform(pt.value),
        ...(secondary ? { secondaryValue: secVal ?? null } : {}),
        missing: false,
      });
    }
  } else if (secPoints.length > 0 && secondary) {
    for (let i = 0; i < secPoints.length; i += 1) {
      const pt = secPoints[i];
      const prev = secPoints[i - 1];
      if (prev && pt.epochMs - prev.epochMs > HOUR_GAP_THRESHOLD_MS) {
        const midMs = Math.round((prev.epochMs + pt.epochMs) / 2);
        const midParts = parseLocalTimeParts(undefined, midMs);
        rawPoints.push({
          label: midParts.hms,
          detailLabel: `NETPIE Feed · ${midParts.hms} · Null interval`,
          value: null,
          secondaryValue: null,
          missing: true,
        });
      }
      const parts = parseLocalTimeParts(undefined, pt.epochMs);
      rawPoints.push({
        label: parts.hms,
        detailLabel: `NETPIE Feed · ${parts.hms}${aiLabel ? ` · ${aiLabel}` : ""}`,
        value: headlineFallback,
        secondaryValue: secTransform(pt.value),
        missing: headlineFallback === null,
      });
    }
  }

  const latestFeedVal = feedPoints.length ? transform(feedPoints[feedPoints.length - 1].value) : null;
  const headline = headlineFallback ?? latestFeedVal;
  const secFallback = secondary?.fallback ?? null;
  const seedPoints =
    rawPoints.length > 0
      ? rawPoints
      : headlineFallback !== null || secFallback !== null
        ? [
            {
              label: "now",
              detailLabel: "NETPIE · Now",
              value: headlineFallback,
              ...(secondary ? { secondaryValue: secFallback } : {}),
              missing: headlineFallback === null,
            },
          ]
        : [];

  const validOnly = ensureValidPoints(seedPoints);
  return {
    headline,
    xLabel: "Time",
    xTicks: pickTicks(validOnly, maxTicks),
    points: seedPoints,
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
  secondary?: {
    points: FeedPoint[];
    transform: (v: number) => number;
    decimals?: number;
    fallback?: number | null;
  },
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

  const secBuckets = new Map<string, { sum: number; count: number }>();
  if (secondary) {
    const secFiltered = secondary.points.filter((pt) => pt.epochMs >= sinceMs);
    for (const pt of secFiltered) {
      const parts = parseLocalTimeParts(undefined, pt.epochMs);
      const k = keyFn(parts);
      const prev = secBuckets.get(k) ?? { sum: 0, count: 0 };
      const val = secondary.transform(pt.value);
      if (Number.isFinite(val)) {
        secBuckets.set(k, { sum: prev.sum + val, count: prev.count + 1 });
      }
    }
  }

  const factor = 10 ** decimals;
  const secFactor = 10 ** (secondary?.decimals ?? 0);
  const allKeys = Array.from(new Set([...buckets.keys(), ...secBuckets.keys()]));
  const rawPoints: ChartPoint[] = allKeys.map((label) => {
    const agg = buckets.get(label);
    const secAgg = secBuckets.get(label);
    const primaryVal = agg ? Math.round((agg.sum / agg.count) * factor) / factor : null;
    const secVal = secAgg ? Math.round((secAgg.sum / secAgg.count) * secFactor) / secFactor : null;
    return {
      label,
      detailLabel: `${detailPrefix} · ${label}`,
      value: primaryVal,
      ...(secondary ? { secondaryValue: secVal } : {}),
      missing: primaryVal === null,
    };
  });

  const latestFeedVal = filtered.length ? transform(filtered[filtered.length - 1].value) : null;
  const points = ensureValidPoints(rawPoints);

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
  const aiConf = feedMap.get("ai_conf");
  if (aiConf?.length) {
    return { points: aiConf, transform: (v) => clamp(Math.round(v * 100), 0, 100) };
  }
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
  const oneHourSinceMs = nowMs - ONE_HOUR_MS;
  const daySinceMs = nowMs - 24 * 3600_000;
  const weekSinceMs = nowMs - 7 * 24 * 3600_000;
  const monthSinceMs = nowMs - 30 * 24 * 3600_000;

  const prevMinuteFallback = addMinutesToTime(timeParts.clockHHMM, -1) + ":00";
  const prevHourFallback = addMinutesToTime(timeParts.clockHHMM, -60).slice(0, 2) + ":00";
  const prevWeekFallback = WEEK_DAYS[(WEEK_DAYS.indexOf(timeParts.dayOfWeek) + 6) % 7] ?? "Wed";
  const prevMonthFallback = String(Math.max(1, Number(timeParts.dayOfMonth) - 1));

  const sleepHourFeed = pickSleepFeedSeries(hourFeed);
  const sleepMonthFeed = pickSleepFeedSeries(monthFeed);
  const tofStdHourPoints = hourFeed.get("bed_tof_std_mm") ?? [];
  const tofStdMonthPoints = monthFeed.get("bed_tof_std_mm") ?? [];
  const tofStdTransform = (v: number) => Math.round(v);
  const tofStdFallback = finiteOrNull(d.bed_tof_std_mm, (n) => Math.round(n));
  const sleepHeadline =
    finiteOrNull(d.ai_conf, (n) => clamp(Math.round(n * 100), 0, 100)) ??
    computeSleepActivityPercent(d);

  const sleepActivityFeed =
    hourFeed.get("bed_jerk_max_mg") ??
    hourFeed.get("bed_move_count") ??
    hourFeed.get("bed_jerk_mg") ??
    [];
  const sleepActivityTransform = hourFeed.get("bed_jerk_max_mg")?.length
    ? jerkMaxToPercent
    : hourFeed.get("bed_move_count")?.length
      ? (v: number) => clamp(Math.round((v / 250) * 100), 0, 100)
      : (v: number) => clamp(Math.round(v / 10), 0, 100);
  const sleepCount = sleepActivityFeed.filter(
    (pt) => sleepActivityTransform(pt.value) <= 25,
  ).length;
  const totalSleepMin = sleepCount * 5;
  const summary = {
    upMinutes: finiteOrNull(d.up_min, (n) => Number(n.toFixed(1))),
    totalSleepTime:
      sleepCount > 0
        ? `${Math.floor(totalSleepMin / 60)}:${String(totalSleepMin % 60).padStart(2, "0")}`
        : null,
    wakeRelMinutes: finiteOrNull(d.wake_rel_min, (n) => Number(n.toFixed(1))),
  };

  const sleepRanges: Record<Range, SleepRangeDataset> & { OneHour: SleepRangeDataset } = {
    OneHour: {
      ...buildHourSeriesFromFeed(
        sleepHourFeed.points.filter((pt) => pt.epochMs >= oneHourSinceMs),
        sleepHourFeed.transform,
        sleepHeadline,
        prevMinuteFallback,
        4,
        aiLabel,
        {
          points: tofStdHourPoints.filter((pt) => pt.epochMs >= oneHourSinceMs),
          transform: tofStdTransform,
          fallback: tofStdFallback,
        },
      ),
      summary,
    },
    Hour: {
      ...buildHourSeriesFromFeed(
        sleepHourFeed.points,
        sleepHourFeed.transform,
        sleepHeadline,
        prevMinuteFallback,
        5,
        aiLabel,
        {
          points: tofStdHourPoints,
          transform: tofStdTransform,
          fallback: tofStdFallback,
        },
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
        {
          points: tofStdMonthPoints,
          transform: tofStdTransform,
          decimals: 0,
          fallback: tofStdFallback,
        },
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
        {
          points: tofStdMonthPoints,
          transform: tofStdTransform,
          decimals: 0,
          fallback: tofStdFallback,
        },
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
        {
          points: tofStdMonthPoints,
          transform: tofStdTransform,
          decimals: 0,
          fallback: tofStdFallback,
        },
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
    const hourPoints = (hourFeed.get(attr) ?? []).filter((pt) => pt.epochMs >= oneHourSinceMs);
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
      phoneInserted:
        typeof d.phoneInserted === "boolean" || typeof d.phoneInserted === "number"
          ? Boolean(d.phoneInserted)
          : null,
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
  "ai_conf",
  "bed_tof_std_mm",
];

const LOCAL_CAPTURE_ATTRS = [...FEED_ATTRS];

function extractShadowAttrValues(d: NetpieShadowData): Record<string, number | null> {
  return {
    tempCelsius: finiteOrNull(d.tempCelsius),
    humidityPercent: finiteOrNull(d.humidityPercent),
    lightIntensity: finiteOrNull(d.lightIntensity),
    bed_jerk_max_mg: finiteOrNull(d.bed_jerk_max_mg),
    bed_move_count: finiteOrNull(d.bed_move_count),
    bed_jerk_mg: finiteOrNull(d.bed_jerk_mg),
    ai_conf: finiteOrNull(d.ai_conf),
    bed_tof_std_mm: finiteOrNull(d.bed_tof_std_mm),
  };
}

function appendShadowToSeries(
  sourceFeed: FeedSeriesMap,
  shadowEnvelope: NetpieShadowEnvelope,
  nowMs: number,
  options: {
    attrs: string[];
    windowMs: number;
    maxPoints: number;
    isNewPoint: boolean;
    allowHeartbeatSample?: boolean;
  },
): FeedSeriesMap {
  const d = shadowEnvelope.data ?? {};
  const cutoffMs = nowMs - options.windowMs;
  const rawTs = shadowEnvelope.modified ?? shadowEnvelope.timestamp;
  const shadowMs =
    typeof rawTs === "number" && Number.isFinite(rawTs) && rawTs > cutoffMs ? rawTs : nowMs;
  const next = new Map<string, FeedPoint[]>();
  const shadowValues = extractShadowAttrValues(d);

  for (const attr of options.attrs) {
    const existing = (sourceFeed.get(attr) ?? []).filter((pt) => pt.epochMs >= cutoffMs);
    const val = shadowValues[attr] ?? null;
    const last = existing[existing.length - 1];
    const hasNewShadow =
      options.isNewPoint &&
      val !== null &&
      (!last || shadowMs > last.epochMs || (shadowMs === last.epochMs && last.value !== val));
    const hasHeartbeat =
      Boolean(options.allowHeartbeatSample) &&
      val !== null &&
      (!last || nowMs - last.epochMs >= 5000);

    if (hasNewShadow || hasHeartbeat) {
      const targetTs = !last
        ? shadowMs
        : shadowMs > last.epochMs
          ? shadowMs
          : nowMs > last.epochMs
            ? nowMs
            : last.epochMs + 1000;
      const updated = [...existing, { epochMs: targetTs, value: val }].slice(-options.maxPoints);
      if (updated.length) {
        next.set(attr, updated);
      }
    } else if (existing.length) {
      next.set(attr, existing);
    }
  }
  return next;
}

function sliceSeriesByCutoff(source: FeedSeriesMap, cutoffMs: number): FeedSeriesMap {
  const sliced: FeedSeriesMap = new Map();
  for (const [attr, pts] of source.entries()) {
    const filtered = pts.filter((pt) => pt.epochMs >= cutoffMs).slice(-MAX_HOUR_POINTS);
    if (filtered.length) {
      sliced.set(attr, filtered);
    }
  }
  return sliced;
}

function captureShadowLocally(
  clientId: string,
  shadowEnvelope: NetpieShadowEnvelope,
  nowMs: number,
  allowHeartbeatSample: boolean,
): FeedSeriesMap {
  const cached = loadLocalCaptureCache(clientId);
  const rev = Number(shadowEnvelope.rev ?? 0);
  const isNewRev = rev !== cached.lastRev || cached.updatedAtMs === 0;
  const updated = appendShadowToSeries(recordToSeriesMap(cached.series), shadowEnvelope, nowMs, {
    attrs: LOCAL_CAPTURE_ATTRS,
    windowMs: THIRTY_DAYS_MS,
    maxPoints: MAX_DB_RECORDS,
    isNewPoint: isNewRev || Boolean(shadowEnvelope.modified),
    allowHeartbeatSample,
  });
  saveLocalCaptureCache(clientId, {
    updatedAtMs: nowMs,
    lastRev: rev || cached.lastRev,
    series: seriesMapToRecord(updated),
  });
  return updated;
}

export async function verifyNetpieFeedAccess(
  netpie: NetpieConfig,
  signal?: AbortSignal,
): Promise<{ ok: boolean; error?: string; usingAccessToken: boolean }> {
  const usingAccessToken = Boolean(netpie.feedAccessToken?.trim());
  try {
    await queryNetpieFeed(
      netpie,
      ["tempCelsius"],
      { startRelative: { value: 1, unit: "hours" }, limit: 1 },
      signal,
    );
    return { ok: true, usingAccessToken };
  } catch (err: unknown) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Failed to query NETPIE Feed Data API.",
      usingAccessToken,
    };
  }
}

export async function fetchNetpieSnapshot(
  netpie: NetpieConfig,
  appendStreamTick: boolean,
  signal?: AbortSignal,
): Promise<DashboardData> {
  const nowMs = Date.now();
  const useRealFeed = netpie.useRealFeed !== false;

  if (!useRealFeed) {
    const [shadowEnvelope, statusEnvelope] = await Promise.all([
      netpieGet<NetpieShadowEnvelope>("/shadow/data", netpie, signal),
      netpieGet<NetpieDeviceStatusEnvelope>("/status", netpie, signal).catch(() => null),
    ]);
    const localSeries = captureShadowLocally(
      netpie.clientId,
      shadowEnvelope,
      nowMs,
      appendStreamTick,
    );
    const hourFeed = sliceSeriesByCutoff(localSeries, nowMs - TWELVE_HOURS_MS);
    return buildDashboardFromNetpie(shadowEnvelope, statusEnvelope, hourFeed, localSeries);
  }

  const cached = loadSessionCache(netpie.clientId);
  const feedTokenHash = netpie.feedAccessToken?.trim() || "";

  if (appendStreamTick && cached && cached.feedTokenHash === feedTokenHash) {
    const [shadowEnvelope, statusEnvelope] = await Promise.all([
      netpieGet<NetpieShadowEnvelope>("/shadow/data", netpie, signal),
      netpieGet<NetpieDeviceStatusEnvelope>("/status", netpie, signal).catch(() => null),
    ]);
    const rev = Number(shadowEnvelope.rev ?? 0);
    const isNewRev = rev !== cached.lastRev;
    captureShadowLocally(netpie.clientId, shadowEnvelope, nowMs, true);
    const hourFeed = appendShadowToSeries(recordToSeriesMap(cached.hourSeries), shadowEnvelope, nowMs, {
      attrs: FEED_ATTRS,
      windowMs: TWELVE_HOURS_MS,
      maxPoints: MAX_HOUR_POINTS,
      isNewPoint: isNewRev || Boolean(shadowEnvelope.modified),
      allowHeartbeatSample: true,
    });
    const monthFeed = appendShadowToSeries(
      recordToSeriesMap(cached.monthSeries),
      shadowEnvelope,
      nowMs,
      {
        attrs: FEED_ATTRS,
        windowMs: THIRTY_DAYS_MS,
        maxPoints: MAX_DB_RECORDS,
        isNewPoint: isNewRev || Boolean(shadowEnvelope.modified),
      },
    );
    saveSessionCache(netpie.clientId, {
      seededAtMs: cached.seededAtMs,
      lastRev: rev || cached.lastRev,
      feedTokenHash,
      hourSeries: seriesMapToRecord(hourFeed),
      monthSeries: seriesMapToRecord(monthFeed),
    });
    return buildDashboardFromNetpie(shadowEnvelope, statusEnvelope, hourFeed, monthFeed);
  }

  const [shadowEnvelope, statusEnvelope, rawHourFeed, rawMonthFeed] = await Promise.all([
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

  captureShadowLocally(netpie.clientId, shadowEnvelope, nowMs, false);
  const hourFeed = appendShadowToSeries(rawHourFeed, shadowEnvelope, nowMs, {
    attrs: FEED_ATTRS,
    windowMs: TWELVE_HOURS_MS,
    maxPoints: MAX_HOUR_POINTS,
    isNewPoint: true,
  });
  const monthFeed = appendShadowToSeries(rawMonthFeed, shadowEnvelope, nowMs, {
    attrs: FEED_ATTRS,
    windowMs: THIRTY_DAYS_MS,
    maxPoints: MAX_DB_RECORDS,
    isNewPoint: true,
  });
  saveSessionCache(netpie.clientId, {
    seededAtMs: nowMs,
    lastRev: Number(shadowEnvelope.rev ?? 0),
    feedTokenHash,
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
  const useRealFeed = netpie.useRealFeed !== false;
  const [shadowEnvelope, statusEnvelope, remoteFeedMap] = await Promise.all([
    netpieGet<NetpieShadowEnvelope>("/shadow/data", netpie, signal),
    netpieGet<NetpieDeviceStatusEnvelope>("/status", netpie, signal).catch(() => null),
    useRealFeed
      ? queryNetpieFeed(
          netpie,
          ["tempCelsius", "lightIntensity", "humidityPercent", "bed_jerk_max_mg", "ai_conf"],
          { startAbsolute: NETPIE_EPOCH_START_MS, endAbsolute: nowMs, limit: MAX_DB_RECORDS },
          signal,
        ).catch((): FeedSeriesMap => new Map())
      : Promise.resolve<FeedSeriesMap>(new Map()),
  ]);

  const feedMap = useRealFeed
    ? remoteFeedMap
    : captureShadowLocally(netpie.clientId, shadowEnvelope, nowMs, false);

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
