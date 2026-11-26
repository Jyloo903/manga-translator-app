// src/services/QueueManager.ts
import { sliceImageForGemini, remapBoxToFullImage } from '../utils/ImageSlicer';
import { translateSliceWithGemini } from './GeminiService';
import { TranslationBox, useAppStore } from '../store/useAppStore';

type Listener = (pageIndex: number, boxes: TranslationBox[]) => void;
type SaveListener = (pageIndex: number, boxes: TranslationBox[]) => void;

class QueueManagerClass {
  private pendingIndices: number[] = [];
  private visibleIndices: number[] = [];
  private processing = new Set<number>();
  private completed = new Map<number, TranslationBox[]>();
  private pages: string[] = [];
  private listener: Listener | null = null;
  private saveListener: SaveListener | null = null;
  // Naik tiap chapter baru / stop(). Tugas lama yang generasinya beda berhenti sendiri.
  private generation = 0;

  /**
   * Jumlah request paralel = jumlah API key aktif (tiap key punya rate limit
   * sendiri, jadi makin banyak key makin banyak paralel). Di-cap 8 supaya
   * device gak kewalahan. Dibaca dinamis tiap kali processNext() dipanggil,
   * jadi menambah key di Settings langsung kepakai tanpa restart.
   */
  private get maxConcurrent(): number {
    const count = useAppStore.getState().apiKeys.length;
    return Math.max(1, Math.min(count, 8));
  }

  public initChapter(
    localPaths: string[], 
    onPageTranslated: Listener, 
    initialTranslations?: Record<number, TranslationBox[]>,
    onPageSaved?: SaveListener
  ) {
    this.generation++;
    this.pages = localPaths;
    this.listener = onPageTranslated;
    this.saveListener = onPageSaved || null;
    
    this.completed.clear();
    this.processing.clear();

    // Muat cache lama jika ada
    if (initialTranslations) {
      Object.entries(initialTranslations).forEach(([idxStr, boxes]) => {
        const idx = Number(idxStr);
        this.completed.set(idx, boxes);
        this.listener?.(idx, boxes); // Langsung kirim ke UI tanpa AI
      });
    }

    // Hanya antrekan halaman yang BELUM diterjemahkan
    this.pendingIndices = localPaths
      .map((_, idx) => idx)
      .filter((idx) => !this.completed.has(idx));
      
    this.visibleIndices = [0];
    this.processNext();
  }

  /** Hentikan semua pekerjaan: dipanggil saat keluar dari Reader. */
  public stop() {
    this.generation++;
    this.pendingIndices = [];
    this.processing.clear();
    this.listener = null;
    this.saveListener = null;
  }

  public retranslatePage(pageIndex: number, onPageSaved?: SaveListener) {
    this.completed.delete(pageIndex);
    this.processing.delete(pageIndex);
    if (!this.pendingIndices.includes(pageIndex)) {
      this.pendingIndices.unshift(pageIndex);
    }
    if (onPageSaved) this.saveListener = onPageSaved;
    this.processNext();
  }

  public updatePriority(visible: number[]) {
    this.visibleIndices = visible;
    // Urutan halaman dipertahankan FIFO (atas -> bawah) sesuai permintaan user.
    // Tidak ada re-sort berdasarkan viewport agar hasil terjemahan tidak
    // "loncat-loncat" (bawah selesai duluan, tengah menyusul, dst).
    this.processNext();
  }

  private async processNext() {
    while (this.processing.size < this.maxConcurrent && this.pendingIndices.length > 0) {
      const idx = this.pendingIndices.shift()!;
      if (this.completed.has(idx) || this.processing.has(idx)) continue;

      this.processing.add(idx);
      const gen = this.generation;
      this.runPageTranslation(idx).finally(() => {
        if (gen !== this.generation) return; // chapter sudah diganti/dihentikan
        this.processing.delete(idx);
        this.processNext();
      });
    }
  }

  private async runPageTranslation(pageIndex: number) {
    const gen = this.generation;
    const MAX_RETRIES = 6;
    let success = false;

    // Cache hasil slice & translasi antar-retry agar slice yang sudah sukses
    // tidak dipanggil ulang ke Gemini (hemat kuota).
    let slices: Awaited<ReturnType<typeof sliceImageForGemini>> | null = null;
    const sliceBoxesCache = new Map<number, TranslationBox[]>();

    for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
      try {
        if (gen !== this.generation) return;
        if (!slices) {
          slices = await sliceImageForGemini(this.pages[pageIndex]);
          if (gen !== this.generation) return;
        }

        for (let i = 0; i < slices.length; i++) {
          if (sliceBoxesCache.has(i)) continue;
          const raw = await translateSliceWithGemini(slices[i].base64);
          if (gen !== this.generation) return;
          sliceBoxesCache.set(i, raw);
        }

        // Semua slice sudah ter-cache -> rakit hasil akhir & commit.
        const allBoxes: TranslationBox[] = [];
        for (let i = 0; i < slices.length; i++) {
          const slice = slices[i];
          for (const item of sliceBoxesCache.get(i)!) {
            allBoxes.push({
              ...item,
              box_2d: remapBoxToFullImage(item.box_2d, slice),
            });
          }
        }

        this.completed.set(pageIndex, allBoxes);
        this.listener?.(pageIndex, allBoxes);
        this.saveListener?.(pageIndex, allBoxes);
        success = true;
        break;
      } catch (e) {
        if (gen !== this.generation) return;
        const err = e as Error;
        const isCooldown = err?.message === 'ALL_KEYS_EXHAUSTED_OR_COOLDOWN';
        console.warn(
          `Gagal menerjemahkan halaman ${pageIndex} (Percobaan ${attempt}/${MAX_RETRIES}${isCooldown ? ', cooldown' : ''}):`,
          e
        );

        // Kalau tidak ada API key sama sekali, percuma retry -> hentikan.
        if (isCooldown && useAppStore.getState().apiKeys.length === 0) {
          console.warn(`Halaman ${pageIndex}: tidak ada API key tersedia, hentikan.`);
          break;
        }

        if (attempt < MAX_RETRIES) {
          let waitMs = 3000;
          if (isCooldown) {
            // Tunggu sampai key tercepat selesai cooldown, bukan 3 detik buta.
            // Tambah buffer + jitter supaya banyak halaman tidak retry serentak
            // dan langsung kena 429 lagi (livelock).
            const cooldowns = useAppStore.getState().keyCooldowns;
            const now = Date.now();
            const remaining = Object.values(cooldowns)
              .filter((t): t is number => typeof t === 'number' && t > now)
              .map((t) => t - now);
            waitMs =
              remaining.length > 0
                ? Math.min(...remaining) + 500 + Math.random() * 1500
                : 5000;
          }
          await new Promise<void>((resolve) => setTimeout(resolve, waitMs));
        }
      }
    }

    if (!success) {
      console.warn(`Halaman ${pageIndex} gagal total setelah ${MAX_RETRIES} percobaan.`);
    }
  }
}

export const QueueManager = new QueueManagerClass();
