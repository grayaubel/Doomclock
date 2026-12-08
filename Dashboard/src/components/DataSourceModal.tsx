import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { getDefaultDataSourceConfig, resolveEndpointUrl } from "../api/clockApi";
import { fetchNetpieDeviceData, verifyNetpieFeedAccess } from "../api/netpieClient";
import type { DataMode, DataSourceConfig, DeviceData } from "../types/clock";
import { ConfirmModal } from "./AppModal";
import { TabIcon, type TabIconName } from "./TabIcon";

type SettingsSectionId = "general" | "netpie" | "dev" | "api" | "endpoints";

type NetpieValidationState =
  | { status: "unconfigured"; message: string }
  | { status: "checking" }
  | {
      status: "valid";
      device: DeviceData;
      feedCheck?: { ok: boolean; error?: string; usingAccessToken: boolean };
    }
  | { status: "invalid"; error: string };

interface NavItem {
  id: SettingsSectionId;
  label: string;
  icon: TabIconName;
  group?: string;
}

const NAV_ITEMS: NavItem[] = [
  { id: "general", label: "General", icon: "settings" },
  { id: "netpie", label: "NETPIE 2020", icon: "device", group: "Providers" },
  { id: "dev", label: "Dev Mode", icon: "home", group: "Providers" },
  { id: "api", label: "Custom API", icon: "provider", group: "Providers" },
  { id: "endpoints", label: "Endpoints", icon: "database", group: "Diagnostics" },
];

const MODE_LABELS: Record<DataMode, string> = {
  netpie: "NETPIE 2020",
  dev: "Dev Mode",
  api: "Custom API",
};

interface SettingItemSpec {
  id: string;
  section: SettingsSectionId;
  sectionTitle: string;
  title: string;
  description: string;
  note?: string;
  keywords: string;
  stacked?: boolean;
  control: ReactNode;
}

