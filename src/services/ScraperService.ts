import axios from 'axios';
import RNFS from 'react-native-fs';

export const CACHE_ROOT = `${RNFS.CachesDirectoryPath}/manga`;

const UA =
  'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36';
const IMG_URL = /https?:\/\/[^"'\s<>)]+?\.(?:jpe?g|png|webp)(?:\?[^"'\s<>)]*)?/gi;
const JUNK = /(logo|avatar|icon|banner|sprite|favicon|thumb|emoji|gravatar|loading|placeholder|\/ads?[-_/])/i;

export interface ChapterResult {
  title: string;
  pages: string[]; // path lokal TANPA "file://"
}

type Progress = (done: number, total: number) => void;


const hash = (s: string) => {
  let h = 5381;
  for (let i = 0; i < s.length; i++) {
    h = (h * 33 + s.charCodeAt(i)) % 2147483647;
  }
  return h.toString(36);
};
const stripFileScheme = (p: string) => decodeURI(p.replace(/^file:\/\//, ''));

const resolveUrl = (raw: string, pageUrl: string): string => {
  const r = raw.trim();
  if (/^https?:\/\//i.test(r)) return r;
  if (r.startsWith('//')) return `https:${r}`;
  const originMatch = pageUrl.match(/^(https?:\/\/[^/]+)/);
  if (!originMatch) {
    throw new Error(`URL halaman tidak valid untuk resolve gambar relatif: ${pageUrl}`);
  }
  const origin = originMatch[1];
  if (r.startsWith('/')) return origin + r;
  return pageUrl.replace(/[^/]*$/, '') + r;
};

const unique = (arr: string[]) => Array.from(new Set(arr));

// ---------- Resolver ----------

async function resolveMangaDex(chapterId: string): Promise<{ title: string; urls: string[] }> {
  const { data } = await axios.get(`https://api.mangadex.org/at-home/server/${chapterId}`, {
    timeout: 20000,
  });
  const { baseUrl, chapter } = data;
  const urls: string[] = chapter.data.map((f: string) => `${baseUrl}/data/${chapter.hash}/${f}`);
  return { title: `MangaDex ${chapterId.slice(0, 8)}`, urls };
}

async function resolveGeneric(url: string): Promise<{ title: string; urls: string[] }> {
  const { data } = await axios.get(url, {
    timeout: 20000,
    responseType: 'text',
    headers: { 'User-Agent': UA, Referer: url },
  });
  const html = String(data);
  const title =
    html.match(/<title[^>]*>([^<]+)<\/title>/i)?.[1]?.trim().slice(0, 80) || 'Chapter';

  // 1) Tema MangaStream: ts_reader.run({... "sources":[{"images":[...]}]})
  try {
    const m = html.match(/ts_reader\.run\((\{[\s\S]*?\})\)\s*;/);
    if (m) {
      const json = JSON.parse(m[1]);
      const imgs: string[] = json?.sources?.[0]?.images ?? [];
      if (imgs.length > 0) return { title, urls: imgs.map((u) => resolveUrl(u, url)) };
    }
  } catch {
    // lanjut ke strategi berikutnya
  }

  // 2) Tag <img> (dukung lazy-load)
  const fromTags: string[] = [];
  for (const tag of html.match(/<img\b[^>]*>/gi) ?? []) {
    for (const attr of ['data-src', 'data-lazy-src', 'data-original', 'src']) {
      const v = tag.match(new RegExp(`\\s${attr}=["']([^"']+)["']`, 'i'))?.[1];
      if (v && /\.(jpe?g|png|webp)/i.test(v)) {
        fromTags.push(resolveUrl(v, url));
        break;
      }
    }
  }
  let urls = unique(fromTags).filter((u) => !JUNK.test(u));

  // 3) Fallback: scan semua URL gambar di HTML mentah (termasuk di dalam JSON/script)
  if (urls.length < 2) {
    const raw = html.replace(/\\\//g, '/');
    urls = unique(raw.match(IMG_URL) ?? []).filter((u) => !JUNK.test(u));
  }

  if (urls.length === 0) throw new Error('Tidak menemukan gambar di halaman ini');
  return { title, urls };
}

// ---------- Download ----------

// Gambar halaman manga/manhwa asli hampir selalu > 20KB. Thumbnail, ikon, ads,
// dan sprite biasanya < 10KB. Filter ini membuang sampah hasil scrape generik
// (mis. chapter 16 halaman yang sebelumnya ikut menarik 40+ thumbnail 150x150).
const MIN_PAGE_BYTES = 20 * 1024;

async function downloadAll(
  urls: string[],
  referer: string,
  dir: string,
  onProgress?: Progress
): Promise<string[]> {
  await RNFS.mkdir(dir);
  const results: (string | null)[] = new Array(urls.length).fill(null);
  let next = 0;
  let done = 0;

  const worker = async () => {
    while (next < urls.length) {
      const i = next++;
      const ext = urls[i].match(/\.(jpe?g|png|webp)/i)?.[1]?.toLowerCase() ?? 'jpg';
      const dest = `${dir}/${String(i).padStart(3, '0')}.${ext}`;

      if (!(await RNFS.exists(dest))) {
        const res = await RNFS.downloadFile({
          fromUrl: urls[i],
          toFile: dest,
          headers: { 'User-Agent': UA, Referer: referer },
        }).promise;
        if (res.statusCode !== 200) {
          await RNFS.unlink(dest).catch(() => {});
          throw new Error(`Gagal download halaman ${i + 1} (HTTP ${res.statusCode})`);
        }
      }

      // Buang file yang terlalu kecil (thumbnail/ikon/ads).
      try {
        const stat = await RNFS.stat(dest);
        if (Number(stat.size) < MIN_PAGE_BYTES) {
          await RNFS.unlink(dest).catch(() => {});
          onProgress?.(++done, urls.length);
          continue;
        }
      } catch {
        // kalau stat gagal, tetap anggap valid
      }

      results[i] = dest;
      onProgress?.(++done, urls.length);
    }
  };

  await Promise.all(Array.from({ length: Math.min(4, urls.length) }, worker));
  return results.filter((p): p is string => typeof p === 'string');
}

// ---------- Public API ----------

export async function loadChapterFromUrl(
  url: string,
  onProgress?: Progress
): Promise<ChapterResult> {
  const mdId = url.match(/mangadex\.org\/chapter\/([0-9a-f-]{36})/i)?.[1];
  const { title, urls } = mdId ? await resolveMangaDex(mdId) : await resolveGeneric(url);
  const pages = await downloadAll(urls, url, `${CACHE_ROOT}/${hash(url)}`, onProgress);
  return { title, pages };
}

export async function importLocalImages(uris: string[]): Promise<ChapterResult> {
  const dir = `${CACHE_ROOT}/local-${Date.now()}`;
  await RNFS.mkdir(dir);
  const pages: string[] = [];
  for (let i = 0; i < uris.length; i++) {
    const ext = uris[i].match(/\.(jpe?g|png|webp)/i)?.[1]?.toLowerCase() ?? 'jpg';
    const dest = `${dir}/${String(i).padStart(3, '0')}.${ext}`;
    const src = uris[i].startsWith('content://') ? uris[i] : stripFileScheme(uris[i]);
    await RNFS.copyFile(src, dest);
    pages.push(dest);
  }
  return { title: `Galeri (${pages.length} halaman)`, pages };
}

export async function getCacheSizeMB(): Promise<number> {
  if (!(await RNFS.exists(CACHE_ROOT))) return 0;
  let total = 0;
  for (const d of await RNFS.readDir(CACHE_ROOT)) {
    if (d.isDirectory()) {
      for (const f of await RNFS.readDir(d.path)) total += Number(f.size);
    } else {
      total += Number(d.size);
    }
  }
  return total / (1024 * 1024);
}

export async function clearImageCache(): Promise<void> {
  if (await RNFS.exists(CACHE_ROOT)) await RNFS.unlink(CACHE_ROOT);
}