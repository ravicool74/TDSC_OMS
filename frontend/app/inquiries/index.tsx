import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Linking,
  Modal,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import {
  api,
  InquiryChatMessage,
  InquiryStaffMember,
  InquiryStatus,
  PublicInquiriesSummary,
  PublicInquiry,
} from '@/src/api';
import { useAuth } from '@/src/AuthContext';
import { notify } from '@/src/dialog';
import { colors, font, radius, shadow, spacing } from '@/src/theme';
import { EmptyState, PrimaryButton, ScreenLoader, SecondaryButton } from '@/src/ui';

const STATUS_META: Record<
  InquiryStatus,
  { label: string; bg: string; fg: string; border: string }
> = {
  new: { label: 'New', bg: '#EFF6FF', fg: '#1D4ED8', border: '#BFDBFE' },
  contacted: { label: 'Contacted', bg: '#F5F3FF', fg: '#6D28D9', border: '#DDD6FE' },
  in_progress: { label: 'In Progress', bg: '#FFFBEB', fg: '#B45309', border: '#FDE68A' },
  converted: { label: 'Converted', bg: '#ECFDF5', fg: '#047857', border: '#A7F3D0' },
  closed: { label: 'Closed', bg: '#F4F4F5', fg: '#52525B', border: '#E4E4E7' },
};

const ALL_STATUSES: InquiryStatus[] = ['new', 'contacted', 'in_progress', 'converted', 'closed'];

function formatDateTime(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  try {
    return d.toLocaleString('en-IN', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    });
  } catch {
    return d.toISOString().slice(0, 16).replace('T', ' ');
  }
}

function buildWhatsAppUrl(phone: string, inquiry: PublicInquiry): string {
  const digits = phone.replace(/\D/g, '');
  const normalized = digits.length === 10 ? `91${digits}` : digits;
  const msg = encodeURIComponent(
    `Hello ${inquiry.name}, thank you for contacting TDSC regarding "${inquiry.service}". How can we assist you today?`
  );
  return `https://wa.me/${normalized}?text=${msg}`;
}