export function DataSourceModal({
  config,
  onSave,
  onClose,
}: {
  config: DataSourceConfig;
  onSave: (config: DataSourceConfig) => void;
  onClose: () => void;
}) {
  const [activeSection, setActiveSection] = useState<SettingsSectionId>("general");
  const [searchQuery, setSearchQuery] = useState("");
  const searchInputRef = useRef<HTMLInputElement>(null);

  const [mode, setMode] = useState<DataMode>(config.mode);
  const [netpieClientId, setNetpieClientId] = useState(config.netpie.clientId);
  const [netpieToken, setNetpieToken] = useState(config.netpie.token);
  const [netpieSecret, setNetpieSecret] = useState(config.netpie.secret);
  const [netpieFeedAccessToken, setNetpieFeedAccessToken] = useState(
    config.netpie.feedAccessToken ?? "",
  );
  const [netpieUseRealFeed, setNetpieUseRealFeed] = useState(config.netpie.useRealFeed !== false);
  const [mockBasePath, setMockBasePath] = useState(config.mockBasePath);
  const [apiBaseUrl, setApiBaseUrl] = useState(config.apiBaseUrl);
  const [streamUrl, setStreamUrl] = useState(config.streamUrl ?? "");
  const [feedEnabled, setFeedEnabled] = useState(config.feedEnabled);
  const [feedIntervalMs, setFeedIntervalMs] = useState(String(config.feedIntervalMs));
  const [confirmResetOpen, setConfirmResetOpen] = useState(false);
  const [netpieValidation, setNetpieValidation] = useState<NetpieValidationState>({
    status: "unconfigured",
    message: "Enter NETPIE Client ID and Token to check connection.",
  });
  const [netpieCheckToken, setNetpieCheckToken] = useState(0);

  const checkNetpieConnection = useCallback(
    (
      clientId: string,
      token: string,
      secret: string,
      feedAccessToken: string,
      useRealFeed: boolean,
      signal?: AbortSignal,
    ) => {
      const trimmedId = clientId.trim();
      const trimmedToken = token.trim();
      if (!trimmedId || !trimmedToken) {
        setNetpieValidation({
          status: "unconfigured",
          message: "NETPIE Client ID and Token are required to validate the connection.",
        });
        return;
      }

      const netpiePayload = {
        clientId: trimmedId,
        token: trimmedToken,
        secret: secret.trim(),
        feedAccessToken: feedAccessToken.trim(),
        useRealFeed,
      };

      setNetpieValidation({ status: "checking" });
      Promise.all([
        fetchNetpieDeviceData(netpiePayload, signal),
        useRealFeed ? verifyNetpieFeedAccess(netpiePayload, signal) : Promise.resolve(undefined),
      ])
        .then(([device, feedCheck]) => {
          if (signal?.aborted) return;
          setNetpieValidation({ status: "valid", device, feedCheck });
        })
        .catch((err: unknown) => {
          if (signal?.aborted) return;
          setNetpieValidation({
            status: "invalid",
            error: err instanceof Error ? err.message : "Failed to reach NETPIE 2020.",
          });
        });
    },
    [],
  );

  useEffect(() => {
    if (activeSection !== "netpie" && !searchQuery.trim()) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      checkNetpieConnection(
        netpieClientId,
        netpieToken,
        netpieSecret,
        netpieFeedAccessToken,
        netpieUseRealFeed,
        controller.signal,
      );
    }, 400);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [
    activeSection,
    searchQuery,
    netpieClientId,
    netpieToken,
    netpieSecret,
    netpieFeedAccessToken,
    netpieUseRealFeed,
    netpieCheckToken,
    checkNetpieConnection,
  ]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (confirmResetOpen) return;
      if (event.key === "Escape") {
        onClose();
        return;
      }
      if (
        event.key === "/" &&
        document.activeElement?.tagName !== "INPUT" &&
        document.activeElement?.tagName !== "TEXTAREA" &&
        document.activeElement?.tagName !== "SELECT"
      ) {
        event.preventDefault();
        searchInputRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [confirmResetOpen, onClose]);

  const parsedInterval = Number(feedIntervalMs);
  const defaults = getDefaultDataSourceConfig();
  const previewConfig: DataSourceConfig = {
    mode,
    netpie: {
      clientId: netpieClientId.trim() || defaults.netpie.clientId,
      token: netpieToken.trim() || defaults.netpie.token,
      secret: netpieSecret.trim() || defaults.netpie.secret,
      feedAccessToken: netpieFeedAccessToken.trim() || defaults.netpie.feedAccessToken || "",
      useRealFeed: netpieUseRealFeed,
    },
    mockBasePath: mockBasePath.trim() || "/mock",
    apiBaseUrl: apiBaseUrl.trim() || "/api",
    streamUrl: streamUrl.trim(),
    feedEnabled,
    feedIntervalMs:
      Number.isFinite(parsedInterval) && parsedInterval >= 400 ? Math.round(parsedInterval) : 10000,
  };

  function handleReset() {
    setMode(defaults.mode);
    setNetpieClientId(defaults.netpie.clientId);
    setNetpieToken(defaults.netpie.token);
    setNetpieSecret(defaults.netpie.secret);
    setNetpieFeedAccessToken(defaults.netpie.feedAccessToken ?? "");
    setNetpieUseRealFeed(defaults.netpie.useRealFeed !== false);
    setMockBasePath(defaults.mockBasePath);
    setApiBaseUrl(defaults.apiBaseUrl);
    setStreamUrl(defaults.streamUrl ?? "");
    setFeedEnabled(defaults.feedEnabled);
    setFeedIntervalMs(String(defaults.feedIntervalMs));
  }

  const settingItems: SettingItemSpec[] = [
    {
      id: "provider-mode",
      section: "general",
      sectionTitle: "Data Provider",
      title: "Active Data Provider",
      description:
        "Choose between NETPIE 2020 gateway shadow & feed, local Dev Mode mock JSON, or a Custom API.",
      keywords: "provider source mode netpie dev mock custom api",
      control: (
        <select
          className="settings-select"
          aria-label="Active Data Provider"
          value={mode}
          onChange={(event) => setMode(event.target.value as DataMode)}
        >
          <option value="netpie">NETPIE 2020</option>
          <option value="dev">Dev Mode</option>
          <option value="api">Custom API</option>
        </select>
      ),
    },
    {
      id: "provider-configure",
      section: "general",
      sectionTitle: "Data Provider",
      title: `${MODE_LABELS[mode]} configuration`,
      description: `Open the ${MODE_LABELS[mode]} section to edit credentials, seed paths, or endpoints.`,
      keywords: "configure credentials url path shortcut",
      control: (
        <button
          type="button"
          className="settings-ghost-button"
          onClick={() => {
            setSearchQuery("");
            setActiveSection(mode);
          }}
        >
          Configure {MODE_LABELS[mode]}
        </button>
      ),
    },
    {
      id: "feed-enabled",
      section: "general",
      sectionTitle: "Live Telemetry Feed",
      title: "Continuous Feed",
      description:
        "Automatically poll or stream live sleep and sensor updates while the dashboard is open.",
      keywords: "streaming feed polling live continuous toggle pause",
      control: (
        <button
          type="button"
          role="switch"
          aria-checked={feedEnabled}
          aria-label="Continuous Feed"
          className={`settings-switch ${feedEnabled ? "checked" : ""}`}
          onClick={() => setFeedEnabled((prev) => !prev)}
        >
          <span className="settings-switch-thumb" />
        </button>
      ),
    },
    {
      id: "feed-interval",
      section: "general",
      sectionTitle: "Live Telemetry Feed",
      title: "Feed Interval (ms)",
      description:
        "Polling cadence in milliseconds (minimum 400 ms; NETPIE 2020 enforces a 1500 ms floor).",
      keywords: "interval polling rate ms milliseconds speed",
      control: (
        <input
          type="number"
          className="settings-input settings-input-compact"
          aria-label="Feed Interval (ms)"
          min={400}
          step={200}
          value={feedIntervalMs}
          onChange={(event) => setFeedIntervalMs(event.target.value)}
        />
      ),
    },
    {
      id: "netpie-activate",
      section: "netpie",
      sectionTitle: "NETPIE 2020",
      title: "Use NETPIE 2020",
      description: "Set NETPIE 2020 (Doomclock gateway shadow & Kairos feed) as the active source.",
      note: "Note: Enabling this selects NETPIE 2020 as your active data source and will disable Dev Mode and Custom API.",
      keywords: "netpie active gateway",
      control: (
        <button
          type="button"
          role="switch"
          aria-checked={mode === "netpie"}
          aria-label="Use NETPIE 2020"
          className={`settings-switch ${mode === "netpie" ? "checked" : ""}`}
          onClick={() => setMode("netpie")}
        >
          <span className="settings-switch-thumb" />
        </button>
      ),
    },
    {
      id: "netpie-client-id",
      section: "netpie",
      sectionTitle: "NETPIE 2020",
      title: 'NETPIE Client ID (Device "gateway")',
      description: "Device Client ID used to query NETPIE status, shadow, and feed datapoints.",
      keywords: "netpie client id device gateway",
      control: (
        <input
          type="text"
          className="settings-input"
          value={netpieClientId}
          onChange={(event) => setNetpieClientId(event.target.value)}
          placeholder="Enter NETPIE Client ID"
        />
      ),
    },
    {
      id: "netpie-token",
      section: "netpie",
      sectionTitle: "NETPIE 2020",
      title: "NETPIE Token",
      description: "Device token sent in the NETPIE HTTP Authorization header.",
      keywords: "netpie token auth",
      control: (
        <input
          type="text"
          className="settings-input"
          value={netpieToken}
          onChange={(event) => setNetpieToken(event.target.value)}
          placeholder="Enter NETPIE Token"
        />
      ),
    },
    {
      id: "netpie-secret",
      section: "netpie",
      sectionTitle: "NETPIE 2020",
      title: "NETPIE Secret",
      description: "Device secret stored in local browser storage for NETPIE configuration.",
      keywords: "netpie secret password",
      control: (
        <input
          type="password"
          className="settings-input"
          value={netpieSecret}
          onChange={(event) => setNetpieSecret(event.target.value)}
          placeholder="Enter NETPIE Secret"
        />
      ),
    },
    {
      id: "netpie-feed-access-token",
      section: "netpie",
      sectionTitle: "NETPIE 2020",
      title: "Feed Data API Access Token",
      description:
        "NETPIE access token used in Authorization header for /v2/feed/api/v1/datapoints/query (leave blank to fall back to Device Client ID + Token).",
      keywords: "netpie feed access token api historical bearer",
      control: (
        <input
          type="password"
          className="settings-input"
          value={netpieFeedAccessToken}
          onChange={(event) => setNetpieFeedAccessToken(event.target.value)}
          placeholder="Enter Feed API Access Token"
        />
      ),
    },
    {
      id: "netpie-history-mode",
      section: "netpie",
      sectionTitle: "NETPIE 2020",
      title: "Use Real Feed Data (Historical)",
      description: netpieUseRealFeed
        ? "ON: Queries NETPIE Feed Data API for long historical ranges (12h, Day, Week, Month, and Database)."
        : "OFF: Uses local captured live data recorded in browser storage every update tick (no Feed API queries).",
      note: "Toggle ON for long historical NETPIE Feed data, or OFF for local captured live shadow data.",
      keywords: "netpie feed historical local captured live toggle switch",
      control: (
        <div className="settings-switch-wrap">
          <span className="settings-switch-label">
            {netpieUseRealFeed ? "Real Feed" : "Local Live"}
          </span>
          <button
            type="button"
            role="switch"
            aria-checked={netpieUseRealFeed}
            aria-label="Use Real Feed Data"
            className={`settings-switch ${netpieUseRealFeed ? "checked" : ""}`}
            onClick={() => setNetpieUseRealFeed((prev) => !prev)}
          >
            <span className="settings-switch-thumb" />
          </button>
        </div>
      ),
    },
    {
      id: "netpie-connection-status",
      section: "netpie",
      sectionTitle: "NETPIE 2020",
      title: "Connection Status",
      description:
        netpieValidation.status === "checking"
          ? "Verifying credentials with NETPIE 2020..."
          : netpieValidation.status === "valid"
            ? `${netpieValidation.device.name} · ${netpieValidation.device.connectionLabel ?? "Connected"} · Last update ${netpieValidation.device.lastUpdate}`
            : netpieValidation.status === "unconfigured"
              ? "Credentials incomplete — unable to validate connection."
              : "NETPIE connection check failed.",
      keywords: "netpie connection status valid invalid test check caution",
      stacked: true,
      control: (
        <div className="netpie-status-panel">
          <div className="netpie-status-bar">
            <div className="netpie-status-badges">
              <span
                className={`settings-status-badge ${
                  netpieValidation.status === "checking"
                    ? "checking"
                    : netpieValidation.status === "valid"
                      ? netpieValidation.device.connected
                        ? "valid"
                        : "caution"
                      : "invalid"
                }`}
              >
                <span className="settings-status-dot" />
                {netpieValidation.status === "checking"
                  ? "Checking..."
                  : netpieValidation.status === "valid"
                    ? netpieValidation.device.connected
                      ? "Connected"
                      : "Credentials Valid (Device Offline)"
                    : netpieValidation.status === "unconfigured"
                      ? "Not Configured"
                      : "Invalid Connection"}
              </span>
              {netpieUseRealFeed && netpieValidation.status === "valid" && netpieValidation.feedCheck && (
                <span
                  className={`settings-status-badge ${
                    netpieValidation.feedCheck.ok ? "valid" : "invalid"
                  }`}
                >
                  <span className="settings-status-dot" />
                  {netpieValidation.feedCheck.ok ? "Feed API Valid" : "Feed API Invalid"}
                </span>
              )}
              {!netpieUseRealFeed && netpieValidation.status === "valid" && (
                <span className="settings-status-badge checking">
                  <span className="settings-status-dot" />
                  Local Live Capture
                </span>
              )}
            </div>
            <button
              type="button"
              className="settings-ghost-button"
              disabled={netpieValidation.status === "checking"}
              onClick={() => setNetpieCheckToken((n) => n + 1)}
            >
              {netpieValidation.status === "checking" ? "Checking..." : "Test Connection"}
            </button>
          </div>
          {(netpieValidation.status === "invalid" ||
            netpieValidation.status === "unconfigured" ||
            (netpieValidation.status === "valid" &&
              (!netpieValidation.device.connected ||
                (netpieUseRealFeed && netpieValidation.feedCheck && !netpieValidation.feedCheck.ok)))) && (
            <div className="settings-caution-banner" role="alert">
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path
                  d="M8 5.5V8.5M8 11H8.006M6.86 2.57L1.44 11.67C1.318 11.875 1.253 12.11 1.252 12.349C1.25 12.587 1.312 12.823 1.432 13.03C1.551 13.236 1.724 13.408 1.931 13.526C2.138 13.644 2.374 13.704 2.613 13.7H13.387C13.626 13.704 13.862 13.644 14.069 13.526C14.276 13.408 14.449 13.236 14.568 13.03C14.688 12.823 14.75 12.587 14.748 12.349C14.747 12.11 14.682 11.875 14.56 11.67L9.14 2.57C9.017 2.368 8.843 2.201 8.636 2.085C8.429 1.969 8.195 1.908 7.957 1.908C7.72 1.908 7.486 1.969 7.279 2.085C7.072 2.201 6.898 2.368 6.775 2.57H6.86Z"
                  stroke="currentColor"
                  strokeWidth="1.35"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
              <span>
                {netpieValidation.status === "invalid"
                  ? `Caution: NETPIE connection is not valid (${netpieValidation.error}). Verify your Client ID and Token.`
                  : netpieValidation.status === "unconfigured"
                    ? `Caution: ${netpieValidation.message}`
                    : netpieUseRealFeed &&
                        netpieValidation.feedCheck &&
                        !netpieValidation.feedCheck.ok
                      ? `Caution: Feed Data API check failed (${netpieValidation.feedCheck.error}). Enter a valid Feed Access Token or switch to Local Live capture.`
                      : "Caution: NETPIE credentials are valid, but the gateway device is currently offline."}
              </span>
            </div>
          )}
        </div>
      ),
    },
    {
      id: "dev-activate",
      section: "dev",
      sectionTitle: "Dev Mode",
      title: "Use Dev Mode",
      description: "Simulate telemetry locally from static mock JSON seeds without a gateway.",
      note: "Note: Enabling this selects Dev Mode (mock data) as your active data source and will disable NETPIE 2020 and Custom API.",
      keywords: "dev mode mock active",
      control: (
        <button
          type="button"
          role="switch"
          aria-checked={mode === "dev"}
          aria-label="Use Dev Mode"
          className={`settings-switch ${mode === "dev" ? "checked" : ""}`}
          onClick={() => setMode("dev")}
        >
          <span className="settings-switch-thumb" />
        </button>
      ),
    },
    {
      id: "dev-mock-path",
      section: "dev",
      sectionTitle: "Dev Mode",
      title: "Dev Mode Mock Seed Path",
      description: "Base directory serving dashboard.json, device.json, and database.json.",
      keywords: "dev mock seed path json",
      control: (
        <input
          type="text"
          className="settings-input"
          value={mockBasePath}
          onChange={(event) => setMockBasePath(event.target.value)}
          placeholder="/mock"
        />
      ),
    },
    {
      id: "api-activate",
      section: "api",
      sectionTitle: "Custom API",
      title: "Use Custom API",
      description: "Connect to a custom HTTP REST backend with optional WebSocket or SSE streaming.",
      note: "Note: Enabling this selects Custom API as your active data source and will disable NETPIE 2020 and Dev Mode.",
      keywords: "custom api active rest backend",
      control: (
        <button
          type="button"
          role="switch"
          aria-checked={mode === "api"}
          aria-label="Use Custom API"
          className={`settings-switch ${mode === "api" ? "checked" : ""}`}
          onClick={() => setMode("api")}
        >
          <span className="settings-switch-thumb" />
        </button>
      ),
    },
    {
      id: "api-base-url",
      section: "api",
      sectionTitle: "Custom API",
      title: "External API Base URL",
      description: "Base URL used for GET/PATCH requests to /dashboard, /device, and /database.",
      keywords: "api base url http rest endpoint",
      control: (
        <input
          type="text"
          className="settings-input"
          value={apiBaseUrl}
          onChange={(event) => setApiBaseUrl(event.target.value)}
          placeholder="http://localhost:8000/api"
        />
      ),
    },
    {
      id: "api-stream-url",
      section: "api",
      sectionTitle: "Custom API",
      title: "Optional Live Stream URL",
      description: "SSE (http://) or WebSocket (ws://) stream URL; leave blank to poll /dashboard.",
      keywords: "stream websocket sse ws live url",
      control: (
        <input
          type="text"
          className="settings-input"
          value={streamUrl}
          onChange={(event) => setStreamUrl(event.target.value)}
          placeholder="ws://localhost:8000/ws/dashboard"
        />
      ),
    },
    {
      id: "endpoints-preview",
      section: "endpoints",
      sectionTitle: "Resolved Endpoints",
      title: `Active Feed (${MODE_LABELS[mode]} · every ${previewConfig.feedIntervalMs}ms)`,
      description: "Live URLs resolved from your current settings before saving.",
      keywords: "endpoint preview url feed device database diagnostics",
      stacked: true,
      control: (
        <div className="endpoint-preview">
          <code>
            {mode === "api" && previewConfig.streamUrl
              ? `STREAM ${previewConfig.streamUrl}`
              : `FEED ${resolveEndpointUrl(previewConfig, "dashboard")}`}
          </code>
          <code>GET {resolveEndpointUrl(previewConfig, "device")}</code>
          <code>
            GET {resolveEndpointUrl(previewConfig, "database", { range: "Hour", page: 1 })}
          </code>
        </div>
      ),
    },
  ];

  const normalizedQuery = searchQuery.trim().toLowerCase();
  const visibleItems = useMemo(() => {
    if (normalizedQuery) {
      return settingItems.filter((item) =>
        `${item.title} ${item.description} ${item.sectionTitle} ${item.keywords}`
          .toLowerCase()
          .includes(normalizedQuery),
      );
    }
    return settingItems.filter((item) => item.section === activeSection);
  }, [normalizedQuery, activeSection, settingItems]);

  const groupedVisibleItems = useMemo(() => {
    const groups: Array<{ title: string; items: SettingItemSpec[] }> = [];
    for (const item of visibleItems) {
      const existing = groups.find((group) => group.title === item.sectionTitle);
      if (existing) {
        existing.items.push(item);
      } else {
        groups.push({ title: item.sectionTitle, items: [item] });
      }
    }
    return groups;
  }, [visibleItems]);

  const activeSectionLabel = normalizedQuery
    ? "Search"
    : (NAV_ITEMS.find((item) => item.id === activeSection)?.label ?? "General");

  let lastGroup: string | undefined;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="settings-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="data-source-title"
        onClick={(event) => event.stopPropagation()}
      >
        <aside className="settings-modal-sidebar">
          <div className="settings-search-box">
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path
                d="M7.333 12.667A5.333 5.333 0 1 0 7.333 2a5.333 5.333 0 0 0 0 10.667ZM14 14l-2.9-2.9"
                stroke="currentColor"
                strokeWidth="1.4"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
            <input
              ref={searchInputRef}
              type="text"
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
              placeholder="Search"
              aria-label="Search settings"
            />
            {searchQuery ? (
              <button
                type="button"
                className="settings-search-clear"
                aria-label="Clear search"
                onClick={() => setSearchQuery("")}
              >
                ×
              </button>
            ) : (
              <kbd>/</kbd>
            )}
          </div>

          <nav className="settings-modal-nav" aria-label="Settings sections">
            {NAV_ITEMS.map((item) => {
              const showGroupHeader = item.group && item.group !== lastGroup;
              lastGroup = item.group;
              const isSelected = !normalizedQuery && activeSection === item.id;
              return (
                <div key={item.id} className="settings-nav-block">
                  {showGroupHeader && <div className="settings-nav-group">{item.group}</div>}
                  <button
                    type="button"
                    className={`settings-nav-item ${isSelected ? "active" : ""}`}
                    onClick={() => {
                      setSearchQuery("");
                      setActiveSection(item.id);
                    }}
                  >
                    <TabIcon name={item.icon} />
                    <span>{item.label}</span>
                  </button>
                </div>
              );
            })}
          </nav>
        </aside>

        <div className="settings-modal-main">
          <header className="settings-modal-topbar">
            <div className="settings-breadcrumb" id="data-source-title">
              <span className="settings-breadcrumb-root">Settings</span>
              <span className="settings-breadcrumb-sep">/</span>
              <span className="settings-breadcrumb-current">{activeSectionLabel}</span>
            </div>
            <div className="settings-topbar-actions">
              <button
                type="button"
                className="settings-reset-button"
                onClick={() => setConfirmResetOpen(true)}
              >
                <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                  <path
                    d="M2.5 6.5A5.5 5.5 0 1 1 3.7 11.4M2.5 3v3.5H6"
                    stroke="currentColor"
                    strokeWidth="1.4"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
                <span>Restore defaults</span>
              </button>
              <button
                type="button"
                className="settings-close-button"
                aria-label="Close settings"
                onClick={onClose}
              >
                ×
              </button>
            </div>
          </header>

          <div className="settings-modal-content">
            {groupedVisibleItems.length === 0 ? (
              <div className="settings-empty-search">
                No settings match &ldquo;{searchQuery.trim()}&rdquo;.
              </div>
            ) : (
              groupedVisibleItems.map((group) => (
                <section key={group.title} className="settings-section">
                  <h3 className="settings-section-title">{group.title}</h3>
                  <div className="settings-group-card">
                    {group.items.map((item) => (
                      <div
                        key={item.id}
                        className={`settings-row ${item.stacked ? "stacked" : ""}`}
                      >
                        <div className="settings-row-info">
                          <div className="settings-row-title">{item.title}</div>
                          <p className="settings-row-desc">{item.description}</p>
                          {item.note && <p className="settings-row-note">{item.note}</p>}
                        </div>
                        <div className="settings-row-control">{item.control}</div>
                      </div>
                    ))}
                  </div>
                </section>
              ))
            )}
          </div>

          <footer className="settings-modal-footer">
            <div className="settings-footer-actions">
              <button type="button" className="settings-ghost-button" onClick={onClose}>
                Cancel
              </button>
              <button
                type="button"
                className="settings-primary-button"
                onClick={() => onSave(previewConfig)}
              >
                Apply &amp; Fetch Data
              </button>
            </div>
          </footer>
        </div>
      </div>

      {confirmResetOpen && (
        <ConfirmModal
          title="Restore Default Settings?"
          message="This will clear your current form values and restore the default environment configuration."
          confirmLabel="Restore defaults"
          tone="danger"
          onConfirm={() => {
            handleReset();
            setConfirmResetOpen(false);
          }}
          onClose={() => setConfirmResetOpen(false)}
        />
      )}
    </div>
  );
}
