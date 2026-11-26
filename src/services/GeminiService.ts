// src/services/GeminiService.ts
import axios, { AxiosError } from 'axios';
import { KeyManager } from './KeyManager';
import { useAppStore, TranslationBox } from '../store/useAppStore';

export function safeParseJSON<T = any[]>(rawText: string): T {
  let cleaned = rawText
    .replace(/```json/gi, '')
    .replace(/```/g, '')
    .trim();

  try {
    return JSON.parse(cleaned);
  } catch {
    // Jika terpotong di tengah objek array, potong sampai objek valid terakhir '}'
    const lastClosingBrace = cleaned.lastIndexOf('}');
    if (lastClosingBrace !== -1) {
      cleaned = cleaned.slice(0, lastClosingBrace + 1);
    }

    // Hitung kurung kurawal & siku yang belum tertutup
    let openBraces = 0;
    let openBrackets = 0;
    let inString = false;
    let escaped = false;

    for (const ch of cleaned) {
      if (escaped) {
        escaped = false;
        continue;
      }
      if (ch === '\\') {
        escaped = true;
        continue;
      }
      if (ch === '"') {
        inString = !inString;
        continue;
      }
      if (!inString) {
        if (ch === '{') openBraces++;
        else if (ch === '}') openBraces--;
        else if (ch === '[') openBrackets++;
        else if (ch === ']') openBrackets--;
      }
    }

    if (inString) cleaned += '"';
    while (openBraces > 0) {
      cleaned += '}';
      openBraces--;
    }
    while (openBrackets > 0) {
      cleaned += ']';
      openBrackets--;
    }

    try {
      return JSON.parse(cleaned);
    } catch {
      // Jangan diam-diam balikin [] (dianggap sukses & disimpan kosong); biar di-retry.
      throw new Error('GEMINI_PARSE_FAILED');
    }
  }
}

export async function translateSliceWithGemini(base64Image: string): Promise<TranslationBox[]> {
  const { modelPriority, targetLanguage, incrementKeyUsage } = useAppStore.getState();

  const prompt = `You are a professional comic/manga translator.
Analyze this comic page and detect all speech bubbles, narration boxes, and text.
Translate the text into ${targetLanguage}.

CRITICAL RULES:
1. ONLY output the translated text in ${targetLanguage}. DO NOT mix other languages (like Spanish or English).
2. Keep the translation concise, punchy, and natural so it fits inside the original speech bubble.
3. Return a JSON array of objects with exact schema:
[{"box_2d": [ymin, xmin, ymax, xmax], "translated": "string"}]
where box_2d coordinates are normalized 0 to 1000.`;

  // Loop Model (Cascading Fallback saat 503 atau 404)
  for (let mIdx = 0; mIdx < modelPriority.length; mIdx++) {
    const model = modelPriority[mIdx];
    const failedKeysForThisModel = new Set<string>();

    // Loop Key (Smart Rotation saat 429)
    while (true) {
      const apiKeyObj = KeyManager.getNextAvailableKey(failedKeysForThisModel);
      if (!apiKeyObj) {
        // Tidak ada key tersedia (semua 429 atau kosong)
        throw new Error('ALL_KEYS_EXHAUSTED_OR_COOLDOWN');
      }

      const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKeyObj.key}`;

      try {
        const response = await axios.post(
          url,
          {
            contents: [
              {
                parts: [
                  { text: prompt },
                  {
                    inline_data: {
                      mime_type: 'image/jpeg',
                      data: base64Image,
                    },
                  },
                ],
              },
            ],
            generationConfig: {
              maxOutputTokens: 2048,
              temperature: 0.2,
              responseMimeType: 'application/json',
            },
          },
          { timeout: 30000 }
        );

        incrementKeyUsage(apiKeyObj.id);
        const textOutput =
          response.data?.candidates?.[0]?.content?.parts?.[0]?.text || '[]';
        const parsed = safeParseJSON<TranslationBox[]>(textOutput);
        if (!Array.isArray(parsed)) throw new Error('GEMINI_PARSE_FAILED');
        return parsed;
      } catch (err) {
        const error = err as AxiosError;
        const status = error.response?.status;

        if (status === 429) {
          // Rate Limit -> Cooldown 60 detik, coba key berikutnya
          KeyManager.markCooldown(apiKeyObj.id, 60000);
          failedKeysForThisModel.add(apiKeyObj.id);
          continue;
        }

        if (status === 503 || status === 404) {
          // High Demand atau Model Not Found -> Pindah ke model berikutnya
          break;
        }

        // Error lain (misal 400 Invalid Key) -> tandai key skip sementara & lempar jika fatal
        failedKeysForThisModel.add(apiKeyObj.id);
        if (status === 400 || status === 403) continue;
        throw error;
      }
    }
  }

  throw new Error('ALL_MODELS_FAILED');
}