export default function PublicInquiriesScreen() {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { user } = useAuth();
  const isAdminOrManager = ['admin', 'super_admin', 'manager', 'branch_manager', 'assistant_branch_manager'].includes(
    (user?.role || '').toLowerCase()
  );

  const [inquiries, setInquiries] = useState<PublicInquiry[]>([]);
  const [summary, setSummary] = useState<PublicInquiriesSummary>({
    total: 0,
    newCount: 0,
    inProgressCount: 0,
    convertedCount: 0,
    myAssignedCount: 0,
    unassignedCount: 0,
  });
  const [services, setServices] = useState<string[]>([]);
  const [staffList, setStaffList] = useState<InquiryStaffMember[]>([]);

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Filters & pagination
  const [searchText, setSearchText] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [serviceFilter, setServiceFilter] = useState<string>('all');
  const [assignedFilter, setAssignedFilter] = useState<string>('all');
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [totalCount, setTotalCount] = useState(0);

  // Row action busy tracking
  const [savingId, setSavingId] = useState<string | null>(null);
  const [convertingId, setConvertingId] = useState<string | null>(null);

  // Modals
  const [serviceModalOpen, setServiceModalOpen] = useState(false);
  const [staffFilterModalOpen, setStaffFilterModalOpen] = useState(false);
  const [statusModalTarget, setStatusModalTarget] = useState<PublicInquiry | null>(null);
  const [staffModalTarget, setStaffModalTarget] = useState<PublicInquiry | null>(null);
  const [notesModalTarget, setNotesModalTarget] = useState<PublicInquiry | null>(null);
  const [followUpDraft, setFollowUpDraft] = useState('');

  // Chat Modal state
  const [chatTarget, setChatTarget] = useState<PublicInquiry | null>(null);
  const [chatMessages, setChatMessages] = useState<InquiryChatMessage[]>([]);
  const [chatLoading, setChatLoading] = useState(false);
  const [chatSending, setChatSending] = useState(false);
  const [chatDraft, setChatDraft] = useState('');

  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedSearch(searchText);
      setPage(1);
    }, 300);
    return () => clearTimeout(t);
  }, [searchText]);

  const loadInquiries = useCallback(async () => {
    try {
      setErrorMsg(null);
      const res = await api.getPublicInquiries({
        status: statusFilter,
        service: serviceFilter,
        assigned_to: assignedFilter,
        search: debouncedSearch,
        page,
        limit: 20,
      });
      setInquiries(Array.isArray(res.items) ? res.items : []);
      if (res.summary) setSummary(res.summary);
      if (Array.isArray(res.services)) setServices(res.services);
      setTotalPages(res.pages || 1);
      setTotalCount(res.total || 0);
    } catch (e: any) {
      setErrorMsg(e?.message || 'Failed to load public inquiries');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [statusFilter, serviceFilter, assignedFilter, debouncedSearch, page]);

  useEffect(() => {
    if (user?.role === 'customer') {
      router.replace('/customer/dashboard' as any);
      return;
    }
    loadInquiries();
  }, [loadInquiries, user?.role, router]);

  useEffect(() => {
    if (!user || user.role === 'customer') return;
    api
      .getInquiryStaff()
      .then((list) => {
        if (Array.isArray(list)) setStaffList(list);
      })
      .catch(() => {});
  }, [user]);

  const fetchChatMessages = useCallback(async (inquiryId: string, silent = false) => {
    if (!silent) setChatLoading(true);
    try {
      const msgs = await api.getInquiryChat(inquiryId);
      setChatMessages(Array.isArray(msgs) ? msgs : []);
    } catch (e: any) {
      if (!silent) notify(e?.message || 'Failed to load inquiry chat');
    } finally {
      if (!silent) setChatLoading(false);
    }
  }, []);

  const openChatModal = (inq: PublicInquiry) => {
    setChatTarget(inq);
    setChatMessages([]);
    setChatDraft('');
    fetchChatMessages(inq.id);
  };

  useEffect(() => {
    if (!chatTarget) return;
    const id = chatTarget.id;
    const iv = setInterval(() => {
      fetchChatMessages(id, true);
    }, 5000);
    return () => clearInterval(iv);
  }, [chatTarget, fetchChatMessages]);

  const handleSendChat = async () => {
    if (!chatTarget) return;
    const text = chatDraft.trim();
    if (!text) return;
    setChatSending(true);
    try {
      await api.sendInquiryChat(chatTarget.id, text);
      setChatDraft('');
      await fetchChatMessages(chatTarget.id, true);
      loadInquiries();
    } catch (e: any) {
      notify(e?.message || 'Failed to send chat message');
    } finally {
      setChatSending(false);
    }
  };

  const handleStatusChange = async (inq: PublicInquiry, nextStatus: InquiryStatus) => {
    if (inq.status === nextStatus) {
      setStatusModalTarget(null);
      return;
    }
    setStatusModalTarget(null);
    setSavingId(inq.id);
    try {
      await api.updatePublicInquiry(inq.id, { status: nextStatus });
      notify(`Inquiry updated to "${STATUS_META[nextStatus].label}"`);
      await loadInquiries();
    } catch (e: any) {
      notify(e?.message || 'Failed to update status');
    } finally {
      setSavingId(null);
    }
  };

  const handleAssignStaff = async (inq: PublicInquiry, staffId: string | null) => {
    setStaffModalTarget(null);
    setSavingId(inq.id);
    try {
      await api.updatePublicInquiry(inq.id, { assignedTo: staffId });
      notify(staffId ? 'Inquiry assigned to user' : 'Assignment cleared');
      await loadInquiries();
    } catch (e: any) {
      notify(e?.message || 'Failed to assign user');
    } finally {
      setSavingId(null);
    }
  };

  const handleSaveFollowUpNotes = async () => {
    if (!notesModalTarget) return;
    const target = notesModalTarget;
    setNotesModalTarget(null);
    setSavingId(target.id);
    try {
      await api.updatePublicInquiry(target.id, { follow_up_notes: followUpDraft });
      notify('Follow-up notes saved');
      await loadInquiries();
    } catch (e: any) {
      notify(e?.message || 'Failed to save follow-up notes');
    } finally {
      setSavingId(null);
    }
  };

  const handleConvertToClient = (inq: PublicInquiry) => {
    const runConvert = async () => {
      setConvertingId(inq.id);
      try {
        const res = await api.convertInquiryToClient(inq.id);
        const code = res.customer?.customer_code || 'Client';
        if (res.alreadyExisting) {
          notify(`Linked to existing client (${code})`);
        } else {
          notify(`Converted to client (${code}) successfully`);
        }
        await loadInquiries();
      } catch (e: any) {
        notify(e?.message || 'Failed to convert inquiry to client');
      } finally {
        setConvertingId(null);
      }
    };

    const msg = `Convert "${inq.firm || inq.name}" (${inq.phone}) into a registered TDSC Client and mark this inquiry as Converted?`;
    if (Platform.OS === 'web') {
      if (window.confirm(msg)) runConvert();
      return;
    }
    Alert.alert('Convert to Client', msg, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Convert', onPress: runConvert },
    ]);
  };

  const openExternal = async (url: string, label: string) => {
    try {
      await Linking.openURL(url);
    } catch {
      notify(`Unable to open ${label}`);
    }
  };

  const selectedStaffName =
    assignedFilter === 'all'
      ? 'All Staff Users'
      : assignedFilter === 'me'
        ? 'Assigned to Me'
        : assignedFilter === 'unassigned'
          ? 'Unassigned'
          : staffList.find((s) => s.user_id === assignedFilter)?.name || 'Selected Staff';

  if (loading && !refreshing) {
    return <ScreenLoader />;
  }

  return (
    <SafeAreaView edges={['top']} style={styles.root} testID="public-inquiries-screen">
      {/* Header */}
      <View style={styles.header}>
        <Pressable
          onPress={() => {
            if (router.canGoBack()) router.back();
            else router.replace('/(tabs)/more' as any);
          }}
          style={styles.backBtn}
          testID="btn-back"
        >
          <Ionicons name="arrow-back" size={20} color={colors.onSurface} />
        </Pressable>
        <View style={{ flex: 1 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <Text style={styles.headerTitle}>Public Inquiries</Text>
            {summary.newCount > 0 && (
              <View style={styles.headerNewBadge}>
                <Text style={styles.headerNewBadgeText}>{summary.newCount} NEW</Text>
              </View>
            )}
            {isAdminOrManager && (
              <View style={styles.oversightBadge}>
                <Text style={styles.oversightBadgeText}>ADMIN VIEW</Text>
              </View>
            )}
          </View>
          <Text style={styles.headerSub}>Website Leads, User Assignment & Team Chat</Text>
        </View>
        <Pressable
          onPress={() => router.push('/enquiry' as any)}
          style={styles.publicLinkBtn}
          testID="btn-open-public-form"
        >
          <Ionicons name="add-circle-outline" size={16} color="#0284C7" />
          <Text style={styles.publicLinkBtnText}>Public Form</Text>
        </Pressable>
        <Pressable
          onPress={() => {
            setRefreshing(true);
            loadInquiries();
          }}
          style={styles.refreshBtn}
          testID="btn-refresh-inquiries"
        >
          <Ionicons name="refresh" size={18} color={colors.brandPrimary} />
        </Pressable>
      </View>

      <ScrollView
        contentContainerStyle={{
          padding: spacing.lg,
          paddingBottom: Math.max(insets.bottom, 24) + spacing.xxl,
        }}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => {
              setRefreshing(true);
              loadInquiries();
            }}
          />
        }
      >
        {/* Summary Cards */}
        <View style={styles.summaryGrid}>
          <Pressable
            onPress={() => {
              setStatusFilter('all');
              setAssignedFilter('all');
              setPage(1);
            }}
            style={[
              styles.summaryCard,
              { borderColor: statusFilter === 'all' ? colors.brandPrimary : '#BFDBFE', backgroundColor: '#EFF6FF' },
            ]}
            testID="summary-total"
          >
            <Text style={[styles.summaryValue, { color: '#1D4ED8' }]}>{summary.total}</Text>
            <Text style={styles.summaryLabel}>Total Inquiries</Text>
          </Pressable>

          <Pressable
            onPress={() => {
              setStatusFilter('new');
              setPage(1);
            }}
            style={[
              styles.summaryCard,
              { borderColor: statusFilter === 'new' ? '#DC2626' : '#FECACA', backgroundColor: '#FEF2F2' },
            ]}
            testID="summary-new"
          >
            <Text style={[styles.summaryValue, { color: '#DC2626' }]}>{summary.newCount}</Text>
            <Text style={styles.summaryLabel}>New (Pending)</Text>
          </Pressable>

          <Pressable
            onPress={() => {
              setStatusFilter('in_progress');
              setPage(1);
            }}
            style={[
              styles.summaryCard,
              { borderColor: statusFilter === 'in_progress' ? '#D97706' : '#FDE68A', backgroundColor: '#FFFBEB' },
            ]}
            testID="summary-in-progress"
          >
            <Text style={[styles.summaryValue, { color: '#B45309' }]}>{summary.inProgressCount}</Text>
            <Text style={styles.summaryLabel}>In Progress / Contacted</Text>
          </Pressable>

          <Pressable
            onPress={() => {
              setStatusFilter('converted');
              setPage(1);
            }}
            style={[
              styles.summaryCard,
              { borderColor: statusFilter === 'converted' ? '#059669' : '#A7F3D0', backgroundColor: '#ECFDF5' },
            ]}
            testID="summary-converted"
          >
            <Text style={[styles.summaryValue, { color: '#047857' }]}>{summary.convertedCount}</Text>
            <Text style={styles.summaryLabel}>Converted</Text>
          </Pressable>
        </View>

        {/* Assignment Scope Quick Tabs */}
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.scopeTabsRow}
        >
          <Pressable
            onPress={() => {
              setAssignedFilter('all');
              setPage(1);
            }}
            style={[styles.scopeChip, assignedFilter === 'all' && styles.scopeChipActive]}
            testID="scope-all"
          >
            <Text style={[styles.scopeChipText, assignedFilter === 'all' && styles.scopeChipTextActive]}>
              All Enquiries ({summary.total})
            </Text>
          </Pressable>

          <Pressable
            onPress={() => {
              setAssignedFilter('me');
              setPage(1);
            }}
            style={[styles.scopeChip, assignedFilter === 'me' && styles.scopeChipActive]}
            testID="scope-me"
          >
            <Text style={[styles.scopeChipText, assignedFilter === 'me' && styles.scopeChipTextActive]}>
              Assigned to Me ({summary.myAssignedCount ?? 0})
            </Text>
          </Pressable>

          <Pressable
            onPress={() => {
              setAssignedFilter('unassigned');
              setPage(1);
            }}
            style={[styles.scopeChip, assignedFilter === 'unassigned' && styles.scopeChipActive]}
            testID="scope-unassigned"
          >
            <Text style={[styles.scopeChipText, assignedFilter === 'unassigned' && styles.scopeChipTextActive]}>
              Unassigned ({summary.unassignedCount ?? 0})
            </Text>
          </Pressable>
        </ScrollView>

        {/* Filter Bar */}
        <View style={styles.filterCard}>
          <View style={styles.searchRow}>
            <Ionicons name="search" size={18} color={colors.muted} />
            <TextInput
              value={searchText}
              onChangeText={setSearchText}
              placeholder="Search by name, phone, email, firm, assigned user..."
              placeholderTextColor={colors.muted}
              style={styles.searchInput}
              testID="input-search-inquiries"
            />
            {!!searchText && (
              <Pressable onPress={() => setSearchText('')}>
                <Ionicons name="close-circle" size={18} color={colors.muted} />
              </Pressable>
            )}
          </View>

          <View style={styles.filterControlsRow}>
            <Pressable
              onPress={() => setServiceModalOpen(true)}
              style={styles.serviceSelectBtn}
              testID="btn-filter-service"
            >
              <Ionicons name="layers-outline" size={16} color={colors.brandPrimary} />
              <Text style={styles.serviceSelectText} numberOfLines={1}>
                {serviceFilter === 'all' ? 'All Services' : serviceFilter}
              </Text>
              <Ionicons name="chevron-down" size={15} color={colors.muted} />
            </Pressable>

            <Pressable
              onPress={() => setStaffFilterModalOpen(true)}
              style={styles.serviceSelectBtn}
              testID="btn-filter-staff"
            >
              <Ionicons name="people-outline" size={16} color="#0284C7" />
              <Text style={styles.serviceSelectText} numberOfLines={1}>
                {selectedStaffName}
              </Text>
              <Ionicons name="chevron-down" size={15} color={colors.muted} />
            </Pressable>

            {(statusFilter !== 'all' || serviceFilter !== 'all' || assignedFilter !== 'all' || !!searchText) && (
              <Pressable
                onPress={() => {
                  setStatusFilter('all');
                  setServiceFilter('all');
                  setAssignedFilter('all');
                  setSearchText('');
                  setPage(1);
                }}
                style={styles.clearFilterBtn}
                testID="btn-clear-filters"
              >
                <Text style={styles.clearFilterText}>Reset</Text>
              </Pressable>
            )}
          </View>

          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.statusPillsRow}
          >
            {(['all', ...ALL_STATUSES] as const).map((st) => {
              const active = statusFilter === st;
              const label = st === 'all' ? 'All Status' : STATUS_META[st].label;
              return (
                <Pressable
                  key={st}
                  onPress={() => {
                    setStatusFilter(st);
                    setPage(1);
                  }}
                  style={[styles.statusPill, active && styles.statusPillActive]}
                  testID={`filter-status-${st}`}
                >
                  <Text style={[styles.statusPillText, active && styles.statusPillTextActive]}>
                    {label}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>
        </View>

        {/* Error state */}
        {errorMsg ? (
          <View style={styles.errorBox}>
            <Ionicons name="alert-circle" size={20} color={colors.error} />
            <Text style={styles.errorText}>{errorMsg}</Text>
            <SecondaryButton label="Retry" onPress={loadInquiries} />
          </View>
        ) : inquiries.length === 0 ? (
          <EmptyState
            icon="globe-outline"
            title="No inquiries found"
            subtitle="Website inquiries submitted from your public page will appear here."
          />
        ) : (
          <View style={{ gap: spacing.md }}>
            {inquiries.map((inq) => {
              const stMeta = STATUS_META[inq.status] || STATUS_META.new;
              const isBusy = savingId === inq.id || convertingId === inq.id;
              const chatCount = inq.chatCount || 0;
              return (
                <View key={inq.id} style={styles.card} testID={`inquiry-card-${inq.id}`}>
                  {/* Top Row: Date + ID + Service Badge + Status Selector */}
                  <View style={styles.cardTopRow}>
                    <View style={{ flex: 1 }}>
                      <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                        <View style={styles.serviceBadge}>
                          <Text style={styles.serviceBadgeText}>{inq.service}</Text>
                        </View>
                        <View style={styles.sourceBadge}>
                          <Text style={styles.sourceBadgeText}>{(inq.source || 'website').toUpperCase()}</Text>
                        </View>
                        {inq.assignedTo === user?.user_id && (
                          <View style={styles.mineBadge}>
                            <Text style={styles.mineBadgeText}>MINE</Text>
                          </View>
                        )}
                      </View>
                      <Text style={styles.dateText}>
                        {formatDateTime(inq.createdAt)} • ID: {inq.id}
                      </Text>
                    </View>

                    <Pressable
                      onPress={() => !isBusy && setStatusModalTarget(inq)}
                      style={[
                        styles.statusSelectorBtn,
                        { backgroundColor: stMeta.bg, borderColor: stMeta.border },
                      ]}
                      testID={`btn-status-${inq.id}`}
                    >
                      {savingId === inq.id ? (
                        <ActivityIndicator size="small" color={stMeta.fg} />
                      ) : (
                        <>
                          <Text style={[styles.statusSelectorText, { color: stMeta.fg }]}>
                            {stMeta.label}
                          </Text>
                          <Ionicons name="chevron-down" size={14} color={stMeta.fg} />
                        </>
                      )}
                    </Pressable>
                  </View>

                  {/* Lead Info: Name & Firm */}
                  <View style={styles.leadInfoBlock}>
                    <Text style={styles.leadName}>{inq.name}</Text>
                    {!!inq.firm && (
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 2 }}>
                        <Ionicons name="business-outline" size={14} color={colors.muted} />
                        <Text style={styles.leadFirm}>{inq.firm}</Text>
                      </View>
                    )}
                  </View>

                  {/* Contact Actions */}
                  <View style={styles.contactRow}>
                    <Pressable
                      onPress={() => openExternal(`tel:${inq.phone}`, 'Phone')}
                      style={styles.contactChip}
                      testID={`btn-tel-${inq.id}`}
                    >
                      <Ionicons name="call" size={14} color="#2563EB" />
                      <Text style={[styles.contactChipText, { color: '#1D4ED8' }]}>{inq.phone}</Text>
                    </Pressable>

                    <Pressable
                      onPress={() => openExternal(buildWhatsAppUrl(inq.phone, inq), 'WhatsApp')}
                      style={[styles.contactChip, { backgroundColor: '#ECFDF5', borderColor: '#A7F3D0' }]}
                      testID={`btn-whatsapp-${inq.id}`}
                    >
                      <Ionicons name="logo-whatsapp" size={14} color="#059669" />
                      <Text style={[styles.contactChipText, { color: '#047857' }]}>WhatsApp</Text>
                    </Pressable>

                    <Pressable
                      onPress={() => openExternal(`mailto:${inq.email}`, 'Email')}
                      style={[styles.contactChip, { backgroundColor: '#F4F4F5', borderColor: '#E4E4E7' }]}
                    >
                      <Ionicons name="mail-outline" size={14} color="#3F3F46" />
                      <Text style={styles.contactChipText}>{inq.email}</Text>
                    </Pressable>
                  </View>

                  {/* Customer Message / Notes */}
                  {!!inq.notes && (
                    <View style={styles.notesBox}>
                      <Text style={styles.notesLabel}>Inquiry Notes</Text>
                      <Text style={styles.notesBody}>{inq.notes}</Text>
                    </View>
                  )}

                  {/* Internal Follow-up Notes */}
                  <Pressable
                    onPress={() => {
                      setFollowUpDraft(inq.follow_up_notes || '');
                      setNotesModalTarget(inq);
                    }}
                    style={styles.followUpBox}
                    testID={`btn-followup-${inq.id}`}
                  >
                    <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                      <Text style={styles.followUpLabel}>Internal Follow-up Notes</Text>
                      <Ionicons name="create-outline" size={14} color={colors.brandPrimary} />
                    </View>
                    <Text style={inq.follow_up_notes ? styles.followUpBody : styles.followUpPlaceholder}>
                      {inq.follow_up_notes || 'Tap to add internal call or follow-up notes...'}
                    </Text>
                  </Pressable>

                  {/* Latest Chat Preview Snippet (Admin & Team visibility) */}
                  {!!inq.lastChatPreview && (
                    <Pressable
                      onPress={() => openChatModal(inq)}
                      style={styles.chatPreviewBox}
                    >
                      <Ionicons name="chatbubble-ellipses-outline" size={14} color="#1D4ED8" />
                      <Text style={styles.chatPreviewText} numberOfLines={1}>
                        <Text style={{ fontWeight: '700' }}>{inq.lastChatBy || 'Staff'}: </Text>
                        {inq.lastChatPreview}
                      </Text>
                    </Pressable>
                  )}

                  {/* Footer Controls: Assigned Staff Selector + Claim + Chat + Convert */}
                  <View style={styles.cardFooter}>
                    <Pressable
                      onPress={() => !isBusy && setStaffModalTarget(inq)}
                      style={styles.assignBtn}
                      testID={`btn-assign-${inq.id}`}
                    >
                      <Ionicons name="person-outline" size={15} color={colors.onSurface} />
                      <Text style={styles.assignBtnText} numberOfLines={1}>
                        {inq.assignedToName ? `Assigned: ${inq.assignedToName}` : 'Assign to User'}
                      </Text>
                      <Ionicons name="chevron-down" size={14} color={colors.muted} />
                    </Pressable>

                    {!inq.assignedTo && user?.user_id && (
                      <Pressable
                        onPress={() => !isBusy && handleAssignStaff(inq, user.user_id)}
                        style={styles.claimBtn}
                        testID={`btn-claim-${inq.id}`}
                      >
                        <Ionicons name="hand-left-outline" size={14} color="#0284C7" />
                        <Text style={styles.claimBtnText}>Assign to Me</Text>
                      </Pressable>
                    )}

                    <Pressable
                      onPress={() => openChatModal(inq)}
                      style={styles.chatBtn}
                      testID={`btn-chat-${inq.id}`}
                    >
                      <Ionicons name="chatbubbles" size={15} color="#FFFFFF" />
                      <Text style={styles.chatBtnText}>Chat</Text>
                      {chatCount > 0 && (
                        <View style={styles.chatCountBadge}>
                          <Text style={styles.chatCountBadgeText}>{chatCount}</Text>
                        </View>
                      )}
                    </Pressable>

                    {inq.converted_customer_id ? (
                      <Pressable
                        onPress={() => router.push(`/customers/${inq.converted_customer_id}` as any)}
                        style={styles.convertedChip}
                        testID={`btn-view-client-${inq.id}`}
                      >
                        <Ionicons name="checkmark-circle" size={15} color="#047857" />
                        <Text style={styles.convertedChipText}>
                          Client: {inq.converted_customer_code || 'Linked'}
                        </Text>
                      </Pressable>
                    ) : (
                      <Pressable
                        onPress={() => handleConvertToClient(inq)}
                        disabled={isBusy}
                        style={[styles.convertBtn, isBusy && { opacity: 0.6 }]}
                        testID={`btn-convert-${inq.id}`}
                      >
                        {convertingId === inq.id ? (
                          <ActivityIndicator size="small" color="#FFFFFF" />
                        ) : (
                          <>
                            <Ionicons name="person-add-outline" size={15} color="#FFFFFF" />
                            <Text style={styles.convertBtnText}>Convert to Client</Text>
                          </>
                        )}
                      </Pressable>
                    )}
                  </View>
                </View>
              );
            })}

            {/* Pagination */}
            {totalPages > 1 && (
              <View style={styles.paginationRow}>
                <SecondaryButton
                  label="Previous"
                  disabled={page <= 1}
                  onPress={() => setPage((p) => Math.max(1, p - 1))}
                  style={{ flex: 1 }}
                />
                <Text style={styles.pageText}>
                  Page {page} of {totalPages} ({totalCount})
                </Text>
                <SecondaryButton
                  label="Next"
                  disabled={page >= totalPages}
                  onPress={() => setPage((p) => Math.min(totalPages, p + 1))}
                  style={{ flex: 1 }}
                />
              </View>
            )}
          </View>
        )}
      </ScrollView>

      {/* Service Filter Modal */}
      <Modal
        visible={serviceModalOpen}
        animationType="slide"
        transparent
        onRequestClose={() => setServiceModalOpen(false)}
      >
        <View style={styles.modalOverlay}>
          <View style={styles.modalBox}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Filter by Service</Text>
              <Pressable onPress={() => setServiceModalOpen(false)}>
                <Ionicons name="close" size={22} color={colors.muted} />
              </Pressable>
            </View>
            <ScrollView style={{ maxHeight: 420 }}>
              {['all', ...services].map((svc) => {
                const selected = serviceFilter === svc;
                return (
                  <Pressable
                    key={svc}
                    onPress={() => {
                      setServiceFilter(svc);
                      setPage(1);
                      setServiceModalOpen(false);
                    }}
                    style={[styles.modalRow, selected && styles.modalRowActive]}
                  >
                    <Text style={[styles.modalRowText, selected && { color: colors.brandPrimary, fontWeight: '700' }]}>
                      {svc === 'all' ? 'All Services' : svc}
                    </Text>
                    {selected && <Ionicons name="checkmark" size={18} color={colors.brandPrimary} />}
                  </Pressable>
                );
              })}
            </ScrollView>
          </View>
        </View>
      </Modal>

      {/* Staff Filter Modal */}
      <Modal
        visible={staffFilterModalOpen}
        animationType="slide"
        transparent
        onRequestClose={() => setStaffFilterModalOpen(false)}
      >
        <View style={styles.modalOverlay}>
          <View style={styles.modalBox}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Filter by Assigned User</Text>
              <Pressable onPress={() => setStaffFilterModalOpen(false)}>
                <Ionicons name="close" size={22} color={colors.muted} />
              </Pressable>
            </View>
            <ScrollView style={{ maxHeight: 420 }}>
              {[
                { id: 'all', label: 'All Staff Users', sub: 'Show enquiries across entire team' },
                { id: 'me', label: 'Assigned to Me', sub: 'Your personal assigned enquiries' },
                { id: 'unassigned', label: 'Unassigned', sub: 'Pending staff assignment' },
              ].map((opt) => (
                <Pressable
                  key={opt.id}
                  onPress={() => {
                    setAssignedFilter(opt.id);
                    setPage(1);
                    setStaffFilterModalOpen(false);
                  }}
                  style={[styles.modalRow, assignedFilter === opt.id && styles.modalRowActive]}
                >
                  <View style={{ flex: 1 }}>
                    <Text style={[styles.modalRowText, assignedFilter === opt.id && { color: colors.brandPrimary, fontWeight: '700' }]}>
                      {opt.label}
                    </Text>
                    <Text style={{ fontSize: font.xs, color: colors.muted }}>{opt.sub}</Text>
                  </View>
                  {assignedFilter === opt.id && <Ionicons name="checkmark" size={18} color={colors.brandPrimary} />}
                </Pressable>
              ))}
              {staffList.map((st) => {
                const selected = assignedFilter === st.user_id;
                return (
                  <Pressable
                    key={st.user_id}
                    onPress={() => {
                      setAssignedFilter(st.user_id);
                      setPage(1);
                      setStaffFilterModalOpen(false);
                    }}
                    style={[styles.modalRow, selected && styles.modalRowActive]}
                  >
                    <View style={{ flex: 1 }}>
                      <Text style={[styles.modalRowText, selected && { color: colors.brandPrimary, fontWeight: '700' }]}>
                        {st.name || st.email}
                      </Text>
                      <Text style={{ fontSize: font.xs, color: colors.muted }}>
                        {st.designation || st.role || 'Staff'} • {st.email}
                      </Text>
                    </View>
                    {selected && <Ionicons name="checkmark" size={18} color={colors.brandPrimary} />}
                  </Pressable>
                );
              })}
            </ScrollView>
          </View>
        </View>
      </Modal>

      {/* Status Change Modal */}
      <Modal
        visible={!!statusModalTarget}
        animationType="slide"
        transparent
        onRequestClose={() => setStatusModalTarget(null)}
      >
        <View style={styles.modalOverlay}>
          <View style={styles.modalBox}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Update Inquiry Status</Text>
              <Pressable onPress={() => setStatusModalTarget(null)}>
                <Ionicons name="close" size={22} color={colors.muted} />
              </Pressable>
            </View>
            <View style={{ padding: spacing.md, gap: spacing.sm }}>
              {ALL_STATUSES.map((st) => {
                const meta = STATUS_META[st];
                const current = statusModalTarget?.status === st;
                return (
                  <Pressable
                    key={st}
                    onPress={() => statusModalTarget && handleStatusChange(statusModalTarget, st)}
                    style={[
                      styles.statusOptionRow,
                      { backgroundColor: meta.bg, borderColor: current ? meta.fg : meta.border },
                    ]}
                  >
                    <Text style={[styles.statusOptionText, { color: meta.fg }]}>{meta.label}</Text>
                    {current && <Ionicons name="checkmark-circle" size={18} color={meta.fg} />}
                  </Pressable>
                );
              })}
            </View>
          </View>
        </View>
      </Modal>

      {/* Staff Assignment Modal */}
      <Modal
        visible={!!staffModalTarget}
        animationType="slide"
        transparent
        onRequestClose={() => setStaffModalTarget(null)}
      >
        <View style={styles.modalOverlay}>
          <View style={styles.modalBox}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Assign Inquiry to User</Text>
              <Pressable onPress={() => setStaffModalTarget(null)}>
                <Ionicons name="close" size={22} color={colors.muted} />
              </Pressable>
            </View>
            <ScrollView style={{ maxHeight: 420 }}>
              <Pressable
                onPress={() => staffModalTarget && handleAssignStaff(staffModalTarget, null)}
                style={styles.modalRow}
              >
                <Text style={[styles.modalRowText, { color: colors.muted }]}>Unassigned (Clear)</Text>
                {!staffModalTarget?.assignedTo && <Ionicons name="checkmark" size={18} color={colors.brandPrimary} />}
              </Pressable>
              {staffList.map((st) => {
                const selected = staffModalTarget?.assignedTo === st.user_id;
                return (
                  <Pressable
                    key={st.user_id}
                    onPress={() => staffModalTarget && handleAssignStaff(staffModalTarget, st.user_id)}
                    style={[styles.modalRow, selected && styles.modalRowActive]}
                  >
                    <View style={{ flex: 1 }}>
                      <Text style={[styles.modalRowText, selected && { color: colors.brandPrimary, fontWeight: '700' }]}>
                        {st.name || st.email}
                      </Text>
                      <Text style={{ fontSize: font.xs, color: colors.muted }}>
                        {st.designation || st.role || 'Staff'} • {st.email}
                      </Text>
                    </View>
                    {selected && <Ionicons name="checkmark" size={18} color={colors.brandPrimary} />}
                  </Pressable>
                );
              })}
            </ScrollView>
          </View>
        </View>
      </Modal>

      {/* Follow-up Notes Modal */}
      <Modal
        visible={!!notesModalTarget}
        animationType="slide"
        transparent
        onRequestClose={() => setNotesModalTarget(null)}
      >
        <View style={styles.modalOverlay}>
          <View style={styles.modalBox}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Internal Follow-up Notes</Text>
              <Pressable onPress={() => setNotesModalTarget(null)}>
                <Ionicons name="close" size={22} color={colors.muted} />
              </Pressable>
            </View>
            <View style={{ padding: spacing.lg, gap: spacing.md }}>
              <Text style={{ fontSize: font.sm, color: colors.muted }}>
                Lead: {notesModalTarget?.name} ({notesModalTarget?.service})
              </Text>
              <TextInput
                value={followUpDraft}
                onChangeText={setFollowUpDraft}
                multiline
                numberOfLines={4}
                placeholder="Write internal call summary, next follow-up date, or requirements..."
                placeholderTextColor={colors.muted}
                style={styles.followUpInput}
                textAlignVertical="top"
              />
              <View style={{ flexDirection: 'row', gap: spacing.md }}>
                <SecondaryButton
                  label="Cancel"
                  onPress={() => setNotesModalTarget(null)}
                  style={{ flex: 1 }}
                />
                <PrimaryButton
                  label="Save Notes"
                  onPress={handleSaveFollowUpNotes}
                  style={{ flex: 1.5 }}
                />
              </View>
            </View>
          </View>
        </View>
      </Modal>

      {/* Inquiry Chat Modal */}
      <Modal
        visible={!!chatTarget}
        animationType="slide"
        transparent
        onRequestClose={() => setChatTarget(null)}
      >
        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
          style={styles.modalOverlay}
        >
          <View style={[styles.modalBox, { height: '82%', maxHeight: '88%', paddingBottom: 0 }]}>
            <View style={styles.modalHeader}>
              <View style={{ flex: 1 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                  <Ionicons name="chatbubbles" size={18} color={colors.brandPrimary} />
                  <Text style={styles.modalTitle} numberOfLines={1}>
                    {chatTarget?.name} • Chat
                  </Text>
                </View>
                <Text style={{ fontSize: font.xs, color: colors.muted, marginTop: 2 }} numberOfLines={1}>
                  {chatTarget?.service} •{' '}
                  {chatTarget?.assignedToName ? `Assigned: ${chatTarget.assignedToName}` : 'Unassigned'}
                </Text>
              </View>
              <Pressable
                onPress={() => chatTarget && fetchChatMessages(chatTarget.id)}
                style={{ padding: 6, marginRight: 6 }}
              >
                <Ionicons name="refresh" size={19} color={colors.brandPrimary} />
              </Pressable>
              <Pressable onPress={() => setChatTarget(null)}>
                <Ionicons name="close" size={22} color={colors.muted} />
              </Pressable>
            </View>

            <ScrollView
              style={{ flex: 1, backgroundColor: '#F8FAFC' }}
              contentContainerStyle={{ padding: spacing.md, gap: spacing.sm }}
            >
              {chatLoading ? (
                <ActivityIndicator size="small" color={colors.brandPrimary} style={{ marginTop: 24 }} />
              ) : chatMessages.length === 0 ? (
                <View style={{ alignItems: 'center', paddingVertical: spacing.xxl }}>
                  <Ionicons name="chatbubbles-outline" size={36} color={colors.muted} />
                  <Text style={{ color: colors.muted, marginTop: 8, fontSize: font.sm }}>
                    No messages yet. Start a conversation about this enquiry.
                  </Text>
                </View>
              ) : (
                chatMessages.map((msg) => {
                  if (msg.is_system) {
                    return (
                      <View key={msg.id} style={styles.sysChatChip}>
                        <Text style={styles.sysChatText}>{msg.message}</Text>
                        <Text style={styles.sysChatTime}>{formatDateTime(msg.createdAt)}</Text>
                      </View>
                    );
                  }
                  const isMine = msg.sender_id === user?.user_id;
                  return (
                    <View
                      key={msg.id}
                      style={[
                        styles.chatBubbleWrap,
                        isMine ? styles.chatBubbleWrapMine : styles.chatBubbleWrapOther,
                      ]}
                    >
                      <View
                        style={[
                          styles.chatBubble,
                          isMine ? styles.chatBubbleMine : styles.chatBubbleOther,
                        ]}
                      >
                        <Text
                          style={[
                            styles.chatSender,
                            isMine ? { color: '#DBEAFE' } : { color: colors.brandPrimary },
                          ]}
                        >
                          {msg.sender_name} ({(msg.sender_role || 'staff').toUpperCase()})
                        </Text>
                        <Text style={[styles.chatBody, isMine && { color: '#FFFFFF' }]}>
                          {msg.message}
                        </Text>
                        <Text style={[styles.chatTime, isMine && { color: '#BFDBFE' }]}>
                          {formatDateTime(msg.createdAt)}
                        </Text>
                      </View>
                    </View>
                  );
                })
              )}
            </ScrollView>

            <View style={styles.chatComposer}>
              <TextInput
                value={chatDraft}
                onChangeText={setChatDraft}
                placeholder="Write a message to team / admin..."
                placeholderTextColor={colors.muted}
                multiline
                style={styles.chatInput}
                testID="input-inquiry-chat"
              />
              <Pressable
                onPress={handleSendChat}
                disabled={chatSending || !chatDraft.trim()}
                style={[
                  styles.chatSendBtn,
                  (chatSending || !chatDraft.trim()) && { opacity: 0.5 },
                ]}
                testID="btn-send-inquiry-chat"
              >
                {chatSending ? (
                  <ActivityIndicator size="small" color="#FFFFFF" />
                ) : (
                  <Ionicons name="send" size={18} color="#FFFFFF" />
                )}
              </Pressable>
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.background },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    backgroundColor: colors.surface,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  backBtn: {
    width: 38,
    height: 38,
    borderRadius: radius.sm,
    backgroundColor: colors.surfaceSecondary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerTitle: { fontSize: font.xl, fontWeight: '800', color: colors.onSurface },
  headerSub: { fontSize: font.xs, color: colors.muted, marginTop: 1 },
  headerNewBadge: {
    backgroundColor: '#DC2626',
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: radius.pill,
  },
  headerNewBadgeText: { color: '#FFFFFF', fontSize: 10, fontWeight: '800' },
  oversightBadge: {
    backgroundColor: '#E0F2FE',
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: radius.pill,
  },
  oversightBadgeText: { color: '#0369A1', fontSize: 10, fontWeight: '800' },
  publicLinkBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: '#F0F9FF',
    borderWidth: 1,
    borderColor: '#BAE6FD',
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: radius.sm,
  },
  publicLinkBtnText: { fontSize: font.xs, fontWeight: '700', color: '#0284C7' },
  refreshBtn: {
    width: 38,
    height: 38,
    borderRadius: radius.sm,
    backgroundColor: '#EFF6FF',
    alignItems: 'center',
    justifyContent: 'center',
  },
  summaryGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
    marginBottom: spacing.md,
  },
  summaryCard: {
    flex: 1,
    minWidth: 140,
    padding: spacing.md,
    borderRadius: radius.md,
    borderWidth: 1.5,
  },
  summaryValue: { fontSize: font.xxl, fontWeight: '800' },
  summaryLabel: { fontSize: font.xs, fontWeight: '700', color: colors.onSurface, marginTop: 2 },
  scopeTabsRow: { gap: 8, marginBottom: spacing.md },
  scopeChip: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: radius.pill,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  scopeChipActive: { backgroundColor: '#0284C7', borderColor: '#0284C7' },
  scopeChipText: { fontSize: font.xs, fontWeight: '700', color: colors.onSurface },
  scopeChipTextActive: { color: '#FFFFFF' },
  filterCard: {
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.md,
    marginBottom: spacing.lg,
    gap: spacing.sm,
    ...shadow.xs,
  },
  searchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    backgroundColor: colors.surfaceSecondary,
    borderRadius: radius.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: 8,
  },
  searchInput: { flex: 1, fontSize: font.base, color: colors.onSurface, paddingVertical: 2 },
  filterControlsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    flexWrap: 'wrap',
  },
  serviceSelectBtn: {
    flex: 1,
    minWidth: 150,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: colors.surfaceSecondary,
    borderRadius: radius.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: 9,
  },
  serviceSelectText: { flex: 1, fontSize: font.sm, fontWeight: '600', color: colors.onSurface },
  clearFilterBtn: {
    paddingHorizontal: spacing.md,
    paddingVertical: 8,
    borderRadius: radius.sm,
    backgroundColor: '#FEF2F2',
  },
  clearFilterText: { fontSize: font.xs, fontWeight: '700', color: colors.error },
  statusPillsRow: { gap: 6, paddingTop: 2 },
  statusPill: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: radius.pill,
    backgroundColor: colors.surfaceSecondary,
  },
  statusPillActive: { backgroundColor: colors.brandPrimary },
  statusPillText: { fontSize: font.xs, fontWeight: '700', color: colors.muted },
  statusPillTextActive: { color: '#FFFFFF' },
  errorBox: {
    backgroundColor: '#FEF2F2',
    borderWidth: 1,
    borderColor: '#FECACA',
    borderRadius: radius.md,
    padding: spacing.lg,
    alignItems: 'center',
    gap: spacing.sm,
  },
  errorText: { color: colors.error, fontSize: font.base, fontWeight: '600', textAlign: 'center' },
  card: {
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.lg,
    gap: spacing.md,
    ...shadow.xs,
  },
  cardTopRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    gap: spacing.sm,
  },
  serviceBadge: {
    backgroundColor: '#DBEAFE',
    paddingHorizontal: 9,
    paddingVertical: 3,
    borderRadius: radius.sm,
  },
  serviceBadgeText: { fontSize: font.xs, fontWeight: '800', color: '#1D4ED8' },
  sourceBadge: {
    backgroundColor: colors.surfaceSecondary,
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: radius.sm,
  },
  sourceBadgeText: { fontSize: 10, fontWeight: '700', color: colors.muted },
  mineBadge: {
    backgroundColor: '#DCFCE7',
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: radius.sm,
  },
  mineBadgeText: { fontSize: 10, fontWeight: '800', color: '#15803D' },
  dateText: { fontSize: font.xs, color: colors.muted, marginTop: 4 },
  statusSelectorBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: radius.pill,
    borderWidth: 1,
  },
  statusSelectorText: { fontSize: font.xs, fontWeight: '800' },
  leadInfoBlock: {},
  leadName: { fontSize: font.lg, fontWeight: '800', color: colors.onSurface },
  leadFirm: { fontSize: font.sm, fontWeight: '600', color: colors.muted },
  contactRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  contactChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: '#EFF6FF',
    borderWidth: 1,
    borderColor: '#BFDBFE',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: radius.sm,
  },
  contactChipText: { fontSize: font.xs, fontWeight: '700', color: colors.onSurface },
  notesBox: {
    backgroundColor: colors.surfaceSecondary,
    borderRadius: radius.sm,
    padding: spacing.md,
  },
  notesLabel: { fontSize: 10, fontWeight: '800', color: colors.muted, textTransform: 'uppercase', marginBottom: 2 },
  notesBody: { fontSize: font.sm, color: colors.onSurface, lineHeight: 19 },
  followUpBox: {
    backgroundColor: '#FFFBEB',
    borderWidth: 1,
    borderColor: '#FDE68A',
    borderRadius: radius.sm,
    padding: spacing.md,
  },
  followUpLabel: { fontSize: 10, fontWeight: '800', color: '#92400E', textTransform: 'uppercase', marginBottom: 2 },
  followUpBody: { fontSize: font.sm, color: '#78350F', lineHeight: 19 },
  followUpPlaceholder: { fontSize: font.xs, color: '#B45309', fontStyle: 'italic' },
  chatPreviewBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: '#EFF6FF',
    borderWidth: 1,
    borderColor: '#BFDBFE',
    borderRadius: radius.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: 7,
  },
  chatPreviewText: { flex: 1, fontSize: font.xs, color: '#1E3A8A' },
  cardFooter: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
    borderTopWidth: 1,
    borderTopColor: colors.divider,
    paddingTop: spacing.md,
    alignItems: 'center',
  },
  assignBtn: {
    flex: 1,
    minWidth: 145,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: colors.surfaceSecondary,
    borderRadius: radius.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: 9,
  },
  assignBtnText: { flex: 1, fontSize: font.xs, fontWeight: '700', color: colors.onSurface },
  claimBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: '#F0F9FF',
    borderWidth: 1,
    borderColor: '#BAE6FD',
    borderRadius: radius.sm,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  claimBtnText: { fontSize: font.xs, fontWeight: '700', color: '#0284C7' },
  chatBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: colors.brandPrimary,
    borderRadius: radius.sm,
    paddingHorizontal: 12,
    paddingVertical: 9,
  },
  chatBtnText: { color: '#FFFFFF', fontSize: font.xs, fontWeight: '800' },
  chatCountBadge: {
    backgroundColor: '#FFFFFF',
    borderRadius: 999,
    paddingHorizontal: 6,
    paddingVertical: 1,
  },
  chatCountBadgeText: { color: colors.brandPrimary, fontSize: 10, fontWeight: '800' },
  convertBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: '#059669',
    borderRadius: radius.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: 9,
  },
  convertBtnText: { color: '#FFFFFF', fontSize: font.xs, fontWeight: '800' },
  convertedChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: '#ECFDF5',
    borderWidth: 1,
    borderColor: '#A7F3D0',
    borderRadius: radius.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: 8,
  },
  convertedChipText: { color: '#047857', fontSize: font.xs, fontWeight: '800' },
  paginationRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    marginTop: spacing.sm,
  },
  pageText: { fontSize: font.xs, fontWeight: '700', color: colors.muted },
  modalOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'flex-end' },
  modalBox: {
    backgroundColor: colors.surface,
    borderTopLeftRadius: radius.xl,
    borderTopRightRadius: radius.xl,
    maxHeight: '80%',
    paddingBottom: spacing.xl,
  },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: spacing.lg,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  modalTitle: { fontSize: font.lg, fontWeight: '800', color: colors.onSurface },
  modalRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    borderBottomWidth: 1,
    borderBottomColor: colors.divider,
  },
  modalRowActive: { backgroundColor: '#EFF6FF' },
  modalRowText: { fontSize: font.base, color: colors.onSurface, fontWeight: '500' },
  statusOptionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    borderRadius: radius.sm,
    borderWidth: 1.5,
  },
  statusOptionText: { fontSize: font.base, fontWeight: '800' },
  followUpInput: {
    minHeight: 110,
    backgroundColor: colors.surfaceSecondary,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.md,
    fontSize: font.base,
    color: colors.onSurface,
  },
  sysChatChip: {
    alignSelf: 'center',
    backgroundColor: '#E4E4E7',
    paddingHorizontal: 12,
    paddingVertical: 5,
    borderRadius: radius.pill,
    alignItems: 'center',
    marginVertical: 2,
  },
  sysChatText: { fontSize: 11, fontWeight: '600', color: '#3F3F46', textAlign: 'center' },
  sysChatTime: { fontSize: 9, color: '#71717A', marginTop: 1 },
  chatBubbleWrap: { flexDirection: 'row', marginVertical: 2 },
  chatBubbleWrapMine: { justifyContent: 'flex-end' },
  chatBubbleWrapOther: { justifyContent: 'flex-start' },
  chatBubble: {
    maxWidth: '82%',
    borderRadius: radius.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    gap: 2,
  },
  chatBubbleMine: { backgroundColor: colors.brandPrimary },
  chatBubbleOther: { backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: colors.border },
  chatSender: { fontSize: 10, fontWeight: '800' },
  chatBody: { fontSize: font.sm, color: colors.onSurface, lineHeight: 19 },
  chatTime: { fontSize: 9, color: colors.muted, alignSelf: 'flex-end', marginTop: 2 },
  chatComposer: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: spacing.sm,
    padding: spacing.md,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    backgroundColor: colors.surface,
  },
  chatInput: {
    flex: 1,
    maxHeight: 100,
    minHeight: 42,
    backgroundColor: colors.surfaceSecondary,
    borderRadius: radius.md,
    paddingHorizontal: spacing.md,
    paddingVertical: 9,
    fontSize: font.base,
    color: colors.onSurface,
  },
  chatSendBtn: {
    width: 44,
    height: 44,
    borderRadius: radius.md,
    backgroundColor: colors.brandPrimary,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
