import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ChangeEvent, FormEvent, ReactNode } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  AtSign,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  ExternalLink,
  Globe,
  Key,
  KeyRound,
  Link2,
  Loader2,
  Mail,
  Moon,
  Palette,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Smartphone,
  Store,
  Sun,
  Trash2,
  Upload,
  User,
  UserX,
  Users,
  Webhook,
  X,
  Zap,
} from 'lucide-react';
import { api } from '../api/client.ts';
import type { ThemeMode } from '../App.tsx';
import { showToast } from '../utils/toast.ts';
import { useScrollLock } from '../utils/useScrollLock.ts';
import { IntegrationDrawerContent } from './IntegrationDrawerContent.tsx';
import type {
  BrandSocialLink,
  ConnectedStoreSettings,
  EmailAccountProvider,
  IntegrationAppId,
  IntegrationOverviewResponse,
  ProfileUrlItem,
  TwoFactorSetupResponse,
  UserProfile,
  WorkspaceAdminSettings,
  WorkspaceBrandAssets,
  WorkspaceGeneralSettings,
  WorkspaceUser,
  WorkspaceUserRole,
} from '../types/management.ts';

interface ProfileAreaProps {
  profile: UserProfile | null;
  onProfileUpdated: (updated: UserProfile) => void;
  onBrandAssetsUpdated?: (updated: WorkspaceBrandAssets) => void;
  theme: ThemeMode;
  onChangeTheme: (theme: ThemeMode) => void;
}

type ProfileSubmenuTab =
  | 'profile'
  | 'brand-assets'
  | 'accounts'
  | 'users'
  | 'api-tokens'
  | 'custom-events'
  | 'webhooks'
  | 'connected-stores'
  | 'privacy-security'
  | 'general-settings';

const SUBMENU_ITEMS: Array<{
  id: ProfileSubmenuTab;
  label: string;
  icon: typeof User;
}> = [
  { id: 'profile', label: 'Profile', icon: User },
  { id: 'privacy-security', label: 'Privacy & Security', icon: ShieldCheck },
  { id: 'general-settings', label: 'General Settings', icon: SlidersHorizontal },
];

const DEFAULT_STUDIO_AVATAR =
  '/src/assets/images/avatar_admin_profile_1797437513212.jpg';

const TIMEZONE_OPTIONS = [
  'America/Los_Angeles',
  'America/Denver',
  'America/Chicago',
  'America/New_York',
  'Europe/London',
  'Europe/Berlin',
  'Asia/Tokyo',
];

const BRAND_LINK_SUGGESTIONS = [
  'Website',
  'LinkedIn',
  'X / Twitter',
  'Instagram',
  'Facebook',
  'YouTube',
  'GitHub',
  'Documentation',
  'Careers',
  'Press Kit',
];

const BRAND_COLOR_PRESETS: Array<{
  name: string;
  primary: string;
  accent: string;
}> = [
  { name: 'Slate & Blue', primary: '#0f172a', accent: '#2563eb' },
  { name: 'Graphite & Indigo', primary: '#18181b', accent: '#4f46e5' },
  { name: 'Navy & Sky', primary: '#0c1e35', accent: '#0284c7' },
  { name: 'Forest & Emerald', primary: '#0f2922', accent: '#059669' },
  { name: 'Charcoal & Teal', primary: '#111827', accent: '#0d9488' },
  { name: 'Plum & Rose', primary: '#1f1629', accent: '#e11d48' },
];

function isValidHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value.trim());
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function extractHostname(value: string): string {
  try {
    const parsed = new URL(value.trim());
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return '';
    return parsed.hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

function getContrastRatioWithWhite(hex: string): {
  ratio: number;
  label: 'AAA' | 'AA' | 'Low';
} | null {
  const clean = hex.trim();
  if (!/^#[0-9a-fA-F]{6}$/.test(clean)) return null;
  const toLinear = (channel: number) => {
    const s = channel / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  const r = parseInt(clean.slice(1, 3), 16);
  const g = parseInt(clean.slice(3, 5), 16);
  const b = parseInt(clean.slice(5, 7), 16);
  const lum = 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
  const ratio = 1.05 / (lum + 0.05);
  return {
    ratio,
    label: ratio >= 7 ? 'AAA' : ratio >= 4.5 ? 'AA' : 'Low',
  };
}

const USER_ROLES: WorkspaceUserRole[] = [
  'Administrator',
  'Owner',
  'Admin',
  'Editor',
  'Viewer',
];

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/);
  if (parts.length === 0) return 'AD';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

function SlideOverDrawer({
  open,
  title,
  subtitle,
  onClose,
  children,
  widthClass = 'max-w-[560px]',
  zIndexClass = 'z-50',
}: {
  open: boolean;
  title: string;
  subtitle?: string;
  onClose: () => void;
  children: ReactNode;
  widthClass?: string;
  zIndexClass?: string;
}) {
  useScrollLock(open);

  useEffect(() => {
    if (!open) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [open, onClose]);

  return (
    <div
      className={`fixed inset-0 h-dvh ${zIndexClass} flex justify-end ${
        open
          ? 'visible pointer-events-auto [transition:visibility_0ms_linear_0ms]'
          : 'invisible pointer-events-none [transition:visibility_0ms_linear_460ms]'
      }`}
      aria-hidden={!open}
    >
      <div
        onClick={onClose}
        className={`fixed inset-0 bg-slate-950/40 backdrop-blur-[2px] transition-opacity duration-[440ms] ease-[cubic-bezier(0.16,1,0.3,1)] ${
          open ? 'opacity-100' : 'opacity-0'
        }`}
      />
      <aside
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className={`relative z-10 w-full ${widthClass} h-full bg-white dark:bg-slate-900 border-l border-slate-200 dark:border-slate-800 shadow-2xl flex flex-col will-change-[transform,max-width] transform transition-[transform,max-width] duration-[460ms] ease-[cubic-bezier(0.16,1,0.3,1)] ${
          open ? 'translate-x-0' : 'translate-x-full'
        }`}
      >
        <div className="px-4 sm:px-7 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-start justify-between gap-4 shrink-0">
          <div>
            <h3 className="text-lg font-semibold tracking-tight text-slate-900 dark:text-slate-100 leading-tight">
              {title}
            </h3>
            {subtitle && (
              <p className="mt-1 text-xs leading-relaxed text-slate-500 dark:text-slate-400">
                {subtitle}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={`Close ${title}`}
            className="h-8 w-8 inline-flex items-center justify-center rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors shrink-0"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="flex-1 min-h-0 overflow-y-auto">{children}</div>
      </aside>
    </div>
  );
}

interface IntegrationCatalogItem {
  id: IntegrationAppId;
  name: string;
  category: string;
  shortDesc: string;
  panelDesc: string;
}

const INTEGRATION_CATALOG: IntegrationCatalogItem[] = [
  {
    id: 'wordpress',
    name: 'WordPress',
    category: 'Custom Plugin',
    shortDesc: 'Pair our custom WordPress plugin for forms, leads, and optional WooCommerce sync.',
    panelDesc:
      'Download our custom WordPress plugin and pair your site with a single-use authorization code and HMAC-signed events.',
  },
  {
    id: 'google-tag-manager',
    name: 'Google Tag Manager',
    category: 'Tracking Script',
    shortDesc: 'Deploy our tracking.js script through a GTM Custom HTML tag.',
    panelDesc:
      'Install our lightweight tracking script via Google Tag Manager to capture page views, opt-in form leads, and conversion events.',
  },
  {
    id: 'make',
    name: 'Make',
    category: 'Automation',
    shortDesc: 'Connect Make scenarios with OAuth 2.0, instant triggers, actions, and searches.',
    panelDesc:
      'Configure OAuth 2.0 credentials for the LedgerOps Make Custom App (7 triggers, 7 actions, 3 searches).',
  },
  {
    id: 'zapier',
    name: 'Zapier',
    category: 'Automation',
    shortDesc: 'Connect Zapier workflows with OAuth 2.0, REST hook triggers, actions, and searches.',
    panelDesc:
      'Configure OAuth 2.0 credentials for the LedgerOps Zapier Platform CLI app (7 triggers, 7 actions, 3 searches).',
  },
];

function IntegrationLogo({ appId }: { appId: IntegrationAppId }) {
  switch (appId) {
    case 'wordpress':
      return (
        <div className="h-11 w-11 rounded-xl bg-[#21759B]/10 dark:bg-[#21759B]/20 border border-[#21759B]/20 flex items-center justify-center shrink-0">
          <svg viewBox="0 0 32 32" className="h-6 w-6" aria-hidden="true">
            <circle cx="16" cy="16" r="13" fill="none" stroke="#21759B" strokeWidth="2.2" />
            <path
              d="M7.2 12.2l4.1 11.4 3.5-9.5-2.6-6.9M14.3 12.2l4.1 11.4 3.7-10.3c.6-1.6.9-2.8.9-3.8 0-1-.3-1.8-.8-2.4"
              fill="none"
              stroke="#21759B"
              strokeWidth="2.1"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </div>
      );
    case 'google-tag-manager':
      return (
        <div className="h-11 w-11 rounded-xl bg-[#246FDB]/10 dark:bg-[#246FDB]/20 border border-[#246FDB]/20 flex items-center justify-center shrink-0">
          <svg viewBox="0 0 32 32" className="h-6 w-6" aria-hidden="true">
            <path d="M16 4L5.5 14.5a2.4 2.4 0 000 3.4L16 28.4l4-4-10.5-10.5L19.9 7.9 16 4z" fill="#8AB4F8" />
            <path d="M16 4l10.5 10.5a2.4 2.4 0 010 3.4L16 28.4l-4-4 10.5-10.5L12.1 7.9 16 4z" fill="#4285F4" />
            <circle cx="16" cy="24.5" r="2.8" fill="#246FDB" />
          </svg>
        </div>
      );
    case 'make':
      return (
        <div className="h-11 w-11 rounded-xl bg-[#7C3AED]/10 dark:bg-[#7C3AED]/20 border border-[#7C3AED]/20 flex items-center justify-center shrink-0">
          <svg viewBox="0 0 32 32" className="h-6 w-6" aria-hidden="true">
            <rect x="5" y="7" width="5" height="18" rx="1.6" transform="rotate(-14 7.5 16)" fill="#6D00CC" />
            <rect x="13.5" y="7" width="5" height="18" rx="1.6" transform="rotate(-14 16 16)" fill="#9333EA" />
            <rect x="22" y="7" width="5" height="18" rx="1.6" fill="#C026D3" />
          </svg>
        </div>
      );
    case 'zapier':
      return (
        <div className="h-11 w-11 rounded-xl bg-[#FF4F00]/10 dark:bg-[#FF4F00]/20 border border-[#FF4F00]/20 flex items-center justify-center shrink-0">
          <svg viewBox="0 0 32 32" className="h-6 w-6" aria-hidden="true">
            <path
              d="M16 4v24M4 16h24M7.5 7.5l17 17M24.5 7.5l-17 17"
              stroke="#FF4F00"
              strokeWidth="3.2"
              strokeLinecap="round"
            />
            <circle cx="16" cy="16" r="3.4" className="fill-white dark:fill-slate-900" />
          </svg>
        </div>
      );
  }
}

function ProviderBadge({ provider }: { provider: EmailAccountProvider }) {
  if (provider === 'Gmail') {
    return (
      <span className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-red-200 dark:border-red-900/50 bg-red-50 dark:bg-red-950/40 text-red-600 dark:text-red-400 font-semibold text-xs shrink-0">
        M
      </span>
    );
  }
  if (provider === 'Google Workspace') {
    return (
      <span className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-blue-200 dark:border-blue-900/50 bg-blue-50 dark:bg-blue-950/40 text-blue-600 dark:text-blue-400 font-semibold text-xs shrink-0">
        G
      </span>
    );
  }
  return (
    <span className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-sky-200 dark:border-sky-900/50 bg-sky-50 dark:bg-sky-950/40 text-sky-600 dark:text-sky-400 font-semibold text-xs shrink-0">
      O
    </span>
  );
}

export function ProfileArea({
  profile,
  onProfileUpdated,
  onBrandAssetsUpdated,
  theme,
  onChangeTheme,
}: ProfileAreaProps) {
  const [activeTab, setActiveTab] = useState<ProfileSubmenuTab>('profile');
  const [form, setForm] = useState<Omit<UserProfile, 'updatedAt'> | null>(null);
  const [avatarError, setAvatarError] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Password management state
  const [showPasswordForm, setShowPasswordForm] = useState(false);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [updatingPassword, setUpdatingPassword] = useState(false);

  // 2FA setup panel state (2-step real TOTP flow)
  const [twoFactorSetupOpen, setTwoFactorSetupOpen] = useState(false);
  const [twoFactorStep, setTwoFactorStep] = useState<'scan' | 'verify' | 'connected'>('scan');
  const [twoFactorSetupData, setTwoFactorSetupData] =
    useState<TwoFactorSetupResponse | null>(null);
  const [twoFactorVerifiedSetupId, setTwoFactorVerifiedSetupId] = useState<string | null>(
    null
  );
  const [loadingTwoFactorSetup, setLoadingTwoFactorSetup] = useState(false);
  const [twoFactorOtpDigits, setTwoFactorOtpDigits] = useState<string[]>([
    '',
    '',
    '',
    '',
    '',
    '',
  ]);
  const [twoFactorCopiedKey, setTwoFactorCopiedKey] = useState(false);
  const [twoFactorError, setTwoFactorError] = useState<string | null>(null);
  const [verifyingTwoFactor, setVerifyingTwoFactor] = useState(false);
  const twoFactorOtpRefs = useRef<Array<HTMLInputElement | null>>([]);
  const twoFactorCloseTimerRef = useRef<number | null>(null);

  // Self-service 2FA state inside Privacy & Security tab
  const [selfTwoFactorOpen, setSelfTwoFactorOpen] = useState(false);
  const [selfTwoFactorData, setSelfTwoFactorData] =
    useState<TwoFactorSetupResponse | null>(null);
  const [selfTwoFactorLoading, setSelfTwoFactorLoading] = useState(false);
  const [selfTwoFactorCode, setSelfTwoFactorCode] = useState('');
  const [selfTwoFactorVerifying, setSelfTwoFactorVerifying] = useState(false);
  const [selfTwoFactorError, setSelfTwoFactorError] = useState<string | null>(null);
  const [selfTwoFactorCopied, setSelfTwoFactorCopied] = useState(false);
  const [selfDisableOpen, setSelfDisableOpen] = useState(false);
  const [selfDisablePassword, setSelfDisablePassword] = useState('');
  const [selfDisableCode, setSelfDisableCode] = useState('');
  const [selfDisableLoading, setSelfDisableLoading] = useState(false);
  const [selfDisableError, setSelfDisableError] = useState<string | null>(null);

  // Workspace admin settings state
  const [workspaceSettings, setWorkspaceSettings] =
    useState<WorkspaceAdminSettings | null>(null);
  const [generalForm, setGeneralForm] = useState<Omit<
    WorkspaceGeneralSettings,
    'updatedAt'
  > | null>(null);
  const [brandForm, setBrandForm] = useState<Omit<
    WorkspaceBrandAssets,
    'updatedAt'
  > | null>(null);
  const [storeForm, setStoreForm] = useState<Omit<
    ConnectedStoreSettings,
    'lastSyncedAt'
  > | null>(null);

  // Connected Accounts search, filter & Add New drawer
  const [accountQuery, setAccountQuery] = useState('');
  const [accountProviderFilter, setAccountProviderFilter] = useState<
    'All' | EmailAccountProvider
  >('All');
  const [accountDrawerOpen, setAccountDrawerOpen] = useState(false);
  const [newAccountProvider, setNewAccountProvider] =
    useState<EmailAccountProvider>('Gmail');
  const [newAccountName, setNewAccountName] = useState('');
  const [newAccountEmail, setNewAccountEmail] = useState('');
  const [newAccountScope, setNewAccountScope] = useState('Inbox & Sent');
  const [busyWorkspaceAction, setBusyWorkspaceAction] = useState(false);

  // Users table filter/sort + Edit/Add User slide-left drawer
  const [userFilterQuery, setUserFilterQuery] = useState('');
  const [userSortAsc, setUserSortAsc] = useState(false);
  const [userDrawerOpen, setUserDrawerOpen] = useState(false);
  const [editingUserId, setEditingUserId] = useState<string | null>(null);
  const [userFormName, setUserFormName] = useState('');
  const [userFormSurname, setUserFormSurname] = useState('');
  const [userFormEmail, setUserFormEmail] = useState('');
  const [userFormPhone, setUserFormPhone] = useState('');
  const [userFormRole, setUserFormRole] =
    useState<WorkspaceUserRole>('Administrator');
  const [userFormPassword, setUserFormPassword] = useState('');
  const [userFormConfirmPassword, setUserFormConfirmPassword] = useState('');
  const [userFormEnabled, setUserFormEnabled] = useState(true);
  const [userFormTwoFactor, setUserFormTwoFactor] = useState(false);
  const [userDrawerError, setUserDrawerError] = useState<string | null>(null);
  const [offboardTargetUser, setOffboardTargetUser] = useState<WorkspaceUser | null>(null);
  const [offboardReason, setOffboardReason] = useState('');
  const [offboardReassignId, setOffboardReassignId] = useState('');
  const [offboardingUser, setOffboardingUser] = useState(false);

  // API & Integration search, live overview state, and active provider drawer
  const [integrationQuery, setIntegrationQuery] = useState('');
  const [selectedIntegrationId, setSelectedIntegrationId] =
    useState<IntegrationAppId | null>(null);
  const [integrationOverview, setIntegrationOverview] =
    useState<IntegrationOverviewResponse | null>(null);

  // Custom Events sub-panel form
  const [eventName, setEventName] = useState('');
  const [eventKey, setEventKey] = useState('');
  const [eventCategory, setEventCategory] = useState('Pipeline');
  const [eventDescription, setEventDescription] = useState('');

  // Webhooks sub-panel form
  const [webhookName, setWebhookName] = useState('');
  const [webhookUrl, setWebhookUrl] = useState('');
  const [webhookEventsInput, setWebhookEventsInput] = useState(
    'pipeline.deal_stage_changed'
  );

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const brandLogoInputRef = useRef<HTMLInputElement | null>(null);
  const brandFaviconInputRef = useRef<HTMLInputElement | null>(null);
  const [copiedBrandLinkId, setCopiedBrandLinkId] = useState<string | null>(null);

  const clearTwoFactorCloseTimer = useCallback(() => {
    if (twoFactorCloseTimerRef.current !== null) {
      window.clearTimeout(twoFactorCloseTimerRef.current);
      twoFactorCloseTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      clearTwoFactorCloseTimer();
    };
  }, [clearTwoFactorCloseTimer]);

  const loadWorkspaceSettings = useCallback(async () => {
    try {
      const data = await api.getWorkspaceSettings();
      setWorkspaceSettings(data);
      const { updatedAt: _g, ...gen } = data.general;
      setGeneralForm(gen);
      const { updatedAt: _b, ...brand } = data.brandAssets;
      setBrandForm({
        ...brand,
        socialLinks: Array.isArray(brand.socialLinks) ? brand.socialLinks : [],
      });
      const { lastSyncedAt: _s, ...store } = data.connectedStore;
      setStoreForm(store);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to load workspace settings.'
      );
    }
  }, []);

  const refreshIntegrationsOverview = useCallback(async () => {
    try {
      const overview = await api.getIntegrationsOverview();
      setIntegrationOverview(overview);
    } catch {
      // Keep non-fatal if overview fails during initial bootstrap
    }
  }, []);

  useEffect(() => {
    void loadWorkspaceSettings();
    void refreshIntegrationsOverview();
  }, [loadWorkspaceSettings, refreshIntegrationsOverview]);

  useEffect(() => {
    if (profile) {
      const { updatedAt: _omit, ...editable } = profile;
      setForm({
        ...editable,
        address: editable.address ?? '',
        postalCode: editable.postalCode ?? '',
        profileUrls: Array.isArray(editable.profileUrls)
          ? editable.profileUrls
          : [],
      });
      setAvatarError(false);
    }
  }, [profile]);

  const dirtyByTab = useMemo(() => {
    const empty: Record<ProfileSubmenuTab, boolean> = {
      profile: false,
      'brand-assets': false,
      accounts: false,
      users: false,
      'api-tokens': false,
      'custom-events': false,
      webhooks: false,
      'connected-stores': false,
      'privacy-security': false,
      'general-settings': false,
    };
    if (!profile || !form) return empty;

    empty.profile =
      form.fullName !== profile.fullName ||
      form.role !== profile.role ||
      form.location !== profile.location ||
      form.address !== (profile.address ?? '') ||
      form.postalCode !== (profile.postalCode ?? '') ||
      form.email !== profile.email ||
      form.phone !== profile.phone ||
      form.timezone !== profile.timezone ||
      form.bio !== profile.bio ||
      form.avatarUrl !== profile.avatarUrl ||
      JSON.stringify(form.profileUrls) !==
        JSON.stringify(profile.profileUrls ?? []);

    empty['privacy-security'] =
      form.securityAlerts !== profile.securityAlerts;

    if (workspaceSettings && generalForm) {
      const g = workspaceSettings.general;
      empty['general-settings'] =
        generalForm.workspaceName !== g.workspaceName ||
        generalForm.supportEmail !== g.supportEmail ||
        generalForm.defaultCurrency !== g.defaultCurrency ||
        generalForm.dateFormat !== g.dateFormat ||
        generalForm.fiscalYearStart !== g.fiscalYearStart ||
        form.emailDigest !== profile.emailDigest;
    }

    if (workspaceSettings && brandForm) {
      const b = workspaceSettings.brandAssets;
      empty['brand-assets'] =
        brandForm.companyDisplayName !== b.companyDisplayName ||
        brandForm.primaryColor !== b.primaryColor ||
        brandForm.accentColor !== b.accentColor ||
        brandForm.logoDataUrl !== b.logoDataUrl ||
        brandForm.faviconDataUrl !== (b.faviconDataUrl ?? '') ||
        brandForm.emailFooterText !== (b.emailFooterText ?? '') ||
        JSON.stringify(brandForm.socialLinks) !==
          JSON.stringify(b.socialLinks ?? []);
    }

    if (workspaceSettings && storeForm) {
      const s = workspaceSettings.connectedStore;
      empty['connected-stores'] =
        storeForm.provider !== s.provider ||
        storeForm.storeName !== s.storeName ||
        storeForm.storeDomain !== s.storeDomain ||
        storeForm.syncInventory !== s.syncInventory ||
        storeForm.syncOrders !== s.syncOrders ||
        storeForm.connected !== s.connected;
    }

    return empty;
  }, [profile, form, workspaceSettings, generalForm, brandForm, storeForm]);

  const persistProfile = async (override?: Partial<Omit<UserProfile, 'updatedAt'>>) => {
    if (!form) return;
    const payload = override ? { ...form, ...override } : form;
    setSaving(true);
    setError(null);
    try {
      const updated = await api.updateProfile(payload);
      onProfileUpdated(updated);
      showToast('Profile changes saved.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save profile.');
    } finally {
      setSaving(false);
    }
  };

  const persistGeneralSettings = async () => {
    if (!generalForm || !form) return;
    setSaving(true);
    setError(null);
    try {
      const updated = await api.updateGeneralSettings(generalForm);
      setWorkspaceSettings((prev) =>
        prev ? { ...prev, general: updated } : prev
      );
      if (profile && form.emailDigest !== profile.emailDigest) {
        const updatedProfile = await api.updateProfile(form);
        onProfileUpdated(updatedProfile);
      }
      showToast('General settings saved.');
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to save general settings.'
      );
    } finally {
      setSaving(false);
    }
  };

  const persistBrandAssets = async () => {
    if (!brandForm) return;
    setSaving(true);
    setError(null);
    try {
      const updated = await api.updateBrandAssets(brandForm);
      setWorkspaceSettings((prev) =>
        prev ? { ...prev, brandAssets: updated } : prev
      );
      onBrandAssetsUpdated?.(updated);
      showToast('Brand assets saved.');
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to save brand assets.'
      );
    } finally {
      setSaving(false);
    }
  };

  const persistConnectedStore = async (syncNow = false) => {
    if (!storeForm) return;
    setSaving(true);
    setError(null);
    try {
      const updated = await api.updateConnectedStore({
        ...storeForm,
        syncNow,
      });
      setWorkspaceSettings((prev) =>
        prev ? { ...prev, connectedStore: updated } : prev
      );
      showToast(
        syncNow ? 'Store synced and settings saved.' : 'Store settings saved.'
      );
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to update connected store.'
      );
    } finally {
      setSaving(false);
    }
  };


  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    await persistProfile();
  };

  const handleDiscardProfile = () => {
    if (!profile) return;
    const { updatedAt: _omit, ...editable } = profile;
    setForm({
      ...editable,
      address: editable.address ?? '',
      postalCode: editable.postalCode ?? '',
      profileUrls: Array.isArray(editable.profileUrls) ? editable.profileUrls : [],
    });
    setAvatarError(false);
    setError(null);
  };

  const handleAvatarUpload = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !form) return;
    if (file.size > 1024 * 1024) {
      setError('Please select an avatar image under 1 MB.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setAvatarError(false);
        setForm({ ...form, avatarUrl: reader.result });
      }
    };
    reader.readAsDataURL(file);
  };

  const handleBrandImageUpload = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !brandForm) return;
    if (file.size > 250 * 1024) {
      setError('Please select a logo image under 250 KB.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setBrandForm({ ...brandForm, logoDataUrl: reader.result });
        setError(null);
      }
    };
    reader.readAsDataURL(file);
  };

  const handleBrandFaviconUpload = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !brandForm) return;
    if (file.size > 150 * 1024) {
      setError('Please select a favicon image under 150 KB.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setBrandForm({ ...brandForm, faviconDataUrl: reader.result });
        setError(null);
      }
    };
    reader.readAsDataURL(file);
  };

  const handleDiscardBrandAssets = () => {
    if (!workspaceSettings) return;
    const { updatedAt: _b, ...brand } = workspaceSettings.brandAssets;
    setBrandForm({
      ...brand,
      faviconDataUrl: brand.faviconDataUrl ?? '',
      emailFooterText: brand.emailFooterText ?? '',
      socialLinks: Array.isArray(brand.socialLinks) ? brand.socialLinks : [],
    });
    setError(null);
  };

  const handlePasswordSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setPasswordError(null);
    if (newPassword !== confirmPassword) {
      setPasswordError('New password and confirmation do not match.');
      return;
    }
    setUpdatingPassword(true);
    try {
      const result = await api.updatePassword({
        currentPassword,
        newPassword,
      });
      showToast(result.message || 'Password updated.');
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setShowPasswordForm(false);
    } catch (err) {
      setPasswordError(
        err instanceof Error ? err.message : 'Unable to update password.'
      );
    } finally {
      setUpdatingPassword(false);
    }
  };

  const handleStartSelfTwoFactorSetup = async () => {
    setSelfTwoFactorOpen(true);
    setSelfDisableOpen(false);
    setSelfTwoFactorError(null);
    setSelfTwoFactorCode('');
    setSelfTwoFactorData(null);
    setSelfTwoFactorLoading(true);
    try {
      const data = await api.setupProfileTwoFactor();
      setSelfTwoFactorData(data);
    } catch (err) {
      setSelfTwoFactorError(
        err instanceof Error ? err.message : 'Unable to start 2FA setup.'
      );
    } finally {
      setSelfTwoFactorLoading(false);
    }
  };

  const handleVerifySelfTwoFactor = async (e: FormEvent) => {
    e.preventDefault();
    if (!selfTwoFactorData) return;
    const clean = selfTwoFactorCode.replace(/\s+/g, '');
    if (!/^\d{6}$/.test(clean)) {
      setSelfTwoFactorError('Enter the 6-digit code from your authenticator app.');
      return;
    }
    setSelfTwoFactorVerifying(true);
    setSelfTwoFactorError(null);
    try {
      const res = await api.verifyProfileTwoFactor({
        setupId: selfTwoFactorData.setupId,
        code: clean,
      });
      if (profile) {
        onProfileUpdated({ ...profile, twoFactorEnabled: true });
      }
      setForm((prev) => (prev ? { ...prev, twoFactorEnabled: true } : prev));
      setWorkspaceSettings((prev) =>
        prev
          ? {
              ...prev,
              users: prev.users.map((u) => (u.id === res.user.id ? res.user : u)),
            }
          : prev
      );
      setSelfTwoFactorOpen(false);
      setSelfTwoFactorData(null);
      setSelfTwoFactorCode('');
      showToast('Two-factor authentication is now enabled.');
    } catch (err) {
      setSelfTwoFactorError(
        err instanceof Error ? err.message : 'Verification failed.'
      );
    } finally {
      setSelfTwoFactorVerifying(false);
    }
  };

  const handleDisableSelfTwoFactor = async (e: FormEvent) => {
    e.preventDefault();
    if (!selfDisablePassword.trim() && !selfDisableCode.trim()) {
      setSelfDisableError('Enter your current password or a 6-digit authenticator code.');
      return;
    }
    setSelfDisableLoading(true);
    setSelfDisableError(null);
    try {
      const res = await api.disableProfileTwoFactor({
        currentPassword: selfDisablePassword.trim() || undefined,
        code: selfDisableCode.trim() || undefined,
      });
      if (profile) {
        onProfileUpdated({ ...profile, twoFactorEnabled: false });
      }
      setForm((prev) => (prev ? { ...prev, twoFactorEnabled: false } : prev));
      setWorkspaceSettings((prev) =>
        prev
          ? {
              ...prev,
              users: prev.users.map((u) => (u.id === res.user.id ? res.user : u)),
            }
          : prev
      );
      setSelfDisableOpen(false);
      setSelfDisablePassword('');
      setSelfDisableCode('');
      showToast('Two-factor authentication disabled.');
    } catch (err) {
      setSelfDisableError(
        err instanceof Error ? err.message : 'Unable to disable 2FA.'
      );
    } finally {
      setSelfDisableLoading(false);
    }
  };

  // Profile URLs helpers
  const addProfileUrlRow = () => {
    if (!form) return;
    const next: ProfileUrlItem = {
      id: `purl_${Date.now().toString(36)}`,
      label: 'Website',
      url: '',
    };
    setForm({ ...form, profileUrls: [...form.profileUrls, next] });
  };

  // Brand URLs / Social Links helpers
  const addBrandSocialLink = (presetLabel = 'Website') => {
    if (!brandForm || brandForm.socialLinks.length >= 12) return;
    const next: BrandSocialLink = {
      id: `soc_${Date.now().toString(36)}_${brandForm.socialLinks.length}`,
      platform: presetLabel,
      url: '',
    };
    setBrandForm({
      ...brandForm,
      socialLinks: [...brandForm.socialLinks, next],
    });
  };

  const handleCopyBrandLink = async (id: string, url: string) => {
    if (!url.trim()) return;
    try {
      await navigator.clipboard.writeText(url.trim());
      setCopiedBrandLinkId(id);
      showToast('URL copied to clipboard.');
      window.setTimeout(() => {
        setCopiedBrandLinkId((prev) => (prev === id ? null : prev));
      }, 1500);
    } catch {
      showToast('Could not copy URL.');
    }
  };

  // Connected Accounts handlers
  const handleConnectEmailAccount = async (e: FormEvent) => {
    e.preventDefault();
    if (!newAccountName.trim() || !newAccountEmail.trim() || busyWorkspaceAction) {
      return;
    }
    setBusyWorkspaceAction(true);
    setError(null);
    try {
      const created = await api.createEmailAccount({
        provider: newAccountProvider,
        displayName: newAccountName.trim(),
        email: newAccountEmail.trim(),
        syncScope: newAccountScope,
      });
      setWorkspaceSettings((prev) =>
        prev
          ? {
              ...prev,
              connectedEmailAccounts: [created, ...prev.connectedEmailAccounts],
            }
          : prev
      );
      setNewAccountName('');
      setNewAccountEmail('');
      setAccountDrawerOpen(false);
      showToast(`Connected ${created.provider} account (${created.email}).`);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to connect email account.'
      );
    } finally {
      setBusyWorkspaceAction(false);
    }
  };

  // Users Drawer handlers
  const openAddUserDrawer = () => {
    setEditingUserId(null);
    setUserFormName('');
    setUserFormSurname('');
    setUserFormEmail('');
    setUserFormPhone('');
    setUserFormRole('Administrator');
    setUserFormPassword('');
    setUserFormConfirmPassword('');
    setUserFormEnabled(true);
    setUserFormTwoFactor(false);
    setTwoFactorVerifiedSetupId(null);
    setTwoFactorSetupData(null);
    setTwoFactorStep('scan');
    setTwoFactorOtpDigits(['', '', '', '', '', '']);
    setTwoFactorError(null);
    clearTwoFactorCloseTimer();
    setTwoFactorSetupOpen(false);
    setUserDrawerError(null);
    setUserDrawerOpen(true);
  };

  const openEditUserDrawer = (user: WorkspaceUser) => {
    setEditingUserId(user.id);
    setUserFormName(user.name);
    setUserFormSurname(user.surname);
    setUserFormEmail(user.email);
    setUserFormPhone(user.phone || '');
    setUserFormRole(user.role);
    setUserFormPassword('');
    setUserFormConfirmPassword('');
    setUserFormEnabled(user.enabled);
    setUserFormTwoFactor(Boolean(user.twoFactorEnabled));
    setTwoFactorVerifiedSetupId(null);
    setTwoFactorSetupData(null);
    setTwoFactorStep('scan');
    setTwoFactorOtpDigits(['', '', '', '', '', '']);
    setTwoFactorError(null);
    clearTwoFactorCloseTimer();
    setTwoFactorSetupOpen(false);
    setUserDrawerError(null);
    setUserDrawerOpen(true);
  };

  const handleConfirmOffboardUser = async (e: FormEvent) => {
    e.preventDefault();
    if (!offboardTargetUser) return;
    setOffboardingUser(true);
    try {
      const res = await api.offboardWorkspaceUser(offboardTargetUser.id, {
        reason: offboardReason.trim() || undefined,
        reassignToUserId: offboardReassignId || undefined,
      });
      setWorkspaceSettings((prev) =>
        prev
          ? {
              ...prev,
              users: prev.users.map((u) => (u.id === res.user.id ? res.user : u)),
            }
          : prev
      );
      showToast(
        `Offboarded ${res.user.email}: ${res.revokedSessions} session(s) revoked, ${res.updatedAccounts} account(s) & ${res.updatedPipelines} pipeline(s) updated. All work preserved.`
      );
      setOffboardTargetUser(null);
      setOffboardReason('');
      setOffboardReassignId('');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to offboard employee.');
    } finally {
      setOffboardingUser(false);
    }
  };

  const handleSaveUserDrawer = async (e: FormEvent) => {
    e.preventDefault();
    setUserDrawerError(null);
    if (!userFormName.trim() || !userFormEmail.trim()) {
      setUserDrawerError('Name and email address are required.');
      return;
    }
    if (userFormPassword || userFormConfirmPassword) {
      if (userFormPassword !== userFormConfirmPassword) {
        setUserDrawerError('Password and Confirm Password do not match.');
        return;
      }
      if (userFormPassword.trim().length < 6) {
        setUserDrawerError('Password must be at least 6 characters.');
        return;
      }
    }
    setBusyWorkspaceAction(true);
    setError(null);
    try {
      if (editingUserId) {
        const updated = await api.updateWorkspaceUser(editingUserId, {
          name: userFormName.trim(),
          surname: userFormSurname.trim(),
          email: userFormEmail.trim(),
          phone: userFormPhone.trim(),
          role: userFormRole,
          enabled: userFormEnabled,
          twoFactorEnabled: userFormTwoFactor,
          ...(twoFactorVerifiedSetupId
            ? { twoFactorSetupId: twoFactorVerifiedSetupId }
            : {}),
          ...(userFormPassword.trim() ? { password: userFormPassword.trim() } : {}),
        });
        setWorkspaceSettings((prev) =>
          prev
            ? {
                ...prev,
                users: prev.users.map((u) =>
                  u.id === editingUserId ? updated : u
                ),
              }
            : prev
        );
        showToast(`Updated user ${updated.name} ${updated.surname}.`);
      } else {
        const created = await api.createWorkspaceUser({
          name: userFormName.trim(),
          surname: userFormSurname.trim(),
          email: userFormEmail.trim(),
          phone: userFormPhone.trim(),
          role: userFormRole,
          enabled: userFormEnabled,
          twoFactorEnabled: userFormTwoFactor,
          ...(twoFactorVerifiedSetupId
            ? { twoFactorSetupId: twoFactorVerifiedSetupId }
            : {}),
          ...(userFormPassword.trim() ? { password: userFormPassword.trim() } : {}),
        });
        setWorkspaceSettings((prev) =>
          prev ? { ...prev, users: [created, ...prev.users] } : prev
        );
        showToast(`Added user ${created.email}.`);
      }
      clearTwoFactorCloseTimer();
      setTwoFactorSetupOpen(false);
      setUserDrawerOpen(false);
    } catch (err) {
      setUserDrawerError(
        err instanceof Error ? err.message : 'Unable to save user.'
      );
    } finally {
      setBusyWorkspaceAction(false);
    }
  };

  // Per-user 2FA toggle & real two-step TOTP QR setup
  const handleToggleUserTwoFactor = async () => {
    clearTwoFactorCloseTimer();
    if (userFormTwoFactor) {
      setTwoFactorSetupOpen(false);
      setTwoFactorVerifiedSetupId(null);
      if (editingUserId) {
        setBusyWorkspaceAction(true);
        setUserDrawerError(null);
        try {
          const updated = await api.updateWorkspaceUser(editingUserId, {
            twoFactorEnabled: false,
          });
          setWorkspaceSettings((prev) =>
            prev
              ? {
                  ...prev,
                  users: prev.users.map((u) =>
                    u.id === editingUserId ? updated : u
                  ),
                }
              : prev
          );
          setUserFormTwoFactor(false);
          showToast(`Disabled 2FA for ${updated.email}.`);
        } catch (err) {
          setUserDrawerError(
            err instanceof Error ? err.message : 'Unable to disable 2FA.'
          );
        } finally {
          setBusyWorkspaceAction(false);
        }
      } else {
        setUserFormTwoFactor(false);
        showToast('Two-factor authentication (2FA) disabled.');
      }
    } else if (twoFactorSetupOpen) {
      setTwoFactorSetupOpen(false);
    } else {
      setTwoFactorStep('scan');
      setTwoFactorOtpDigits(['', '', '', '', '', '']);
      setTwoFactorError(null);
      setTwoFactorCopiedKey(false);
      setTwoFactorSetupData(null);
      setTwoFactorSetupOpen(true);
      setLoadingTwoFactorSetup(true);
      try {
        const accountName =
          [userFormName.trim(), userFormSurname.trim()]
            .filter(Boolean)
            .join('.')
            .toLowerCase() || 'new.user';
        const setup = await api.setupUserTwoFactor({
          userId: editingUserId ?? undefined,
          email: userFormEmail.trim() || undefined,
          accountName,
        });
        setTwoFactorSetupData(setup);
      } catch (err) {
        setTwoFactorError(
          err instanceof Error
            ? err.message
            : 'Unable to generate authenticator QR code.'
        );
      } finally {
        setLoadingTwoFactorSetup(false);
      }
    }
  };

  const handleGoToVerifyStep = () => {
    setTwoFactorError(null);
    setTwoFactorOtpDigits(['', '', '', '', '', '']);
    setTwoFactorStep('verify');
    window.setTimeout(() => {
      twoFactorOtpRefs.current[0]?.focus();
    }, 180);
  };

  const handleOtpDigitChange = (index: number, raw: string) => {
    const cleaned = raw.replace(/\D/g, '');
    if (twoFactorError) {
      setTwoFactorError(null);
    }
    if (cleaned.length > 1) {
      const next = ['', '', '', '', '', ''];
      for (let i = 0; i < 6; i += 1) {
        next[i] = cleaned[i] ?? '';
      }
      setTwoFactorOtpDigits(next);
      const focusIdx = Math.min(cleaned.length, 5);
      twoFactorOtpRefs.current[focusIdx]?.focus();
      return;
    }
    setTwoFactorOtpDigits((prev) => {
      const next = [...prev];
      next[index] = cleaned;
      return next;
    });
    if (cleaned && index < 5) {
      twoFactorOtpRefs.current[index + 1]?.focus();
    }
  };

  const handleOtpKeyDown = (
    index: number,
    e: React.KeyboardEvent<HTMLInputElement>
  ) => {
    if (e.key === 'Backspace') {
      if (twoFactorOtpDigits[index]) {
        setTwoFactorOtpDigits((prev) => {
          const next = [...prev];
          next[index] = '';
          return next;
        });
      } else if (index > 0) {
        setTwoFactorOtpDigits((prev) => {
          const next = [...prev];
          next[index - 1] = '';
          return next;
        });
        twoFactorOtpRefs.current[index - 1]?.focus();
      }
    } else if (e.key === 'ArrowLeft' && index > 0) {
      e.preventDefault();
      twoFactorOtpRefs.current[index - 1]?.focus();
    } else if (e.key === 'ArrowRight' && index < 5) {
      e.preventDefault();
      twoFactorOtpRefs.current[index + 1]?.focus();
    }
  };

  const handleVerifyTwoFactorCode = async (e: FormEvent) => {
    e.preventDefault();
    setTwoFactorError(null);
    const code = twoFactorOtpDigits.join('').trim();
    if (!twoFactorSetupData?.setupId) {
      setTwoFactorError(
        'Authenticator setup session expired. Go back to scan a new QR code.'
      );
      return;
    }
    if (!/^\d{6}$/.test(code)) {
      setTwoFactorError(
        'Enter all 6 digits from Google Authenticator to verify.'
      );
      return;
    }
    setVerifyingTwoFactor(true);
    try {
      const result = await api.verifyUserTwoFactor({
        setupId: twoFactorSetupData.setupId,
        code,
      });
      if (result.user) {
        setWorkspaceSettings((prev) =>
          prev
            ? {
                ...prev,
                users: prev.users.map((u) =>
                  u.id === result.user?.id ? result.user : u
                ),
              }
            : prev
        );
      } else {
        setTwoFactorVerifiedSetupId(result.setupId);
      }
      setUserFormTwoFactor(true);
      setTwoFactorStep('connected');
      showToast('Google Authenticator connected and 2FA enabled.');
      clearTwoFactorCloseTimer();
      twoFactorCloseTimerRef.current = window.setTimeout(() => {
        setTwoFactorSetupOpen(false);
        twoFactorCloseTimerRef.current = null;
      }, 1250);
    } catch (err) {
      setTwoFactorError(
        err instanceof Error
          ? err.message
          : 'Invalid verification code. Please try again.'
      );
    } finally {
      setVerifyingTwoFactor(false);
    }
  };

  const openIntegrationPanel = (item: IntegrationCatalogItem) => {
    setSelectedIntegrationId(item.id);
    void refreshIntegrationsOverview();
  };

  const handleCreateCustomEvent = async (e: FormEvent) => {
    e.preventDefault();
    if (!eventName.trim() || !eventKey.trim() || busyWorkspaceAction) return;
    setBusyWorkspaceAction(true);
    setError(null);
    try {
      const created = await api.createCustomEvent({
        name: eventName.trim(),
        key: eventKey.trim(),
        category: eventCategory.trim() || 'Custom',
        description: eventDescription.trim(),
      });
      setWorkspaceSettings((prev) =>
        prev
          ? { ...prev, customEvents: [created, ...prev.customEvents] }
          : prev
      );
      setEventName('');
      setEventKey('');
      setEventDescription('');
      showToast(`Registered event "${created.key}".`);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to create custom event.'
      );
    } finally {
      setBusyWorkspaceAction(false);
    }
  };

  const handleCreateWebhook = async (e: FormEvent) => {
    e.preventDefault();
    if (!webhookName.trim() || !webhookUrl.trim() || busyWorkspaceAction) return;
    setBusyWorkspaceAction(true);
    setError(null);
    try {
      const events = webhookEventsInput
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const created = await api.createWebhook({
        name: webhookName.trim(),
        url: webhookUrl.trim(),
        events: events.length > 0 ? events : ['*'],
      });
      setWorkspaceSettings((prev) =>
        prev ? { ...prev, webhooks: [created, ...prev.webhooks] } : prev
      );
      setWebhookName('');
      setWebhookUrl('');
      showToast(`Added webhook "${created.name}".`);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to create webhook.'
      );
    } finally {
      setBusyWorkspaceAction(false);
    }
  };

  const filteredEmailAccounts = useMemo(() => {
    const accounts = workspaceSettings?.connectedEmailAccounts ?? [];
    const q = accountQuery.trim().toLowerCase();
    return accounts.filter((acc) => {
      const matchesProvider =
        accountProviderFilter === 'All' || acc.provider === accountProviderFilter;
      const matchesQuery =
        !q ||
        acc.displayName.toLowerCase().includes(q) ||
        acc.email.toLowerCase().includes(q) ||
        acc.provider.toLowerCase().includes(q);
      return matchesProvider && matchesQuery;
    });
  }, [workspaceSettings?.connectedEmailAccounts, accountQuery, accountProviderFilter]);

  const filteredIntegrations = useMemo(() => {
    const q = integrationQuery.trim().toLowerCase();
    if (!q) return INTEGRATION_CATALOG;
    return INTEGRATION_CATALOG.filter(
      (item) =>
        item.name.toLowerCase().includes(q) ||
        item.category.toLowerCase().includes(q) ||
        item.shortDesc.toLowerCase().includes(q)
    );
  }, [integrationQuery]);

  const selectedIntegrationItem = useMemo(
    () =>
      selectedIntegrationId
        ? INTEGRATION_CATALOG.find((item) => item.id === selectedIntegrationId) ??
          null
        : null,
    [selectedIntegrationId]
  );

  const getIntegrationStatusBadge = (
    id: IntegrationAppId
  ): { connected: boolean; label: string } => {
    if (!integrationOverview) {
      return { connected: false, label: 'Not Connected' };
    }
    if (id === 'wordpress') {
      return integrationOverview.wordpress.connected
        ? { connected: true, label: 'Connected' }
        : { connected: false, label: 'Not Paired' };
    }
    if (id === 'google-tag-manager') {
      return integrationOverview.gtm.installed &&
        integrationOverview.gtm.totalEvents > 0
        ? { connected: true, label: 'Verified' }
        : { connected: false, label: 'Awaiting Event' };
    }
    if (id === 'make') {
      return integrationOverview.make.authenticated
        ? { connected: true, label: 'Connected' }
        : integrationOverview.make.hasClient
          ? { connected: false, label: 'OAuth Ready' }
          : { connected: false, label: 'Not Connected' };
    }
    return integrationOverview.zapier.authenticated
      ? { connected: true, label: 'Connected' }
      : integrationOverview.zapier.hasClient
        ? { connected: false, label: 'OAuth Ready' }
        : { connected: false, label: 'Not Connected' };
  };

  const connectedIntegrationsCount = useMemo(
    () =>
      INTEGRATION_CATALOG.filter((item) => getIntegrationStatusBadge(item.id).connected)
        .length,
    [integrationOverview]
  );

  const filteredUsers = useMemo(() => {
    const list = workspaceSettings?.users ?? [];
    const q = userFilterQuery.trim().toLowerCase();
    const filtered = list.filter(
      (u) =>
        !q ||
        u.email.toLowerCase().includes(q) ||
        u.name.toLowerCase().includes(q) ||
        u.surname.toLowerCase().includes(q) ||
        u.role.toLowerCase().includes(q)
    );
    return [...filtered].sort((a, b) => {
      const cmp = (a.createdAt || a.addedAt).localeCompare(
        b.createdAt || b.addedAt
      );
      return userSortAsc ? cmp : -cmp;
    });
  }, [workspaceSettings?.users, userFilterQuery, userSortAsc]);

  const inputClass =
    'w-full h-10 px-3 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:border-slate-900 dark:focus:border-slate-400';

  const drawerInputClass =
    'w-full h-10 px-3.5 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 transition-colors focus:outline-none focus:border-slate-900 dark:focus:border-slate-400 focus:ring-2 focus:ring-slate-900/5 dark:focus:ring-slate-100/10';

  if (!form || !profile) {
    return (
      <div className="w-full space-y-6">
        <div className="flex flex-col md:flex-row gap-6 items-start">
          <div className="w-full md:w-64 h-96 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 animate-pulse shrink-0" />
          <div className="flex-1 w-full h-96 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 animate-pulse" />
        </div>
      </div>
    );
  }

  return (
    <>
      <div className="w-full space-y-5">
      {error && (
        <div className="rounded-xl border border-red-200 dark:border-red-900/60 bg-white dark:bg-slate-900 px-5 py-3.5 text-sm text-red-700 dark:text-red-400">
          {error}
        </div>
      )}

      <div className="flex flex-col md:flex-row gap-5 lg:gap-7 items-start">
        {/* Left Submenu in Exact Requested Order */}
        <aside
          aria-label="Profile submenu"
          className="w-full md:w-56 lg:w-64 shrink-0 md:sticky md:top-[88px]"
        >
          <nav className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-1.5 sm:p-2 overflow-x-auto">
            <ul className="flex md:flex-col gap-1 min-w-max md:min-w-0">
              {SUBMENU_ITEMS.map((item) => {
                const Icon = item.icon;
                const isActive = activeTab === item.id;
                const hasUnsaved = dirtyByTab[item.id];
                return (
                  <li key={item.id} className="shrink-0 md:shrink">
                    <button
                      type="button"
                      onClick={() => {
                        setActiveTab(item.id);
                        setError(null);
                      }}
                      aria-current={isActive ? 'page' : undefined}
                      className={`w-full flex items-center justify-between gap-2.5 px-3 py-2 rounded-lg text-xs sm:text-sm font-medium transition-colors text-left whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900 dark:focus-visible:outline-slate-200 ${
                        isActive
                          ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-950'
                          : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-slate-100'
                      }`}
                    >
                      <span className="flex items-center gap-2.5 min-w-0">
                        <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                        <span className="truncate">{item.label}</span>
                      </span>
                      {hasUnsaved && (
                        <span
                          aria-label="Unsaved changes"
                          title="Unsaved changes"
                          className={`h-1.5 w-1.5 rounded-full shrink-0 ${
                            isActive
                              ? 'bg-amber-300 dark:bg-amber-600'
                              : 'bg-amber-500 dark:bg-amber-400'
                          }`}
                        />
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
          </nav>
        </aside>

        {/* Right Submenu Panel */}
        <div className="flex-1 min-w-0 w-full space-y-6">
          {/* 1. PROFILE */}
          {activeTab === 'profile' && (
            <>
              <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6">
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-5">
                  <div className="flex items-center gap-4 min-w-0">
                    <div className="h-20 w-20 rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 overflow-hidden shrink-0 flex items-center justify-center text-lg font-semibold text-slate-700 dark:text-slate-200">
                      {form.avatarUrl && !avatarError ? (
                        <img
                          key={form.avatarUrl}
                          src={form.avatarUrl}
                          alt={form.fullName}
                          referrerPolicy="no-referrer"
                          onError={() => setAvatarError(true)}
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <span>{getInitials(form.fullName)}</span>
                      )}
                    </div>
                    <div className="min-w-0">
                      <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100 truncate">
                        {form.fullName || 'Unnamed Administrator'}
                      </h2>
                      <p className="mt-0.5 text-sm text-slate-600 dark:text-slate-400">
                        <span>{form.role}</span>
                        {form.location && (
                          <>
                            <span
                              aria-hidden="true"
                              className="mx-1.5 text-slate-400 dark:text-slate-600"
                            >
                              ·
                            </span>
                            <span>{form.location}</span>
                          </>
                        )}
                      </p>
                      <p className="mt-1 font-mono text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                        Last saved {profile.updatedAt}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept="image/*"
                      onChange={handleAvatarUpload}
                      className="hidden"
                    />
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
                    >
                      <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Change Photo</span>
                    </button>
                    {form.avatarUrl !== DEFAULT_STUDIO_AVATAR && (
                      <button
                        type="button"
                        onClick={() => {
                          setAvatarError(false);
                          setForm({ ...form, avatarUrl: DEFAULT_STUDIO_AVATAR });
                        }}
                        className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
                      >
                        <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Reset</span>
                      </button>
                    )}
                  </div>
                </div>
              </section>

              <form
                onSubmit={(e) => void handleSubmit(e)}
                className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 divide-y divide-slate-200 dark:divide-slate-800"
              >
                <div className="p-6 space-y-5">
                  <div>
                    <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                      Profile Details
                    </h2>
                    <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                      Personal details, contact information, address, and external profile URLs.
                    </p>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                        Name
                      </label>
                      <input
                        type="text"
                        required
                        value={form.fullName}
                        onChange={(e) =>
                          setForm({ ...form, fullName: e.target.value })
                        }
                        className={inputClass}
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                        Role / Title
                      </label>
                      <input
                        type="text"
                        required
                        value={form.role}
                        onChange={(e) =>
                          setForm({ ...form, role: e.target.value })
                        }
                        className={inputClass}
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                        Login Email
                      </label>
                      <input
                        type="email"
                        required
                        value={form.email}
                        onChange={(e) =>
                          setForm({ ...form, email: e.target.value })
                        }
                        className={inputClass}
                      />
                      <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                        Used to sign in to this console. Saving updates your login email immediately.
                      </p>
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                        Phone Number
                      </label>
                      <input
                        type="tel"
                        value={form.phone}
                        onChange={(e) =>
                          setForm({ ...form, phone: e.target.value })
                        }
                        className={`${inputClass} font-mono`}
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                        Location
                      </label>
                      <input
                        type="text"
                        value={form.location}
                        onChange={(e) =>
                          setForm({ ...form, location: e.target.value })
                        }
                        placeholder="Seattle, WA"
                        className={inputClass}
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                        Postal Code
                      </label>
                      <input
                        type="text"
                        value={form.postalCode}
                        onChange={(e) =>
                          setForm({ ...form, postalCode: e.target.value })
                        }
                        placeholder="98109"
                        className={`${inputClass} font-mono`}
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                        Address
                      </label>
                      <input
                        type="text"
                        value={form.address}
                        onChange={(e) =>
                          setForm({ ...form, address: e.target.value })
                        }
                        placeholder="Street address & suite"
                        className={inputClass}
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                        Timezone
                      </label>
                      <select
                        value={form.timezone}
                        onChange={(e) =>
                          setForm({ ...form, timezone: e.target.value })
                        }
                        className={inputClass}
                      >
                        {TIMEZONE_OPTIONS.map((tz) => (
                          <option key={tz} value={tz}>
                            {tz}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                      Responsibility Summary
                    </label>
                    <textarea
                      rows={3}
                      value={form.bio}
                      onChange={(e) => setForm({ ...form, bio: e.target.value })}
                      className="w-full p-3 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-slate-900 dark:focus:border-slate-400 resize-y"
                    />
                  </div>

                  <div className="space-y-3 pt-2 border-t border-slate-100 dark:border-slate-800">
                    <div className="flex items-center justify-between gap-3">
                      <div>
                        <span className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                          Profile URLs
                        </span>
                        <span className="text-[11px] text-slate-500 dark:text-slate-400">
                          Add links to your LinkedIn, portfolio, GitHub, or personal website.
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={addProfileUrlRow}
                        className="inline-flex items-center gap-1.5 h-8 px-3 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
                      >
                        <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Add Profile URL</span>
                      </button>
                    </div>

                    {form.profileUrls.length === 0 ? (
                      <p className="text-xs text-slate-400 dark:text-slate-500">
                        No profile URLs added yet.
                      </p>
                    ) : (
                      <div className="space-y-2">
                        {form.profileUrls.map((item) => (
                          <div
                            key={item.id}
                            className="grid grid-cols-1 sm:grid-cols-[150px_1fr_auto] gap-2 items-center"
                          >
                            <input
                              type="text"
                              value={item.label}
                              onChange={(e) =>
                                setForm({
                                  ...form,
                                  profileUrls: form.profileUrls.map((row) =>
                                    row.id === item.id
                                      ? { ...row, label: e.target.value }
                                      : row
                                  ),
                                })
                              }
                              placeholder="Label (e.g. LinkedIn)"
                              aria-label="Profile URL label"
                              className={inputClass}
                            />
                            <div className="relative flex items-center">
                              <Link2
                                className="h-3.5 w-3.5 text-slate-400 absolute left-3 pointer-events-none"
                                aria-hidden="true"
                              />
                              <input
                                type="url"
                                value={item.url}
                                onChange={(e) =>
                                  setForm({
                                    ...form,
                                    profileUrls: form.profileUrls.map((row) =>
                                      row.id === item.id
                                        ? { ...row, url: e.target.value }
                                        : row
                                    ),
                                  })
                                }
                                placeholder="https://..."
                                aria-label="Profile URL address"
                                className={`${inputClass} pl-8 font-mono`}
                              />
                            </div>
                            <button
                              type="button"
                              onClick={() =>
                                setForm({
                                  ...form,
                                  profileUrls: form.profileUrls.filter(
                                    (row) => row.id !== item.id
                                  ),
                                })
                              }
                              aria-label="Remove profile URL"
                              className="h-10 w-10 inline-flex items-center justify-center rounded-lg text-slate-400 hover:text-red-600 dark:hover:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40"
                            >
                              <Trash2 className="h-4 w-4" aria-hidden="true" />
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>

                <div className="px-6 py-4 bg-slate-50/70 dark:bg-slate-800/40 flex flex-wrap items-center justify-between gap-3 rounded-b-xl">
                  <span className="text-xs text-slate-500 dark:text-slate-400">
                    {dirtyByTab.profile
                      ? 'You have unsaved profile changes.'
                      : 'All profile fields are up to date.'}
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={!dirtyByTab.profile || saving}
                      onClick={handleDiscardProfile}
                      className="px-4 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-40 whitespace-nowrap"
                    >
                      Discard
                    </button>
                    <button
                      type="submit"
                      disabled={!dirtyByTab.profile || saving}
                      className="btn-brand-primary px-4 py-2 text-xs font-medium rounded-lg disabled:opacity-40 whitespace-nowrap"
                    >
                      {saving ? 'Saving...' : 'Save'}
                    </button>
                  </div>
                </div>
              </form>
            </>
          )}

          {/* 2. BRAND ASSETS */}
          {activeTab === 'brand-assets' && brandForm && workspaceSettings && (() => {
            const primaryContrast = getContrastRatioWithWhite(brandForm.primaryColor);
            const accentContrast = getContrastRatioWithWhite(brandForm.accentColor);
            const validLinks = brandForm.socialLinks.filter((s) =>
              isValidHttpUrl(s.url)
            );
            const websiteLink =
              brandForm.socialLinks.find(
                (s) => s.platform.toLowerCase() === 'website' && isValidHttpUrl(s.url)
              ) ?? validLinks[0];
            const displayDomain = websiteLink
              ? extractHostname(websiteLink.url)
              : '';
            const safePrimary = /^#[0-9a-fA-F]{6}$/.test(brandForm.primaryColor)
              ? brandForm.primaryColor
              : '#0f172a';
            const safeAccent = /^#[0-9a-fA-F]{6}$/.test(brandForm.accentColor)
              ? brandForm.accentColor
              : '#2563eb';
            const companyInitials = getInitials(
              brandForm.companyDisplayName || 'LO'
            );

            return (
              <div className="space-y-6">
                {/* Brand Identity Header Card (mirrors Profile tab header) */}
                <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6">
                  <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-5">
                    <div className="flex items-center gap-4 min-w-0">
                      <div className="h-16 w-16 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 overflow-hidden shrink-0 flex items-center justify-center">
                        {brandForm.logoDataUrl ? (
                          <img
                            src={brandForm.logoDataUrl}
                            alt={`${brandForm.companyDisplayName || 'Company'} logo`}
                            className="h-full w-full object-contain p-1.5"
                          />
                        ) : (
                          <span
                            className="h-full w-full flex items-center justify-center text-base font-semibold text-white"
                            style={{ backgroundColor: safePrimary }}
                          >
                            {companyInitials}
                          </span>
                        )}
                      </div>
                      <div className="min-w-0">
                        <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100 truncate">
                          {brandForm.companyDisplayName || 'Unnamed Organization'}
                        </h2>
                        <p className="mt-0.5 text-sm text-slate-600 dark:text-slate-400 flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                          <span>Brand Workspace</span>
                          {displayDomain && (
                            <>
                              <span aria-hidden="true" className="text-slate-400 dark:text-slate-600">
                                ·
                              </span>
                              <span className="font-mono text-xs text-slate-600 dark:text-slate-300">
                                {displayDomain}
                              </span>
                            </>
                          )}
                          <span aria-hidden="true" className="text-slate-400 dark:text-slate-600">
                            ·
                          </span>
                          <span className="tabular-nums">
                            {validLinks.length}{' '}
                            {validLinks.length === 1 ? 'link' : 'links'}
                          </span>
                        </p>
                        <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                          <span className="inline-flex items-center gap-1.5">
                            <span
                              className="h-3 w-3 rounded border border-black/10 dark:border-white/15 shrink-0"
                              style={{ backgroundColor: safePrimary }}
                              aria-hidden="true"
                            />
                            <span>{safePrimary.toLowerCase()}</span>
                          </span>
                          <span className="inline-flex items-center gap-1.5">
                            <span
                              className="h-3 w-3 rounded border border-black/10 dark:border-white/15 shrink-0"
                              style={{ backgroundColor: safeAccent }}
                              aria-hidden="true"
                            />
                            <span>{safeAccent.toLowerCase()}</span>
                          </span>
                          {workspaceSettings.brandAssets.updatedAt && (
                            <span className="font-sans">
                              Last saved{' '}
                              <span className="font-mono">
                                {workspaceSettings.brandAssets.updatedAt}
                              </span>
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <input
                        ref={brandLogoInputRef}
                        type="file"
                        accept="image/*"
                        onChange={handleBrandImageUpload}
                        className="sr-only"
                      />
                      <button
                        type="button"
                        onClick={() => brandLogoInputRef.current?.click()}
                        className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
                      >
                        <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>
                          {brandForm.logoDataUrl ? 'Replace Logo' : 'Upload Logo'}
                        </span>
                      </button>
                      {brandForm.logoDataUrl && (
                        <button
                          type="button"
                          onClick={() =>
                            setBrandForm({ ...brandForm, logoDataUrl: '' })
                          }
                          className="px-3 py-2 text-xs font-medium rounded-lg text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 transition-colors whitespace-nowrap"
                        >
                          Remove
                        </button>
                      )}
                    </div>
                  </div>
                </section>

                {/* Two-column SaaS Layout: Main Form + Live Preview */}
                <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_312px] gap-6 items-start">
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      void persistBrandAssets();
                    }}
                    className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 divide-y divide-slate-200 dark:divide-slate-800"
                  >
                    {/* Section 1: Organization Identity */}
                    <div className="p-6 space-y-5">
                      <div>
                        <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                          Identity & Messaging
                        </h3>
                        <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                          Configure how your organization appears across workspace headers, browser tabs, and outbound emails.
                        </p>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                        <div className="sm:col-span-2">
                          <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                            Company Name
                          </label>
                          <input
                            type="text"
                            required
                            value={brandForm.companyDisplayName}
                            onChange={(e) =>
                              setBrandForm({
                                ...brandForm,
                                companyDisplayName: e.target.value,
                              })
                            }
                            placeholder="Acme Operations"
                            className={inputClass}
                          />
                        </div>

                        <div className="sm:col-span-2">
                          <span className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                            Browser Favicon
                          </span>
                          <input
                            ref={brandFaviconInputRef}
                            type="file"
                            accept="image/png,image/svg+xml,image/x-icon,image/jpeg,image/webp"
                            onChange={handleBrandFaviconUpload}
                            className="sr-only"
                          />
                          <div className="flex flex-wrap items-center gap-3">
                            {brandForm.faviconDataUrl ? (
                              <img
                                src={brandForm.faviconDataUrl}
                                alt="Browser favicon"
                                className="h-10 w-10 rounded-lg border border-slate-200 dark:border-slate-700 object-contain bg-slate-50 dark:bg-slate-950 p-1"
                              />
                            ) : (
                              <div className="h-10 w-10 rounded-lg border border-dashed border-slate-300 dark:border-slate-700 flex items-center justify-center text-[10px] font-mono text-slate-400">
                                ICO
                              </div>
                            )}
                            <button
                              type="button"
                              onClick={() => brandFaviconInputRef.current?.click()}
                              className="inline-flex items-center gap-1.5 h-9 px-3 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
                            >
                              <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>
                                {brandForm.faviconDataUrl
                                  ? 'Replace Favicon'
                                  : 'Upload Favicon'}
                              </span>
                            </button>
                            {brandForm.faviconDataUrl && (
                              <button
                                type="button"
                                onClick={() =>
                                  setBrandForm({ ...brandForm, faviconDataUrl: '' })
                                }
                                className="h-9 px-2.5 text-xs font-medium rounded-lg text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 whitespace-nowrap"
                              >
                                Remove
                              </button>
                            )}
                            <span className="text-xs text-slate-500 dark:text-slate-400">
                              32 × 32 or 64 × 64 px (PNG, SVG, or ICO, max 150 KB).
                            </span>
                          </div>
                        </div>

                        <div className="sm:col-span-2">
                          <div className="flex items-center justify-between gap-2 mb-1.5">
                            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                              Email Footer Text
                            </label>
                            <span className="text-[11px] font-mono text-slate-400 dark:text-slate-500 tabular-nums">
                              {(brandForm.emailFooterText ?? '').length} / 200
                            </span>
                          </div>
                          <input
                            type="text"
                            maxLength={200}
                            value={brandForm.emailFooterText ?? ''}
                            onChange={(e) =>
                              setBrandForm({
                                ...brandForm,
                                emailFooterText: e.target.value,
                              })
                            }
                            placeholder="Company Name · City, State"
                            className={inputClass}
                          />
                        </div>
                      </div>
                    </div>

                    {/* Section 2: Brand Palette & Accessibility Contrast */}
                    <div className="p-6 space-y-5">
                      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                        <div>
                          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                            Color Palette
                          </h3>
                          <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                            Pick a primary and accent hex pair, or apply a preset palette below.
                          </p>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        {BRAND_COLOR_PRESETS.map((preset) => {
                          const isSelected =
                            brandForm.primaryColor.toLowerCase() === preset.primary &&
                            brandForm.accentColor.toLowerCase() === preset.accent;
                          return (
                            <button
                              key={preset.name}
                              type="button"
                              onClick={() =>
                                setBrandForm({
                                  ...brandForm,
                                  primaryColor: preset.primary,
                                  accentColor: preset.accent,
                                })
                              }
                              className={`inline-flex items-center gap-2 h-8 px-2.5 rounded-lg border text-xs font-medium transition-colors whitespace-nowrap ${
                                isSelected
                                  ? 'border-slate-900 dark:border-slate-200 bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-slate-100'
                                  : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-600 dark:text-slate-300 hover:border-slate-300 dark:hover:border-slate-600 hover:text-slate-900 dark:hover:text-slate-100'
                              }`}
                            >
                              <span className="inline-flex items-center -space-x-1" aria-hidden="true">
                                <span
                                  className="h-3.5 w-3.5 rounded-full border border-white dark:border-slate-900"
                                  style={{ backgroundColor: preset.primary }}
                                />
                                <span
                                  className="h-3.5 w-3.5 rounded-full border border-white dark:border-slate-900"
                                  style={{ backgroundColor: preset.accent }}
                                />
                              </span>
                              <span>{preset.name}</span>
                            </button>
                          );
                        })}
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                        <div>
                          <div className="flex items-center justify-between gap-2 mb-1.5">
                            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                              Primary Brand Color
                            </label>
                            {primaryContrast && (
                              <span
                                className={`text-[11px] font-mono tabular-nums ${
                                  primaryContrast.label === 'Low'
                                    ? 'text-amber-600 dark:text-amber-400'
                                    : 'text-emerald-700 dark:text-emerald-400'
                                }`}
                              >
                                {primaryContrast.ratio.toFixed(1)}:1 ·{' '}
                                {primaryContrast.label}
                              </span>
                            )}
                          </div>
                          <div className="flex items-center gap-2.5">
                            <input
                              type="color"
                              value={safePrimary}
                              onChange={(e) =>
                                setBrandForm({
                                  ...brandForm,
                                  primaryColor: e.target.value,
                                })
                              }
                              aria-label="Primary brand color"
                              className="h-10 w-12 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent cursor-pointer p-1 shrink-0"
                            />
                            <input
                              type="text"
                              value={brandForm.primaryColor}
                              onChange={(e) =>
                                setBrandForm({
                                  ...brandForm,
                                  primaryColor: e.target.value,
                                })
                              }
                              className={`${inputClass} font-mono`}
                            />
                          </div>
                        </div>

                        <div>
                          <div className="flex items-center justify-between gap-2 mb-1.5">
                            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                              Accent Color
                            </label>
                            {accentContrast && (
                              <span
                                className={`text-[11px] font-mono tabular-nums ${
                                  accentContrast.label === 'Low'
                                    ? 'text-amber-600 dark:text-amber-400'
                                    : 'text-emerald-700 dark:text-emerald-400'
                                }`}
                              >
                                {accentContrast.ratio.toFixed(1)}:1 ·{' '}
                                {accentContrast.label}
                              </span>
                            )}
                          </div>
                          <div className="flex items-center gap-2.5">
                            <input
                              type="color"
                              value={safeAccent}
                              onChange={(e) =>
                                setBrandForm({
                                  ...brandForm,
                                  accentColor: e.target.value,
                                })
                              }
                              aria-label="Accent color"
                              className="h-10 w-12 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent cursor-pointer p-1 shrink-0"
                            />
                            <input
                              type="text"
                              value={brandForm.accentColor}
                              onChange={(e) =>
                                setBrandForm({
                                  ...brandForm,
                                  accentColor: e.target.value,
                                })
                              }
                              className={`${inputClass} font-mono`}
                            />
                          </div>
                        </div>
                      </div>
                    </div>

                    {/* Section 3: Company URLs (Profile-URL-style flexible label + URL rows) */}
                    <div className="p-6 space-y-4">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div>
                          <div className="flex items-baseline gap-2">
                            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                              Company URLs
                            </h3>
                            <span className="text-[11px] font-mono text-slate-400 dark:text-slate-500 tabular-nums">
                              {brandForm.socialLinks.length} / 12
                            </span>
                          </div>
                          <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                            Add links to your website, LinkedIn, documentation, press kit, or social profiles.
                          </p>
                        </div>
                        <button
                          type="button"
                          disabled={brandForm.socialLinks.length >= 12}
                          onClick={() => addBrandSocialLink('Website')}
                          className="inline-flex items-center gap-1.5 h-8 px-3 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-40 whitespace-nowrap shrink-0"
                        >
                          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Add Company URL</span>
                        </button>
                      </div>

                      <datalist id="brand-link-suggestions">
                        {BRAND_LINK_SUGGESTIONS.map((label) => (
                          <option key={label} value={label} />
                        ))}
                      </datalist>

                      {brandForm.socialLinks.length === 0 ? (
                        <div className="space-y-3 py-2">
                          <p className="text-xs text-slate-500 dark:text-slate-400">
                            No company URLs added yet.
                          </p>
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-[11px] text-slate-400 dark:text-slate-500">
                              Quick add:
                            </span>
                            {['Website', 'LinkedIn', 'GitHub', 'Documentation'].map(
                              (preset) => (
                                <button
                                  key={preset}
                                  type="button"
                                  onClick={() => addBrandSocialLink(preset)}
                                  className="inline-flex items-center gap-1 h-7 px-2.5 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-slate-100 whitespace-nowrap"
                                >
                                  <Plus className="h-3 w-3" aria-hidden="true" />
                                  <span>{preset}</span>
                                </button>
                              )
                            )}
                          </div>
                        </div>
                      ) : (
                        <div className="space-y-2.5">
                          {brandForm.socialLinks.map((item) => {
                            const hasValidUrl = isValidHttpUrl(item.url);
                            const isCopied = copiedBrandLinkId === item.id;
                            return (
                              <div
                                key={item.id}
                                className="grid grid-cols-1 sm:grid-cols-[160px_1fr_auto] gap-2 items-center"
                              >
                                <input
                                  type="text"
                                  list="brand-link-suggestions"
                                  value={item.platform}
                                  maxLength={40}
                                  onChange={(e) =>
                                    setBrandForm({
                                      ...brandForm,
                                      socialLinks: brandForm.socialLinks.map((s) =>
                                        s.id === item.id
                                          ? { ...s, platform: e.target.value }
                                          : s
                                      ),
                                    })
                                  }
                                  placeholder="Label (e.g. LinkedIn)"
                                  aria-label="Company URL label"
                                  className={inputClass}
                                />
                                <div className="relative flex items-center">
                                  <Link2
                                    className="h-3.5 w-3.5 text-slate-400 absolute left-3 pointer-events-none"
                                    aria-hidden="true"
                                  />
                                  <input
                                    type="url"
                                    value={item.url}
                                    onChange={(e) =>
                                      setBrandForm({
                                        ...brandForm,
                                        socialLinks: brandForm.socialLinks.map(
                                          (s) =>
                                            s.id === item.id
                                              ? { ...s, url: e.target.value }
                                              : s
                                        ),
                                      })
                                    }
                                    placeholder="https://..."
                                    aria-label="Company URL address"
                                    className={`${inputClass} pl-8 font-mono`}
                                  />
                                </div>
                                <div className="flex items-center gap-0.5 justify-end">
                                  <button
                                    type="button"
                                    disabled={!item.url.trim()}
                                    onClick={() =>
                                      void handleCopyBrandLink(item.id, item.url)
                                    }
                                    title="Copy URL"
                                    aria-label="Copy company URL"
                                    className="h-9 w-9 inline-flex items-center justify-center rounded-lg text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-30"
                                  >
                                    {isCopied ? (
                                      <Check
                                        className="h-4 w-4 text-emerald-600 dark:text-emerald-400"
                                        aria-hidden="true"
                                      />
                                    ) : (
                                      <Copy className="h-4 w-4" aria-hidden="true" />
                                    )}
                                  </button>
                                  {hasValidUrl ? (
                                    <a
                                      href={item.url.trim()}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      title="Open URL"
                                      aria-label="Open company URL in new tab"
                                      className="h-9 w-9 inline-flex items-center justify-center rounded-lg text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800"
                                    >
                                      <ExternalLink
                                        className="h-4 w-4"
                                        aria-hidden="true"
                                      />
                                    </a>
                                  ) : (
                                    <span
                                      className="h-9 w-9 inline-flex items-center justify-center rounded-lg text-slate-300 dark:text-slate-700"
                                      aria-hidden="true"
                                    >
                                      <ExternalLink className="h-4 w-4" />
                                    </span>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setBrandForm({
                                        ...brandForm,
                                        socialLinks: brandForm.socialLinks.filter(
                                          (s) => s.id !== item.id
                                        ),
                                      })
                                    }
                                    title="Remove URL"
                                    aria-label="Remove company URL"
                                    className="h-9 w-9 inline-flex items-center justify-center rounded-lg text-slate-400 hover:text-red-600 dark:hover:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40"
                                  >
                                    <Trash2 className="h-4 w-4" aria-hidden="true" />
                                  </button>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>

                    {/* Footer Action Bar (matches Profile tab Discard + Save) */}
                    <div className="px-6 py-4 bg-slate-50/70 dark:bg-slate-800/40 flex flex-wrap items-center justify-between gap-3 rounded-b-xl">
                      <span className="text-xs text-slate-500 dark:text-slate-400">
                        {dirtyByTab['brand-assets']
                          ? 'You have unsaved brand asset changes.'
                          : 'Brand assets are up to date.'}
                      </span>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={!dirtyByTab['brand-assets'] || saving}
                          onClick={handleDiscardBrandAssets}
                          className="px-4 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-40 whitespace-nowrap"
                        >
                          Discard
                        </button>
                        <button
                          type="submit"
                          disabled={!dirtyByTab['brand-assets'] || saving}
                          className="btn-brand-primary px-4 py-2 text-xs font-medium rounded-lg disabled:opacity-40 whitespace-nowrap"
                        >
                          {saving ? 'Saving...' : 'Save'}
                        </button>
                      </div>
                    </div>
                  </form>

                  {/* Right Column: Live Brand Preview */}
                  <aside
                    aria-label="Live brand preview"
                    className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden xl:sticky xl:top-[88px]"
                  >
                    <div className="px-5 py-3.5 border-b border-slate-100 dark:border-slate-800">
                      <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                        Live Preview
                      </h3>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">
                        Updates automatically as you edit.
                      </p>
                    </div>

                    {/* Browser Tab Preview */}
                    <div className="px-5 pt-4 pb-3 border-b border-slate-100 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-950/60">
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 mb-2">
                        Browser tab
                      </p>
                      <div className="flex items-center gap-2 h-8 px-2.5 rounded-t-lg border border-b-0 border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 max-w-[230px]">
                        {brandForm.faviconDataUrl || brandForm.logoDataUrl ? (
                          <img
                            src={brandForm.faviconDataUrl || brandForm.logoDataUrl}
                            alt=""
                            className="h-3.5 w-3.5 object-contain shrink-0"
                          />
                        ) : (
                          <span
                            className="h-3.5 w-3.5 rounded-[3px] flex items-center justify-center text-[8px] font-bold text-white shrink-0"
                            style={{ backgroundColor: safePrimary }}
                            aria-hidden="true"
                          >
                            {companyInitials.slice(0, 1)}
                          </span>
                        )}
                        <span className="text-[11px] font-medium text-slate-700 dark:text-slate-200 truncate">
                          {brandForm.companyDisplayName || 'Workspace'}
                        </span>
                      </div>
                    </div>

                    {/* Outbound Email & Links Preview */}
                    <div className="p-5 space-y-4">
                      <div
                        className="h-1.5 w-full rounded-full"
                        style={{ backgroundColor: safePrimary }}
                        aria-hidden="true"
                      />
                      <div className="flex items-center gap-2.5">
                        {brandForm.logoDataUrl ? (
                          <img
                            src={brandForm.logoDataUrl}
                            alt=""
                            className="h-8 w-8 rounded-md border border-slate-200 dark:border-slate-700 object-contain p-0.5 bg-white dark:bg-slate-950 shrink-0"
                          />
                        ) : (
                          <span
                            className="h-8 w-8 rounded-md flex items-center justify-center text-xs font-semibold text-white shrink-0"
                            style={{ backgroundColor: safePrimary }}
                            aria-hidden="true"
                          >
                            {companyInitials}
                          </span>
                        )}
                        <div className="min-w-0">
                          <p className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                            {brandForm.companyDisplayName || 'Organization'}
                          </p>
                          <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate font-mono">
                            {displayDomain || 'workspace.example'}
                          </p>
                        </div>
                      </div>

                      <div className="space-y-1.5">
                        <p className="text-xs font-medium text-slate-800 dark:text-slate-200">
                          Quarterly Operations Summary
                        </p>
                        <p className="text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
                          Sample header and primary button preview using your saved brand palette.
                        </p>
                      </div>

                      <span
                        className="inline-flex items-center justify-center h-8 px-3.5 rounded-lg text-xs font-medium text-white"
                        style={{ backgroundColor: safeAccent }}
                      >
                        Open Workspace
                      </span>

                      <div className="pt-3 border-t border-slate-100 dark:border-slate-800 space-y-2">
                        {brandForm.emailFooterText?.trim() && (
                          <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-snug">
                            {brandForm.emailFooterText}
                          </p>
                        )}
                        {validLinks.length > 0 && (
                          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px]">
                            {validLinks.slice(0, 5).map((s) => (
                              <a
                                key={s.id}
                                href={s.url.trim()}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 font-medium hover:underline"
                                style={{ color: safeAccent }}
                              >
                                <Globe className="h-3 w-3 shrink-0" aria-hidden="true" />
                                <span>{s.platform || 'Link'}</span>
                              </a>
                            ))}
                            {validLinks.length > 5 && (
                              <span className="text-slate-400 dark:text-slate-500 tabular-nums">
                                +{validLinks.length - 5} more
                              </span>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  </aside>
                </div>
              </div>
            );
          })()}

          {/* 3. ACCOUNTS (Connected Gmail, Google Workspace, Outlook) */}
          {activeTab === 'accounts' && workspaceSettings && (
            <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
              <div className="p-6 border-b border-slate-200 dark:border-slate-800 space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                      Connected Accounts
                    </h2>
                    <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                      Manage Gmail, Google Workspace, and Outlook accounts connected to this application.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setAccountDrawerOpen(true)}
                    className="btn-brand-primary inline-flex items-center justify-center gap-1.5 h-10 px-4 text-xs font-medium rounded-lg whitespace-nowrap shrink-0 self-start sm:self-auto"
                  >
                    <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Add New</span>
                  </button>
                </div>

                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="relative flex-1 max-w-md">
                    <Search
                      className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                      aria-hidden="true"
                    />
                    <input
                      type="search"
                      value={accountQuery}
                      onChange={(e) => setAccountQuery(e.target.value)}
                      placeholder="Search Gmail, Workspace, or Outlook accounts..."
                      className={`${inputClass} pl-9`}
                    />
                  </div>
                  <div className="inline-flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg self-start sm:self-auto overflow-x-auto">
                    {(
                      ['All', 'Gmail', 'Google Workspace', 'Outlook'] as const
                    ).map((prov) => (
                      <button
                        key={prov}
                        type="button"
                        onClick={() => setAccountProviderFilter(prov)}
                        className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                          accountProviderFilter === prov
                            ? 'bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 shadow-xs'
                            : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-slate-100'
                        }`}
                      >
                        {prov}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {filteredEmailAccounts.length === 0 ? (
                <div className="p-10 text-center space-y-2">
                  <AtSign
                    className="h-8 w-8 mx-auto text-slate-300 dark:text-slate-700"
                    aria-hidden="true"
                  />
                  <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                    No matching email accounts
                  </p>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Connect a Gmail, Google Workspace, or Outlook mailbox using Add New above.
                  </p>
                </div>
              ) : (
                <div className="divide-y divide-slate-100 dark:divide-slate-800">
                  {filteredEmailAccounts.map((acc) => (
                    <div
                      key={acc.id}
                      className="px-6 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4 hover:bg-slate-50/60 dark:hover:bg-slate-800/30 transition-colors"
                    >
                      <div className="flex items-center gap-3.5 min-w-0">
                        <ProviderBadge provider={acc.provider} />
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-sm font-medium text-slate-900 dark:text-slate-100 truncate">
                              {acc.displayName}
                            </span>
                            <span className="text-xs text-slate-400 dark:text-slate-500">
                              · {acc.provider}
                            </span>
                          </div>
                          <p className="text-xs text-slate-600 dark:text-slate-300 truncate">
                            {acc.email}
                          </p>
                          <p className="text-[11px] text-slate-400 dark:text-slate-500 font-mono tabular-nums mt-0.5">
                            {acc.syncScope} · Last sync {acc.lastSyncAt}
                          </p>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <span
                          className={`text-xs font-medium mr-1 ${
                            acc.status === 'Connected'
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : acc.status === 'Paused'
                                ? 'text-slate-500 dark:text-slate-400'
                                : 'text-amber-700 dark:text-amber-400'
                          }`}
                        >
                          {acc.status}
                        </span>
                        <button
                          type="button"
                          onClick={async () => {
                            try {
                              setError(null);
                              const updated = await api.updateEmailAccount(acc.id, {
                                syncNow: true,
                              });
                              setWorkspaceSettings((prev) =>
                                prev
                                  ? {
                                      ...prev,
                                      connectedEmailAccounts:
                                        prev.connectedEmailAccounts.map((item) =>
                                          item.id === acc.id ? updated : item
                                        ),
                                    }
                                  : prev
                              );
                              showToast(`Synced ${acc.email}.`);
                            } catch (err) {
                              setError(
                                err instanceof Error
                                  ? err.message
                                  : 'Unable to sync account.'
                              );
                            }
                          }}
                          className="inline-flex items-center gap-1 h-8 px-2.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
                        >
                          <RefreshCw className="h-3 w-3" aria-hidden="true" />
                          <span>Sync</span>
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            try {
                              setError(null);
                              const nextStatus =
                                acc.status === 'Paused' ? 'Connected' : 'Paused';
                              const updated = await api.updateEmailAccount(acc.id, {
                                status: nextStatus,
                              });
                              setWorkspaceSettings((prev) =>
                                prev
                                  ? {
                                      ...prev,
                                      connectedEmailAccounts:
                                        prev.connectedEmailAccounts.map((item) =>
                                          item.id === acc.id ? updated : item
                                        ),
                                    }
                                  : prev
                              );
                              showToast(
                                `${acc.email} ${nextStatus === 'Connected' ? 'resumed' : 'paused'}.`
                              );
                            } catch (err) {
                              setError(
                                err instanceof Error
                                  ? err.message
                                  : 'Unable to update account status.'
                              );
                            }
                          }}
                          className="h-8 px-2.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
                        >
                          {acc.status === 'Paused' ? 'Resume' : 'Pause'}
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            try {
                              setError(null);
                              await api.deleteEmailAccount(acc.id);
                              setWorkspaceSettings((prev) =>
                                prev
                                  ? {
                                      ...prev,
                                      connectedEmailAccounts:
                                        prev.connectedEmailAccounts.filter(
                                          (item) => item.id !== acc.id
                                        ),
                                    }
                                  : prev
                              );
                              showToast(`Disconnected ${acc.email}.`);
                            } catch (err) {
                              setError(
                                err instanceof Error
                                  ? err.message
                                  : 'Unable to disconnect account.'
                              );
                            }
                          }}
                          aria-label={`Disconnect ${acc.email}`}
                          className="h-8 w-8 inline-flex items-center justify-center rounded-lg text-slate-400 hover:text-red-600 dark:hover:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40"
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>
          )}

          {/* 5. API & INTEGRATION */}
          {activeTab === 'api-tokens' && workspaceSettings && (
            <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-6">
              {/* Header: API & Integration + short description on left, search bar on right */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-5 border-b border-slate-100 dark:border-slate-800">
                <div className="min-w-0">
                  <div className="flex items-center gap-2.5 flex-wrap">
                    <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                      API &amp; Integration
                    </h2>
                    <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                      {connectedIntegrationsCount} of {INTEGRATION_CATALOG.length} active
                    </span>
                  </div>
                  <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                    Connect WordPress, Google Tag Manager, Make, and Zapier directly with your workspace.
                  </p>
                </div>

                <div className="relative w-full sm:w-72 shrink-0">
                  <Search
                    className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                    aria-hidden="true"
                  />
                  <input
                    type="search"
                    value={integrationQuery}
                    onChange={(e) => setIntegrationQuery(e.target.value)}
                    placeholder="Search integrations..."
                    aria-label="Search integrations"
                    className={`${inputClass} pl-9`}
                  />
                </div>
              </div>

              {/* Integration App Boxes: WordPress, Google Tag Manager, Make, Zapier */}
              {filteredIntegrations.length === 0 ? (
                <div className="py-10 text-center space-y-3">
                  <p className="text-sm text-slate-500 dark:text-slate-400">
                    No integrations match &ldquo;{integrationQuery}&rdquo;.
                  </p>
                  <button
                    type="button"
                    onClick={() => setIntegrationQuery('')}
                    className="px-4 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
                  >
                    Clear search
                  </button>
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  {filteredIntegrations.map((item) => {
                    const status = getIntegrationStatusBadge(item.id);
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => openIntegrationPanel(item)}
                        className="group relative text-left rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950/60 p-5 hover:border-slate-400 dark:hover:border-slate-600 hover:bg-slate-50/70 dark:hover:bg-slate-800/40 transition-all focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900 dark:focus-visible:outline-slate-200"
                      >
                        <div className="flex items-start justify-between gap-3">
                          <div className="flex items-center gap-3.5 min-w-0">
                            <IntegrationLogo appId={item.id} />
                            <div className="min-w-0">
                              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                                {item.name}
                              </h3>
                              <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400 truncate">
                                {item.category}
                              </p>
                            </div>
                          </div>
                          {status.connected ? (
                            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800 px-2.5 py-0.5 text-[10px] font-semibold text-emerald-700 dark:text-emerald-300 shrink-0">
                              <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                              <span>{status.label}</span>
                            </span>
                          ) : (
                            <div className="flex items-center gap-1.5 shrink-0 mt-1">
                              <span className="text-[11px] font-medium text-slate-400 dark:text-slate-500">
                                {status.label}
                              </span>
                              <ArrowRight
                                className="h-4 w-4 text-slate-300 dark:text-slate-600 group-hover:text-slate-700 dark:group-hover:text-slate-200 group-hover:translate-x-0.5 transition-all"
                                aria-hidden="true"
                              />
                            </div>
                          )}
                        </div>
                        <p className="mt-3 text-xs leading-relaxed text-slate-500 dark:text-slate-400 line-clamp-2">
                          {item.shortDesc}
                        </p>
                      </button>
                    );
                  })}
                </div>
              )}
            </section>
          )}

          {/* 6. CUSTOM EVENTS */}
          {activeTab === 'custom-events' && workspaceSettings && (
            <>
              <form
                onSubmit={(e) => void handleCreateCustomEvent(e)}
                className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4"
              >
                <div>
                  <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                    Custom Events
                  </h2>
                  <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                    Define custom workspace event schemas emitted to scripts and webhooks.
                  </p>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                      Event Name
                    </label>
                    <input
                      type="text"
                      required
                      value={eventName}
                      onChange={(e) => setEventName(e.target.value)}
                      placeholder="Lead Qualified"
                      className={inputClass}
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                      Event Key
                    </label>
                    <input
                      type="text"
                      required
                      value={eventKey}
                      onChange={(e) => setEventKey(e.target.value)}
                      placeholder="pipeline.lead_qualified"
                      className={`${inputClass} font-mono`}
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                      Category
                    </label>
                    <select
                      value={eventCategory}
                      onChange={(e) => setEventCategory(e.target.value)}
                      className={inputClass}
                    >
                      <option value="Pipeline">Pipeline</option>
                      <option value="Accounts">Accounts</option>
                      <option value="Store">Store</option>
                      <option value="Custom">Custom</option>
                    </select>
                  </div>
                </div>
                <div className="flex flex-col sm:flex-row gap-3">
                  <input
                    type="text"
                    value={eventDescription}
                    onChange={(e) => setEventDescription(e.target.value)}
                    placeholder="Optional description of when this event fires..."
                    aria-label="Event description"
                    className={inputClass}
                  />
                  <button
                    type="submit"
                    disabled={busyWorkspaceAction}
                    className="btn-brand-primary inline-flex items-center justify-center gap-1.5 h-10 px-4 text-xs font-medium rounded-lg disabled:opacity-40 whitespace-nowrap shrink-0"
                  >
                    <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Add Event</span>
                  </button>
                </div>
              </form>

              <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 divide-y divide-slate-100 dark:divide-slate-800">
                {workspaceSettings.customEvents.map((evt) => (
                  <div
                    key={evt.id}
                    className="px-6 py-4 flex items-center justify-between gap-4"
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-sm font-medium text-slate-900 dark:text-slate-100">
                          {evt.name}
                        </span>
                        <code className="font-mono text-[11px] px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
                          {evt.key}
                        </code>
                        <span className="text-[11px] text-slate-400 dark:text-slate-500">
                          {evt.category}
                        </span>
                      </div>
                      {evt.description && (
                        <p className="text-xs text-slate-500 dark:text-slate-400">
                          {evt.description}
                        </p>
                      )}
                    </div>
                    <div className="flex items-center gap-3 shrink-0">
                      <label className="inline-flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={evt.enabled}
                          onChange={async (e) => {
                            try {
                              setError(null);
                              const updated = await api.updateCustomEvent(
                                evt.id,
                                { enabled: e.target.checked }
                              );
                              setWorkspaceSettings((prev) =>
                                prev
                                  ? {
                                      ...prev,
                                      customEvents: prev.customEvents.map(
                                        (item) =>
                                          item.id === evt.id ? updated : item
                                      ),
                                    }
                                  : prev
                              );
                              showToast(
                                `Event "${evt.name}" ${updated.enabled ? 'enabled' : 'paused'}.`
                              );
                            } catch (err) {
                              setError(
                                err instanceof Error
                                  ? err.message
                                  : 'Unable to update custom event.'
                              );
                            }
                          }}
                          className="h-4 w-4 accent-slate-900 dark:accent-slate-100 rounded"
                        />
                        <span>{evt.enabled ? 'Enabled' : 'Paused'}</span>
                      </label>
                      <button
                        type="button"
                        onClick={async () => {
                          try {
                            setError(null);
                            await api.deleteCustomEvent(evt.id);
                            setWorkspaceSettings((prev) =>
                              prev
                                ? {
                                    ...prev,
                                    customEvents: prev.customEvents.filter(
                                      (item) => item.id !== evt.id
                                    ),
                                  }
                                : prev
                            );
                            showToast(`Removed event "${evt.name}".`);
                          } catch (err) {
                            setError(
                              err instanceof Error
                                ? err.message
                                : 'Unable to delete custom event.'
                            );
                          }
                        }}
                        aria-label={`Delete ${evt.name}`}
                        className="h-8 w-8 inline-flex items-center justify-center rounded-lg text-slate-400 hover:text-red-600 dark:hover:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                ))}
              </section>
            </>
          )}

          {/* 7. WEBHOOKS */}
          {activeTab === 'webhooks' && workspaceSettings && (
            <>
              <form
                onSubmit={(e) => void handleCreateWebhook(e)}
                className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4"
              >
                <div>
                  <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                    Webhooks
                  </h2>
                  <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                    Deliver real-time JSON event payloads to external HTTPS endpoints.
                  </p>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                      Endpoint Name
                    </label>
                    <input
                      type="text"
                      required
                      value={webhookName}
                      onChange={(e) => setWebhookName(e.target.value)}
                      placeholder="CRM Lead Sync"
                      className={inputClass}
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                      Payload URL
                    </label>
                    <input
                      type="url"
                      required
                      value={webhookUrl}
                      onChange={(e) => setWebhookUrl(e.target.value)}
                      placeholder="https://api.example.com/webhooks/ledgerops"
                      className={inputClass}
                    />
                  </div>
                </div>
                <div className="flex flex-col sm:flex-row gap-3">
                  <input
                    type="text"
                    value={webhookEventsInput}
                    onChange={(e) => setWebhookEventsInput(e.target.value)}
                    placeholder="Comma-separated event keys (e.g. pipeline.deal_stage_changed)"
                    aria-label="Subscribed webhook events"
                    className={`${inputClass} font-mono`}
                  />
                  <button
                    type="submit"
                    disabled={busyWorkspaceAction}
                    className="btn-brand-primary inline-flex items-center justify-center gap-1.5 h-10 px-4 text-xs font-medium rounded-lg disabled:opacity-40 whitespace-nowrap shrink-0"
                  >
                    <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Add Webhook</span>
                  </button>
                </div>
              </form>

              <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 divide-y divide-slate-100 dark:divide-slate-800">
                {workspaceSettings.webhooks.map((wh) => (
                  <div
                    key={wh.id}
                    className="px-6 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-sm font-medium text-slate-900 dark:text-slate-100">
                          {wh.name}
                        </span>
                        <span className="font-mono text-[11px] text-slate-400 dark:text-slate-500">
                          {wh.secretMask}
                        </span>
                      </div>
                      <p className="font-mono text-xs text-slate-600 dark:text-slate-300 truncate">
                        {wh.url}
                      </p>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">
                        Events: {wh.events.join(', ')}
                      </p>
                    </div>
                    <div className="flex items-center gap-3 shrink-0">
                      <label className="inline-flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={wh.active}
                          onChange={async (e) => {
                            try {
                              setError(null);
                              const updated = await api.updateWebhook(wh.id, {
                                active: e.target.checked,
                              });
                              setWorkspaceSettings((prev) =>
                                prev
                                  ? {
                                      ...prev,
                                      webhooks: prev.webhooks.map((item) =>
                                        item.id === wh.id ? updated : item
                                      ),
                                    }
                                  : prev
                              );
                              showToast(
                                `Webhook "${wh.name}" ${updated.active ? 'activated' : 'disabled'}.`
                              );
                            } catch (err) {
                              setError(
                                err instanceof Error
                                  ? err.message
                                  : 'Unable to update webhook.'
                              );
                            }
                          }}
                          className="h-4 w-4 accent-slate-900 dark:accent-slate-100 rounded"
                        />
                        <span>{wh.active ? 'Active' : 'Disabled'}</span>
                      </label>
                      <button
                        type="button"
                        onClick={async () => {
                          try {
                            setError(null);
                            await api.deleteWebhook(wh.id);
                            setWorkspaceSettings((prev) =>
                              prev
                                ? {
                                    ...prev,
                                    webhooks: prev.webhooks.filter(
                                      (item) => item.id !== wh.id
                                    ),
                                  }
                                : prev
                            );
                            showToast(`Removed webhook "${wh.name}".`);
                          } catch (err) {
                            setError(
                              err instanceof Error
                                ? err.message
                                : 'Unable to delete webhook.'
                            );
                          }
                        }}
                        aria-label={`Delete ${wh.name}`}
                        className="h-8 w-8 inline-flex items-center justify-center rounded-lg text-slate-400 hover:text-red-600 dark:hover:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                ))}
              </section>
            </>
          )}

          {/* 8. CONNECTED STORES */}
          {activeTab === 'connected-stores' && storeForm && workspaceSettings && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void persistConnectedStore(false);
              }}
              className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 divide-y divide-slate-200 dark:divide-slate-800"
            >
              <div className="p-6 space-y-5">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                      Connected Stores
                    </h2>
                    <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                      Configure storefront synchronization for orders and inventory pipelines.
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <span
                      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border text-xs font-medium ${
                        storeForm.connected
                          ? 'border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300'
                          : 'border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      <span
                        className={`h-1.5 w-1.5 rounded-full ${
                          storeForm.connected ? 'bg-emerald-500' : 'bg-slate-400'
                        }`}
                      />
                      {storeForm.connected ? 'Connected' : 'Disconnected'}
                    </span>
                    <button
                      type="button"
                      disabled={saving || !storeForm.connected}
                      onClick={() => void persistConnectedStore(true)}
                      className="inline-flex items-center gap-1.5 h-8 px-3 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-40 whitespace-nowrap"
                    >
                      <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Sync Now</span>
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                      Commerce Platform
                    </label>
                    <select
                      value={storeForm.provider}
                      onChange={(e) =>
                        setStoreForm({
                          ...storeForm,
                          provider: e.target.value as ConnectedStoreSettings['provider'],
                        })
                      }
                      className={inputClass}
                    >
                      <option value="Shopify">Shopify</option>
                      <option value="WooCommerce">WooCommerce</option>
                      <option value="Stripe Commerce">Stripe Commerce</option>
                      <option value="Custom Storefront">Custom Storefront</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                      Store Name
                    </label>
                    <input
                      type="text"
                      required
                      value={storeForm.storeName}
                      onChange={(e) =>
                        setStoreForm({ ...storeForm, storeName: e.target.value })
                      }
                      className={inputClass}
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                      Store Domain
                    </label>
                    <input
                      type="text"
                      required
                      value={storeForm.storeDomain}
                      onChange={(e) =>
                        setStoreForm({
                          ...storeForm,
                          storeDomain: e.target.value,
                        })
                      }
                      className={`${inputClass} font-mono`}
                    />
                  </div>
                </div>

                <div className="divide-y divide-slate-100 dark:divide-slate-800">
                  <label className="py-3 flex items-center justify-between gap-4 cursor-pointer">
                    <div>
                      <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                        Store Connection Enabled
                      </p>
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        Last synced {workspaceSettings.connectedStore.lastSyncedAt}
                      </p>
                    </div>
                    <input
                      type="checkbox"
                      checked={storeForm.connected}
                      onChange={(e) =>
                        setStoreForm({
                          ...storeForm,
                          connected: e.target.checked,
                        })
                      }
                      className="h-4 w-4 accent-slate-900 dark:accent-slate-100 rounded"
                    />
                  </label>
                  <label className="py-3 flex items-center justify-between gap-4 cursor-pointer">
                    <div>
                      <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                        Sync Orders to Pipeline
                      </p>
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        Automatically record storefront orders in the Orders pipeline sheet.
                      </p>
                    </div>
                    <input
                      type="checkbox"
                      checked={storeForm.syncOrders}
                      onChange={(e) =>
                        setStoreForm({
                          ...storeForm,
                          syncOrders: e.target.checked,
                        })
                      }
                      className="h-4 w-4 accent-slate-900 dark:accent-slate-100 rounded"
                    />
                  </label>
                  <label className="py-3 flex items-center justify-between gap-4 cursor-pointer">
                    <div>
                      <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                        Sync Inventory Thresholds
                      </p>
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        Keep SKU stock levels synchronized with operational accounts.
                      </p>
                    </div>
                    <input
                      type="checkbox"
                      checked={storeForm.syncInventory}
                      onChange={(e) =>
                        setStoreForm({
                          ...storeForm,
                          syncInventory: e.target.checked,
                        })
                      }
                      className="h-4 w-4 accent-slate-900 dark:accent-slate-100 rounded"
                    />
                  </label>
                </div>
              </div>

              <div className="px-6 py-4 bg-slate-50/70 dark:bg-slate-800/40 flex items-center justify-between gap-3 rounded-b-xl">
                <span className="text-xs text-slate-500 dark:text-slate-400">
                  {dirtyByTab['connected-stores']
                    ? 'You have unsaved store changes.'
                    : 'Connected store settings are up to date.'}
                </span>
                <button
                  type="submit"
                  disabled={!dirtyByTab['connected-stores'] || saving}
                  className="btn-brand-primary px-4 py-2 text-xs font-medium rounded-lg disabled:opacity-40 whitespace-nowrap"
                >
                  {saving ? 'Saving...' : 'Save'}
                </button>
              </div>
            </form>
          )}

          {/* 9. PRIVACY & SECURITY */}
          {activeTab === 'privacy-security' && (
            <>
              {/* Real Two-Factor Authentication Management Card */}
              <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-5">
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                  <div className="space-y-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                        Two-Factor Authentication
                      </h2>
                      <span
                        className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-semibold border ${
                          profile?.twoFactorEnabled
                            ? 'bg-emerald-50 dark:bg-emerald-950/50 border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300'
                            : 'bg-slate-100 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                        }`}
                      >
                        {profile?.twoFactorEnabled ? (
                          <>
                            <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                            <span>Enabled</span>
                          </>
                        ) : (
                          <span>Not enabled</span>
                        )}
                      </span>
                    </div>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Protect sign-ins with a 6-digit code from Google Authenticator, 1Password, or Authy (RFC 6238 TOTP).
                    </p>
                  </div>

                  {profile?.twoFactorEnabled ? (
                    <button
                      type="button"
                      onClick={() => {
                        setSelfDisableOpen((prev) => !prev);
                        setSelfTwoFactorOpen(false);
                        setSelfDisableError(null);
                      }}
                      className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium rounded-lg border border-red-200 dark:border-red-900/60 text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 transition-colors whitespace-nowrap self-start sm:self-auto"
                    >
                      <span>{selfDisableOpen ? 'Cancel' : 'Disable 2FA'}</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={selfTwoFactorLoading}
                      onClick={() => void handleStartSelfTwoFactorSetup()}
                      className="btn-brand-primary inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-lg disabled:opacity-50 whitespace-nowrap self-start sm:self-auto"
                    >
                      <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{selfTwoFactorOpen ? 'Regenerate QR' : 'Enable 2FA'}</span>
                    </button>
                  )}
                </div>

                {/* Inline Enrollment Flow */}
                {selfTwoFactorOpen && !profile?.twoFactorEnabled && (
                  <div className="pt-5 border-t border-slate-200 dark:border-slate-800 grid grid-cols-1 md:grid-cols-2 gap-6 items-start">
                    <div className="flex flex-col items-center text-center gap-3">
                      <div className="rounded-2xl bg-white border border-slate-200 p-3.5 flex items-center justify-center w-48 h-48">
                        {selfTwoFactorLoading ? (
                          <Loader2 className="h-6 w-6 animate-spin text-slate-400" />
                        ) : selfTwoFactorData?.qrDataUrl ? (
                          <img
                            src={selfTwoFactorData.qrDataUrl}
                            alt="Two-factor authentication QR code"
                            className="w-40 h-40 object-contain select-none"
                          />
                        ) : (
                          <span className="text-xs text-slate-400">QR unavailable</span>
                        )}
                      </div>
                      {selfTwoFactorData?.manualKey && (
                        <div className="w-full max-w-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 flex items-center justify-between gap-2 text-left">
                          <div className="min-w-0">
                            <span className="block text-[10px] uppercase tracking-wider text-slate-400">
                              Manual key
                            </span>
                            <span className="font-mono text-[11px] text-slate-700 dark:text-slate-200 truncate block">
                              {selfTwoFactorData.manualKey}
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              void navigator.clipboard.writeText(
                                selfTwoFactorData.manualKey.replace(/\s+/g, '')
                              );
                              setSelfTwoFactorCopied(true);
                              window.setTimeout(() => setSelfTwoFactorCopied(false), 1800);
                            }}
                            className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
                          >
                            {selfTwoFactorCopied ? (
                              <>
                                <Check className="h-3 w-3 text-emerald-600" />
                                <span>Copied</span>
                              </>
                            ) : (
                              <>
                                <Copy className="h-3 w-3" />
                                <span>Copy</span>
                              </>
                            )}
                          </button>
                        </div>
                      )}
                    </div>

                    <form onSubmit={(e) => void handleVerifySelfTwoFactor(e)} className="space-y-4">
                      <ol className="space-y-1.5 text-xs text-slate-600 dark:text-slate-300 list-decimal list-inside">
                        <li>Scan the QR code with your authenticator app (or enter the manual key).</li>
                        <li>Enter the 6-digit verification code shown in your app below.</li>
                      </ol>

                      {selfTwoFactorError && (
                        <div className="rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/30 px-3 py-2 text-xs text-red-700 dark:text-red-400">
                          {selfTwoFactorError}
                        </div>
                      )}

                      <div>
                        <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                          6-digit verification code
                        </label>
                        <input
                          type="text"
                          inputMode="numeric"
                          autoComplete="one-time-code"
                          maxLength={6}
                          placeholder="123456"
                          value={selfTwoFactorCode}
                          onChange={(e) =>
                            setSelfTwoFactorCode(e.target.value.replace(/\D/g, '').slice(0, 6))
                          }
                          className={`${inputClass} font-mono tracking-widest max-w-[200px]`}
                        />
                      </div>

                      <div className="flex items-center gap-2">
                        <button
                          type="submit"
                          disabled={
                            selfTwoFactorVerifying ||
                            !selfTwoFactorData ||
                            selfTwoFactorCode.length !== 6
                          }
                          className="btn-brand-primary px-4 py-2 text-xs font-semibold rounded-lg disabled:opacity-50"
                        >
                          {selfTwoFactorVerifying ? 'Verifying...' : 'Verify & Enable'}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setSelfTwoFactorOpen(false);
                            setSelfTwoFactorData(null);
                            setSelfTwoFactorCode('');
                            setSelfTwoFactorError(null);
                          }}
                          className="px-4 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
                        >
                          Cancel
                        </button>
                      </div>
                    </form>
                  </div>
                )}

                {/* Disable 2FA confirmation (requires password or OTP) */}
                {selfDisableOpen && profile?.twoFactorEnabled && (
                  <form
                    onSubmit={(e) => void handleDisableSelfTwoFactor(e)}
                    className="pt-5 border-t border-slate-200 dark:border-slate-800 space-y-4 max-w-md"
                  >
                    <p className="text-xs text-slate-600 dark:text-slate-300">
                      Confirm your identity with either your current password or a 6-digit authenticator code to turn off two-factor authentication.
                    </p>
                    {selfDisableError && (
                      <div className="rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/30 px-3 py-2 text-xs text-red-700 dark:text-red-400">
                        {selfDisableError}
                      </div>
                    )}
                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                        Current Password
                      </label>
                      <input
                        type="password"
                        value={selfDisablePassword}
                        onChange={(e) => setSelfDisablePassword(e.target.value)}
                        className={inputClass}
                        placeholder="Enter current password"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                        Or 6-digit Authenticator Code
                      </label>
                      <input
                        type="text"
                        inputMode="numeric"
                        maxLength={6}
                        value={selfDisableCode}
                        onChange={(e) =>
                          setSelfDisableCode(e.target.value.replace(/\D/g, '').slice(0, 6))
                        }
                        className={`${inputClass} font-mono tracking-widest max-w-[200px]`}
                        placeholder="123456"
                      />
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="submit"
                        disabled={selfDisableLoading}
                        className="rounded-lg bg-red-600 hover:bg-red-700 text-white px-4 py-2 text-xs font-semibold disabled:opacity-50"
                      >
                        {selfDisableLoading ? 'Disabling...' : 'Confirm Disable'}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setSelfDisableOpen(false);
                          setSelfDisablePassword('');
                          setSelfDisableCode('');
                          setSelfDisableError(null);
                        }}
                        className="px-4 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
                      >
                        Cancel
                      </button>
                    </div>
                  </form>
                )}
              </section>

              <form
                onSubmit={(e) => void handleSubmit(e)}
                className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 divide-y divide-slate-200 dark:divide-slate-800"
              >
                <div className="p-6 space-y-4">
                  <div>
                    <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                      Privacy &amp; Security Alerts
                    </h2>
                    <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                      Configure administrative security alert preferences.
                    </p>
                  </div>

                  <div className="divide-y divide-slate-100 dark:divide-slate-800">
                    <label className="py-3 flex items-center justify-between gap-4 cursor-pointer">
                      <div>
                        <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                          Account Security Alerts
                        </p>
                        <p className="text-xs text-slate-500 dark:text-slate-400">
                          Notify when administrator permissions or credentials are modified.
                        </p>
                      </div>
                      <input
                        type="checkbox"
                        checked={form.securityAlerts}
                        onChange={(e) =>
                          setForm({
                            ...form,
                            securityAlerts: e.target.checked,
                          })
                        }
                        className="h-4 w-4 accent-slate-900 dark:accent-slate-100 rounded"
                      />
                    </label>
                  </div>
                </div>

                <div className="px-6 py-4 bg-slate-50/70 dark:bg-slate-800/40 flex items-center justify-between gap-3 rounded-b-xl">
                  <span className="text-xs text-slate-500 dark:text-slate-400">
                    {dirtyByTab['privacy-security']
                      ? 'You have unsaved security settings.'
                      : 'Security settings are up to date.'}
                  </span>
                  <button
                    type="submit"
                    disabled={!dirtyByTab['privacy-security'] || saving}
                    className="btn-brand-primary px-4 py-2 text-xs font-medium rounded-lg disabled:opacity-40 whitespace-nowrap"
                  >
                    {saving ? 'Saving...' : 'Save'}
                  </button>
                </div>
              </form>

              <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6">
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                  <div>
                    <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                      Password & Credentials
                    </h2>
                    <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                      Update your account sign-in password. Minimum 8 characters required.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setShowPasswordForm((prev) => !prev);
                      setPasswordError(null);
                    }}
                    className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap self-start sm:self-auto"
                  >
                    <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{showPasswordForm ? 'Close' : 'Change Password'}</span>
                  </button>
                </div>

                {showPasswordForm && (
                  <form
                    onSubmit={(e) => void handlePasswordSubmit(e)}
                    className="mt-5 pt-5 border-t border-slate-200 dark:border-slate-800 space-y-4 max-w-md"
                  >
                    {passwordError && (
                      <p className="text-xs font-medium text-red-700 dark:text-red-400">
                        {passwordError}
                      </p>
                    )}
                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                        Current Password
                      </label>
                      <input
                        type="password"
                        required
                        value={currentPassword}
                        onChange={(e) => setCurrentPassword(e.target.value)}
                        className={inputClass}
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                        New Password
                      </label>
                      <input
                        type="password"
                        required
                        minLength={8}
                        value={newPassword}
                        onChange={(e) => setNewPassword(e.target.value)}
                        className={inputClass}
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                        Confirm New Password
                      </label>
                      <input
                        type="password"
                        required
                        minLength={8}
                        value={confirmPassword}
                        onChange={(e) => setConfirmPassword(e.target.value)}
                        className={inputClass}
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={updatingPassword}
                      className="btn-brand-primary px-4 py-2 text-xs font-medium rounded-lg disabled:opacity-50 whitespace-nowrap"
                    >
                      {updatingPassword ? 'Updating...' : 'Update Password'}
                    </button>
                  </form>
                )}
              </section>
            </>
          )}

          {/* 10. GENERAL SETTINGS */}
          {activeTab === 'general-settings' && generalForm && workspaceSettings && (
            <div className="space-y-6">
              <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6">
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                  <div>
                    <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                      Console Appearance
                    </h2>
                    <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                      Switch between light and dark theme across all management dashboards.
                    </p>
                  </div>
                  <div
                    role="group"
                    aria-label="Console color theme"
                    className="inline-flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg self-start sm:self-auto"
                  >
                    <button
                      type="button"
                      onClick={() => {
                        onChangeTheme('light');
                        showToast('Switched to light theme.');
                      }}
                      aria-pressed={theme === 'light'}
                      className={`inline-flex items-center gap-2 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                        theme === 'light'
                          ? 'bg-white text-slate-900 shadow-xs'
                          : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-slate-100'
                      }`}
                    >
                      <Sun className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Light</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        onChangeTheme('dark');
                        showToast('Switched to dark theme.');
                      }}
                      aria-pressed={theme === 'dark'}
                      className={`inline-flex items-center gap-2 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                        theme === 'dark'
                          ? 'bg-slate-950 text-slate-100 shadow-xs'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                      }`}
                    >
                      <Moon className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Dark</span>
                    </button>
                  </div>
                </div>
              </section>

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void persistGeneralSettings();
                }}
                className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 divide-y divide-slate-200 dark:divide-slate-800"
              >
                <div className="p-6 space-y-5">
                  <div className="flex items-start justify-between gap-4">
                    <div>
                      <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                        General Settings
                      </h2>
                      <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                        Configure workspace naming, support contact, currency, date format, and notifications.
                      </p>
                    </div>
                    <span className="font-mono text-[11px] text-slate-400 dark:text-slate-500 tabular-nums shrink-0">
                      Updated {workspaceSettings.general.updatedAt}
                    </span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                        Workspace Name
                      </label>
                      <input
                        type="text"
                        required
                        value={generalForm.workspaceName}
                        onChange={(e) =>
                          setGeneralForm({
                            ...generalForm,
                            workspaceName: e.target.value,
                          })
                        }
                        className={inputClass}
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                        Support Email
                      </label>
                      <input
                        type="email"
                        required
                        value={generalForm.supportEmail}
                        onChange={(e) =>
                          setGeneralForm({
                            ...generalForm,
                            supportEmail: e.target.value,
                          })
                        }
                        className={inputClass}
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                        Default Currency
                      </label>
                      <select
                        value={generalForm.defaultCurrency}
                        onChange={(e) =>
                          setGeneralForm({
                            ...generalForm,
                            defaultCurrency: e.target.value as WorkspaceGeneralSettings['defaultCurrency'],
                          })
                        }
                        className={inputClass}
                      >
                        <option value="USD">USD ($)</option>
                        <option value="EUR">EUR (€)</option>
                        <option value="GBP">GBP (£)</option>
                        <option value="CAD">CAD ($)</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                        Date Format
                      </label>
                      <select
                        value={generalForm.dateFormat}
                        onChange={(e) =>
                          setGeneralForm({
                            ...generalForm,
                            dateFormat: e.target.value as WorkspaceGeneralSettings['dateFormat'],
                          })
                        }
                        className={inputClass}
                      >
                        <option value="YYYY-MM-DD">YYYY-MM-DD</option>
                        <option value="MM/DD/YYYY">MM/DD/YYYY</option>
                        <option value="DD/MM/YYYY">DD/MM/YYYY</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                        Fiscal Year Start
                      </label>
                      <select
                        value={generalForm.fiscalYearStart}
                        onChange={(e) =>
                          setGeneralForm({
                            ...generalForm,
                            fiscalYearStart: e.target.value as WorkspaceGeneralSettings['fiscalYearStart'],
                          })
                        }
                        className={inputClass}
                      >
                        <option value="January">January</option>
                        <option value="April">April</option>
                        <option value="July">July</option>
                        <option value="October">October</option>
                      </select>
                    </div>
                  </div>

                  <div className="pt-2 border-t border-slate-100 dark:border-slate-800">
                    <label className="py-2 flex items-center justify-between gap-4 cursor-pointer">
                      <div>
                        <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                          Daily Operations Digest
                        </p>
                        <p className="text-xs text-slate-500 dark:text-slate-400">
                          Receive a daily summary of pipeline activity and operational alerts.
                        </p>
                      </div>
                      <input
                        type="checkbox"
                        checked={form.emailDigest}
                        onChange={(e) =>
                          setForm({ ...form, emailDigest: e.target.checked })
                        }
                        className="h-4 w-4 accent-slate-900 dark:accent-slate-100 rounded"
                      />
                    </label>
                  </div>
                </div>

                <div className="px-6 py-4 bg-slate-50/70 dark:bg-slate-800/40 flex items-center justify-between gap-3 rounded-b-xl">
                  <span className="text-xs text-slate-500 dark:text-slate-400">
                    {dirtyByTab['general-settings']
                      ? 'You have unsaved general settings.'
                      : 'General settings are up to date.'}
                  </span>
                  <button
                    type="submit"
                    disabled={!dirtyByTab['general-settings'] || saving}
                    className="btn-brand-primary px-4 py-2 text-xs font-medium rounded-lg disabled:opacity-40 whitespace-nowrap"
                  >
                    {saving ? 'Saving...' : 'Save'}
                  </button>
                </div>
              </form>
            </div>
          )}
        </div>
      </div>
    </div>

      {/* SLIDE-LEFT DRAWER: Edit / Add User (expands further left when 2FA setup opens) */}
      <SlideOverDrawer
        open={userDrawerOpen}
        title={editingUserId ? 'Edit user' : 'Add user'}
        subtitle="Manage user identity, contact details, role assignment, password, status, and 2FA security."
        widthClass={twoFactorSetupOpen ? 'max-w-[1020px]' : 'max-w-[560px]'}
        onClose={() => {
          setTwoFactorSetupOpen(false);
          setUserDrawerOpen(false);
        }}
      >
        <div className="min-h-full flex flex-col lg:flex-row">
          <form
            onSubmit={(e) => void handleSaveUserDrawer(e)}
            className="flex-1 min-w-0 flex flex-col justify-between"
          >
            <div className="flex-1 px-7 py-5 flex flex-col justify-between gap-4">
              {userDrawerError && (
                <div className="rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/30 px-3.5 py-2.5 text-xs text-red-700 dark:text-red-400">
                  {userDrawerError}
                </div>
              )}

              {/* Identity & Contact */}
              <div className="space-y-3.5">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                      Name
                    </label>
                    <input
                      type="text"
                      required
                      value={userFormName}
                      onChange={(e) => setUserFormName(e.target.value)}
                      placeholder="Lily"
                      className={drawerInputClass}
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                      Surname
                    </label>
                    <input
                      type="text"
                      required
                      value={userFormSurname}
                      onChange={(e) => setUserFormSurname(e.target.value)}
                      placeholder="David"
                      className={drawerInputClass}
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                    Email Address
                  </label>
                  <input
                    type="email"
                    required
                    value={userFormEmail}
                    onChange={(e) => setUserFormEmail(e.target.value)}
                    placeholder="name@company.com"
                    className={drawerInputClass}
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                      Phone Number
                    </label>
                    <input
                      type="tel"
                      value={userFormPhone}
                      onChange={(e) => setUserFormPhone(e.target.value)}
                      placeholder="+1 (415) 555-0192"
                      className={`${drawerInputClass} font-mono`}
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                      Role
                    </label>
                    <select
                      value={userFormRole}
                      onChange={(e) =>
                        setUserFormRole(e.target.value as WorkspaceUserRole)
                      }
                      className={drawerInputClass}
                    >
                      {USER_ROLES.map((r) => (
                        <option key={r} value={r}>
                          {r}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              </div>

              {/* Credentials */}
              <div className="pt-3.5 border-t border-slate-100 dark:border-slate-800/80">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                      Password
                    </label>
                    <input
                      type="password"
                      value={userFormPassword}
                      onChange={(e) => setUserFormPassword(e.target.value)}
                      placeholder={
                        editingUserId ? 'Optional new password' : 'Set password'
                      }
                      className={drawerInputClass}
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                      Confirm Password
                    </label>
                    <input
                      type="password"
                      value={userFormConfirmPassword}
                      onChange={(e) => setUserFormConfirmPassword(e.target.value)}
                      placeholder="Confirm password"
                      className={drawerInputClass}
                    />
                  </div>
                </div>
              </div>

              {/* Account Status & Security */}
              <div className="pt-3.5 border-t border-slate-100 dark:border-slate-800/80 space-y-3">
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/30 px-4 py-3 flex items-center justify-between gap-4">
                  <div className="min-w-0">
                    <span className="block text-xs font-semibold text-slate-900 dark:text-slate-100">
                      Status
                    </span>
                    <p className="mt-0.5 text-[11px] leading-snug text-slate-500 dark:text-slate-400">
                      Control whether this user can sign in and access workspace tools.
                    </p>
                  </div>
                  <div
                    role="group"
                    aria-label="User status"
                    className="inline-flex items-center gap-1 p-1 bg-slate-200/70 dark:bg-slate-800 rounded-lg shrink-0"
                  >
                    <button
                      type="button"
                      onClick={() => setUserFormEnabled(true)}
                      className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-all whitespace-nowrap ${
                        userFormEnabled
                          ? 'bg-emerald-600 text-white shadow-xs'
                          : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                      }`}
                    >
                      Enabled
                    </button>
                    <button
                      type="button"
                      onClick={() => setUserFormEnabled(false)}
                      className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-all whitespace-nowrap ${
                        !userFormEnabled
                          ? 'bg-slate-800 dark:bg-slate-950 text-white shadow-xs'
                          : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                      }`}
                    >
                      Disabled
                    </button>
                  </div>
                </div>

                {/* Per-user Two-Factor Authentication (2FA) */}
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 px-4 py-3.5 flex items-center justify-between gap-4">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <p className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                        Two-factor authentication (2FA)
                      </p>
                      {userFormTwoFactor && (
                        <span className="inline-flex items-center gap-1 rounded-md bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700 dark:text-emerald-300">
                          <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                          <span>Connected</span>
                        </span>
                      )}
                    </div>
                    <p className="mt-0.5 text-[11px] leading-snug text-slate-500 dark:text-slate-400">
                      Secure this account via one-time passcode from Google Authenticator.
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={userFormTwoFactor || twoFactorSetupOpen}
                    aria-label="Toggle user two-factor authentication"
                    disabled={busyWorkspaceAction}
                    onClick={() => void handleToggleUserTwoFactor()}
                    className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 transition-colors duration-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900 ${
                      userFormTwoFactor || twoFactorSetupOpen
                        ? 'bg-emerald-600 border-emerald-600'
                        : 'bg-slate-200 dark:bg-slate-700 border-slate-300 dark:border-slate-600'
                    }`}
                  >
                    <span
                      className={`pointer-events-none inline-block h-4.5 w-4.5 transform rounded-full bg-white shadow transition-transform duration-200 mt-0.25 ${
                        userFormTwoFactor || twoFactorSetupOpen
                          ? 'translate-x-5'
                          : 'translate-x-0.5'
                      }`}
                    />
                  </button>
                </div>
              </div>
            </div>

            <div className="px-7 py-3.5 border-t border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 flex items-center justify-between gap-3 shrink-0">
              {editingUserId ? (
                <button
                  type="button"
                  disabled={busyWorkspaceAction}
                  onClick={async () => {
                    try {
                      setError(null);
                      await api.deleteWorkspaceUser(editingUserId);
                      setWorkspaceSettings((prev) =>
                        prev
                          ? {
                              ...prev,
                              users: prev.users.filter(
                                (item) => item.id !== editingUserId
                              ),
                            }
                          : prev
                      );
                      clearTwoFactorCloseTimer();
                      setTwoFactorSetupOpen(false);
                      setUserDrawerOpen(false);
                      showToast('User removed.');
                    } catch (err) {
                      setUserDrawerError(
                        err instanceof Error ? err.message : 'Unable to delete user.'
                      );
                    }
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 whitespace-nowrap"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Delete</span>
                </button>
              ) : (
                <span />
              )}

              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => {
                    clearTwoFactorCloseTimer();
                    setTwoFactorSetupOpen(false);
                    setUserDrawerOpen(false);
                  }}
                  className="px-4 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busyWorkspaceAction}
                  className="btn-brand-primary px-5 py-2 text-xs font-semibold rounded-lg disabled:opacity-50 whitespace-nowrap"
                >
                  {busyWorkspaceAction ? 'Saving...' : 'Save'}
                </button>
              </div>
            </div>
          </form>

          {/* Animated Two-Step Google Authenticator Right Side Panel */}
          <div
            aria-hidden={!twoFactorSetupOpen}
            className={`shrink-0 overflow-hidden transition-[width,max-height,opacity] duration-[460ms] ease-[cubic-bezier(0.16,1,0.3,1)] ${
              twoFactorSetupOpen
                ? 'w-full lg:w-[460px] max-h-[760px] lg:max-h-none opacity-100 pointer-events-auto'
                : 'w-full lg:w-0 max-h-0 lg:max-h-none opacity-0 pointer-events-none'
            }`}
          >
            <div className="w-full lg:w-[460px] h-full border-t lg:border-t-0 lg:border-l border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/40 flex flex-col justify-between">
              {/* Right-Side Step Header */}
              <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3 shrink-0">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-500">
                      {twoFactorStep === 'scan'
                        ? 'Step 1 of 2'
                        : twoFactorStep === 'verify'
                          ? 'Step 2 of 2'
                          : 'Verified'}
                    </span>
                  </div>
                  <h4 className="mt-0.5 text-sm font-semibold text-slate-900 dark:text-slate-100">
                    {twoFactorStep === 'scan'
                      ? 'Scan QR Code with Google Authenticator'
                      : twoFactorStep === 'verify'
                        ? 'Enter Verification Code'
                        : 'Authenticator Connected'}
                  </h4>
                </div>
                <button
                  type="button"
                  disabled={!twoFactorSetupOpen}
                  onClick={() => {
                    clearTwoFactorCloseTimer();
                    setTwoFactorSetupOpen(false);
                  }}
                  aria-label="Close 2FA setup panel"
                  className="h-7 w-7 inline-flex items-center justify-center rounded-md text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-200/60 dark:hover:bg-slate-800 shrink-0"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>

              {/* STEP 1: Real QR Code + Step 1 Instructions + Next Button */}
              {twoFactorStep === 'scan' && (
                <>
                  <div className="flex-1 px-6 py-5 flex flex-col justify-between gap-4">
                    <div className="flex flex-col items-center text-center space-y-3">
                      <div className="rounded-2xl bg-white border border-slate-200 shadow-xs p-3.5 flex items-center justify-center w-48 h-48">
                        {loadingTwoFactorSetup ? (
                          <div className="flex flex-col items-center gap-2 text-slate-400">
                            <Loader2 className="h-6 w-6 animate-spin" />
                            <span className="text-[11px]">Generating QR...</span>
                          </div>
                        ) : twoFactorSetupData?.qrDataUrl ? (
                          <img
                            src={twoFactorSetupData.qrDataUrl}
                            alt="Google Authenticator setup QR code"
                            className="w-40 h-40 object-contain select-none"
                          />
                        ) : (
                          <span className="text-xs text-slate-400">
                            QR unavailable
                          </span>
                        )}
                      </div>
                      {twoFactorSetupData?.accountLabel && (
                        <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                          Account:{' '}
                          <span className="text-slate-800 dark:text-slate-200">
                            {twoFactorSetupData.accountLabel}
                          </span>
                        </p>
                      )}
                    </div>

                    {twoFactorError && (
                      <div className="rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/30 px-3.5 py-2.5 text-xs text-red-700 dark:text-red-400 flex items-start gap-2">
                        <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                        <span>{twoFactorError}</span>
                      </div>
                    )}

                    <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-2.5 text-xs">
                      <p className="font-semibold text-slate-900 dark:text-slate-100">
                        Step 1: Link your authenticator app
                      </p>
                      <ol className="space-y-1.5 text-[11px] leading-relaxed text-slate-600 dark:text-slate-300 list-decimal list-inside">
                        <li>
                          Open{' '}
                          <span className="font-medium text-slate-900 dark:text-slate-100">
                            Google Authenticator
                          </span>{' '}
                          on your phone.
                        </li>
                        <li>
                          Tap the <span className="font-semibold">+</span> icon and
                          select{' '}
                          <span className="font-medium text-slate-900 dark:text-slate-100">
                            Scan a QR code
                          </span>
                          .
                        </li>
                        <li>
                          Point your camera at the QR code above, then click{' '}
                          <span className="font-medium text-slate-900 dark:text-slate-100">
                            Next
                          </span>{' '}
                          below.
                        </li>
                      </ol>

                      {twoFactorSetupData?.manualKey && (
                        <div className="pt-2.5 mt-2.5 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <span className="block text-[10px] uppercase tracking-wider text-slate-400">
                              Manual setup key
                            </span>
                            <span className="font-mono text-[11px] text-slate-700 dark:text-slate-200 truncate block">
                              {twoFactorSetupData.manualKey}
                            </span>
                          </div>
                          <button
                            type="button"
                            disabled={!twoFactorSetupOpen}
                            onClick={() => {
                              if (!twoFactorSetupData?.manualKey) return;
                              void navigator.clipboard.writeText(
                                twoFactorSetupData.manualKey.replace(/\s+/g, '')
                              );
                              setTwoFactorCopiedKey(true);
                              window.setTimeout(
                                () => setTwoFactorCopiedKey(false),
                                1800
                              );
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-medium rounded-md border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 shrink-0"
                          >
                            {twoFactorCopiedKey ? (
                              <>
                                <Check className="h-3 w-3 text-emerald-600" />
                                <span>Copied</span>
                              </>
                            ) : (
                              <>
                                <Copy className="h-3 w-3" />
                                <span>Copy</span>
                              </>
                            )}
                          </button>
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="px-6 py-3.5 border-t border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-800/40 flex items-center justify-end gap-2.5 shrink-0">
                    <button
                      type="button"
                      disabled={!twoFactorSetupOpen}
                      onClick={() => {
                        clearTwoFactorCloseTimer();
                        setTwoFactorSetupOpen(false);
                      }}
                      className="px-4 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={
                        !twoFactorSetupOpen ||
                        loadingTwoFactorSetup ||
                        !twoFactorSetupData
                      }
                      onClick={handleGoToVerifyStep}
                      className="btn-brand-primary inline-flex items-center gap-1.5 px-5 py-2 text-xs font-semibold rounded-lg disabled:opacity-50 whitespace-nowrap"
                    >
                      <span>Next</span>
                      <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>
                </>
              )}

              {/* STEP 2: 6-Digit Google Authenticator Code Verification */}
              {twoFactorStep === 'verify' && (
                <form
                  onSubmit={(e) => void handleVerifyTwoFactorCode(e)}
                  className="flex-1 flex flex-col justify-between"
                >
                  <div className="px-6 py-6 space-y-6">
                    <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 flex items-start gap-3">
                      <div className="h-9 w-9 rounded-lg bg-slate-100 dark:bg-slate-800 flex items-center justify-center text-slate-700 dark:text-slate-200 shrink-0">
                        <Smartphone className="h-4.5 w-4.5" aria-hidden="true" />
                      </div>
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                          Enter the 6-digit code
                        </p>
                        <p className="mt-1 text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
                          Open Google Authenticator and enter the current 6-digit
                          passcode for{' '}
                          <span className="font-medium text-slate-800 dark:text-slate-200">
                            {twoFactorSetupData?.accountLabel || 'this account'}
                          </span>
                          .
                        </p>
                      </div>
                    </div>

                    <div className="space-y-3">
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 text-center">
                        6-Digit Authentication Code
                      </label>
                      <div
                        className="flex items-center justify-center gap-2.5"
                        role="group"
                        aria-label="6-digit verification code"
                      >
                        {twoFactorOtpDigits.map((digit, idx) => (
                          <input
                            key={idx}
                            ref={(el) => {
                              twoFactorOtpRefs.current[idx] = el;
                            }}
                            type="text"
                            inputMode="numeric"
                            autoComplete={idx === 0 ? 'one-time-code' : 'off'}
                            maxLength={6}
                            disabled={!twoFactorSetupOpen || verifyingTwoFactor}
                            value={digit}
                            onChange={(e) =>
                              handleOtpDigitChange(idx, e.target.value)
                            }
                            onKeyDown={(e) => handleOtpKeyDown(idx, e)}
                            aria-label={`Verification code digit ${idx + 1}`}
                            className={`w-11 h-12 text-center text-lg font-mono font-semibold rounded-xl border bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 transition-all focus:outline-none ${
                              twoFactorError
                                ? 'border-red-400 dark:border-red-500 focus:border-red-600 focus:ring-2 focus:ring-red-500/15'
                                : 'border-slate-200 dark:border-slate-700 focus:border-slate-900 dark:focus:border-slate-300 focus:ring-2 focus:ring-slate-900/10 dark:focus:ring-slate-100/10'
                            }`}
                          />
                        ))}
                      </div>

                      {twoFactorError && (
                        <div
                          role="alert"
                          className="rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 px-3.5 py-2.5 text-xs text-red-700 dark:text-red-300 flex items-start gap-2"
                        >
                          <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                          <span>{twoFactorError}</span>
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="px-6 py-3.5 border-t border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-800/40 flex items-center justify-between gap-2.5 shrink-0">
                    <button
                      type="button"
                      disabled={!twoFactorSetupOpen || verifyingTwoFactor}
                      onClick={() => {
                        setTwoFactorError(null);
                        setTwoFactorStep('scan');
                      }}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
                    >
                      <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Back</span>
                    </button>
                    <button
                      type="submit"
                      disabled={verifyingTwoFactor || !twoFactorSetupOpen}
                      className="btn-brand-primary inline-flex items-center gap-1.5 px-5 py-2 text-xs font-semibold rounded-lg disabled:opacity-50 whitespace-nowrap"
                    >
                      {verifyingTwoFactor && (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      )}
                      <span>
                        {verifyingTwoFactor ? 'Verifying...' : 'Verify & Connect'}
                      </span>
                    </button>
                  </div>
                </form>
              )}

              {/* STEP 3: Connected Confirmation with Icon before Right Panel Auto-Closes */}
              {twoFactorStep === 'connected' && (
                <div className="flex-1 px-6 py-10 flex flex-col items-center justify-center text-center space-y-4">
                  <div className="h-16 w-16 rounded-2xl bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800 flex items-center justify-center text-emerald-600 dark:text-emerald-400 shadow-xs">
                    <CheckCircle2 className="h-8 w-8" aria-hidden="true" />
                  </div>
                  <div className="space-y-1.5 max-w-xs">
                    <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 dark:bg-emerald-950/80 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">
                      <ShieldCheck className="h-3 w-3" aria-hidden="true" />
                      <span>Connected</span>
                    </span>
                    <h5 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                      Google Authenticator Connected
                    </h5>
                    <p className="text-xs leading-relaxed text-slate-500 dark:text-slate-400">
                      Verification succeeded. Two-factor authentication is now
                      active for this account.
                    </p>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      </SlideOverDrawer>

      {/* SLIDE-LEFT DRAWER: Connect Gmail / Workspace / Outlook Account */}
      <SlideOverDrawer
        open={accountDrawerOpen}
        title="Connect Email Account"
        subtitle="Link a Gmail, Google Workspace, or Outlook account to this application."
        onClose={() => setAccountDrawerOpen(false)}
      >
        <form
          onSubmit={(e) => void handleConnectEmailAccount(e)}
          className="flex flex-col min-h-full justify-between"
        >
          <div className="px-7 py-6 space-y-5">
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                Provider
              </label>
              <select
                value={newAccountProvider}
                onChange={(e) =>
                  setNewAccountProvider(e.target.value as EmailAccountProvider)
                }
                className={drawerInputClass}
              >
                <option value="Gmail">Gmail</option>
                <option value="Google Workspace">Google Workspace</option>
                <option value="Outlook">Outlook</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                Account Label
              </label>
              <input
                type="text"
                required
                value={newAccountName}
                onChange={(e) => setNewAccountName(e.target.value)}
                placeholder="Outbound Sales Desk"
                className={drawerInputClass}
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                Email Address
              </label>
              <input
                type="email"
                required
                value={newAccountEmail}
                onChange={(e) => setNewAccountEmail(e.target.value)}
                placeholder="team@company.com"
                className={drawerInputClass}
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                Sync Scope
              </label>
              <select
                value={newAccountScope}
                onChange={(e) => setNewAccountScope(e.target.value)}
                className={drawerInputClass}
              >
                <option value="Inbox & Sent">Inbox & Sent</option>
                <option value="All Mail & Calendar">All Mail & Calendar</option>
                <option value="Outbound Only">Outbound Only</option>
              </select>
            </div>
          </div>

          <div className="px-7 py-3.5 border-t border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 flex items-center justify-end gap-2.5 shrink-0">
            <button
              type="button"
              onClick={() => setAccountDrawerOpen(false)}
              className="px-4 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busyWorkspaceAction}
              className="btn-brand-primary px-5 py-2 text-xs font-semibold rounded-lg disabled:opacity-50 whitespace-nowrap"
            >
              {busyWorkspaceAction ? 'Connecting...' : 'Connect Account'}
            </button>
          </div>
        </form>
      </SlideOverDrawer>

      {/* SLIDE-LEFT DRAWER: Dedicated Provider Integration Panel */}
      <SlideOverDrawer
        open={Boolean(selectedIntegrationItem)}
        title={
          selectedIntegrationItem
            ? `${selectedIntegrationItem.name} Integration`
            : 'Configure Integration'
        }
        subtitle={selectedIntegrationItem?.panelDesc}
        onClose={() => setSelectedIntegrationId(null)}
        widthClass="max-w-[620px]"
      >
        {selectedIntegrationItem && (
          <IntegrationDrawerContent
            provider={selectedIntegrationItem.id}
            overview={integrationOverview}
            onRefresh={refreshIntegrationsOverview}
          />
        )}
      </SlideOverDrawer>

      {/* Offboard Employee Modal */}
      {offboardTargetUser && (
        <div
          className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-[1px]"
          role="dialog"
          aria-modal="true"
          aria-labelledby="offboard-modal-title"
          onClick={(e) => {
            if (e.target === e.currentTarget && !offboardingUser) {
              setOffboardTargetUser(null);
            }
          }}
        >
          <form
            onSubmit={(e) => void handleConfirmOffboardUser(e)}
            className="w-full max-w-md rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xl overflow-hidden"
          >
            <div className="flex items-start justify-between gap-3 border-b border-slate-200 dark:border-slate-800 px-5 py-4">
              <div className="flex items-center gap-2.5">
                <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-red-100 dark:bg-red-950/50 text-red-600 dark:text-red-400">
                  <UserX className="h-4 w-4" aria-hidden="true" />
                </div>
                <div>
                  <h3
                    id="offboard-modal-title"
                    className="text-sm font-semibold text-slate-900 dark:text-slate-100"
                  >
                    Offboard Employee
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {offboardTargetUser.name} ({offboardTargetUser.email})
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={offboardingUser}
                onClick={() => setOffboardTargetUser(null)}
                aria-label="Close offboard modal"
                className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="px-5 py-4 space-y-4 text-xs">
              <div className="rounded-xl border border-amber-200 dark:border-amber-900/50 bg-amber-50/70 dark:bg-amber-950/20 px-3.5 py-2.5 text-amber-900 dark:text-amber-200 leading-relaxed">
                This immediately disables sign-in and revokes all active sessions. All created
                pipelines, leads, campaign history, and performance metrics are permanently
                preserved under this employee&apos;s ID.
              </div>

              <label className="block space-y-1.5">
                <span className="font-semibold text-slate-700 dark:text-slate-200">
                  Reassign shared pipelines &amp; Gmail accounts (optional)
                </span>
                <select
                  value={offboardReassignId}
                  onChange={(e) => setOffboardReassignId(e.target.value)}
                  className={drawerInputClass}
                >
                  <option value="">Just remove access (keep unassigned)</option>
                  {(workspaceSettings?.users ?? [])
                    .filter((u) => u.enabled && u.id !== offboardTargetUser.id)
                    .map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.name} {u.surname} ({u.email}) — {u.role}
                      </option>
                    ))}
                </select>
              </label>

              <label className="block space-y-1.5">
                <span className="font-semibold text-slate-700 dark:text-slate-200">
                  Reason / handoff note (optional)
                </span>
                <input
                  type="text"
                  maxLength={300}
                  value={offboardReason}
                  onChange={(e) => setOffboardReason(e.target.value)}
                  placeholder="e.g. Left company — transferred campaigns to Sales Lead"
                  className={drawerInputClass}
                />
              </label>
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 px-5 py-3">
              <button
                type="button"
                disabled={offboardingUser}
                onClick={() => setOffboardTargetUser(null)}
                className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={offboardingUser}
                className="rounded-lg bg-red-600 hover:bg-red-700 text-white px-4 py-2 text-xs font-semibold disabled:opacity-50"
              >
                {offboardingUser ? 'Offboarding...' : 'Disable & Revoke Access'}
              </button>
            </div>
          </form>
        </div>
      )}
    </>
  );
}
