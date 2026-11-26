import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import RNFS from 'react-native-fs';
import { launchImageLibrary } from 'react-native-image-picker';
import ReceiveSharingIntent from 'react-native-receive-sharing-intent';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useAppStore } from '../store/useAppStore';
import { loadChapterFromUrl, importLocalImages, ChapterResult } from '../services/ScraperService';
import { theme } from '../theme';

export const HomeScreen = ({ navigation }: any) => {
  const insets = useSafeAreaInsets();
  const history = useAppStore((s) => s.history);
  const apiKeyCount = useAppStore((s) => s.apiKeys.length);
  const addHistory = useAppStore((s) => s.addHistory);
  const removeHistory = useAppStore((s) => s.removeHistory);

  const [link, setLink] = useState('');
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState('');

  const openReader = useCallback(
    (res: ChapterResult, url?: string) => {
      const existing = url
        ? useAppStore.getState().history.find((h) => h.url === url)
        : undefined;
      const id = existing?.id ?? Date.now().toString();
      addHistory({
        id,
        title: res.title,
        url,
        pages: res.pages,
        date: new Date().toISOString(),
        translations: existing?.translations,
      });
      navigation.navigate('Reader', { pages: res.pages, historyId: id });
    },
    [addHistory, navigation]
  );

  const guardKeys = useCallback(() => {
    if (apiKeyCount > 0) return true;
    Alert.alert('API Key belum ada', 'Tambahkan minimal satu Gemini API Key di Pengaturan.', [
      { text: 'Batal', style: 'cancel' },
      { text: 'Ke Pengaturan', onPress: () => navigation.navigate('Settings') },
    ]);
    return false;
  }, [apiKeyCount, navigation]);

  const submit = useCallback(
    async (rawUrl: string) => {
      const url = rawUrl.match(/https?:\/\/\S+/)?.[0];
      if (!url) return Alert.alert('Link tidak valid', 'Masukkan link yang diawali http(s)://');
      if (busy || !guardKeys()) return;

      setBusy(true);
      setProgress('Mencari gambar...');
      try {
        const res = await loadChapterFromUrl(url, (d, t) => setProgress(`Mengunduh ${d}/${t}`));
        openReader(res, url);
      } catch (e: any) {
        Alert.alert('Gagal memuat', e?.message ?? 'Terjadi kesalahan');
      } finally {
        setBusy(false);
        setProgress('');
      }
    },
    [busy, guardKeys, openReader]
  );

  const pickFromGallery = async () => {
    if (busy || !guardKeys()) return;
    const result = await launchImageLibrary({ mediaType: 'photo', selectionLimit: 0 });
    const uris = (result.assets ?? []).map((a) => a.uri).filter(Boolean) as string[];
    if (uris.length === 0) return;

    setBusy(true);
    setProgress('Menyalin gambar...');
    try {
      openReader(await importLocalImages(uris));
    } catch (e: any) {
      Alert.alert('Gagal', e?.message ?? 'Tidak bisa membaca gambar');
    } finally {
      setBusy(false);
      setProgress('');
    }
  };

  const openHistory = async (item: (typeof history)[number]) => {
    if (item.pages.length > 0 && (await RNFS.exists(item.pages[0]))) {
      navigation.navigate('Reader', { pages: item.pages, historyId: item.id });
    } else if (item.url) {
      submit(item.url); // cache sudah dibersihkan, unduh ulang
    } else {
      Alert.alert('File hilang', 'Gambar sudah dihapus dari cache.');
    }
  };

  // Share Intent (link dari Chrome dll). Pakai ref supaya handler selalu versi terbaru.
  const submitRef = useRef(submit);
  submitRef.current = submit;

  useEffect(() => {
    ReceiveSharingIntent.getReceivedFiles(
      (files: any[]) => {
        const shared = files?.[0]?.weblink || files?.[0]?.text;
        const url = shared?.match(/https?:\/\/\S+/)?.[0];
        if (url) {
          setLink(url);
          submitRef.current(url);
        }
      },
      (err: any) => console.log('Share intent error', err),
      'MangaTranslatorShare'
    );
    return () => ReceiveSharingIntent.clearReceivedFiles();
  }, []);

  return (
    <KeyboardAvoidingView
      style={styles.flex}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <View style={[styles.container, { paddingTop: insets.top + 16 }]}>
        <View style={styles.headerRow}>
          <View>
            <Text style={styles.title}>Manga Translator</Text>
            <Text style={styles.subtitle}>Tempel link chapter atau pilih dari galeri</Text>
          </View>
          <Pressable style={styles.iconBtn} onPress={() => navigation.navigate('Settings')}>
            <Text style={styles.iconText}>⚙</Text>
          </Pressable>
        </View>

        <View style={styles.card}>
          <TextInput
            style={styles.input}
            value={link}
            onChangeText={setLink}
            placeholder="https://..."
            placeholderTextColor={theme.muted}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
            editable={!busy}
          />
          <Pressable
            style={[styles.primaryBtn, busy && styles.disabled]}
            onPress={() => submit(link)}
            disabled={busy}
          >
            {busy ? (
              <View style={styles.row}>
                <ActivityIndicator color="#FFFFFF" />
                <Text style={styles.primaryText}>{progress}</Text>
              </View>
            ) : (
              <Text style={styles.primaryText}>Terjemahkan</Text>
            )}
          </Pressable>
          <Pressable style={styles.secondaryBtn} onPress={pickFromGallery} disabled={busy}>
            <Text style={styles.secondaryText}>Pilih dari Galeri</Text>
          </Pressable>
        </View>

        <Text style={styles.sectionTitle}>Riwayat</Text>
        <FlatList
          data={history}
          keyExtractor={(h) => h.id}
          contentContainerStyle={{ paddingBottom: insets.bottom + 16 }}
          ListEmptyComponent={<Text style={styles.empty}>Belum ada riwayat bacaan.</Text>}
          renderItem={({ item }) => (
            <Pressable
              style={styles.historyItem}
              onPress={() => openHistory(item)}
              onLongPress={() =>
                Alert.alert('Hapus riwayat?', item.title, [
                  { text: 'Batal', style: 'cancel' },
                  { text: 'Hapus', style: 'destructive', onPress: () => removeHistory(item.id) },
                ])
              }
            >
              <Text style={styles.historyTitle} numberOfLines={1}>
                {item.title}
              </Text>
              <Text style={styles.historyMeta}>
                {item.pages.length} halaman · {new Date(item.date).toLocaleDateString('id-ID')}
              </Text>
            </Pressable>
          )}
        />
      </View>
    </KeyboardAvoidingView>
  );
};

