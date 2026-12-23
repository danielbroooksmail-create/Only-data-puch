import { useCallback, useEffect, useState } from 'react';
import {
  PanelLeftOpen,
  Plus,
  RefreshCw,
} from 'lucide-react';
import {
  api,
  setUnauthorizedHandler,
  type AuthSessionResponse,
  type AuthUser,
} from './api/client.ts';
import { AuthGate } from './components/AuthGate.tsx';
import { CampaignsDashboard } from './components/dashboards/CampaignsDashboard.tsx';
import { PipelineDashboard } from './components/dashboards/PipelineDashboard.tsx';
import { GovernanceSection } from './components/GovernanceSection.tsx';
import { ProfileArea } from './components/ProfileArea.tsx';
import { Sidebar } from './components/Sidebar.tsx';
import { ToastViewport } from './components/ToastViewport.tsx';
import type {
  DashboardSection,
  PipelineCategoryId,
  UserProfile,
  WorkspaceBrandAssets,
} from './types/management.ts';

export type ThemeMode = 'light' | 'dark';

const THEME_STORAGE_KEY = 'ledgerops-theme';

function getInitialTheme(): ThemeMode {
  if (typeof document !== 'undefined' && document.documentElement.classList.contains('dark')) {
    return 'dark';
  }
  try {
    const saved = localStorage.getItem(THEME_STORAGE_KEY);
    if (saved === 'dark' || saved === 'light') {
      return saved;
    }
  } catch {
    // Ignore storage access errors
  }
  return 'light';
}

function getContrastForeground(hexColor: string): string {
  const clean = hexColor.replace('#', '').trim();
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return '#ffffff';
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return luminance > 0.62 ? '#0f172a' : '#ffffff';
}

const SECTION_META: Record<
  DashboardSection,
  { group: string; title: string; actionLabel?: string }
> = {
  pipeline: {
    group: 'Management',
    title: 'Pipeline',
    actionLabel: 'New Pipeline',
  },
  campaigns: {
    group: 'Management',
    title: 'Campaigns',
  },
  governance: {
    group: 'Management',
    title: 'Accounts & Security',
  },
  profile: {
    group: 'Account',
    title: 'Profile Management',
  },
};

