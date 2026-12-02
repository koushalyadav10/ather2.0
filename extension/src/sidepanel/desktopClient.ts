export interface DesktopHealth {
  ok: boolean;
  modelAvailable: boolean;
  modelPath?: string;
  rssMb?: number;
}

export interface AgentPlanStep {
  target: "browser" | "desktop";
  action: Record<string, unknown>;
}

export interface LocalAgentPlan {
  intent: "EXECUTE" | "READ_PAGE" | "CLARIFY";
  summary: string;
  steps?: AgentPlanStep[];
  answer?: string;
  clarification?: string;
  requiresApproval?: boolean;
  approvalReason?: string;
}

export interface LocalPlanResponse {
  ok: boolean;
  plan?: LocalAgentPlan;
  metrics?: { model: string; loadMs: number; inferMs: number; rssMb: number };
  error?: string;
}

const AGENT_BASE = "http://127.0.0.1:8765";
let cachedToken: string | null = null;

async function getToken(): Promise<string | null> {
  if (cachedToken) return cachedToken;
  try {
    const res = await fetch(`${AGENT_BASE}/pair`, { method: "GET" });
    if (!res.ok) return null;
    const data = (await res.json()) as { token?: string };
    if (data.token) {
      cachedToken = data.token;
      return cachedToken;
    }
    return null;
  } catch {
    return null;
  }
}

export async function checkDesktopAgentHealth(): Promise<DesktopHealth> {
  try {
    const res = await fetch(`${AGENT_BASE}/health`, { method: "GET" });
    if (!res.ok) return { ok: false, modelAvailable: false };
    return (await res.json()) as DesktopHealth;
  } catch {
    return { ok: false, modelAvailable: false };
  }
}

export async function planWithLocalAgent(
  instruction: string,
  browserObservation: unknown,
  history: Array<{ role: string; text: string }>
): Promise<LocalPlanResponse> {
  const token = await getToken();
  if (!token) {
    return { ok: false, error: "Desktop agent not reachable at 127.0.0.1:8765" };
  }
  try {
    const res = await fetch(`${AGENT_BASE}/plan`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        instruction,
        browserObservation,
        includeWindows: true,
        history,
      }),
    });
    if (!res.ok) {
      if (res.status === 401) cachedToken = null;
      return { ok: false, error: `Desktop agent HTTP ${res.status}` };
    }
    return (await res.json()) as LocalPlanResponse;
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}

export async function executeDesktopAction(
  action: Record<string, unknown>
): Promise<{ ok: boolean; detail: string; latestFile?: unknown }> {
  const token = await getToken();
  if (!token) {
    return { ok: false, detail: "Desktop agent not reachable at 127.0.0.1:8765" };
  }
  try {
    const res = await fetch(`${AGENT_BASE}/execute`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ action }),
    });
    if (!res.ok) {
      return { ok: false, detail: `Desktop agent HTTP ${res.status}` };
    }
    return (await res.json()) as { ok: boolean; detail: string; latestFile?: unknown };
  } catch (err) {
    return { ok: false, detail: (err as Error).message };
  }
}
