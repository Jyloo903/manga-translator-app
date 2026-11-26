// src/utils/ImageSlicer.ts
import { Skia, ImageFormat } from '@shopify/react-native-skia';
import RNFS from 'react-native-fs';

export interface ImageSlice {
  base64: string;
  startY: number;      // Posisi Y awal pada gambar asli (pixel)
  sliceHeight: number; // Tinggi potongan pada gambar asli (pixel)
  totalHeight: number; // Tinggi total gambar asli (pixel)
  totalWidth: number;
}

export async function sliceImageForGemini(filePath: string): Promise<ImageSlice[]> {
  const base64File = await RNFS.readFile(filePath, 'base64');
  const data = Skia.Data.fromBase64(base64File);
  const img = Skia.Image.MakeImageFromEncoded(data);
  if (!img) throw new Error('Gagal decode gambar');

  const origW = img.width();
  const origH = img.height();
  const MAX_DIM = 1024;

  // Hitung tinggi slice di koordinat gambar asli agar proporsional <= 1024
  const scale = origW > MAX_DIM ? MAX_DIM / origW : 1;
  const targetW = Math.round(origW * scale);
  const maxOrigSliceH = Math.round(MAX_DIM / scale);

  const slices: ImageSlice[] = [];
  let currentY = 0;

  while (currentY < origH) {
    const sliceOrigH = Math.min(maxOrigSliceH, origH - currentY);
    const targetH = Math.round(sliceOrigH * scale);

    const surface = Skia.Surface.MakeOffscreen(targetW, targetH);
    if (!surface) break;

    const canvas = surface.getCanvas();
    const srcRect = Skia.XYWHRect(0, currentY, origW, sliceOrigH);
    const dstRect = Skia.XYWHRect(0, 0, targetW, targetH);
    canvas.drawImageRect(img, srcRect, dstRect, Skia.Paint());

    const snapshot = surface.makeImageSnapshot();
    const sliceBase64 = snapshot.encodeToBase64(ImageFormat.JPEG, 85);

    slices.push({
      base64: sliceBase64,
      startY: currentY,
      sliceHeight: sliceOrigH,
      totalHeight: origH,
      totalWidth: origW,
    });

    currentY += sliceOrigH;
  }

  return slices;
}

// Re-mapping koordinat slice ke koordinat gambar utuh (0-1000)
export function remapBoxToFullImage(
  box: [number, number, number, number],
  slice: ImageSlice
): [number, number, number, number] {
  // Guard: Gemini kadang balikin box_2d yang bukan array 4-elemen
  // (mis. undefined, object, atau array pendek). Tanpa guard ini,
  // destructuring akan melempar "non-iterable instance" dan menggagalkan
  // seluruh halaman (lihat crash halaman 45 pada log lama).
  if (!Array.isArray(box) || box.length < 4) {
    return [0, 0, 0, 0];
  }

  const [ymin, xmin, ymax, xmax] = box.map((v) => (typeof v === 'number' && isFinite(v) ? v : 0)) as [
    number,
    number,
    number,
    number,
  ];
  const absYMin = slice.startY + (ymin / 1000) * slice.sliceHeight;
  const absYMax = slice.startY + (ymax / 1000) * slice.sliceHeight;

  return [
    Math.round((absYMin / slice.totalHeight) * 1000),
    xmin,
    Math.round((absYMax / slice.totalHeight) * 1000),
    xmax,
  ];
}