export default function App() {
  const [authLoading, setAuthLoading] = useState(true);
  const [authSession, setAuthSession] = useState<AuthSessionResponse | null>(null);
  const [authUser, setAuthUser] = useState<AuthUser | null>(null);
  const [activeSection, setActiveSection] = useState<DashboardSection>('pipeline');
  const [desktopOpen, setDesktopOpen] = useState(true);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [brandAssets, setBrandAssets] = useState<WorkspaceBrandAssets | null>(null);
  const [theme, setTheme] = useState<ThemeMode>(getInitialTheme);

  // Selected pipeline sheet state
  const [selectedPipelineSheet, setSelectedPipelineSheet] =
    useState<PipelineCategoryId | null>(null);
  const [selectedPipelineName, setSelectedPipelineName] = useState<string>('');
  const [pipelineDirty, setPipelineDirty] = useState(false);
  const [pipelineHeaderActionsEl, setPipelineHeaderActionsEl] =
    useState<HTMLDivElement | null>(null);
  const [pendingNavAction, setPendingNavAction] = useState<(() => void) | null>(null);

  // Action signals triggered from the contextual top bar primary action button
  const [pipelineAddLeadSignal, setPipelineAddLeadSignal] = useState(0);
  const [governanceBadgeCount, setGovernanceBadgeCount] = useState(0);

  useEffect(() => {
    const isDark = theme === 'dark';
    document.documentElement.classList.toggle('dark', isDark);
    try {
      localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // Ignore storage write errors
    }
  }, [theme]);

  useEffect(() => {
    const primary = brandAssets?.primaryColor || '#0f172a';
    const accent = brandAssets?.accentColor || '#2563eb';
    const companyName = brandAssets?.companyDisplayName?.trim() || 'LedgerOps';
    const root = document.documentElement;
    root.style.setProperty('--brand-primary', primary);
    root.style.setProperty('--brand-primary-fg', getContrastForeground(primary));
    root.style.setProperty('--brand-accent', accent);
    root.style.setProperty('--brand-accent-fg', getContrastForeground(accent));
    document.title = `${companyName} · Operations Console`;
  }, [brandAssets]);

  const checkAuthSession = useCallback(async () => {
    try {
      const session = await api.getAuthSession();
      if (session.authenticated && session.user && session.user.role !== 'Admin') {
        try {
          await api.logout();
        } catch {
          // Ignore logout failure
        }
        setAuthSession({
          authenticated: false,
          setupRequired: false,
          envPasscodeConfigured: session.envPasscodeConfigured,
        });
        setAuthUser(null);
        return;
      }
      setAuthSession(session);
      setAuthUser(session.authenticated && session.user ? session.user : null);
    } catch {
      setAuthSession({
        authenticated: false,
        setupRequired: false,
        envPasscodeConfigured: false,
      });
      setAuthUser(null);
    } finally {
      setAuthLoading(false);
    }
  }, []);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      setAuthUser(null);
      setPipelineDirty(false);
      void checkAuthSession();
    });
    return () => setUnauthorizedHandler(null);
  }, [checkAuthSession]);

  useEffect(() => {
    void checkAuthSession();
  }, [checkAuthSession]);

  const loadProfile = useCallback(async (user: AuthUser) => {
    try {
      const profilePromise = api.getProfile();
      const settingsPromise =
        user.role === 'Admin' ? api.getWorkspaceSettings() : Promise.resolve(null);
      const [profileResult, settingsResult] = await Promise.allSettled([
        profilePromise,
        settingsPromise,
      ]);
      if (profileResult.status === 'fulfilled') {
        setProfile(profileResult.value);
      }
      if (settingsResult.status === 'fulfilled' && settingsResult.value) {
        setBrandAssets(settingsResult.value.brandAssets);
      } else if (user.role !== 'Admin') {
        setBrandAssets(null);
      }
    } catch {
      // Handled within ProfileArea if active
    }
  }, []);

  const refreshGovernanceBadge = useCallback(async (user: AuthUser | null) => {
    if (!user || user.role !== 'Admin') {
      setGovernanceBadgeCount(0);
      return;
    }
    try {
      const s = await api.getGovernanceSummary();
      setGovernanceBadgeCount(s.unreadNotifications + s.unresolvedAlerts);
    } catch {
      // Ignore transient summary refresh failures
    }
  }, []);

  const handleGovernanceSummaryChange = useCallback(
    (s: { unreadNotifications: number; unresolvedAlerts: number }) => {
      setGovernanceBadgeCount(s.unreadNotifications + s.unresolvedAlerts);
    },
    []
  );

  useEffect(() => {
    if (!authUser) {
      setProfile(null);
      setBrandAssets(null);
      setGovernanceBadgeCount(0);
      return;
    }
    void loadProfile(authUser);
  }, [authUser, loadProfile]);

  useEffect(() => {
    if (!authUser) return;
    if (authUser.role !== 'Admin' && activeSection === 'governance') {
      setActiveSection('pipeline');
    }
    if (authUser.role === 'Admin') {
      void refreshGovernanceBadge(authUser);
    }
  }, [authUser, activeSection, selectedPipelineSheet, refreshGovernanceBadge]);

  const performSignOut = useCallback(async () => {
    try {
      await api.logout();
    } catch {
      // Clear local session state even if network call fails
    }
    setAuthUser(null);
    setProfile(null);
    setBrandAssets(null);
    setSelectedPipelineSheet(null);
    setSelectedPipelineName('');
    setPipelineDirty(false);
    setActiveSection('pipeline');
    void checkAuthSession();
  }, [checkAuthSession]);

  const handleSignOut = () => {
    if (activeSection === 'pipeline' && selectedPipelineSheet && pipelineDirty) {
      setPendingNavAction(() => () => {
        void performSignOut();
      });
      return;
    }
    void performSignOut();
  };

  const currentMeta = SECTION_META[activeSection];

  const applySelectSection = useCallback((section: DashboardSection) => {
    setActiveSection(section);
    if (section === 'pipeline') {
      setSelectedPipelineSheet(null);
      setSelectedPipelineName('');
      setPipelineDirty(false);
    }
  }, []);

  const handleSelectSection = (section: DashboardSection) => {
    if (activeSection === 'pipeline' && selectedPipelineSheet && pipelineDirty) {
      setPendingNavAction(() => () => applySelectSection(section));
      return;
    }
    applySelectSection(section);
  };

  const applySelectPipelineSheet = useCallback(
    (sheetId: PipelineCategoryId | null, sheetName?: string) => {
      setSelectedPipelineSheet(sheetId);
      setSelectedPipelineName(sheetName ?? '');
      if (!sheetId) {
        setPipelineDirty(false);
      }
    },
    []
  );

  const handleSelectPipelineSheet = (
    sheetId: PipelineCategoryId | null,
    sheetName?: string
  ) => {
    if (
      sheetId !== selectedPipelineSheet &&
      selectedPipelineSheet &&
      pipelineDirty &&
      sheetId === null
    ) {
      setPendingNavAction(() => () => applySelectPipelineSheet(sheetId, sheetName));
      return;
    }
    applySelectPipelineSheet(sheetId, sheetName);
  };

  const handlePrimaryAction = () => {
    if (activeSection === 'pipeline' && !selectedPipelineSheet) {
      setPipelineAddLeadSignal((prev) => prev + 1);
    }
  };

  const isAdmin = authUser?.role === 'Admin';
  const showPrimaryAction =
    activeSection === 'pipeline' &&
    !selectedPipelineSheet &&
    (isAdmin || authUser?.role === 'Editor');

  if (authLoading) {
    return (
      <div className="min-h-dvh flex items-center justify-center bg-slate-50 dark:bg-slate-950 text-slate-600 dark:text-slate-300 px-4">
        <div className="flex items-center gap-2.5 text-sm font-medium">
          <RefreshCw className="h-4 w-4 animate-spin" aria-hidden="true" />
          <span>Checking session...</span>
        </div>
      </div>
    );
  }

  if (!authUser) {
    return (
      <AuthGate
        setupRequired={Boolean(authSession?.setupRequired)}
        envPasscodeConfigured={Boolean(authSession?.envPasscodeConfigured)}
        onAuthenticated={(user) => {
          if (user.role !== 'Admin') {
            void performSignOut();
            return;
          }
          setAuthUser(user);
          setAuthSession((prev) => ({
            authenticated: true,
            user,
            setupRequired: false,
            envPasscodeConfigured: Boolean(prev?.envPasscodeConfigured),
          }));
        }}
      />
    );
  }

  return (
    <div className="min-h-dvh flex bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 overflow-x-clip">
      <Sidebar
        activeSection={activeSection}
        onSelectSection={handleSelectSection}
        profile={profile}
        brandAssets={brandAssets}
        desktopOpen={desktopOpen}
        onToggleDesktop={() => setDesktopOpen((prev) => !prev)}
        onCloseDesktop={() => setDesktopOpen(false)}
        mobileOpen={mobileOpen}
        onCloseMobile={() => setMobileOpen(false)}
        authUser={authUser}
        onSignOut={handleSignOut}
        governanceBadgeCount={governanceBadgeCount}
      />

      <div className="flex-1 min-w-0 flex flex-col">
        {/* Contextual Top Header */}
        <header className="min-h-14 sm:h-16 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 px-3.5 sm:px-6 lg:px-8 py-2 sm:py-0 flex items-center justify-between gap-2 sm:gap-4 sticky top-0 z-30">
          <div className="flex items-center gap-2.5 sm:gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileOpen((prev) => !prev)}
              aria-label={mobileOpen ? 'Close navigation sidebar' : 'Open navigation sidebar'}
              aria-expanded={mobileOpen}
              className="lg:hidden flex h-10 w-10 items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 shrink-0"
            >
              <PanelLeftOpen className="h-4 w-4" />
            </button>
            <nav aria-label="Breadcrumb" className="flex items-center gap-1.5 sm:gap-2 text-xs sm:text-sm min-w-0">
              <span
                className={`text-slate-500 dark:text-slate-400 whitespace-nowrap ${
                  activeSection === 'pipeline' && selectedPipelineSheet ? 'hidden sm:inline' : 'hidden xs:inline sm:inline'
                }`}
              >
                {currentMeta.group}
              </span>
              <span
                aria-hidden="true"
                className={`text-slate-300 dark:text-slate-700 ${
                  activeSection === 'pipeline' && selectedPipelineSheet ? 'hidden sm:inline' : 'hidden xs:inline sm:inline'
                }`}
              >
                /
              </span>
              {activeSection === 'pipeline' && selectedPipelineSheet ? (
                <>
                  <button
                    type="button"
                    onClick={() => handleSelectPipelineSheet(null)}
                    className="text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 whitespace-nowrap shrink-0"
                  >
                    {currentMeta.title}
                  </button>
                  <span aria-hidden="true" className="text-slate-300 dark:text-slate-700 shrink-0">
                    /
                  </span>
                  <span className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                    {selectedPipelineName || selectedPipelineSheet}
                  </span>
                </>
              ) : (
                <span className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                  {currentMeta.title}
                </span>
              )}
            </nav>
          </div>

          {showPrimaryAction && (
            <button
              type="button"
              onClick={handlePrimaryAction}
              className="btn-brand-primary inline-flex items-center gap-1.5 sm:gap-2 px-3 sm:px-4 py-2 text-xs font-medium rounded-lg whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900 dark:focus-visible:outline-slate-200"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="hidden sm:inline">{currentMeta.actionLabel}</span>
              <span className="sm:hidden">New</span>
            </button>
          )}
          {activeSection === 'pipeline' && selectedPipelineSheet && (
            <div
              ref={setPipelineHeaderActionsEl}
              className="flex items-center gap-1 sm:gap-1.5 shrink-0"
            />
          )}
        </header>

        {/* Active Dashboard or Profile Viewport */}
        <main
          className={
            activeSection === 'pipeline'
              ? 'flex-1 w-full min-w-0 bg-slate-100/80 dark:bg-slate-950'
              : 'flex-1 w-full min-w-0 p-3.5 sm:p-6 lg:px-8 lg:py-6 max-w-7xl 2xl:max-w-[1600px] mx-auto'
          }
        >
          {activeSection === 'pipeline' && (
            <PipelineDashboard
              selectedSheetId={selectedPipelineSheet}
              onSelectSheet={handleSelectPipelineSheet}
              openAddLeadSignal={pipelineAddLeadSignal}
              desktopSidebarOpen={desktopOpen}
              onDirtyStateChange={setPipelineDirty}
              headerActionsContainer={pipelineHeaderActionsEl}
              userRole={authUser.role}
              onNavigateSection={handleSelectSection}
            />
          )}
          {activeSection === 'campaigns' && (
            <CampaignsDashboard
              isAdmin={isAdmin}
              onNavigateToAccounts={isAdmin ? () => handleSelectSection('governance') : undefined}
            />
          )}
          {activeSection === 'governance' && isAdmin && (
            <GovernanceSection onSummaryChange={handleGovernanceSummaryChange} />
          )}
          {activeSection === 'profile' && (
            <ProfileArea
              profile={profile}
              onProfileUpdated={(updated) => {
                setProfile(updated);
                if (updated.email && authUser && updated.email !== authUser.email) {
                  setAuthUser({ ...authUser, email: updated.email });
                }
              }}
              onBrandAssetsUpdated={setBrandAssets}
              theme={theme}
              onChangeTheme={setTheme}
            />
          )}
        </main>
      </div>

      <ToastViewport />

      {pendingNavAction && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 backdrop-blur-[1px] p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="app-unsaved-nav-title"
          onClick={() => setPendingNavAction(null)}
        >
          <div
            className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <h2
              id="app-unsaved-nav-title"
              className="text-base font-semibold text-slate-900 dark:text-slate-100"
            >
              Leave with unsaved changes?
            </h2>
            <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">
              Your open Pipeline sheet has unsaved edits. Stay on this sheet to click
              Save, or discard your local changes and leave.
            </p>
            <div className="mt-5 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setPendingNavAction(null)}
                className="px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                Stay on sheet
              </button>
              <button
                type="button"
                onClick={() => {
                  const action = pendingNavAction;
                  setPendingNavAction(null);
                  setPipelineDirty(false);
                  action();
                }}
                className="px-3.5 py-2 text-xs font-medium rounded-lg border border-red-200 dark:border-red-900/60 text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40"
              >
                Discard &amp; leave
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
