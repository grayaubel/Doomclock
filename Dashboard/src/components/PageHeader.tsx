import type { DataSourceConfig } from "../types/clock";

export function PageHeader({
  title,
  dataSource,
  onOpenDataSource,
  onToggleNetpieFeedMode,
}: {
  title: string;
  dataSource: DataSourceConfig;
  onOpenDataSource: () => void;
  onToggleNetpieFeedMode?: (useRealFeed: boolean) => void;
}) {
  const useRealFeed = dataSource.netpie.useRealFeed !== false;
  const activePath =
    dataSource.mode === "netpie"
      ? dataSource.netpie.clientId
        ? `${dataSource.netpie.clientId.slice(0, 8)}…`
        : "Not configured"
      : dataSource.mode === "dev"
        ? dataSource.mockBasePath
        : dataSource.streamUrl?.trim() || dataSource.apiBaseUrl;
  const statusLabel =
    dataSource.mode === "netpie"
      ? useRealFeed
        ? dataSource.feedEnabled
          ? "NETPIE FEED"
          : "NETPIE 2020"
        : "NETPIE LIVE"
      : dataSource.mode === "dev"
        ? dataSource.feedEnabled
          ? "DEV FEED"
          : "DEV MOCK"
        : dataSource.feedEnabled
          ? "LIVE FEED"
          : "LIVE API";
  return (
    <div className="page-header">
      <h1 className="page-title">{title}</h1>
      <div className="page-header-controls">
        {dataSource.mode === "netpie" && onToggleNetpieFeedMode && (
          <div
            className="feed-mode-toggle"
            title="Switch between NETPIE Real Feed Data (historical) and Local Captured Live Data"
          >
            <span className={!useRealFeed ? "active" : ""}>Local Live</span>
            <button
              type="button"
              role="switch"
              aria-checked={useRealFeed}
              aria-label="Toggle between NETPIE Real Feed Data and Local Captured Live Data"
              className={`settings-switch ${useRealFeed ? "checked" : ""}`}
              onClick={() => onToggleNetpieFeedMode(!useRealFeed)}
            >
              <span className="settings-switch-thumb" />
            </button>
            <span className={useRealFeed ? "active" : ""}>Real Feed</span>
          </div>
        )}
        <button
          type="button"
          className={`data-source-pill ${dataSource.mode}`}
          onClick={onOpenDataSource}
          title="Configure NETPIE / API / Dev Mode feed settings"
        >
          <span className={`data-source-dot ${dataSource.feedEnabled ? "streaming" : ""}`} />
          <span>{statusLabel}</span>
          <code>{activePath}</code>
        </button>
      </div>
    </div>
  );
}
