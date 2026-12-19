import type { NodeTarget } from '../data/tools';

export interface NodeEndpoints {
  core: string;
  office: string;
  ocr: string;
}

export type NodeHealthState = 'standby' | 'waking' | 'nominal' | 'error';

export interface NodeHealthStatus {
  state: NodeHealthState;
  ramMb?: number;
  service?: string;
  checkedAt?: number;
  detail?: string;
}

const STORAGE_KEY = 'decktext_os_node_endpoints_v1';

const ENV_DEFAULTS: NodeEndpoints = {
  core:
    (import.meta.env.VITE_CORE_API_URL as string | undefined)?.trim() ||
    'http://127.0.0.1:8001',
  office:
    (import.meta.env.VITE_OFFICE_API_URL as string | undefined)?.trim() ||
    'http://127.0.0.1:8002',
  ocr:
    (import.meta.env.VITE_OCR_API_URL as string | undefined)?.trim() ||
    'http://127.0.0.1:8003',
};

export function getNodeEndpoints(): NodeEndpoints {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...ENV_DEFAULTS };
    const parsed = JSON.parse(raw) as Partial<NodeEndpoints>;
    return {
      core: (parsed.core || ENV_DEFAULTS.core).replace(/\/+$/, ''),
      office: (parsed.office || ENV_DEFAULTS.office).replace(/\/+$/, ''),
      ocr: (parsed.ocr || ENV_DEFAULTS.ocr).replace(/\/+$/, ''),
    };
  } catch {
    return { ...ENV_DEFAULTS };
  }
}

export function getDefaultNodeEndpoints(): NodeEndpoints {
  return { ...ENV_DEFAULTS };
}

export function saveNodeEndpoints(next: NodeEndpoints): void {
  const clean: NodeEndpoints = {
    core: next.core.trim().replace(/\/+$/, '') || ENV_DEFAULTS.core,
    office: next.office.trim().replace(/\/+$/, '') || ENV_DEFAULTS.office,
    ocr: next.ocr.trim().replace(/\/+$/, '') || ENV_DEFAULTS.ocr,
  };
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(clean));
}

export function resetNodeEndpoints(): NodeEndpoints {
  window.localStorage.removeItem(STORAGE_KEY);
  return { ...ENV_DEFAULTS };
}

export function getNodeUrlForTarget(target: NodeTarget): string | null {
  const eps = getNodeEndpoints();
  if (target === 'core') return eps.core;
  if (target === 'office') return eps.office;
  if (target === 'ocr') return eps.ocr;
  return null;
}

const healthCache: Record<'core' | 'office' | 'ocr', NodeHealthStatus> = {
  core: { state: 'standby' },
  office: { state: 'standby' },
  ocr: { state: 'standby' },
};

const inFlightPings: Partial<Record<'core' | 'office' | 'ocr', Promise<NodeHealthStatus>>> = {};

export function getCachedNodeHealth(node: 'core' | 'office' | 'ocr'): NodeHealthStatus {
  return healthCache[node];
}

/**
 * On-demand /health ping fired ONLY when hovering or opening a tool belonging to `node`.
 */
export async function wakeNodeOnDemand(
  node: 'core' | 'office' | 'ocr',
  onUpdate?: (status: NodeHealthStatus) => void
): Promise<NodeHealthStatus> {
  const current = healthCache[node];
  if (current.state === 'nominal' && current.checkedAt && Date.now() - current.checkedAt < 60_000) {
    onUpdate?.(current);
    return current;
  }

  if (inFlightPings[node]) {
    const res = await inFlightPings[node]!;
    onUpdate?.(res);
    return res;
  }

  const baseUrl = getNodeUrlForTarget(node);
  if (!baseUrl) {
    const errStatus: NodeHealthStatus = { state: 'error', detail: 'No node URL configured' };
    healthCache[node] = errStatus;
    onUpdate?.(errStatus);
    return errStatus;
  }

  healthCache[node] = { state: 'waking' };
  onUpdate?.(healthCache[node]);

  const pingPromise = (async (): Promise<NodeHealthStatus> => {
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 35_000);
    try {
      const res = await fetch(`${baseUrl}/health`, {
        method: 'GET',
        cache: 'no-store',
        signal: controller.signal,
      });
      if (!res.ok) {
        const failed: NodeHealthStatus = {
          state: 'error',
          detail: `HTTP ${res.status}`,
          checkedAt: Date.now(),
        };
        healthCache[node] = failed;
        onUpdate?.(failed);
        return failed;
      }
      const data = (await res.json()) as { status?: string; ram_mb?: number; service?: string };
      const nominal: NodeHealthStatus = {
        state: 'nominal',
        ramMb: data.ram_mb,
        service: data.service,
        checkedAt: Date.now(),
      };
      healthCache[node] = nominal;
      onUpdate?.(nominal);
      return nominal;
    } catch (err) {
      const failed: NodeHealthStatus = {
        state: 'error',
        detail: err instanceof Error ? err.message : 'Node unreachable',
        checkedAt: Date.now(),
      };
      healthCache[node] = failed;
      onUpdate?.(failed);
      return failed;
    } finally {
      window.clearTimeout(timeout);
      delete inFlightPings[node];
    }
  })();

  inFlightPings[node] = pingPromise;
  return pingPromise;
}
