export type GeminiModelId = 'gemini-2.5-flash' | 'gemini-2.5-flash-lite';
export type KeyStorageMode = 'local' | 'session';

export interface GeminiConfig {
  apiKey: string;
  model: GeminiModelId;
  storageMode: KeyStorageMode;
  verified: boolean;
}

const LOCAL_KEY_STORAGE = 'decktext_os_gemini_cfg_v1';
const SESSION_KEY_STORAGE = 'decktext_os_gemini_session_v1';

const DEFAULT_CFG: GeminiConfig = {
  apiKey: '',
  model: 'gemini-2.5-flash',
  storageMode: 'session',
  verified: false,
};

export function loadGeminiConfig(): GeminiConfig {
  try {
    const sess = window.sessionStorage.getItem(SESSION_KEY_STORAGE);
    if (sess) {
      return { ...DEFAULT_CFG, ...JSON.parse(sess), storageMode: 'session' };
    }
    const loc = window.localStorage.getItem(LOCAL_KEY_STORAGE);
    if (loc) {
      return { ...DEFAULT_CFG, ...JSON.parse(loc), storageMode: 'local' };
    }
  } catch {
    // ignore storage errors
  }
  return { ...DEFAULT_CFG };
}

export function saveGeminiConfig(cfg: GeminiConfig): void {
  const payload = JSON.stringify(cfg);
  window.sessionStorage.removeItem(SESSION_KEY_STORAGE);
  window.localStorage.removeItem(LOCAL_KEY_STORAGE);
  if (cfg.storageMode === 'local') {
    window.localStorage.setItem(LOCAL_KEY_STORAGE, payload);
  } else {
    window.sessionStorage.setItem(SESSION_KEY_STORAGE, payload);
  }
  window.dispatchEvent(new CustomEvent('decktext-gemini-changed'));
}

export function wipeGeminiConfig(): void {
  window.sessionStorage.removeItem(SESSION_KEY_STORAGE);
  window.localStorage.removeItem(LOCAL_KEY_STORAGE);
  window.dispatchEvent(new CustomEvent('decktext-gemini-changed'));
}

export async function generateWithGemini(
  apiKey: string,
  model: GeminiModelId,
  prompt: string,
  maxOutputTokens = 2048
): Promise<string> {
  const cleanKey = apiKey.trim();
  if (!cleanKey) {
    throw new Error('Gemini API key is empty. Connect your free AI key first.');
  }
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    model
  )}:generateContent?key=${encodeURIComponent(cleanKey)}`;

  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: {
        temperature: 0.2,
        maxOutputTokens,
      },
    }),
  });

  if (!res.ok) {
    let msg = `Gemini API HTTP ${res.status}`;
    try {
      const errBody = (await res.json()) as { error?: { message?: string } };
      if (errBody?.error?.message) msg = errBody.error.message;
    } catch {
      // keep HTTP error
    }
    throw new Error(msg);
  }

  const data = (await res.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };
  const text =
    data.candidates?.[0]?.content?.parts
      ?.map((p) => p.text || '')
      .join('')
      .trim() || '';

  if (!text) {
    throw new Error('Gemini returned an empty response.');
  }
  return text;
}

export async function verifyGeminiUplink(
  apiKey: string,
  model: GeminiModelId
): Promise<string> {
  return generateWithGemini(apiKey, model, 'Reply strictly with: UPLINK_OK', 24);
}
