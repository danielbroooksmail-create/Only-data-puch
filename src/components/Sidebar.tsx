import { useEffect, useState } from 'react';
import {
  GitBranch,
  LogOut,
  PanelLeftClose,
  PanelLeftOpen,
  Send,
  ShieldCheck,
  X,
} from 'lucide-react';
import type { AuthUser } from '../api/client.ts';
import type {
  DashboardSection,
  UserProfile,
  WorkspaceBrandAssets,
} from '../types/management.ts';

interface SidebarProps {
  activeSection: DashboardSection;
  onSelectSection: (section: DashboardSection) => void;
  profile: UserProfile | null;
  brandAssets: WorkspaceBrandAssets | null;
  desktopOpen: boolean;
  onToggleDesktop: () => void;
  onCloseDesktop: () => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
  authUser?: AuthUser | null;
  onSignOut?: () => void;
  governanceBadgeCount?: number;
}

const DASHBOARD_ITEMS: Array<{
  id: Exclude<DashboardSection, 'profile'>;
  label: string;
  icon: typeof GitBranch;
  adminOnly?: boolean;
}> = [
  { id: 'pipeline', label: 'Pipeline', icon: GitBranch },
  { id: 'campaigns', label: 'Campaigns', icon: Send },
  { id: 'governance', label: 'Accounts & Security', icon: ShieldCheck, adminOnly: true },
];

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/);
  if (parts.length === 0) return 'AD';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

function getCompanyInitials(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return 'LO';
  const words = trimmed.split(/\s+/);
  if (words.length >= 2) {
    return `${words[0][0]}${words[1][0]}`.toUpperCase();
  }
  const camelCaps = trimmed.match(/[A-Z]/g);
  if (camelCaps && camelCaps.length >= 2) {
    return `${camelCaps[0]}${camelCaps[1]}`;
  }
  return trimmed.slice(0, 2).toUpperCase();
}

