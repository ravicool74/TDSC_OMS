import React, { useCallback, useMemo, useState } from 'react';
import { View, Text, StyleSheet, FlatList, Pressable, TextInput, Modal, ScrollView, Platform, RefreshControl } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { colors, spacing, radius, font } from '@/src/theme';
import { api } from '@/src/api';
import { Card, EmptyState, ScreenLoader, Avatar } from '@/src/ui';
import { ScreenHeader } from '@/src/ScreenHeader';
import { useAuth } from '@/src/AuthContext';

type FilterMode = 'date' | 'week' | 'month' | 'custom' | 'all';

const todayISO = () => {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
};

const monthISO = (isoDate: string) => isoDate.slice(0, 7);

const shiftDays = (isoDate: string, delta: number) => {
  try {
    const dt = new Date(`${isoDate}T00:00:00`);
    dt.setDate(dt.getDate() + delta);
    const y = dt.getFullYear();
    const m = String(dt.getMonth() + 1).padStart(2, '0');
    const day = String(dt.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  } catch {
    return todayISO();
  }
};

const shiftMonth = (ym: string, delta: number) => {
  try {
    const [y, m] = ym.split('-').map(Number);
    const dt = new Date(y, m - 1 + delta, 1);
    return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}`;
  } catch {
    return monthISO(todayISO());
  }
};

const ACTION_COLOR = (act: string) => {
  const a = (act || '').toLowerCase();
  if (a.includes('login')) return { bg: '#DCFCE7', fg: '#059669' };
  if (a.includes('delete') || a.includes('reject')) return { bg: '#FEE2E2', fg: '#DC2626' };
  if (a.includes('create') || a.includes('add') || a.includes('upload')) return { bg: '#DBEAFE', fg: '#2563EB' };
  if (a.includes('update') || a.includes('edit') || a.includes('workflow')) return { bg: '#FEF3C7', fg: '#D97706' };
  return { bg: '#F1F5F9', fg: '#475569' };
};

export default function UserActivityScreen() {
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin' || user?.role === 'super_admin';

  const [mode, setMode] = useState<FilterMode>('date');
  const [dateStr, setDateStr] = useState(todayISO());
  const [monthStr, setMonthStr] = useState(monthISO(todayISO()));
  const [fromDate, setFromDate] = useState(shiftDays(todayISO(), -7));
  const [toDate, setToDate] = useState(todayISO());
  const [selectedUserId, setSelectedUserId] = useState<string>('');
  const [searchQuery, setSearchQuery] = useState('');

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [items, setItems] = useState<any[]>([]);
  const [usersSummary, setUsersSummary] = useState<any[]>([]);
  const [directoryUsers, setDirectoryUsers] = useState<any[]>([]);
  const [filterRange, setFilterRange] = useState<{ from_ist?: string; to_ist?: string }>({});
  const [selectedItem, setSelectedItem] = useState<any | null>(null);

  const load = useCallback(async () => {
    if (!isAdmin) return;
    try {
      const [res, dirUsers] = await Promise.all([
        api.getUserActivity({
          mode,
          date: dateStr,
          month: monthStr,
          from_date: fromDate,
          to_date: toDate,
          user_id: selectedUserId || undefined,
          q: searchQuery.trim() || undefined,
          limit: 500,
        }),
        directoryUsers.length ? Promise.resolve(directoryUsers) : api.getUserActivityUsers().catch(() => []),
      ]);
      setItems(res?.items || []);
      setUsersSummary(res?.users_summary || []);
      setFilterRange(res?.filter_range || {});
      if (Array.isArray(dirUsers) && dirUsers.length && !directoryUsers.length) {
        setDirectoryUsers(dirUsers);
      }
    } catch {
      setItems([]);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [isAdmin, mode, dateStr, monthStr, fromDate, toDate, selectedUserId, searchQuery]);

  useFocusEffect(useCallback(() => { load(); }, [load]));

  // Merge active counts from usersSummary onto directoryUsers for easy picking
  const userChips = useMemo(() => {
    const countMap: Record<string, number> = {};
    usersSummary.forEach(s => { countMap[s.user_id] = s.count; });
    const merged: any[] = [];
    const seen = new Set<string>();
    usersSummary.forEach(s => {
      seen.add(s.user_id);
      merged.push({ user_id: s.user_id, name: s.user_name, role: s.user_role, count: s.count });
    });
    directoryUsers.forEach(u => {
      if (!seen.has(u.user_id)) {
        merged.push({ user_id: u.user_id, name: u.name, role: u.role, count: countMap[u.user_id] || 0 });
      }
    });
    return merged;
  }, [usersSummary, directoryUsers]);

  if (!isAdmin) {
    return (
      <View style={styles.container}>
        <ScreenHeader title="User Activity" />
        <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center', padding: spacing.xl }}>
          <Ionicons name="lock-closed" size={42} color={colors.error} />
          <Text style={{ fontSize: 18, fontWeight: '800', marginTop: 12, color: colors.onSurface }}>Admin Access Only</Text>
          <Text style={{ fontSize: 13, color: colors.muted, textAlign: 'center', marginTop: 6 }}>
            User Activity audit trail sirf Administrator ke liye uplabdh hai.
          </Text>
        </View>
      </View>
    );
  }

  return (
    <View style={styles.container} testID="user-activity-screen">
      <ScreenHeader
        title="User Activity Audit"
        right={(
          <Pressable onPress={() => { setRefreshing(true); load(); }} style={styles.refreshHdrBtn}>
            <Ionicons name="refresh" size={18} color={colors.brandPrimary} />
          </Pressable>
        )}
      />

      {/* Mode Tabs: Date Wise | Week Wise | Month Wise | Custom | All */}
      <View style={styles.modeTabsBar}>
        {[
          { key: 'date', label: 'Date Wise' },
          { key: 'week', label: 'Week Wise' },
          { key: 'month', label: 'Month Wise' },
          { key: 'custom', label: 'Custom Date' },
          { key: 'all', label: 'All' },
        ].map(m => {
          const active = mode === m.key;
          return (
            <Pressable
              key={m.key}
              onPress={() => setMode(m.key as FilterMode)}
              style={[styles.modeTabChip, active && styles.modeTabChipActive]}
              testID={`mode-${m.key}`}
            >
              <Text style={[styles.modeTabText, active && { color: '#FFF' }]}>{m.label}</Text>
            </Pressable>
          );
        })}
      </View>

      {/* Date / Week / Month / Custom Controls */}
      <View style={styles.dateControlsBox}>
        {mode === 'date' && (
          <View style={styles.dateNavRow}>
            <Pressable onPress={() => setDateStr(shiftDays(dateStr, -1))} style={styles.navArrowBtn}>
              <Ionicons name="chevron-back" size={16} color={colors.brandPrimary} />
              <Text style={styles.navArrowTxt}>Prev Day</Text>
            </Pressable>
            <TextInput
              style={styles.dateInputBox}
              value={dateStr}
              onChangeText={setDateStr}
              placeholder="YYYY-MM-DD"
            />
            <Pressable onPress={() => setDateStr(todayISO())} style={styles.todayChip}>
              <Text style={styles.todayChipTxt}>Today</Text>
            </Pressable>
            <Pressable onPress={() => setDateStr(shiftDays(dateStr, 1))} style={styles.navArrowBtn}>
              <Text style={styles.navArrowTxt}>Next Day</Text>
              <Ionicons name="chevron-forward" size={16} color={colors.brandPrimary} />
            </Pressable>
          </View>
        )}

        {mode === 'week' && (
          <View style={styles.dateNavRow}>
            <Pressable onPress={() => setDateStr(shiftDays(dateStr, -7))} style={styles.navArrowBtn}>
              <Ionicons name="chevron-back" size={16} color={colors.brandPrimary} />
              <Text style={styles.navArrowTxt}>Prev Week</Text>
            </Pressable>
            <Text style={styles.rangeDisplayText}>
              {filterRange.from_ist || dateStr} → {filterRange.to_ist || dateStr}
            </Text>
            <Pressable onPress={() => setDateStr(todayISO())} style={styles.todayChip}>
              <Text style={styles.todayChipTxt}>This Week</Text>
            </Pressable>
            <Pressable onPress={() => setDateStr(shiftDays(dateStr, 7))} style={styles.navArrowBtn}>
              <Text style={styles.navArrowTxt}>Next Week</Text>
              <Ionicons name="chevron-forward" size={16} color={colors.brandPrimary} />
            </Pressable>
          </View>
        )}

        {mode === 'month' && (
          <View style={styles.dateNavRow}>
            <Pressable onPress={() => setMonthStr(shiftMonth(monthStr, -1))} style={styles.navArrowBtn}>
              <Ionicons name="chevron-back" size={16} color={colors.brandPrimary} />
              <Text style={styles.navArrowTxt}>Prev Month</Text>
            </Pressable>
            <TextInput
              style={styles.dateInputBox}
              value={monthStr}
              onChangeText={setMonthStr}
              placeholder="YYYY-MM"
            />
            <Pressable onPress={() => setMonthStr(monthISO(todayISO()))} style={styles.todayChip}>
              <Text style={styles.todayChipTxt}>This Month</Text>
            </Pressable>
            <Pressable onPress={() => setMonthStr(shiftMonth(monthStr, 1))} style={styles.navArrowBtn}>
              <Text style={styles.navArrowTxt}>Next Month</Text>
              <Ionicons name="chevron-forward" size={16} color={colors.brandPrimary} />
            </Pressable>
          </View>
        )}

        {mode === 'custom' && (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <View style={{ flex: 1 }}>
              <Text style={styles.smallLbl}>From Date</Text>
              <TextInput style={styles.dateInputBox} value={fromDate} onChangeText={setFromDate} placeholder="YYYY-MM-DD" />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.smallLbl}>To Date</Text>
              <TextInput style={styles.dateInputBox} value={toDate} onChangeText={setToDate} placeholder="YYYY-MM-DD" />
            </View>
            <Pressable onPress={load} style={styles.applyCustomBtn}>
              <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 12 }}>Apply</Text>
            </Pressable>
          </View>
        )}

        {/* User / Keyword Search Bar */}
        <View style={styles.searchBar}>
          <Ionicons name="search" size={17} color={colors.muted} />
          <TextInput
            placeholder="Search user name, email, module, action, or record..."
            value={searchQuery}
            onChangeText={setSearchQuery}
            onSubmitEditing={load}
            style={styles.searchInput}
          />
          {searchQuery ? (
            <Pressable onPress={() => setSearchQuery('')}>
              <Ionicons name="close-circle" size={17} color={colors.muted} />
            </Pressable>
          ) : null}
        </View>

        {/* User Filter Quick Chips */}
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6, paddingTop: 2 }}>
          <Pressable
            onPress={() => setSelectedUserId('')}
            style={[styles.userChip, !selectedUserId && styles.userChipActive]}
          >
            <Text style={[styles.userChipText, !selectedUserId && { color: '#FFF' }]}>
              All Users ({items.length})
            </Text>
          </Pressable>
          {userChips.map(u => {
            const active = selectedUserId === u.user_id;
            return (
              <Pressable
                key={u.user_id}
                onPress={() => setSelectedUserId(active ? '' : u.user_id)}
                style={[styles.userChip, active && styles.userChipActive]}
              >
                <Text style={[styles.userChipText, active && { color: '#FFF' }]}>
                  {u.name} ({u.count})
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>
      </View>

      {/* Active Users Summary Strip */}
      {usersSummary.length > 0 && (
        <View style={styles.summaryStrip}>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
            {usersSummary.map(us => (
              <Pressable
                key={us.user_id}
                onPress={() => setSelectedUserId(selectedUserId === us.user_id ? '' : us.user_id)}
                style={[styles.summaryCard, selectedUserId === us.user_id && styles.summaryCardActive]}
              >
                <Avatar name={us.user_name || 'U'} size={28} />
                <View>
                  <Text style={styles.summaryName}>{us.user_name} <Text style={{ color: colors.muted, fontWeight: '500' }}>({us.count})</Text></Text>
                  <Text style={styles.summaryMeta}>First: {us.first_activity}</Text>
                  <Text style={styles.summaryMeta}>Last: {us.last_activity}</Text>
                </View>
              </Pressable>
            ))}
          </ScrollView>
        </View>
      )}

      {/* Activity Timeline */}
      {loading ? (
        <ScreenLoader />
      ) : items.length === 0 ? (
        <EmptyState
          icon="pulse-outline"
          title="No User Activity Found"
          subtitle="Try selecting a different Date, Week, Month, or User filter."
        />
      ) : (
        <FlatList
          data={items}
          keyExtractor={(item, i) => item.id || String(i)}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); load(); }} />}
          contentContainerStyle={styles.listContent}
          renderItem={({ item }) => {
            const clr = ACTION_COLOR(item.action);
            return (
              <Card>
                <Pressable onPress={() => setSelectedItem(item)} style={styles.actCard}>
                  <Avatar name={item.user_name || 'U'} size={36} />
                  <View style={{ flex: 1 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                      <Text style={styles.actUserName} numberOfLines={1}>
                        {item.user_name || 'System'} <Text style={styles.actUserRole}>({(item.user_role || 'staff').toUpperCase()})</Text>
                      </Text>
                      <Text style={styles.actDateTime}>
                        {item.date_ist} • {item.time_ist}
                      </Text>
                    </View>

                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 4, flexWrap: 'wrap' }}>
                      <View style={[styles.badge, { backgroundColor: clr.bg }]}>
                        <Text style={[styles.badgeTxt, { color: clr.fg }]}>{(item.action || '').replace(/_/g, ' ').toUpperCase()}</Text>
                      </View>
                      <View style={styles.moduleBadge}>
                        <Text style={styles.moduleBadgeTxt}>{item.module}</Text>
                      </View>
                      {item.record_id ? (
                        <Text style={styles.recTxt}>#{item.record_id}</Text>
                      ) : null}
                    </View>

                    <Text style={styles.actSummary} numberOfLines={2}>{item.summary}</Text>
                  </View>
                  <Ionicons name="chevron-forward" size={16} color={colors.muted} />
                </Pressable>
              </Card>
            );
          }}
        />
      )}

      {/* Detail Inspector Modal */}
      <Modal visible={!!selectedItem} animationType="fade" transparent onRequestClose={() => setSelectedItem(null)}>
        <View style={styles.modalOverlay}>
          <View style={styles.modalBox}>
            <View style={styles.modalHeader}>
              <View>
                <Text style={styles.modalTitle}>User Activity Detail</Text>
                <Text style={styles.subText}>{selectedItem?.date_ist} at {selectedItem?.time_ist}</Text>
              </View>
              <Pressable onPress={() => setSelectedItem(null)}>
                <Ionicons name="close" size={24} color={colors.muted} />
              </Pressable>
            </View>

            <ScrollView contentContainerStyle={{ padding: spacing.lg, gap: 10 }}>
              <View style={styles.metaRow}><Text style={styles.metaLabel}>User:</Text><Text style={styles.metaVal}>{selectedItem?.user_name} ({selectedItem?.user_email})</Text></View>
              <View style={styles.metaRow}><Text style={styles.metaLabel}>User ID / Role:</Text><Text style={styles.metaVal}>{selectedItem?.user_id} ({selectedItem?.user_role})</Text></View>
              <View style={styles.metaRow}><Text style={styles.metaLabel}>Module & Action:</Text><Text style={styles.metaVal}>{selectedItem?.module} → {selectedItem?.action}</Text></View>
              <View style={styles.metaRow}><Text style={styles.metaLabel}>Date & Time (IST):</Text><Text style={styles.metaVal}>{selectedItem?.date_ist} {selectedItem?.time_ist}</Text></View>
              {selectedItem?.path ? <View style={styles.metaRow}><Text style={styles.metaLabel}>Endpoint / Path:</Text><Text style={styles.metaVal}>{selectedItem?.method} {selectedItem?.path}</Text></View> : null}
              {selectedItem?.ip_address ? <View style={styles.metaRow}><Text style={styles.metaLabel}>IP Address:</Text><Text style={styles.metaVal}>{selectedItem?.ip_address}</Text></View> : null}
              {selectedItem?.summary ? (
                <View>
                  <Text style={styles.valHeading}>Activity Description:</Text>
                  <View style={styles.jsonBox}><Text style={{ fontSize: 12, color: colors.onSurface }}>{selectedItem.summary}</Text></View>
                </View>
              ) : null}
              {selectedItem?.old_value != null ? (
                <View>
                  <Text style={styles.valHeading}>Previous State (Old Value):</Text>
                  <View style={styles.jsonBox}><Text style={styles.jsonText}>{JSON.stringify(selectedItem.old_value, null, 2)}</Text></View>
                </View>
              ) : null}
              {selectedItem?.new_value != null ? (
                <View>
                  <Text style={styles.valHeading}>New State (Updated Value):</Text>
                  <View style={styles.jsonBox}><Text style={styles.jsonText}>{JSON.stringify(selectedItem.new_value, null, 2)}</Text></View>
                </View>
              ) : null}
            </ScrollView>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.surfaceSecondary },
  refreshHdrBtn: { width: 34, height: 34, borderRadius: 17, backgroundColor: '#EFF6FF', alignItems: 'center', justifyContent: 'center' },
  modeTabsBar: { flexDirection: 'row', gap: 6, paddingHorizontal: spacing.md, paddingVertical: 8, backgroundColor: colors.surface, borderBottomWidth: 1, borderBottomColor: colors.border, flexWrap: 'wrap' },
  modeTabChip: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: radius.pill, backgroundColor: '#F1F5F9' },
  modeTabChipActive: { backgroundColor: colors.brandPrimary },
  modeTabText: { fontSize: 12, fontWeight: '700', color: '#475569' },

  dateControlsBox: { padding: spacing.md, backgroundColor: colors.surface, borderBottomWidth: 1, borderBottomColor: colors.border, gap: 8 },
  dateNavRow: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  navArrowBtn: { flexDirection: 'row', alignItems: 'center', gap: 3, backgroundColor: '#EFF6FF', paddingHorizontal: 8, paddingVertical: 6, borderRadius: radius.sm },
  navArrowTxt: { fontSize: 11, fontWeight: '700', color: colors.brandPrimary },
  dateInputBox: { backgroundColor: colors.surfaceSecondary, borderWidth: 1, borderColor: colors.border, borderRadius: radius.sm, paddingHorizontal: 10, paddingVertical: 6, fontSize: 12, fontWeight: '700', color: colors.onSurface, minWidth: 110, textAlign: 'center' },
  todayChip: { backgroundColor: '#059669', paddingHorizontal: 10, paddingVertical: 6, borderRadius: radius.sm },
  todayChipTxt: { fontSize: 11, fontWeight: '800', color: '#FFF' },
  rangeDisplayText: { fontSize: 12, fontWeight: '800', color: colors.onSurface, paddingHorizontal: 6 },
  smallLbl: { fontSize: 10, fontWeight: '700', color: colors.muted, marginBottom: 2 },
  applyCustomBtn: { backgroundColor: colors.brandPrimary, paddingHorizontal: 14, paddingVertical: 9, borderRadius: radius.sm, marginTop: 14 },

  searchBar: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, paddingVertical: 7, backgroundColor: colors.surfaceSecondary, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border },
  searchInput: { flex: 1, fontSize: 13, color: colors.onSurface },

  userChip: { paddingHorizontal: 10, paddingVertical: 5, borderRadius: radius.pill, backgroundColor: '#F1F5F9', borderWidth: 1, borderColor: '#E2E8F0' },
  userChipActive: { backgroundColor: '#0F172A', borderColor: '#0F172A' },
  userChipText: { fontSize: 11, fontWeight: '700', color: '#334155' },

  summaryStrip: { paddingHorizontal: spacing.md, paddingVertical: 8, backgroundColor: '#F8FAFC', borderBottomWidth: 1, borderBottomColor: colors.border },
  summaryCard: { flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: '#FFF', borderWidth: 1, borderColor: '#E2E8F0', borderRadius: radius.md, paddingHorizontal: 10, paddingVertical: 6 },
  summaryCardActive: { borderColor: colors.brandPrimary, backgroundColor: '#EFF6FF' },
  summaryName: { fontSize: 12, fontWeight: '800', color: '#0F172A' },
  summaryMeta: { fontSize: 10, color: colors.muted },

  listContent: { padding: spacing.md, gap: 10, paddingBottom: 80 },
  actCard: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  actUserName: { fontSize: 13, fontWeight: '800', color: colors.onSurface, flex: 1 },
  actUserRole: { fontSize: 10, fontWeight: '700', color: colors.muted },
  actDateTime: { fontSize: 11, fontWeight: '700', color: colors.brandPrimary },
  badge: { paddingHorizontal: 6, paddingVertical: 2, borderRadius: 4 },
  badgeTxt: { fontSize: 9, fontWeight: '900' },
  moduleBadge: { paddingHorizontal: 6, paddingVertical: 2, borderRadius: 4, backgroundColor: '#F1F5F9' },
  moduleBadgeTxt: { fontSize: 10, fontWeight: '700', color: '#334155' },
  recTxt: { fontSize: 10, color: colors.muted, fontWeight: '600' },
  actSummary: { fontSize: 12, color: '#334155', marginTop: 4 },

  modalOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'center', padding: spacing.lg },
  modalBox: { backgroundColor: colors.surface, borderRadius: radius.xl, maxHeight: '85%' },
  modalHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', padding: spacing.lg, borderBottomWidth: 1, borderBottomColor: colors.border },
  modalTitle: { fontSize: font.lg, fontWeight: '800', color: colors.onSurface },
  subText: { fontSize: 11, color: colors.muted },
  metaRow: { flexDirection: 'row', justifyContent: 'space-between', gap: 10 },
  metaLabel: { fontSize: 12, color: colors.muted, fontWeight: '600' },
  metaVal: { fontSize: 12, color: colors.onSurface, fontWeight: '700', flex: 1, textAlign: 'right' },
  valHeading: { fontSize: 12, fontWeight: '700', color: colors.onSurface, marginTop: 6, marginBottom: 4 },
  jsonBox: { padding: spacing.sm, backgroundColor: colors.surfaceSecondary, borderRadius: radius.sm, borderWidth: 1, borderColor: colors.border },
  jsonText: { fontSize: 10, fontFamily: Platform.OS === 'ios' ? 'Courier' : 'monospace', color: colors.onSurface },
});
