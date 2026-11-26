// src/components/SkiaTranslatedPage.tsx
import React, { useEffect, useMemo, useState } from 'react';
import { Dimensions } from 'react-native';
import {
  Canvas,
  Image,
  RoundedRect,
  Paragraph,
  Skia,
  TextAlign,
  Group,
  SkImage,
} from '@shopify/react-native-skia';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, { useSharedValue, useAnimatedStyle, withTiming } from 'react-native-reanimated';
import RNFS from 'react-native-fs';
import { TranslationBox } from '../store/useAppStore';

const { width: SCREEN_WIDTH } = Dimensions.get('window');

// Batas aman dimensi tekstur GPU. Webtoon/manhwa bisa 15k-30k px tingginya,
// jadi harus dipotong agar tiap slice muat di tekstur GPU.
const GPU_SAFE = 4096;

const clamp = (value: number, min: number, max: number) => {
  'worklet';
  return Math.min(Math.max(value, min), max);
};

interface PageChunk {
  image: SkImage;
  origY: number; // posisi Y di gambar asli (pixel)
  origH: number; // tinggi slice di gambar asli (pixel)
}

interface PageImage {
  width: number;
  height: number;
  chunks: PageChunk[];
}

// Cache agar decode + slice tidak diulang tiap mount
const pageImageCache = new Map<string, PageImage>();

// Batasi jumlah halaman yang di-cache supaya chapter panjang tidak menumpuk
// SkImage di memori. Map menjaga urutan insert, jadi entri pertama = paling lama.
const MAX_CACHED_PAGES = 10;

const cacheSet = (key: string, entry: PageImage) => {
  pageImageCache.delete(key);
  pageImageCache.set(key, entry);
  while (pageImageCache.size > MAX_CACHED_PAGES) {
    const oldest = pageImageCache.keys().next().value;
    if (oldest === undefined) break;
    pageImageCache.delete(oldest);
  }
};

const log = (...args: any[]) => console.log('[SkiaPage]', ...args);
const logWarn = (...args: any[]) => console.warn('[SkiaPage]', ...args);

async function loadAndSliceImage(filePath: string): Promise<PageImage | null> {
  const tag = filePath.split('/').pop() ?? filePath;

  if (pageImageCache.has(filePath)) {
    const cached = pageImageCache.get(filePath)!;
    cacheSet(filePath, cached); // segarkan urutan (baru dipakai)
    log(`cache HIT ${tag} (${cached.width}x${cached.height}, ${cached.chunks.length} chunks)`);
    return cached;
  }

  log(`start ${tag}`);

  let base64: string;
  try {
    base64 = await RNFS.readFile(filePath, 'base64');
  } catch (e) {
    logWarn(`readFile FAILED ${tag}:`, e);
    return null;
  }
  log(`base64 ${tag}: ${(base64.length / (1024 * 1024)).toFixed(2)} MB`);

  const data = Skia.Data.fromBase64(base64);
  const full = Skia.Image.MakeImageFromEncoded(data);
  if (!full) {
    logWarn(`decode FAILED ${tag} (MakeImageFromEncoded returned null)`);
    return null;
  }

  const width = full.width();
  const height = full.height();
  log(`decoded ${tag}: ${width}x${height} (GPU_SAFE=${GPU_SAFE})`);

  const chunks: PageChunk[] = [];

  if (height <= GPU_SAFE) {
    log(`single-texture path ${tag}`);
    chunks.push({ image: full, origY: 0, origH: height });
  } else {
    const totalSlices = Math.ceil(height / GPU_SAFE);
    log(`slicing path ${tag}: ${totalSlices} slice(s)`);
    for (let y = 0; y < height; y += GPU_SAFE) {
      const sliceH = Math.min(GPU_SAFE, height - y);
      // Raster surface (CPU) jauh lebih andal untuk makeImageSnapshot di
      // sebagian device Android; GPU offscreen kadang balikin snapshot hitam.
      // Fallback ke MakeOffscreen hanya kalau raster gagal dibuat.
      const surface =
        Skia.Surface.Make(width, sliceH) ?? Skia.Surface.MakeOffscreen(width, sliceH);
      if (!surface) {
        logWarn(`Surface FAILED ${tag} slice y=${y} h=${sliceH} (${width}x${sliceH})`);
        continue;
      }
      const canvas = surface.getCanvas();
      canvas.drawImageRect(
        full,
        Skia.XYWHRect(0, y, width, sliceH),
        Skia.XYWHRect(0, 0, width, sliceH),
        Skia.Paint()
      );
      surface.flush();
      const snapshot = surface.makeImageSnapshot();
      chunks.push({ image: snapshot, origY: y, origH: sliceH });
    }
  }

  const entry: PageImage = { width, height, chunks };
  if (chunks.length === 0) {
    logWarn(`NO CHUNKS ${tag}: ${width}x${height} -> will render black`);
  } else {
    log(`done ${tag}: ${chunks.length} chunk(s) cached`);
  }
  cacheSet(filePath, entry);
  return entry;
}