export function Sidebar({
  activeSection,
  onSelectSection,
  profile,
  brandAssets,
  desktopOpen,
  onToggleDesktop,
  onCloseDesktop,
  mobileOpen,
  onCloseMobile,
  authUser,
  onSignOut,
  governanceBadgeCount = 0,
}: SidebarProps) {
  const [avatarError, setAvatarError] = useState(false);
  const [hoverOpen, setHoverOpen] = useState(false);
  const [suppressHover, setSuppressHover] = useState(false);

  const isExpanded = desktopOpen || hoverOpen;

  useEffect(() => {
    if (!mobileOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCloseMobile();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mobileOpen, onCloseMobile]);

  const handleNavigate = (section: DashboardSection) => {
    onSelectSection(section);
    setHoverOpen(false);
    onCloseMobile();
  };

  const handleCloseClick = () => {
    setHoverOpen(false);
    setSuppressHover(true);
    onCloseDesktop();
  };

  const handleHoverAreaEnter = () => {
    if (!desktopOpen && !suppressHover) {
      setHoverOpen(true);
    }
  };

  const handleMouseLeave = () => {
    setHoverOpen(false);
    setSuppressHover(false);
  };

  const displayName = authUser?.name || profile?.fullName || 'Daniel Brooks';
  const displayRole = authUser?.role || profile?.role || 'Systems Administrator';
  const avatarUrl = profile?.avatarUrl;
  const companyName = brandAssets?.companyDisplayName?.trim() || 'LedgerOps';
  const logoDataUrl = brandAssets?.logoDataUrl || '';
  const companyInitials = getCompanyInitials(companyName);

  const renderSidebarBody = (expanded: boolean, isMobileDrawer: boolean) => (
    <div className="flex h-full w-full flex-col bg-white dark:bg-slate-900 border-r border-slate-200 dark:border-slate-800 overflow-hidden">
      {/* Brand Zone */}
      <div className="flex h-16 items-center justify-between px-4 border-b border-slate-200 dark:border-slate-800 shrink-0">
        {expanded ? (
          <button
            type="button"
            onClick={() => handleNavigate('pipeline')}
            className="flex items-center gap-2.5 min-w-0 pl-1 text-base font-bold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900 dark:focus-visible:outline-slate-200 rounded transition-opacity duration-200"
          >
            {logoDataUrl && (
              <img
                src={logoDataUrl}
                alt={companyName}
                className="h-7 w-7 rounded-md object-contain shrink-0"
              />
            )}
            <span className="truncate">{companyName}</span>
          </button>
        ) : (
          <button
            type="button"
            onClick={() => {
              setHoverOpen(false);
              setSuppressHover(false);
              onToggleDesktop();
            }}
            aria-label="Open sidebar"
            title={companyName}
            className="group/brand relative flex h-9 w-9 shrink-0 items-center justify-center rounded-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900 dark:focus-visible:outline-slate-200"
          >
            {logoDataUrl ? (
              <span className="absolute inset-0 flex items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-1 transition-all duration-200 ease-out opacity-100 scale-100 group-hover/brand:opacity-0 group-hover/brand:scale-75 group-focus-visible/brand:opacity-0 group-focus-visible/brand:scale-75">
                <img
                  src={logoDataUrl}
                  alt={companyName}
                  className="h-full w-full object-contain"
                />
              </span>
            ) : (
              <span className="absolute inset-0 flex items-center justify-center rounded-lg bg-slate-900 dark:bg-slate-100 text-xs font-bold tracking-tight text-white dark:text-slate-950 transition-all duration-200 ease-out opacity-100 scale-100 group-hover/brand:opacity-0 group-hover/brand:scale-75 group-focus-visible/brand:opacity-0 group-focus-visible/brand:scale-75">
                {companyInitials}
              </span>
            )}
            <span className="absolute inset-0 flex items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 transition-all duration-200 ease-out opacity-0 scale-75 group-hover/brand:opacity-100 group-hover/brand:scale-100 group-focus-visible/brand:opacity-100 group-focus-visible/brand:scale-100">
              <PanelLeftOpen className="h-4 w-4" aria-hidden="true" />
            </span>
          </button>
        )}

        {expanded && (
          <div className="flex items-center gap-1 shrink-0">
            {!isMobileDrawer && (
              <button
                type="button"
                onClick={desktopOpen ? handleCloseClick : onToggleDesktop}
                aria-label={desktopOpen ? 'Close sidebar' : 'Keep sidebar open'}
                title={desktopOpen ? 'Close sidebar' : 'Keep sidebar open'}
                className="hidden lg:flex h-9 w-9 items-center justify-center rounded-lg text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-slate-100 transition-colors"
              >
                {desktopOpen ? (
                  <PanelLeftClose className="h-4 w-4" />
                ) : (
                  <PanelLeftOpen className="h-4 w-4" />
                )}
              </button>
            )}
            {isMobileDrawer && (
              <button
                type="button"
                onClick={onCloseMobile}
                aria-label="Close navigation sidebar"
                className="lg:hidden flex h-10 w-10 items-center justify-center rounded-lg text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-slate-100 transition-colors"
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </div>
        )}
      </div>

      {/* Navigation Links */}
      <nav
        aria-label="Management Dashboards"
        onMouseEnter={!isMobileDrawer ? handleHoverAreaEnter : undefined}
        className="flex-1 overflow-y-auto overflow-x-hidden py-4 px-3"
      >
        <ul className="space-y-1">
          {DASHBOARD_ITEMS.filter((item) => !item.adminOnly || authUser?.role === 'Admin').map((item) => {
            const Icon = item.icon;
            const isActive = activeSection === item.id;
            const badge = item.id === 'governance' ? governanceBadgeCount : 0;
            return (
              <li key={item.id}>
                <button
                  type="button"
                  onClick={() => handleNavigate(item.id)}
                  aria-current={isActive ? 'page' : undefined}
                  aria-label={item.label}
                  title={!expanded ? item.label : undefined}
                  className={`w-full ${isMobileDrawer ? 'h-11' : 'h-10'} flex items-center pl-3.5 pr-3 rounded-lg text-sm font-medium transition-colors whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900 dark:focus-visible:outline-slate-200 ${
                    isActive
                      ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-950'
                      : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-slate-100'
                  }`}
                >
                  <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span
                    aria-hidden={!expanded}
                    className={`truncate transition-all duration-200 ease-out ${
                      expanded
                        ? 'ml-3 opacity-100 max-w-[160px] translate-x-0 flex-1 text-left'
                        : 'ml-0 opacity-0 max-w-0 -translate-x-1 pointer-events-none'
                    }`}
                  >
                    {item.label}
                  </span>
                  {expanded && badge > 0 && (
                    <span className="ml-2 inline-flex min-w-[18px] items-center justify-center rounded-full bg-red-600 px-1.5 py-0.5 text-[10px] font-bold text-white tabular-nums">
                      {badge > 99 ? '99+' : badge}
                    </span>
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      </nav>

      {/* Profile Summary Footer */}
      <div
        onMouseEnter={!isMobileDrawer ? handleHoverAreaEnter : undefined}
        className="border-t border-slate-200 dark:border-slate-800 shrink-0 p-3"
      >
        <button
          type="button"
          onClick={() => handleNavigate('profile')}
          aria-current={activeSection === 'profile' ? 'page' : undefined}
          aria-label="Open Profile & Account Management"
          title={!expanded ? 'Open Profile & Account Management' : undefined}
          className={`w-full flex items-center p-1 rounded-lg text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900 dark:focus-visible:outline-slate-200 ${
            activeSection === 'profile'
              ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-950'
              : 'hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-900 dark:text-slate-100'
          }`}
        >
          <div className="h-9 w-9 rounded-lg bg-slate-200 dark:bg-slate-800 overflow-hidden shrink-0 flex items-center justify-center text-xs font-semibold text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700">
            {avatarUrl && !avatarError ? (
              <img
                key={avatarUrl}
                src={avatarUrl}
                alt={displayName}
                referrerPolicy="no-referrer"
                onError={() => setAvatarError(true)}
                className="h-full w-full object-cover"
              />
            ) : (
              <span>{getInitials(displayName)}</span>
            )}
          </div>
          <div
            aria-hidden={!expanded}
            className={`min-w-0 flex-1 overflow-hidden transition-all duration-200 ease-out ${
              expanded
                ? 'ml-3 pr-1.5 opacity-100 max-w-[170px] translate-x-0'
                : 'ml-0 opacity-0 max-w-0 -translate-x-1 pointer-events-none'
            }`}
          >
            <p
              className={`text-sm font-semibold truncate ${
                activeSection === 'profile'
                  ? 'text-white dark:text-slate-950'
                  : 'text-slate-900 dark:text-slate-100'
              }`}
            >
              {displayName}
            </p>
            <p
              className={`text-xs truncate ${
                activeSection === 'profile'
                  ? 'text-slate-300 dark:text-slate-700'
                  : 'text-slate-500 dark:text-slate-400'
              }`}
            >
              {displayRole}
            </p>
          </div>
        </button>

        {onSignOut && (
          <button
            type="button"
            onClick={onSignOut}
            aria-label="Sign out"
            title={!expanded ? 'Sign out' : undefined}
            className="mt-1.5 w-full h-9 flex items-center pl-3 pr-3 rounded-lg text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-red-50 dark:hover:bg-red-950/40 hover:text-red-700 dark:hover:text-red-400 transition-colors whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900 dark:focus-visible:outline-slate-200"
          >
            <LogOut className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span
              aria-hidden={!expanded}
              className={`truncate transition-all duration-200 ease-out ${
                expanded
                  ? 'ml-2.5 opacity-100 max-w-[160px] translate-x-0'
                  : 'ml-0 opacity-0 max-w-0 -translate-x-1 pointer-events-none'
              }`}
            >
              Sign out
            </span>
          </button>
        )}
      </div>
    </div>
  );

  return (
    <>
      {/* Persistent Desktop Sidebar */}
      <aside
        onMouseLeave={handleMouseLeave}
        className={`hidden lg:block relative shrink-0 h-dvh sticky top-0 z-40 transition-[width] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
          desktopOpen ? 'w-[260px]' : 'w-[68px]'
        }`}
      >
        <div
          className={`absolute inset-y-0 left-0 h-full transition-[width,box-shadow] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
            isExpanded ? 'w-[260px]' : 'w-[68px]'
          } ${
            !desktopOpen && hoverOpen
              ? 'shadow-2xl shadow-slate-900/15 dark:shadow-black/60'
              : 'shadow-none'
          }`}
        >
          {renderSidebarBody(isExpanded, false)}
        </div>
      </aside>

      {/* Mobile & Tablet Drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-slate-900/40 dark:bg-black/60 backdrop-blur-[1px]"
            onClick={onCloseMobile}
            aria-hidden="true"
          />
          <aside className="relative z-10 w-[276px] max-w-[85vw] h-dvh shadow-2xl">
            {renderSidebarBody(true, true)}
          </aside>
        </div>
      )}
    </>
  );
}
