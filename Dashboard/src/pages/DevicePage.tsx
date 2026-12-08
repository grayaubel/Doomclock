import { useEffect, useState } from "react";
import { fetchDeviceData, resolveEndpointUrl, updateDeviceConnection } from "../api/clockApi";
import { ConfirmModal } from "../components/AppModal";
import { ConnectionTag } from "../components/ConnectionTag";
import { DataErrorState } from "../components/DataErrorState";
import { PageHeader } from "../components/PageHeader";
import type { DataSourceConfig, DeviceData } from "../types/clock";

export function DevicePage({
  dataSource,
  onOpenDataSource,
  onSwitchToDev,
  onToggleNetpieFeedMode,
  onNotice,
}: {
  dataSource: DataSourceConfig;
  onOpenDataSource: () => void;
  onSwitchToDev: () => void;
  onToggleNetpieFeedMode: (useRealFeed: boolean) => void;
  onNotice: (message: string) => void;
}) {
  const [device, setDevice] = useState<DeviceData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);
  const [confirmToggleOpen, setConfirmToggleOpen] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);

    fetchDeviceData(dataSource, controller.signal)
      .then((payload) => {
        setDevice(payload);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : "Failed to fetch device status.");
        setLoading(false);
      });

    return () => controller.abort();
  }, [dataSource, reloadToken]);

  async function handleToggleConnection() {
    if (!device) return;
    try {
      const updated = await updateDeviceConnection(dataSource, device, !device.connected);
      setDevice(updated);
      onNotice(updated.connected ? "Gateway connected" : "Gateway disconnected");
    } catch (err: unknown) {
      onNotice(err instanceof Error ? err.message : "Failed to update gateway connection");
    }
  }

  return (
    <section>
      <PageHeader
        title="Device"
        dataSource={dataSource}
        onOpenDataSource={onOpenDataSource}
        onToggleNetpieFeedMode={onToggleNetpieFeedMode}
      />
      {error ? (
        <DataErrorState
          error={error}
          endpoint={resolveEndpointUrl(dataSource, "device")}
          dataSource={dataSource}
          onRetry={() => setReloadToken((n) => n + 1)}
          onSwitchToDev={onSwitchToDev}
        />
      ) : loading || !device ? (
        <div className="glass-card gateway-card skeleton-card" aria-busy="true" />
      ) : (
        <article className="glass-card gateway-card">
          <h2>{device.name}</h2>
          <div className="gateway-update">
            <span>Last update</span>
            <strong>{device.lastUpdate || "N/A"}</strong>
          </div>
          <button
            className="connection-control"
            onClick={() => setConfirmToggleOpen(true)}
            aria-label="Toggle gateway connection"
          >
            <ConnectionTag connected={device.connected} label={device.connectionLabel} />
          </button>
        </article>
      )}
      {confirmToggleOpen && device && (
        <ConfirmModal
          title={
            dataSource.mode === "netpie"
              ? "Refresh Gateway Status?"
              : device.connected
                ? "Disconnect Gateway?"
                : "Connect Gateway?"
          }
          message={
            dataSource.mode === "netpie"
              ? `Fetch the latest online status and shadow timestamp from ${device.name}.`
              : device.connected
                ? `This will mark ${device.name} as disconnected.`
                : `This will mark ${device.name} as connected.`
          }
          confirmLabel={
            dataSource.mode === "netpie"
              ? "Refresh Status"
              : device.connected
                ? "Disconnect"
                : "Connect"
          }
          tone={dataSource.mode !== "netpie" && device.connected ? "danger" : "default"}
          onConfirm={() => {
            setConfirmToggleOpen(false);
            void handleToggleConnection();
          }}
          onClose={() => setConfirmToggleOpen(false)}
        />
      )}
    </section>
  );
}
