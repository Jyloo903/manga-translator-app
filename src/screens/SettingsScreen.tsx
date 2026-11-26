import React, { useCallback, useEffect, useState } from 'react';
import {
  Alert,
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useAppStore } from '../store/useAppStore';
import { KeyManager, KeyTestResult } from '../services/KeyManager';
import { clearImageCache, getCacheSizeMB } from '../services/ScraperService';
import { theme } from '../theme';

const LANGUAGES = ['Indonesia', 'Inggris', 'Jepang', 'Melayu', 'Spanyol'];
const todayStr = () => new Date().toISOString().split('T')[0];

export const SettingsScreen = ({ navigation }: any) => {
  const insets = useSafeAreaInsets();
  const {
    apiKeys,
    modelPriority,
    targetLanguage,
    addApiKey,
    removeApiKey,
    setModelPriority,
    setTargetLanguage,
    exportSettingsJSON,
    importSettingsJSON,
    clearHistory,
  } = useAppStore();

  const [newKey, setNewKey] = useState('');
  const [newLabel, setNewLabel] = useState('');
  const [importText, setImportText] = useState('');
  const [cacheMB, setCacheMB] = useState(0);
  const [keyTests, setKeyTests] = useState<Record<string, KeyTestResult | 'pending'>>({});

  const runKeyTest = async (id: string, key: string) => {
    const model = modelPriority[0] ?? 'gemini-3.1-flash-lite';
    setKeyTests((prev) => ({ ...prev, [id]: 'pending' }));
    const result = await KeyManager.testKey(key, model);
    setKeyTests((prev) => ({ ...prev, [id]: result }));
  };

  const testBadge = (r: KeyTestResult | 'pending' | undefined) => {
    if (!r) return null;
    if (r === 'pending') return { text: 'Tes...', color: theme.muted };
    switch (r.status) {
      case 'ok': return { text: 'OK', color: theme.ok };
      case 'cooldown': return { text: 'Kuota/429', color: theme.warn };
      case 'forbidden': return { text: '403 Billing', color: theme.danger };
      case 'invalid': return { text: 'Key invalid', color: theme.danger };
      case 'network': return { text: 'Network', color: theme.warn };
      default: return { text: `HTTP ${r.httpStatus}`, color: theme.danger };
    }
  };

  const refreshCache = useCallback(() => {
    getCacheSizeMB().then(setCacheMB).catch(() => setCacheMB(0));
  }, []);
  useEffect(refreshCache, [refreshCache]);

  const handleAddKey = () => {
    const key = newKey.trim();
    if (!key) return;
    if (apiKeys.some((k) => k.key === key)) return Alert.alert('Key sudah ada');
    addApiKey(key, newLabel.trim() || `Key ${apiKeys.length + 1}`);
    setNewKey('');
    setNewLabel('');
  };

  const confirmRemove = (id: string, label: string) =>
    Alert.alert('Hapus key?', label, [
      { text: 'Batal', style: 'cancel' },
      { text: 'Hapus', style: 'destructive', onPress: () => removeApiKey(id) },
    ]);

  const moveModel = (idx: number, dir: -1 | 1) => {
    const j = idx + dir;
    if (j < 0 || j >= modelPriority.length) return;
    const next = [...modelPriority];
    [next[idx], next[j]] = [next[j], next[idx]];
    setModelPriority(next);
  };

  const handleExport = () => {
    Share.share({ message: exportSettingsJSON(), title: 'manga-translator-settings.json' }).catch(
      () => {}
    );
  };

  const handleImport = () => {
    if (!importText.trim()) return;
    const ok = importSettingsJSON(importText.trim());
    Alert.alert(ok ? 'Berhasil' : 'Gagal', ok ? 'Pengaturan diimpor.' : 'Format JSON tidak valid.');
    if (ok) setImportText('');
  };

  const handleClearCache = () =>
    Alert.alert('Bersihkan cache?', 'Gambar yang diunduh akan dihapus (riwayat ikut dibersihkan).', [
      { text: 'Batal', style: 'cancel' },
      {
        text: 'Bersihkan',
        style: 'destructive',
        onPress: async () => {
          await clearImageCache();
          clearHistory();
          refreshCache();
        },
      },
    ]);

  const today = todayStr();

  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={{ paddingTop: insets.top + 12, paddingBottom: insets.bottom + 32 }}
      keyboardShouldPersistTaps="handled"
    >
      <View style={styles.header}>
        <Pressable onPress={() => navigation.goBack()} hitSlop={12}>
          <Text style={styles.back}>← Kembali</Text>
        </Pressable>
        <Text style={styles.title}>Pengaturan</Text>
      </View>

      {/* API KEY */}
      <Text style={styles.section}>Gemini API Key</Text>
      <View style={styles.card}>
        {apiKeys.length === 0 && <Text style={styles.muted}>Belum ada key.</Text>}
        {apiKeys.map((k) => {
          const cooling = KeyManager.isCoolingDown(k.id);
          const test = keyTests[k.id];
          const tb = testBadge(test);
          return (
            <Pressable
              key={k.id}
              style={styles.keyRow}
              onLongPress={() => confirmRemove(k.id, k.label)}
            >
              <View style={styles.flex}>
                <Text style={styles.keyLabel}>{k.label}</Text>
                <Text style={styles.muted}>
                  ••••{k.key.slice(-4)} · hari ini: {k.dailyUsage?.[today] ?? 0} request
                </Text>
                {test && test !== 'pending' && (
                  <Text style={[styles.muted, { color: tb?.color }]} numberOfLines={2}>
                    {tb?.text} Â· {test.elapsedMs}ms{test.status !== 'ok' ? ` Â· ${test.message}` : ''}
                  </Text>
                )}
              </View>
              <Pressable
                style={styles.testBtn}
                onPress={() => runKeyTest(k.id, k.key)}
                disabled={test === 'pending'}
                hitSlop={6}
              >
                <Text style={styles.testBtnText}>{test === 'pending' ? 'â€¦' : 'Tes'}</Text>
              </Pressable>
              <View
                style={[
                  styles.badge,
                  { backgroundColor: cooling ? theme.warn : theme.ok },
                ]}
              >
                <Text style={styles.badgeText}>{cooling ? 'Cooldown' : 'Aktif'}</Text>
              </View>
            </Pressable>
          );
        })}
        {apiKeys.length > 0 && <Text style={styles.hint}>Tahan lama pada key untuk menghapus.</Text>}

        <TextInput
          style={styles.input}
          value={newLabel}
          onChangeText={setNewLabel}
          placeholder="Label (opsional)"
          placeholderTextColor={theme.muted}
        />
        <TextInput
          style={styles.input}
          value={newKey}
          onChangeText={setNewKey}
          placeholder="Tempel API Key"
          placeholderTextColor={theme.muted}
          autoCapitalize="none"
          autoCorrect={false}
          secureTextEntry
        />
        <Pressable style={styles.primaryBtn} onPress={handleAddKey}>
          <Text style={styles.primaryText}>Tambah Key</Text>
        </Pressable>
      </View>

      {/* MODEL */}
      <Text style={styles.section}>Prioritas Model</Text>
      <View style={styles.card}>
        {modelPriority.map((m, i) => (
          <View key={m} style={styles.modelRow}>
            <Text style={styles.rank}>{i + 1}</Text>
            <Text style={[styles.keyLabel, styles.flex]} numberOfLines={1}>
              {m}
            </Text>
            <Pressable style={styles.arrow} onPress={() => moveModel(i, -1)} hitSlop={8}>
              <Text style={styles.arrowText}>↑</Text>
            </Pressable>
            <Pressable style={styles.arrow} onPress={() => moveModel(i, 1)} hitSlop={8}>
              <Text style={styles.arrowText}>↓</Text>
            </Pressable>
          </View>
        ))}
        <Text style={styles.hint}>Model di atas dicoba duluan. Kalau 503/404, pindah ke bawahnya.</Text>
      </View>

      {/* BAHASA */}
      <Text style={styles.section}>Bahasa Terjemahan</Text>
      <View style={[styles.card, styles.chipWrap]}>
        {LANGUAGES.map((l) => {
          const active = l === targetLanguage;
          return (
            <Pressable
              key={l}
              style={[styles.chip, active && styles.chipActive]}
              onPress={() => setTargetLanguage(l)}
            >
              <Text style={[styles.chipText, active && styles.chipTextActive]}>{l}</Text>
            </Pressable>
          );
        })}
      </View>

      {/* EXPORT / IMPORT */}
      <Text style={styles.section}>Backup</Text>
      <View style={styles.card}>
        <Pressable style={styles.secondaryBtn} onPress={handleExport}>
          <Text style={styles.secondaryText}>Export Pengaturan (JSON)</Text>
        </Pressable>
        <Text style={styles.hint}>File export berisi API key asli. Simpan di tempat aman.</Text>
        <TextInput
          style={[styles.input, styles.multiline]}
          value={importText}
          onChangeText={setImportText}
          placeholder="Tempel JSON di sini untuk import"
          placeholderTextColor={theme.muted}
          multiline
          autoCapitalize="none"
          autoCorrect={false}
        />
        <Pressable style={styles.secondaryBtn} onPress={handleImport}>
          <Text style={styles.secondaryText}>Import</Text>
        </Pressable>
      </View>

      {/* CACHE */}
      <Text style={styles.section}>Penyimpanan</Text>
      <View style={styles.card}>
        <Text style={styles.muted}>Cache gambar: {cacheMB.toFixed(1)} MB</Text>
        <Pressable style={styles.dangerBtn} onPress={handleClearCache}>
          <Text style={styles.dangerText}>Bersihkan Cache Gambar</Text>
        </Pressable>
      </View>
    </ScrollView>
  );
};

