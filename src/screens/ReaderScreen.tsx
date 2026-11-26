// src/screens/ReaderScreen.tsx
import React, { useCallback, useEffect, useState, useRef } from 'react';
import { View, TouchableOpacity, Text, StyleSheet, Alert } from 'react-native';
import { FlashList } from '@shopify/flash-list';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { SkiaTranslatedPage } from '../components/SkiaTranslatedPage';
import { QueueManager } from '../services/QueueManager';
import { TranslationBox, useAppStore } from '../store/useAppStore';

const EMPTY: TranslationBox[] = [];
const VIEWABILITY_CONFIG = { itemVisiblePercentThreshold: 20 };

export const ReaderScreen = ({ route, navigation }: any) => {
  const { pages, historyId } = route.params as { pages: string[]; historyId?: string };
  const insets = useSafeAreaInsets();
  const [translations, setTranslations] = useState<Record<number, TranslationBox[]>>({});
  const currentVisibleIndex = useRef(0);

  const saveCallback = useCallback(
    (pageIndex: number, boxes: TranslationBox[]) => {
      if (historyId) {
        useAppStore.getState().updateHistoryPageTranslation(historyId, pageIndex, boxes);
      }
    },
    [historyId]
  );

  useEffect(() => {
    let active = true;
    setTranslations({});

    const state = useAppStore.getState();
    const historyItem = state.history.find((h) => h.id === historyId);
    const initialTranslations = historyItem?.translations || {};

    QueueManager.initChapter(
      pages,
      (pageIndex, boxes) => {
        if (!active) return;
        setTranslations((prev) => ({ ...prev, [pageIndex]: boxes }));
      },
      initialTranslations,
      saveCallback
    );

    return () => {
      active = false;
      QueueManager.stop();
    };
  }, [pages, historyId, saveCallback]);

  const onViewableItemsChanged = useRef(({ viewableItems }: any) => {
    const indices = viewableItems
      .map((v: any) => v.index)
      .filter((i: number | null) => i !== null);
    if (indices.length > 0) {
      currentVisibleIndex.current = indices[0];
      QueueManager.updatePriority(indices);
    }
  }).current;

  const handleRetranslate = () => {
    const pageIndex = currentVisibleIndex.current;
    Alert.alert(
      'Terjemahkan Ulang Halaman Ini?',
      `Halaman ${pageIndex + 1} akan diterjemahkan ulang. Ini akan memakai kuota API Gemini Anda.`,
      [
        { text: 'Batal', style: 'cancel' },
        {
          text: 'Ulangi',
          style: 'destructive',
          onPress: () => {
            // Hapus cache halaman ini saja dari store
            if (historyId) {
              const state = useAppStore.getState();
              const item = state.history.find((h) => h.id === historyId);
              if (item?.translations) {
                const rest = { ...item.translations };
                delete rest[pageIndex];
                useAppStore.setState({
                  history: state.history.map((h) =>
                    h.id === historyId ? { ...h, translations: rest } : h
                  ),
                });
              }
            }
            setTranslations((prev) => {
              const next = { ...prev };
              delete next[pageIndex];
              return next;
            });
            QueueManager.retranslatePage(pageIndex, saveCallback);
          },
        },
      ]
    );
  };

  return (
    <View style={styles.container}>
      <View style={styles.flex}>
        <FlashList
          data={pages}
          keyExtractor={(item, idx) => idx + '-' + item}
          onViewableItemsChanged={onViewableItemsChanged}
          viewabilityConfig={VIEWABILITY_CONFIG}
          extraData={translations}
          // Item manhwa bisa setinggi ~3500px; drawDistance kecil mengurangi
          // jumlah halaman off-screen yang ikut di-mount sekaligus.
          drawDistance={400}
          renderItem={({ item, index }) => (
            <SkiaTranslatedPage
              filePath={item}
              boxes={translations[index] ?? EMPTY}
            />
          )}
        />
      </View>

      <View style={[styles.topBar, { top: insets.top + 12 }]}>
        <TouchableOpacity onPress={() => navigation.goBack()} style={styles.backBtn}>
          <Text style={styles.backText}>Kembali</Text>
        </TouchableOpacity>

        <TouchableOpacity onPress={handleRetranslate} style={styles.retranslateBtn}>
          <Text style={styles.backText}>Ulangi Halaman Ini</Text>
        </TouchableOpacity>
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#000000' },
  flex: { flex: 1 },
  topBar: {
    position: 'absolute',
    left: 16,
    right: 16,
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  backBtn: {
    backgroundColor: 'rgba(0,0,0,0.65)',
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.2)',
  },
  retranslateBtn: {
    backgroundColor: 'rgba(124, 92, 255, 0.85)',
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.2)',
  },
  backText: { color: '#FFFFFF', fontWeight: '600' },
});