const styles = StyleSheet.create({
  flex: { flex: 1 },
  container: { flex: 1, backgroundColor: theme.bg, paddingHorizontal: 20 },
  headerRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  title: { color: theme.text, fontSize: 26, fontWeight: '700' },
  subtitle: { color: theme.muted, fontSize: 13, marginTop: 2 },
  iconBtn: {
    width: 42,
    height: 42,
    borderRadius: 21,
    backgroundColor: theme.surface,
    borderWidth: 1,
    borderColor: theme.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  iconText: { color: theme.text, fontSize: 20 },
  card: {
    marginTop: 24,
    padding: 16,
    borderRadius: 16,
    backgroundColor: theme.surface,
    borderWidth: 1,
    borderColor: theme.border,
    gap: 12,
  },
  input: {
    backgroundColor: theme.surfaceAlt,
    color: theme.text,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 14,
  },
  primaryBtn: {
    backgroundColor: theme.accent,
    borderRadius: 12,
    paddingVertical: 14,
    alignItems: 'center',
  },
  disabled: { opacity: 0.7 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  primaryText: { color: '#FFFFFF', fontWeight: '600', fontSize: 15 },
  secondaryBtn: {
    borderRadius: 12,
    paddingVertical: 13,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: theme.border,
  },
  secondaryText: { color: theme.text, fontWeight: '500', fontSize: 14 },
  sectionTitle: { color: theme.text, fontSize: 16, fontWeight: '600', marginTop: 28, marginBottom: 10 },
  empty: { color: theme.muted, fontSize: 13, marginTop: 8 },
  historyItem: {
    backgroundColor: theme.surface,
    borderRadius: 12,
    padding: 14,
    marginBottom: 10,
    borderWidth: 1,
    borderColor: theme.border,
  },
  historyTitle: { color: theme.text, fontSize: 14, fontWeight: '600' },
  historyMeta: { color: theme.muted, fontSize: 12, marginTop: 4 },
});