import { useEffect, useState } from "react";
import { loadDataSourceConfig, saveDataSourceConfig } from "./api/clockApi";
import { DataSourceModal } from "./components/DataSourceModal";
import { Sidebar } from "./components/Sidebar";
import { DashboardPage } from "./pages/DashboardPage";
import { DatabasePage } from "./pages/DatabasePage";
import { DevicePage } from "./pages/DevicePage";
import type { DataSourceConfig, Page } from "./types/clock";

function pageFromPathname(pathname: string): Page {
  const segment = pathname.replace(/^\/+|\/+$/g, "").toLowerCase();
  if (segment === "device" || segment === "database") {
    return segment;
  }
  return "dashboard";
}

function currentPage(): Page {
  if (window.location.hash.startsWith("#/")) {
    const hashTarget = pageFromPathname(window.location.hash.slice(2));
    window.history.replaceState(null, "", `/${hashTarget}`);
    return hashTarget;
  }
  return pageFromPathname(window.location.pathname);
}

export default function App() {
  const [page, setPage] = useState<Page>(currentPage);
  const [notice, setNotice] = useState("");
  const [dataSource, setDataSource] = useState<DataSourceConfig>(loadDataSourceConfig);
  const [configModalOpen, setConfigModalOpen] = useState(false);

  useEffect(() => {
    const onPopState = () => setPage(pageFromPathname(window.location.pathname));
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  function go(next: Page) {
    const targetPath = `/${next}`;
    if (window.location.pathname !== targetPath || window.location.hash) {
      window.history.pushState(null, "", targetPath);
    }
    setPage(next);
  }

  function showNotice(message: string) {
    setNotice(message);
    window.setTimeout(() => setNotice(""), 2200);
  }

  function handleSaveDataSource(nextConfig: DataSourceConfig) {
    saveDataSourceConfig(nextConfig);
    setDataSource(nextConfig);
    setConfigModalOpen(false);
    showNotice(
      nextConfig.mode === "netpie"
        ? nextConfig.netpie.clientId
          ? `NETPIE 2020 linked (${nextConfig.netpie.clientId.slice(0, 8)}…)`
          : "NETPIE 2020 selected (credentials required)"
        : nextConfig.mode === "dev"
          ? `Dev mode active (${nextConfig.mockBasePath})`
          : `Live API active (${nextConfig.apiBaseUrl})`,
    );
  }

  function handleFallbackToDevMode() {
    const nextConfig: DataSourceConfig = { ...dataSource, mode: "dev" };
    saveDataSourceConfig(nextConfig);
    setDataSource(nextConfig);
    showNotice(`Switched to Dev mode (${nextConfig.mockBasePath})`);
  }

  function handleToggleNetpieFeedMode(useRealFeed: boolean) {
    const nextConfig: DataSourceConfig = {
      ...dataSource,
      netpie: {
        ...dataSource.netpie,
        useRealFeed,
      },
    };
    saveDataSourceConfig(nextConfig);
    setDataSource(nextConfig);
    showNotice(
      useRealFeed
        ? "Using NETPIE Real Feed Data (historical)"
        : "Using Local Captured Live Data",
    );
  }

  return (
    <div className="app-shell">
      <Sidebar
        page={page}
        configOpen={configModalOpen}
        onNavigate={go}
        onOpenDataSource={() => setConfigModalOpen(true)}
      />
      <main className="main-content">
        {page === "dashboard" && (
          <DashboardPage
            dataSource={dataSource}
            onOpenDataSource={() => setConfigModalOpen(true)}
            onSwitchToDev={handleFallbackToDevMode}
            onToggleNetpieFeedMode={handleToggleNetpieFeedMode}
          />
        )}
        {page === "device" && (
          <DevicePage
            dataSource={dataSource}
            onOpenDataSource={() => setConfigModalOpen(true)}
            onSwitchToDev={handleFallbackToDevMode}
            onToggleNetpieFeedMode={handleToggleNetpieFeedMode}
            onNotice={showNotice}
          />
        )}
        {page === "database" && (
          <DatabasePage
            dataSource={dataSource}
            onOpenDataSource={() => setConfigModalOpen(true)}
            onSwitchToDev={handleFallbackToDevMode}
            onToggleNetpieFeedMode={handleToggleNetpieFeedMode}
            onNotice={showNotice}
          />
        )}
      </main>
      {configModalOpen && (
        <DataSourceModal
          config={dataSource}
          onSave={handleSaveDataSource}
          onClose={() => setConfigModalOpen(false)}
        />
      )}
      {notice && <div className="toast">{notice}</div>}
    </div>
  );
}
