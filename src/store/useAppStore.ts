// src/store/useAppStore.ts
import { create } from 'zustand';
import { createMMKV, type MMKV } from 'react-native-mmkv';

export const storage: MMKV = createMMKV({ id: 'manga-translator-storage' });

export interface ApiKeyConfig {
  id: string;
  key: string;
  label: string;
  dailyUsage: Record<string, number>; // { "2026-03-01": 45 }
}

export interface TranslationBox {
  // Koordinat 0-1000 relatif terhadap gambar UTUH (setelah re-mapping slice)
  box_2d: [number, number, number, number]; // [ymin, xmin, ymax, xmax]
  translated: string;
  bgColor?: string;
  textColor?: string;
}

export interface HistoryItem {
  id: string;
  title: string;
  url?: string;
  pages: string[];
  date: string;
  translations?: Record<number, TranslationBox[]>;
}

interface AppState {
  apiKeys: ApiKeyConfig[];
  modelPriority: string[];
  targetLanguage: string;
  history: HistoryItem[];
  // Map<keyId, epochMs sampai kapan key di-cooldown>; persist agar tahan restart.
  keyCooldowns: Record<string, number>;

  addApiKey: (key: string, label?: string) => void;
  removeApiKey: (id: string) => void;
  setModelPriority: (models: string[]) => void;
  setTargetLanguage: (lang: string) => void;
  incrementKeyUsage: (keyId: string) => void;
  markKeyCooldown: (keyId: string, untilMs: number) => void;
  addHistory: (item: HistoryItem) => void;
  removeHistory: (id: string) => void;
  clearHistory: () => void;
  updateHistoryPageTranslation: (id: string, pageIndex: number, boxes: TranslationBox[]) => void;
  clearHistoryTranslations: (id: string) => void;
  exportSettingsJSON: () => string;
  importSettingsJSON: (jsonString: string) => boolean;
}

const getTodayStr = () => new Date().toISOString().split('T')[0];

const loadInitial = <T>(key: string, fallback: T): T => {
  try {
    const val = storage.getString(key);
    return val ? (JSON.parse(val) as T) : fallback;
  } catch {
    return fallback;
  }
};

export const useAppStore = create<AppState>((set, get) => ({
  apiKeys: loadInitial('apiKeys', []),
  modelPriority: loadInitial('modelPriority', [
    'gemini-3.1-flash-lite',
    'gemini-3.5-flash-lite',
    'gemini-3.6-flash',
  ]),
  targetLanguage: loadInitial('targetLanguage', 'Indonesia'),
  history: loadInitial('history', []),
  keyCooldowns: loadInitial('keyCooldowns', {}),

  addApiKey: (key, label = 'Key') => {
    const updated = [
      ...get().apiKeys,
      { id: Date.now().toString(), key: key.trim(), label, dailyUsage: {} },
    ];
    storage.set('apiKeys', JSON.stringify(updated));
    set({ apiKeys: updated });
  },

  removeApiKey: (id) => {
    const updated = get().apiKeys.filter((k) => k.id !== id);
    storage.set('apiKeys', JSON.stringify(updated));
    const restCooldowns = { ...get().keyCooldowns };
    delete restCooldowns[id];
    storage.set('keyCooldowns', JSON.stringify(restCooldowns));
    set({ apiKeys: updated, keyCooldowns: restCooldowns });
  },

  setModelPriority: (models) => {
    storage.set('modelPriority', JSON.stringify(models));
    set({ modelPriority: models });
  },

  setTargetLanguage: (lang) => {
    storage.set('targetLanguage', JSON.stringify(lang));
    set({ targetLanguage: lang });
  },

  incrementKeyUsage: (keyId) => {
    const today = getTodayStr();
    const updated = get().apiKeys.map((k) => {
      if (k.id !== keyId) return k;
      return {
        ...k,
        dailyUsage: {
          ...k.dailyUsage,
          [today]: (k.dailyUsage?.[today] || 0) + 1,
        },
      };
    });
    storage.set('apiKeys', JSON.stringify(updated));
    set({ apiKeys: updated });
  },

  markKeyCooldown: (keyId, untilMs) => {
    const updated = { ...get().keyCooldowns, [keyId]: untilMs };
    storage.set('keyCooldowns', JSON.stringify(updated));
    set({ keyCooldowns: updated });
  },

  addHistory: (item) => {
    // Kalau URL sama sudah ada, ganti dengan yang baru (naik ke paling atas)
    const rest = get().history.filter((h) => !item.url || h.url !== item.url);
    const updated = [item, ...rest].slice(0, 30);
    storage.set('history', JSON.stringify(updated));
    set({ history: updated });
  },

  removeHistory: (id) => {
    const updated = get().history.filter((h) => h.id !== id);
    storage.set('history', JSON.stringify(updated));
    set({ history: updated });
  },

  clearHistory: () => {
    storage.set('history', JSON.stringify([]));
    set({ history: [] });
  },

  updateHistoryPageTranslation: (id, pageIndex, boxes) => {
    const updated = get().history.map((h) => {
      if (h.id === id) {
        return {
          ...h,
          translations: {
            ...(h.translations || {}),
            [pageIndex]: boxes,
          },
        };
      }
      return h;
    });
    storage.set('history', JSON.stringify(updated));
    set({ history: updated });
  },

  clearHistoryTranslations: (id) => {
    const updated = get().history.map((h) => {
      if (h.id === id) {
        return { ...h, translations: {} };
      }
      return h;
    });
    storage.set('history', JSON.stringify(updated));
    set({ history: updated });
  },

  exportSettingsJSON: () => {
    const { apiKeys, modelPriority, targetLanguage } = get();
    return JSON.stringify({ apiKeys, modelPriority, targetLanguage }, null, 2);
  },

  importSettingsJSON: (jsonString) => {
    try {
      const parsed = JSON.parse(jsonString);
      if (!Array.isArray(parsed.apiKeys)) return false;

      // Normalisasi: pastikan tiap key punya field lengkap
      const apiKeys: ApiKeyConfig[] = parsed.apiKeys
        .filter((k: any) => k && typeof k.key === 'string' && k.key.trim())
        .map((k: any, i: number) => ({
          id: String(k.id ?? `${Date.now()}-${i}`),
          key: k.key.trim(),
          label: k.label ?? `Key ${i + 1}`,
          dailyUsage: k.dailyUsage ?? {},
        }));

      const modelPriority: string[] =
        Array.isArray(parsed.modelPriority) && parsed.modelPriority.length > 0
          ? parsed.modelPriority
          : get().modelPriority;

      const targetLanguage: string =
        typeof parsed.targetLanguage === 'string' && parsed.targetLanguage
          ? parsed.targetLanguage
          : get().targetLanguage;

      storage.set('apiKeys', JSON.stringify(apiKeys));
      storage.set('modelPriority', JSON.stringify(modelPriority));
      storage.set('targetLanguage', JSON.stringify(targetLanguage));
      set({ apiKeys, modelPriority, targetLanguage });
      return true;
    } catch {
      return false;
    }
  },
}));