interface Props {
  filePath: string;
  boxes: TranslationBox[];
}

export const SkiaTranslatedPage: React.FC<Props> = ({ filePath, boxes }) => {
  const [page, setPage] = useState<PageImage | null>(pageImageCache.get(filePath) ?? null);

  useEffect(() => {
    let active = true;
    setPage(pageImageCache.get(filePath) ?? null);
    loadAndSliceImage(filePath).then((result) => {
      if (active) setPage(result);
    });
    return () => {
      active = false;
    };
  }, [filePath]);

  const imgWidth = page?.width || SCREEN_WIDTH;
  const imgHeight = page?.height || SCREEN_WIDTH * 1.4;
  const renderHeight = (SCREEN_WIDTH / imgWidth) * imgHeight;

  // Gesture Zoom
  const scale = useSharedValue(1);
  const savedScale = useSharedValue(1);
  const translateX = useSharedValue(0);
  const translateY = useSharedValue(0);
  const savedTranslateX = useSharedValue(0);
  const savedTranslateY = useSharedValue(0);

  const resetTransform = () => {
    'worklet';
    scale.value = withTiming(1, { duration: 200 });
    translateX.value = withTiming(0, { duration: 200 });
    translateY.value = withTiming(0, { duration: 200 });
    savedScale.value = 1;
    savedTranslateX.value = 0;
    savedTranslateY.value = 0;
  };

  const pinch = Gesture.Pinch()
    .onUpdate((e) => {
      const newScale = clamp(savedScale.value * e.scale, 1, 5);
      const ratio = newScale / savedScale.value;
      // Zoom fokus ke titik jari (origin top-left)
      translateX.value = e.focalX - (e.focalX - savedTranslateX.value) * ratio;
      translateY.value = e.focalY - (e.focalY - savedTranslateY.value) * ratio;
      scale.value = newScale;
    })
    .onEnd(() => {
      savedScale.value = scale.value;
      if (scale.value <= 1.02) {
        resetTransform();
        return;
      }
      const maxX = SCREEN_WIDTH * (scale.value - 1);
      const maxY = renderHeight * (scale.value - 1);
      const clampedX = clamp(translateX.value, -maxX, 0);
      const clampedY = clamp(translateY.value, -maxY, 0);
      translateX.value = withTiming(clampedX, { duration: 150 });
      translateY.value = withTiming(clampedY, { duration: 150 });
      savedTranslateX.value = clampedX;
      savedTranslateY.value = clampedY;
    });

  const pan = Gesture.Pan()
    .manualActivation(true)
    .onTouchesMove((_e, state) => {
      if (scale.value > 1) state.activate();
      else state.fail();
    })
    .onUpdate((e) => {
      const maxX = SCREEN_WIDTH * (savedScale.value - 1);
      const maxY = renderHeight * (savedScale.value - 1);
      translateX.value = clamp(savedTranslateX.value + e.translationX, -maxX, 0);
      translateY.value = clamp(savedTranslateY.value + e.translationY, -maxY, 0);
    })
    .onEnd(() => {
      savedTranslateX.value = translateX.value;
      savedTranslateY.value = translateY.value;
    });

  const doubleTap = Gesture.Tap()
    .numberOfTaps(2)
    .onEnd((e) => {
      if (scale.value > 1.2) {
        resetTransform();
      } else {
        const target = 2.5;
        const maxX = SCREEN_WIDTH * (target - 1);
        const maxY = renderHeight * (target - 1);
        const tx = clamp(e.x * (1 - target), -maxX, 0);
        const ty = clamp(e.y * (1 - target), -maxY, 0);
        translateX.value = withTiming(tx, { duration: 250 });
        translateY.value = withTiming(ty, { duration: 250 });
        scale.value = withTiming(target, { duration: 250 });
        savedScale.value = target;
        savedTranslateX.value = tx;
        savedTranslateY.value = ty;
      }
    });

  const composed = Gesture.Simultaneous(pinch, pan, doubleTap);

  const animatedStyle = useAnimatedStyle(() => ({
    transform: [
      { translateX: translateX.value },
      { translateY: translateY.value },
      { scale: scale.value },
    ],
  }));

  // Hitung semua kotak terjemahan (global coordinate, sudah diskalakan ke lebar layar)
  const allBoxes = useMemo(() => {
    return boxes.map((box) => {
      if (!box.translated || box.translated.trim() === '') return null;

      const [ymin, xmin, ymax, xmax] = box.box_2d;
      const padding = 8;
      let x = (xmin / 1000) * SCREEN_WIDTH - padding;
      let y = (ymin / 1000) * renderHeight - padding;
      let w = ((xmax - xmin) / 1000) * SCREEN_WIDTH + padding * 2;
      let h = ((ymax - ymin) / 1000) * renderHeight + padding * 2;

      if (x < 0) { w += x; x = 0; }
      if (y < 0) { h += y; y = 0; }
      if (x + w > SCREEN_WIDTH) w = SCREEN_WIDTH - x;
      if (y + h > renderHeight) h = renderHeight - y;

      w = Math.max(w, 40);
      h = Math.max(h, 24);

      let fontSize = Math.min(Math.max(Math.sqrt((w * h) / (box.translated.length + 5)) * 1.15, 10), 22);
      let para;

      for (let i = 0; i < 6; i++) {
        para = Skia.ParagraphBuilder.Make({ textAlign: TextAlign.Center })
          .pushStyle({
            color: Skia.Color('#000000'),
            fontSize,
            fontFamilies: ['sans-serif'],
          })
          .addText(box.translated)
          .pop()
          .build();
        para.layout(w - 8);
        if (para.getHeight() <= h - 6 || fontSize <= 8) break;
        fontSize -= 1.5;
      }

      return { x, y, w, h, para };
    }).filter(Boolean) as { x: number; y: number; w: number; h: number; para: any }[];
  }, [boxes, renderHeight]);

  if (!page) return null;

  return (
    <GestureDetector gesture={composed}>
      <Animated.View
        style={[
          { width: SCREEN_WIDTH, height: renderHeight, transformOrigin: 'top left' },
          animatedStyle,
        ]}
      >
        {page.chunks.map((chunk, i) => {
          const scaledY = (chunk.origY / imgHeight) * renderHeight;
          const scaledH = (chunk.origH / imgHeight) * renderHeight;
          const chunkBoxes = allBoxes.filter(
            (b) => b.y + b.h > scaledY && b.y < scaledY + scaledH
          );

          return (
            <Canvas key={i} style={{ width: SCREEN_WIDTH, height: scaledH }}>
              <Image
                image={chunk.image}
                x={0}
                y={0}
                width={SCREEN_WIDTH}
                height={scaledH}
                fit="cover"
              />
              <Group>
                {chunkBoxes.map((b, idx) => {
                  const localY = b.y - scaledY;
                  return (
                    <React.Fragment key={idx}>
                      <RoundedRect x={b.x} y={localY} width={b.w} height={b.h} r={8} color="#F8F8F8" />
                      <Paragraph
                        paragraph={b.para}
                        x={b.x + 4}
                        y={localY + (b.h - b.para.getHeight()) / 2}
                        width={b.w - 8}
                      />
                    </React.Fragment>
                  );
                })}
              </Group>
            </Canvas>
          );
        })}
      </Animated.View>
    </GestureDetector>
  );
};
