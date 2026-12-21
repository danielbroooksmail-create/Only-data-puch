import { useEffect, useState } from 'react';
import { Lock, Globe, Users, X, Check } from 'lucide-react';
import { api } from '../api/client.ts';
import type {
  PipelineAccessLevel,
  PipelineSheetSummary,
} from '../types/management.ts';
import { showToast } from '../utils/toast.ts';
import { useScrollLock } from '../utils/useScrollLock.ts';

interface DirectoryUser {
  id: string;
  name: string;
  email: string;
  role: string;
}

interface PipelineAccessModalProps {
  pipeline: PipelineSheetSummary;
  canManage: boolean;
  onClose: () => void;
  onUpdated: (updated: PipelineSheetSummary) => void;
}

function formatDate(iso?: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function PipelineAccessModal({
  pipeline,
  canManage,
  onClose,
  onUpdated,
}: PipelineAccessModalProps) {
  useScrollLock(true);
  const [accessLevel, setAccessLevel] = useState<PipelineAccessLevel>(
    pipeline.accessLevel ?? 'Company-wide'
  );
  const [assignedIds, setAssignedIds] = useState<string[]>(
    pipeline.assignedUserIds ?? []
  );
  const [directory, setDirectory] = useState<DirectoryUser[]>([]);
  const [loadingDir, setLoadingDir] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoadingDir(true);
    api
      .getUserDirectory()
      .then((res) => {
        if (active) setDirectory(res.users);
      })
      .catch(() => {
        if (active) setDirectory([]);
      })
      .finally(() => {
        if (active) setLoadingDir(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const toggleUser = (userId: string) => {
    setAssignedIds((prev) =>
      prev.includes(userId) ? prev.filter((id) => id !== userId) : [...prev, userId]
    );
  };

  const handleSave = async () => {
    setSaving(true);
    setError(null);
    try {
      const updated = await api.updatePipelineAccess(pipeline.id, {
        accessLevel,
        assignedUserIds: accessLevel === 'Shared' ? assignedIds : [],
      });
      onUpdated({
        ...pipeline,
        accessLevel: updated.accessLevel,
        accessPermission: updated.accessPermission,
        assignedUserIds: updated.assignedUserIds,
        assignedUsers: updated.assignedUsers,
        updatedAt: updated.updatedAt,
      });
      showToast('Pipeline access settings updated.');
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update access settings.');
    } finally {
      setSaving(false);
    }
  };

  const assignedNames =
    (pipeline.assignedUsers ?? []).map((u) => u.name || u.email).join(', ') || 'None';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4 backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="pipeline-access-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-xl rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-800 px-5 py-4">
          <div>
            <h2
              id="pipeline-access-modal-title"
              className="text-sm font-semibold text-slate-900 dark:text-slate-100"
            >
              Pipeline Details &amp; Access
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">{pipeline.name}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close pipeline access modal"
            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="max-h-[72vh] overflow-y-auto px-5 py-4 space-y-5">
          {/* Exact 10 requested pipeline fields */}
          <dl className="grid grid-cols-1 sm:grid-cols-2 gap-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/40 p-3.5 text-xs">
            <div>
              <dt className="text-slate-500 dark:text-slate-400">Pipeline name</dt>
              <dd className="mt-0.5 font-medium text-slate-900 dark:text-slate-100">{pipeline.name}</dd>
            </div>
            <div>
              <dt className="text-slate-500 dark:text-slate-400">Pipeline ID</dt>
              <dd className="mt-0.5 font-mono text-slate-800 dark:text-slate-200">{pipeline.id}</dd>
            </div>
            <div>
              <dt className="text-slate-500 dark:text-slate-400">Created by employee name</dt>
              <dd className="mt-0.5 font-medium text-slate-900 dark:text-slate-100">
                {pipeline.createdByName || 'Workspace Owner'}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500 dark:text-slate-400">Creator user ID</dt>
              <dd className="mt-0.5 font-mono text-slate-800 dark:text-slate-200">
                {pipeline.createdByUserId || '—'}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500 dark:text-slate-400">Creation date</dt>
              <dd className="mt-0.5 text-slate-800 dark:text-slate-200">{formatDate(pipeline.createdAt)}</dd>
            </div>
            <div>
              <dt className="text-slate-500 dark:text-slate-400">Last modified date</dt>
              <dd className="mt-0.5 text-slate-800 dark:text-slate-200">{formatDate(pipeline.updatedAt)}</dd>
            </div>
            <div>
              <dt className="text-slate-500 dark:text-slate-400">Access level</dt>
              <dd className="mt-0.5 font-semibold text-slate-900 dark:text-slate-100">
                {pipeline.accessLevel ?? 'Company-wide'}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500 dark:text-slate-400">Access permissions</dt>
              <dd className="mt-0.5 text-slate-800 dark:text-slate-200">
                {pipeline.accessPermission || 'All authorized employees'}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500 dark:text-slate-400">Assigned users</dt>
              <dd className="mt-0.5 text-slate-800 dark:text-slate-200">{assignedNames}</dd>
            </div>
            <div>
              <dt className="text-slate-500 dark:text-slate-400">Assigned user IDs</dt>
              <dd className="mt-0.5 font-mono text-slate-800 dark:text-slate-200 break-all">
                {(pipeline.assignedUserIds ?? []).length > 0
                  ? (pipeline.assignedUserIds ?? []).join(', ')
                  : '—'}
              </dd>
            </div>
          </dl>

          {canManage ? (
            <div className="space-y-4">
              <div>
                <p className="text-xs font-semibold text-slate-900 dark:text-slate-100 mb-2">
                  Access level
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  {(
                    [
                      ['Private', Lock, 'Creator and owner/admin only.'],
                      ['Shared', Users, 'Creator, owner/admin and assigned employees.'],
                      ['Company-wide', Globe, 'All authorized employees can access it.'],
                    ] as const
                  ).map(([level, Icon, desc]) => {
                    const active = accessLevel === level;
                    return (
                      <button
                        key={level}
                        type="button"
                        onClick={() => setAccessLevel(level)}
                        className={`rounded-xl border p-3 text-left transition-colors ${
                          active
                            ? 'border-blue-600 bg-blue-50/70 dark:border-blue-500 dark:bg-blue-950/40'
                            : 'border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800/40'
                        }`}
                      >
                        <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-900 dark:text-slate-100">
                          <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>{level}</span>
                        </div>
                        <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400 leading-snug">
                          {desc}
                        </p>
                      </button>
                    );
                  })}
                </div>
              </div>

              {accessLevel === 'Shared' && (
                <div>
                  <p className="text-xs font-semibold text-slate-900 dark:text-slate-100 mb-2">
                    Assign employees ({assignedIds.length} selected)
                  </p>
                  {loadingDir ? (
                    <p className="text-xs text-slate-500">Loading employees...</p>
                  ) : directory.length === 0 ? (
                    <p className="text-xs text-slate-500">No active employees found.</p>
                  ) : (
                    <div className="max-h-48 overflow-y-auto rounded-xl border border-slate-200 dark:border-slate-800 divide-y divide-slate-100 dark:divide-slate-800">
                      {directory.map((emp) => {
                        const checked = assignedIds.includes(emp.id);
                        return (
                          <button
                            key={emp.id}
                            type="button"
                            onClick={() => toggleUser(emp.id)}
                            className="w-full flex items-center justify-between gap-3 px-3.5 py-2.5 text-left hover:bg-slate-50 dark:hover:bg-slate-800/40"
                          >
                            <div className="min-w-0">
                              <p className="text-xs font-medium text-slate-900 dark:text-slate-100 truncate">
                                {emp.name}
                              </p>
                              <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                                {emp.email} · {emp.role}
                              </p>
                            </div>
                            <span
                              className={`flex h-5 w-5 shrink-0 items-center justify-center rounded border ${
                                checked
                                  ? 'border-blue-600 bg-blue-600 text-white'
                                  : 'border-slate-300 dark:border-slate-600'
                              }`}
                            >
                              {checked && <Check className="h-3.5 w-3.5" aria-hidden="true" />}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {error && (
                <p className="rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/30 px-3 py-2 text-xs text-red-700 dark:text-red-300">
                  {error}
                </p>
              )}
            </div>
          ) : (
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Only the pipeline creator or an Admin can modify access level and assigned employees.
            </p>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-slate-200 dark:border-slate-800 px-5 py-3.5">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-slate-200 dark:border-slate-700 px-3.5 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
          >
            Close
          </button>
          {canManage && (
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleSave()}
              className="btn-brand-primary rounded-lg px-4 py-2 text-xs font-semibold disabled:opacity-50"
            >
              {saving ? 'Saving...' : 'Save access'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
