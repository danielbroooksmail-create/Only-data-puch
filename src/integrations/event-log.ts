import type {
  IntegrationAuditEntry,
  IntegrationProviderId,
  IntegrationStateStore,
  InternalIntegrationEvent,
} from './types.ts';

export function recordIntegrationEvent(
  store: IntegrationStateStore,
  event: InternalIntegrationEvent
): void {
  store.events = [event, ...store.events].slice(0, 120);
}

export function recordIntegrationAudit(
  store: IntegrationStateStore,
  entry: Omit<IntegrationAuditEntry, 'id' | 'timestamp'>
): IntegrationAuditEntry {
  const fullEntry: IntegrationAuditEntry = {
    id: `iaud_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    timestamp: new Date().toISOString(),
    ...entry,
  };
  store.auditLogs = [fullEntry, ...store.auditLogs].slice(0, 100);
  return fullEntry;
}
