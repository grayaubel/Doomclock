import type { Page } from "../types/clock";
import { icons } from "./icons";
import { TabIcon, type TabIconName } from "./TabIcon";

const nav: { id: Page; label: string; icon: TabIconName; hidden?: boolean }[] = [
  { id: "dashboard", label: "Dashboard", icon: "home" },
  { id: "device", label: "Device", icon: "device", hidden: true },
  { id: "database", label: "Database", icon: "database", hidden: true },
];

export function Sidebar({
  page,
  configOpen,
  onNavigate,
  onOpenDataSource,
}: {
  page: Page;
  configOpen: boolean;
  onNavigate: (page: Page) => void;
  onOpenDataSource: () => void;
}) {
  return (
    <aside className="sidebar">
      <img className="sidebar-bg" src={icons.sidebarBg} alt="" />
      <div className="brand">
        <img src={icons.logo} alt="Doom Clock" />
      </div>
      <div className="sidebar-panel">
        <nav className="nav-list" aria-label="Primary navigation">
          {nav
            .filter((item) => !item.hidden)
            .map((item) => (
              <button
                className={`nav-button ${!configOpen && item.id === page ? "active" : ""}`}
                key={item.id}
                onClick={() => onNavigate(item.id)}
              >
                <TabIcon name={item.icon} />
                {item.label}
              </button>
            ))}
        </nav>
        <div className="utility-list">
          <button
            className={`nav-button ${configOpen ? "active" : ""}`}
            onClick={onOpenDataSource}
          >
            <TabIcon name="settings" />
            Setting
          </button>
        </div>
      </div>
    </aside>
  );
}