const styles = StyleSheet.create({
  flex: { flex: 1 },
  container: { flex: 1, backgroundColor: theme.bg, paddingHorizontal: 20 },
  header: { marginBottom: 8 },
  back: { color: theme.accent, fontSize: 14, fontWeight: '600', marginBottom: 8 },
  title: { color: theme.text, fontSize: 26, fontWeight: '700' },
  section: { color: theme.text, fontSize: 15, fontWeight: '600', marginTop: 24, marginBottom: 10 },
  card: {
    backgroundColor: theme.surface,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: theme.border,
    padding: 14,
    gap: 10,
  },
  muted: { color: theme.muted, fontSize: 12 },
  hint: { color: theme.muted, fontSize: 11 },
  keyRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  testBtn: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 10,
    backgroundColor: theme.surfaceAlt,
    borderWidth: 1,
    borderColor: theme.border,
  },
  testBtnText: { color: theme.text, fontSize: 12, fontWeight: '600' },
  keyLabel: { color: theme.text, fontSize: 14, fontWeight: '500' },
  badge: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 10 },
  badgeText: { color: '#000000', fontSize: 11, fontWeight: '700' },
  input: {
    backgroundColor: theme.surfaceAlt,
    color: theme.text,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 11,
    fontSize: 14,
  },
  multiline: { minHeight: 90, textAlignVertical: 'top' },
  primaryBtn: {
    backgroundColor: theme.accent,
    borderRadius: 12,
    paddingVertical: 13,
    alignItems: 'center',
  },
  primaryText: { color: '#FFFFFF', fontWeight: '600' },
  secondaryBtn: {
    borderRadius: 12,
    paddingVertical: 12,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: theme.border,
  },
  secondaryText: { color: theme.text, fontWeight: '500' },
  dangerBtn: {
    borderRadius: 12,
    paddingVertical: 12,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: theme.danger,
  },
  dangerText: { color: theme.danger, fontWeight: '600' },
  modelRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  rank: { color: theme.accent, fontWeight: '700', width: 16 },
  arrow: {
    width: 32,
    height: 32,
    borderRadius: 8,
    backgroundColor: theme.surfaceAlt,
    alignItems: 'center',
    justifyContent: 'center',
  },
  arrowText: { color: theme.text, fontSize: 16 },
  chipWrap: { flexDirection: 'row', flexWrap: 'wrap' },
  chip: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 20,
    backgroundColor: theme.surfaceAlt,
  },
  chipActive: { backgroundColor: theme.accent },
  chipText: { color: theme.muted, fontSize: 13 },
  chipTextActive: { color: '#FFFFFF', fontWeight: '600' },
});