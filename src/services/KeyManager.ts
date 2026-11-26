// src/services/KeyManager.ts
import { useAppStore, ApiKeyConfig } from '../store/useAppStore';

const DEFAULT_COOLDOWN_MS = 60000;

export type KeyTestStatus = 'ok' | 'cooldown' | 'forbidden' | 'invalid' | 'network' | 'unknown';

export interface KeyTestResult {
  status: KeyTestStatus;
  httpStatus: number;
  message: string;
  elapsedMs: number;
}

class KeyManagerClass {
  private currentIndex = 0;

  /**
   * Tes satu API key lewat 1 request teks kecil ke model default.
   * Tidak mengubah state apa pun (tidak menandai cooldown, tidak increment usage)
   * sehingga aman dipanggil dari Settings.
   */
  public async testKey(apiKey: string, model: string, text = 'Halo'): Promise<KeyTestResult> {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const body = {
      contents: [{ parts: [{ text }] }],
      generationConfig: { maxOutputTokens: 8, temperature: 0 },
    };

    const started = Date.now();
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const elapsedMs = Date.now() - started;
      const raw = await res.text();
      let parsed: any = null;
      try {
        parsed = JSON.parse(raw);
      } catch {
        /* biarkan */
      }

      if (res.ok) {
        return {
          status: 'ok',
          httpStatus: res.status,
          message: 'Key valid, model bisa diakses',
          elapsedMs,
        };
      }

      const msg: string =
        parsed?.error?.message ?? (raw.length > 200 ? raw.slice(0, 200) + 'â€¦' : raw) ?? `HTTP ${res.status}`;
      const errStatus: string = (parsed?.error?.status ?? '').toUpperCase();
      const lower = msg.toLowerCase();

      let status: KeyTestStatus = 'unknown';
      if (res.status === 429) status = 'cooldown';
      else if (res.status === 401 || res.status === 403) status = 'forbidden';
      else if (res.status === 400 && (lower.includes('api key') || errStatus === 'INVALID_ARGUMENT')) status = 'invalid';

      return { status, httpStatus: res.status, message: msg, elapsedMs };
    } catch (e: any) {
      return {
        status: 'network',
        httpStatus: 0,
        message: e?.message ?? 'Gagal koneksi',
        elapsedMs: Date.now() - started,
      };
    }
  }

  /** Tandai key cooldown; persist ke store agar tahan restart. */
  public markCooldown(keyId: string, durationMs = DEFAULT_COOLDOWN_MS) {
    useAppStore.getState().markKeyCooldown(keyId, Date.now() + durationMs);
  }

  /**
   * Cek apakah key masih cooldown.
   * Entri expired otomatis dianggap tidak cooldown (cek timestamp), jadi
   * tidak perlu dibersihkan secara eksplisit dari MMKV.
   */
  public isCoolingDown(keyId: string): boolean {
    const until = useAppStore.getState().keyCooldowns[keyId];
    return typeof until === 'number' && Date.now() < until;
  }

  public getNextAvailableKey(excludeIds: Set<string> = new Set()): ApiKeyConfig | null {
    const keys = useAppStore.getState().apiKeys;
    if (keys.length === 0) return null;

    for (let i = 0; i < keys.length; i++) {
      const idx = (this.currentIndex + i) % keys.length;
      const candidate = keys[idx];
      if (!excludeIds.has(candidate.id) && !this.isCoolingDown(candidate.id)) {
        this.currentIndex = (idx + 1) % keys.length;
        return candidate;
      }
    }
    return null; // Semua key sedang cooldown
  }
}

export const KeyManager = new KeyManagerClass();
