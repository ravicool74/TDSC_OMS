import React, { useCallback, useMemo, useState } from 'react';
import { View, Text, StyleSheet, FlatList, Pressable, Modal, KeyboardAvoidingView, Platform, ScrollView, TextInput } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { colors, spacing, radius, font } from '@/src/theme';
import { api } from '@/src/api';
import { Card, EmptyState, ScreenLoader, PrimaryButton, SecondaryButton } from '@/src/ui';
import { ScreenHeader } from '@/src/ScreenHeader';
import { FormInput } from '@/src/forms';
import { useAuth } from '@/src/AuthContext';
import { confirm, notify } from '@/src/dialog';

type StaffAssignEntry = {
  id: string;
  user_id?: string | null;
  employee_id?: string | null;
  name: string;
  post: string;
  post_id?: string | null;
  branch_id?: string | null;
  branch_name?: string | null;
};

type ServiceForm = {
  id?: string;
  service_id?: string;
  name: string;
  description: string;
  rate: string;
  gst_percent: string;
  sac_hsn: string;
  branch_id?: string | null;
  branch_name: string;
  status: string;
  assistant_branch_managers: StaffAssignEntry[];
  task_leaders: StaffAssignEntry[];
};

const emptyService: ServiceForm = {
  name: '',
  description: '',
  rate: '',
  gst_percent: '18',
  sac_hsn: '998313',
  branch_id: null,
  branch_name: '',
  status: 'active',
  assistant_branch_managers: [],
  task_leaders: [],
};

const uid8 = () => Math.random().toString(36).slice(2, 10);

export default function ServicesScreen() {
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin' || user?.role === 'super_admin';

  const [services, setServices] = useState<any[] | null>(null);
  const [staffOptions, setStaffOptions] = useState<any[]>([]);
  const [postOptions, setPostOptions] = useState<any[]>([]);
  const [branchOptions, setBranchOptions] = useState<any[]>([]);
  const [search, setSearch] = useState('');
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState<ServiceForm>(emptyService);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [svcBranchPickerOpen, setSvcBranchPickerOpen] = useState(false);

  // Staff Entry Draft Editor inside Modal for ABM
  const [abmDraftName, setAbmDraftName] = useState('');
  const [abmDraftPost, setAbmDraftPost] = useState('Assistant Branch Manager');
  const [abmDraftBranchName, setAbmDraftBranchName] = useState('');
  const [abmDraftBranchId, setAbmDraftBranchId] = useState<string | null>(null);
  const [abmDraftUserId, setAbmDraftUserId] = useState<string | null>(null);
  const [abmDraftEmpId, setAbmDraftEmpId] = useState<string | null>(null);
  const [abmDraftPostId, setAbmDraftPostId] = useState<string | null>(null);
  const [editingAbmId, setEditingAbmId] = useState<string | null>(null);
  const [abmPickerOpen, setAbmPickerOpen] = useState(false);
  const [abmPostPickerOpen, setAbmPostPickerOpen] = useState(false);
  const [abmBranchPickerOpen, setAbmBranchPickerOpen] = useState(false);

  // Staff Entry Draft Editor inside Modal for Task Leader
  const [tlDraftName, setTlDraftName] = useState('');
  const [tlDraftPost, setTlDraftPost] = useState('Task Leader');
  const [tlDraftBranchName, setTlDraftBranchName] = useState('');
  const [tlDraftBranchId, setTlDraftBranchId] = useState<string | null>(null);
  const [tlDraftUserId, setTlDraftUserId] = useState<string | null>(null);
  const [tlDraftEmpId, setTlDraftEmpId] = useState<string | null>(null);
  const [tlDraftPostId, setTlDraftPostId] = useState<string | null>(null);
  const [editingTlId, setEditingTlId] = useState<string | null>(null);
  const [tlPickerOpen, setTlPickerOpen] = useState(false);
  const [tlPostPickerOpen, setTlPostPickerOpen] = useState(false);
  const [tlBranchPickerOpen, setTlBranchPickerOpen] = useState(false);

  const [staffSearchQuery, setStaffSearchQuery] = useState('');

  const load = useCallback(async () => {
    try {
      let url = '/services';
      if (search.trim()) url += `?q=${encodeURIComponent(search.trim())}`;
      const [data, opts] = await Promise.all([
        api.get<any[]>(url),
        api.getServiceAssignmentOptions().catch(() => ({ staff: [], posts: [], branches: [] })),
      ]);
      setServices(data);
      setStaffOptions(opts?.staff || []);
      setPostOptions(opts?.posts || []);
      setBranchOptions(opts?.branches || []);
    } catch {
      setServices([]);
    }
  }, [search]);

  useFocusEffect(useCallback(() => { load(); }, [load]));

  const filteredStaff = useMemo(() => {
    if (!staffSearchQuery.trim()) return staffOptions;
    const q = staffSearchQuery.trim().toLowerCase();
    return staffOptions.filter(s =>
      (s.name && s.name.toLowerCase().includes(q)) ||
      (s.post && s.post.toLowerCase().includes(q)) ||
      (s.branch_name && s.branch_name.toLowerCase().includes(q)) ||
      (s.email && s.email.toLowerCase().includes(q))
    );
  }, [staffOptions, staffSearchQuery]);

  const resetDrafts = () => {
    setSvcBranchPickerOpen(false);

    setAbmDraftName('');
    setAbmDraftPost('Assistant Branch Manager');
    setAbmDraftBranchName('');
    setAbmDraftBranchId(null);
    setAbmDraftUserId(null);
    setAbmDraftEmpId(null);
    setAbmDraftPostId(null);
    setEditingAbmId(null);
    setAbmPickerOpen(false);
    setAbmPostPickerOpen(false);
    setAbmBranchPickerOpen(false);

    setTlDraftName('');
    setTlDraftPost('Task Leader');
    setTlDraftBranchName('');
    setTlDraftBranchId(null);
    setTlDraftUserId(null);
    setTlDraftEmpId(null);
    setTlDraftPostId(null);
    setEditingTlId(null);
    setTlPickerOpen(false);
    setTlPostPickerOpen(false);
    setTlBranchPickerOpen(false);
    setStaffSearchQuery('');
  };

  const openNew = () => {
    setForm(emptyService);
    resetDrafts();
    setErr(null);
    setShowForm(true);
  };

  const openEdit = (s: any) => {
    setForm({
      id: s.id,
      service_id: s.service_id,
      name: s.name,
      description: s.description || '',
      rate: String(s.rate || 0),
      gst_percent: String(s.gst_percent || 18),
      sac_hsn: s.sac_hsn || '998313',
      branch_id: s.branch_id || null,
      branch_name: s.branch_name || '',
      status: s.status || 'active',
      assistant_branch_managers: (s.assistant_branch_managers || []).map((x: any) => ({ ...x, id: x.id || uid8() })),
      task_leaders: (s.task_leaders || []).map((x: any) => ({ ...x, id: x.id || uid8() })),
    });
    resetDrafts();
    setErr(null);
    setShowForm(true);
  };

  // Assistant Branch Manager CRUD inside Service Modal
  const handleSaveAbmEntry = () => {
    if (!abmDraftName.trim()) {
      setErr('Please select or enter Assistant Branch Manager Name');
      return;
    }
    const entry: StaffAssignEntry = {
      id: editingAbmId || uid8(),
      user_id: abmDraftUserId,
      employee_id: abmDraftEmpId,
      name: abmDraftName.trim(),
      post: abmDraftPost.trim() || 'Assistant Branch Manager',
      post_id: abmDraftPostId,
      branch_id: abmDraftBranchId,
      branch_name: abmDraftBranchName.trim() || form.branch_name.trim() || '',
    };
    setForm(prev => ({
      ...prev,
      assistant_branch_managers: editingAbmId
        ? prev.assistant_branch_managers.map(x => (x.id === editingAbmId ? entry : x))
        : [...prev.assistant_branch_managers, entry],
    }));
    setAbmDraftName('');
    setAbmDraftPost('Assistant Branch Manager');
    setAbmDraftBranchName('');
    setAbmDraftBranchId(null);
    setAbmDraftUserId(null);
    setAbmDraftEmpId(null);
    setAbmDraftPostId(null);
    setEditingAbmId(null);
    setErr(null);
  };

  const handleEditAbmEntry = (entry: StaffAssignEntry) => {
    setEditingAbmId(entry.id);
    setAbmDraftName(entry.name);
    setAbmDraftPost(entry.post || 'Assistant Branch Manager');
    setAbmDraftBranchName(entry.branch_name || '');
    setAbmDraftBranchId(entry.branch_id || null);
    setAbmDraftUserId(entry.user_id || null);
    setAbmDraftEmpId(entry.employee_id || null);
    setAbmDraftPostId(entry.post_id || null);
  };

  const handleDeleteAbmEntry = (entryId: string) => {
    setForm(prev => ({
      ...prev,
      assistant_branch_managers: prev.assistant_branch_managers.filter(x => x.id !== entryId),
    }));
    if (editingAbmId === entryId) {
      setEditingAbmId(null);
      setAbmDraftName('');
      setAbmDraftBranchName('');
    }
  };

  // Task Leader CRUD inside Service Modal
  const handleSaveTlEntry = () => {
    if (!tlDraftName.trim()) {
      setErr('Please select or enter Task Leader Name');
      return;
    }
    const entry: StaffAssignEntry = {
      id: editingTlId || uid8(),
      user_id: tlDraftUserId,
      employee_id: tlDraftEmpId,
      name: tlDraftName.trim(),
      post: tlDraftPost.trim() || 'Task Leader',
      post_id: tlDraftPostId,
      branch_id: tlDraftBranchId,
      branch_name: tlDraftBranchName.trim() || form.branch_name.trim() || '',
    };
    setForm(prev => ({
      ...prev,
      task_leaders: editingTlId
        ? prev.task_leaders.map(x => (x.id === editingTlId ? entry : x))
        : [...prev.task_leaders, entry],
    }));
    setTlDraftName('');
    setTlDraftPost('Task Leader');
    setTlDraftBranchName('');
    setTlDraftBranchId(null);
    setTlDraftUserId(null);
    setTlDraftEmpId(null);
    setTlDraftPostId(null);
    setEditingTlId(null);
    setErr(null);
  };

  const handleEditTlEntry = (entry: StaffAssignEntry) => {
    setEditingTlId(entry.id);
    setTlDraftName(entry.name);
    setTlDraftPost(entry.post || 'Task Leader');
    setTlDraftBranchName(entry.branch_name || '');
    setTlDraftBranchId(entry.branch_id || null);
    setTlDraftUserId(entry.user_id || null);
    setTlDraftEmpId(entry.employee_id || null);
    setTlDraftPostId(entry.post_id || null);
  };

  const handleDeleteTlEntry = (entryId: string) => {
    setForm(prev => ({
      ...prev,
      task_leaders: prev.task_leaders.filter(x => x.id !== entryId),
    }));
    if (editingTlId === entryId) {
      setEditingTlId(null);
      setTlDraftName('');
      setTlDraftBranchName('');
    }
  };

  const save = async () => {
    if (!form.name.trim()) {
      setErr('Service Name is required');
      return;
    }
    const rate = parseFloat(form.rate) || 0;
    const gst_percent = parseFloat(form.gst_percent) || 18;

    setBusy(true);
    setErr(null);
    try {
      const payload = {
        name: form.name.trim(),
        description: form.description.trim(),
        rate,
        gst_percent,
        sac_hsn: form.sac_hsn.trim(),
        branch_id: form.branch_id || null,
        branch_name: form.branch_name.trim() || null,
        status: form.status,
        assistant_branch_managers: form.assistant_branch_managers,
        task_leaders: form.task_leaders,
      };
      if (form.id) {
        await api.patch(`/services/${form.id}`, payload);
      } else {
        await api.post('/services', payload);
      }
      setShowForm(false);
      await load();
      notify('Saved', 'Service, Branch & auto-assignment settings updated.');
    } catch (e: any) {
      setErr(e?.message || 'Failed to save service');
    } finally {
      setBusy(false);
    }
  };

  const remove = async (s: any) => {
    const ok = await confirm('Delete Service?', `${s.name} will be permanently removed.`, { confirmText: 'Delete', destructive: true });
    if (!ok) return;
    try {
      await api.del(`/services/${s.id}`);
      await load();
    } catch (e: any) {
      notify('Error', e?.message || 'Delete failed');
    }
  };

  return (
    <View style={styles.container}>
      <ScreenHeader
        title="Service Management"
        right={
          isAdmin ? (
            <Pressable onPress={openNew} style={styles.addButton} testID="btn-add-service">
              <Ionicons name="add" size={24} color={colors.onBrandPrimary} />
            </Pressable>
          ) : null
        }
      />

      <View style={styles.searchBarBox}>
        <View style={styles.searchBar}>
          <Ionicons name="search" size={18} color={colors.muted} />
          <TextInput
            placeholder="Search services, Branch Name, SAC/HSN codes, Task Leader, ABM..."
            value={search}
            onChangeText={t => setSearch(t)}
            onSubmitEditing={load}
            style={styles.searchInput}
          />
        </View>
      </View>

      {services === null ? (
        <ScreenLoader />
      ) : services.length === 0 ? (
        <EmptyState
          icon="construct-outline"
          title="No Services Found"
          subtitle="Add service offerings such as Digital Signature, E-Tender, GST, etc."
          actionLabel={isAdmin ? "+ Add Service" : undefined}
          onAction={isAdmin ? openNew : undefined}
        />
      ) : (
        <FlatList
          data={services}
          keyExtractor={item => item.id}
          contentContainerStyle={styles.listContent}
          renderItem={({ item }) => {
            const abms: StaffAssignEntry[] = item.assistant_branch_managers || [];
            const tls: StaffAssignEntry[] = item.task_leaders || [];

            return (
              <Card>
                <View style={styles.cardHeader}>
                  <View style={styles.serviceIcon}>
                    <Ionicons name="pricetag" size={20} color={colors.brandPrimary} />
                  </View>
                  <View style={{ flex: 1 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      <Text style={styles.serviceName}>{item.name}</Text>
                      <View style={[styles.badge, item.status === 'active' ? styles.badgeActive : styles.badgeInactive]}>
                        <Text style={[styles.badgeText, { color: item.status === 'active' ? colors.success : colors.muted }]}>
                          {item.status.toUpperCase()}
                        </Text>
                      </View>
                      {item.branch_name ? (
                        <View style={styles.branchCardBadge}>
                          <Ionicons name="business-outline" size={10} color="#0369A1" />
                          <Text style={styles.branchCardBadgeText}>{item.branch_name}</Text>
                        </View>
                      ) : null}
                    </View>
                    <Text style={styles.serviceCode}>
                      {item.service_id} • SAC/HSN: {item.sac_hsn || '998313'} • Branch: {item.branch_name || 'All Branches'}
                    </Text>
                  </View>

                  <View style={styles.priceBox}>
                    <Text style={styles.priceText}>₹ {Number(item.rate || 0).toLocaleString('en-IN')}</Text>
                    <Text style={styles.gstText}>+{item.gst_percent}% GST</Text>
                  </View>

                  {isAdmin && (
                    <View style={styles.actionBtns}>
                      <Pressable onPress={() => openEdit(item)} style={styles.editBtn} testID={`edit-service-${item.id}`}>
                        <Ionicons name="pencil" size={18} color={colors.brandPrimary} />
                      </Pressable>
                      <Pressable onPress={() => remove(item)} style={styles.delBtn} testID={`del-service-${item.id}`}>
                        <Ionicons name="trash-outline" size={18} color={colors.error} />
                      </Pressable>
                    </View>
                  )}
                </View>

                {item.description ? (
                  <Text style={styles.descText}>{item.description}</Text>
                ) : null}

                {/* Assistant Branch Manager & Task Leader Auto-Assignment Summary */}
                <View style={styles.assignSummaryBox}>
                  <View style={styles.assignRow}>
                    <View style={[styles.assignLabelPill, { backgroundColor: '#EEF2FF' }]}>
                      <Ionicons name="shield-outline" size={12} color="#4F46E5" />
                      <Text style={[styles.assignLabelText, { color: '#4F46E5' }]}>Assistant Branch Manager:</Text>
                    </View>
                    {abms.length === 0 ? (
                      <Text style={styles.unassignedHint}>Not Set</Text>
                    ) : (
                      <View style={styles.chipsWrap}>
                        {abms.map((a, i) => (
                          <View key={a.id || i} style={[styles.staffChip, { backgroundColor: '#EEF2FF', borderColor: '#C7D2FE' }]}>
                            <Text style={[styles.staffChipName, { color: '#3730A3' }]}>
                              {a.name}{a.post ? ` (${a.post})` : ''}{a.branch_name ? ` • ${a.branch_name}` : ''}
                            </Text>
                          </View>
                        ))}
                      </View>
                    )}
                  </View>

                  <View style={styles.assignRow}>
                    <View style={[styles.assignLabelPill, { backgroundColor: '#ECFDF5' }]}>
                      <Ionicons name="person-circle-outline" size={12} color="#059669" />
                      <Text style={[styles.assignLabelText, { color: '#059669' }]}>Task Leader (Auto-Assign):</Text>
                    </View>
                    {tls.length === 0 ? (
                      <Text style={styles.unassignedHint}>Not Set</Text>
                    ) : (
                      <View style={styles.chipsWrap}>
                        {tls.map((t, i) => (
                          <View key={t.id || i} style={[styles.staffChip, { backgroundColor: '#ECFDF5', borderColor: '#A7F3D0' }]}>
                            <Text style={[styles.staffChipName, { color: '#065F46' }]}>
                              {t.name}{t.post ? ` (${t.post})` : ''}{t.branch_name ? ` • ${t.branch_name}` : ''}
                            </Text>
                          </View>
                        ))}
                      </View>
                    )}
                  </View>
                </View>
              </Card>
            );
          }}
        />
      )}

      {/* Service Create / Edit Modal */}
      <Modal visible={showForm} animationType="slide" transparent>
        <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.modalOverlay}>
          <View style={styles.modalBox}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>{form.id ? `Edit ${form.service_id}` : 'Create New Service'}</Text>
              <Pressable onPress={() => setShowForm(false)}>
                <Ionicons name="close" size={24} color={colors.muted} />
              </Pressable>
            </View>

            <ScrollView contentContainerStyle={{ padding: spacing.lg, gap: spacing.md }}>
              {err ? <Text style={styles.errorText}>{err}</Text> : null}

              <FormInput label="Service Name *" value={form.name} onChangeText={t => setForm(p => ({ ...p, name: t }))} placeholder="e.g. Digital Signature, Eproc2 Registration" />
              <FormInput label="Description" value={form.description} onChangeText={t => setForm(p => ({ ...p, description: t }))} placeholder="Service scope, deliverables" />

              <View style={{ flexDirection: 'row', gap: spacing.md }}>
                <View style={{ flex: 1 }}>
                  <FormInput label="Rate (₹) *" value={form.rate} onChangeText={t => setForm(p => ({ ...p, rate: t }))} keyboardType="numeric" placeholder="2500" />
                </View>
                <View style={{ flex: 1 }}>
                  <FormInput label="GST % *" value={form.gst_percent} onChangeText={t => setForm(p => ({ ...p, gst_percent: t }))} keyboardType="numeric" placeholder="18" />
                </View>
              </View>

              <View style={{ flexDirection: 'row', gap: spacing.md }}>
                <View style={{ flex: 1 }}>
                  <FormInput label="SAC / HSN Code" value={form.sac_hsn} onChangeText={t => setForm(p => ({ ...p, sac_hsn: t }))} placeholder="998313" />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.fieldLabel}>Branch Name</Text>
                  <Pressable
                    onPress={() => setSvcBranchPickerOpen(!svcBranchPickerOpen)}
                    style={styles.pickerTriggerBtn}
                  >
                    <Ionicons name="business-outline" size={15} color="#0369A1" />
                    <Text style={styles.pickerTriggerText} numberOfLines={1}>
                      {form.branch_name || 'Select Branch (All Branches)'}
                    </Text>
                    <Ionicons name="chevron-down" size={14} color={colors.muted} />
                  </Pressable>
                  <TextInput
                    style={[styles.inlineInput, { marginTop: 6 }]}
                    placeholder="Or type Branch Name..."
                    value={form.branch_name}
                    onChangeText={t => setForm(p => ({ ...p, branch_name: t, branch_id: t ? p.branch_id : null }))}
                  />
                </View>
              </View>

              {svcBranchPickerOpen && (
                <View style={styles.inlineDropdownBox}>
                  <ScrollView style={{ maxHeight: 140 }} nestedScrollEnabled>
                    <Pressable
                      style={styles.dropdownItem}
                      onPress={() => {
                        setForm(p => ({ ...p, branch_name: '', branch_id: null }));
                        setSvcBranchPickerOpen(false);
                      }}
                    >
                      <Text style={styles.dropdownItemTitle}>All Branches (Default)</Text>
                    </Pressable>
                    {branchOptions.map((b: any) => (
                      <Pressable
                        key={b.id || b.branch_id}
                        style={styles.dropdownItem}
                        onPress={() => {
                          setForm(p => ({ ...p, branch_name: b.name, branch_id: b.branch_id || b.id }));
                          setSvcBranchPickerOpen(false);
                        }}
                      >
                        <Text style={styles.dropdownItemTitle}>{b.name}</Text>
                        <Text style={styles.dropdownItemSub}>{b.code || b.city || b.address || ''}</Text>
                      </Pressable>
                    ))}
                  </ScrollView>
                </View>
              )}

              {/* ===================================================================== */}
              {/* SECTION A: ASSISTANT BRANCH MANAGER (Name + Post + Branch Name CRUD)  */}
              {/* ===================================================================== */}
              <View style={styles.assignSectionCard}>
                <View style={styles.assignSectionHdr}>
                  <Ionicons name="shield-checkmark" size={16} color="#4F46E5" />
                  <Text style={styles.assignSectionTitle}>Assistant Branch Manager (Add / Edit / Delete)</Text>
                </View>

                {form.assistant_branch_managers.length > 0 && (
                  <View style={{ gap: 6, marginBottom: 8 }}>
                    {form.assistant_branch_managers.map((a) => (
                      <View key={a.id} style={styles.assignedItemRow}>
                        <View style={{ flex: 1 }}>
                          <Text style={styles.assignedItemName}>{a.name}</Text>
                          <Text style={styles.assignedItemPost}>
                            Post: {a.post || 'Assistant Branch Manager'}
                            {a.branch_name ? ` • Branch: ${a.branch_name}` : ''}
                          </Text>
                        </View>
                        <Pressable onPress={() => handleEditAbmEntry(a)} style={styles.miniEditBtn}>
                          <Ionicons name="pencil" size={14} color={colors.brandPrimary} />
                        </Pressable>
                        <Pressable onPress={() => handleDeleteAbmEntry(a.id)} style={styles.miniDelBtn}>
                          <Ionicons name="trash-outline" size={14} color={colors.error} />
                        </Pressable>
                      </View>
                    ))}
                  </View>
                )}

                <View style={styles.draftRowBox}>
                  <View style={{ flexDirection: 'row', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                    <Pressable
                      onPress={() => { setStaffSearchQuery(''); setAbmPickerOpen(!abmPickerOpen); setAbmPostPickerOpen(false); setAbmBranchPickerOpen(false); }}
                      style={styles.pickerTriggerBtn}
                    >
                      <Ionicons name="person-add-outline" size={15} color={colors.brandPrimary} />
                      <Text style={styles.pickerTriggerText} numberOfLines={1}>
                        {abmDraftName || 'Select Employee'}
                      </Text>
                      <Ionicons name="chevron-down" size={14} color={colors.muted} />
                    </Pressable>

                    <Pressable
                      onPress={() => { setAbmPostPickerOpen(!abmPostPickerOpen); setAbmPickerOpen(false); setAbmBranchPickerOpen(false); }}
                      style={styles.pickerTriggerBtn}
                    >
                      <Ionicons name="ribbon-outline" size={14} color="#4F46E5" />
                      <Text style={styles.pickerTriggerText} numberOfLines={1}>
                        {abmDraftPost || 'Select Post'}
                      </Text>
                      <Ionicons name="chevron-down" size={14} color={colors.muted} />
                    </Pressable>

                    <Pressable
                      onPress={() => { setAbmBranchPickerOpen(!abmBranchPickerOpen); setAbmPickerOpen(false); setAbmPostPickerOpen(false); }}
                      style={styles.pickerTriggerBtn}
                    >
                      <Ionicons name="business-outline" size={14} color="#0369A1" />
                      <Text style={styles.pickerTriggerText} numberOfLines={1}>
                        {abmDraftBranchName || 'Select Branch'}
                      </Text>
                      <Ionicons name="chevron-down" size={14} color={colors.muted} />
                    </Pressable>
                  </View>

                  <View style={{ flexDirection: 'row', gap: 6, marginTop: 6 }}>
                    <TextInput
                      style={[styles.inlineInput, { flex: 1 }]}
                      placeholder="Employee Name"
                      value={abmDraftName}
                      onChangeText={t => { setAbmDraftName(t); if (!t) { setAbmDraftUserId(null); setAbmDraftEmpId(null); } }}
                    />
                    <TextInput
                      style={[styles.inlineInput, { flex: 1 }]}
                      placeholder="Post"
                      value={abmDraftPost}
                      onChangeText={setAbmDraftPost}
                    />
                    <TextInput
                      style={[styles.inlineInput, { flex: 1 }]}
                      placeholder="Branch Name"
                      value={abmDraftBranchName}
                      onChangeText={setAbmDraftBranchName}
                    />
                    <Pressable onPress={handleSaveAbmEntry} style={styles.addEntryBtn}>
                      <Ionicons name={editingAbmId ? 'checkmark' : 'add'} size={16} color="#FFF" />
                      <Text style={styles.addEntryBtnText}>{editingAbmId ? 'Update' : 'Add'}</Text>
                    </Pressable>
                  </View>

                  {abmPickerOpen && (
                    <View style={styles.inlineDropdownBox}>
                      <TextInput
                        style={styles.dropdownSearch}
                        placeholder="Search employee name / post / branch..."
                        value={staffSearchQuery}
                        onChangeText={setStaffSearchQuery}
                      />
                      <ScrollView style={{ maxHeight: 150 }} nestedScrollEnabled>
                        {filteredStaff.map((st, idx) => (
                          <Pressable
                            key={st.user_id || st.employee_id || idx}
                            style={styles.dropdownItem}
                            onPress={() => {
                              setAbmDraftName(st.name);
                              setAbmDraftPost(st.post || 'Assistant Branch Manager');
                              setAbmDraftBranchName(st.branch_name || form.branch_name || '');
                              setAbmDraftBranchId(st.branch_id || null);
                              setAbmDraftUserId(st.user_id || null);
                              setAbmDraftEmpId(st.employee_id || null);
                              setAbmDraftPostId(st.post_id || null);
                              setAbmPickerOpen(false);
                            }}
                          >
                            <Text style={styles.dropdownItemTitle}>{st.name}</Text>
                            <Text style={styles.dropdownItemSub}>{st.post} {st.branch_name ? `• ${st.branch_name}` : ''}</Text>
                          </Pressable>
                        ))}
                      </ScrollView>
                    </View>
                  )}

                  {abmPostPickerOpen && (
                    <View style={styles.inlineDropdownBox}>
                      <ScrollView style={{ maxHeight: 140 }} nestedScrollEnabled>
                        {postOptions.map((p: any) => (
                          <Pressable
                            key={p.id || p.post_id}
                            style={styles.dropdownItem}
                            onPress={() => {
                              setAbmDraftPost(p.title);
                              setAbmDraftPostId(p.post_id || p.id);
                              setAbmPostPickerOpen(false);
                            }}
                          >
                            <Text style={styles.dropdownItemTitle}>{p.title}</Text>
                            <Text style={styles.dropdownItemSub}>{p.department}</Text>
                          </Pressable>
                        ))}
                      </ScrollView>
                    </View>
                  )}

                  {abmBranchPickerOpen && (
                    <View style={styles.inlineDropdownBox}>
                      <ScrollView style={{ maxHeight: 140 }} nestedScrollEnabled>
                        {branchOptions.map((b: any) => (
                          <Pressable
                            key={b.id || b.branch_id}
                            style={styles.dropdownItem}
                            onPress={() => {
                              setAbmDraftBranchName(b.name);
                              setAbmDraftBranchId(b.branch_id || b.id);
                              setAbmBranchPickerOpen(false);
                            }}
                          >
                            <Text style={styles.dropdownItemTitle}>{b.name}</Text>
                            <Text style={styles.dropdownItemSub}>{b.code || b.city || ''}</Text>
                          </Pressable>
                        ))}
                      </ScrollView>
                    </View>
                  )}
                </View>
              </View>

              {/* ===================================================================== */}
              {/* SECTION B: TASK LEADER (Name + Post + Branch Name CRUD)               */}
              {/* ===================================================================== */}
              <View style={[styles.assignSectionCard, { backgroundColor: '#F0FDF4', borderColor: '#BBF7D0' }]}>
                <View style={styles.assignSectionHdr}>
                  <Ionicons name="person-circle" size={16} color="#059669" />
                  <Text style={[styles.assignSectionTitle, { color: '#065F46' }]}>
                    Task Leader — Auto-Assign on Voucher (Add / Edit / Delete)
                  </Text>
                </View>

                {form.task_leaders.length > 0 && (
                  <View style={{ gap: 6, marginBottom: 8 }}>
                    {form.task_leaders.map((t) => (
                      <View key={t.id} style={styles.assignedItemRow}>
                        <View style={{ flex: 1 }}>
                          <Text style={styles.assignedItemName}>{t.name}</Text>
                          <Text style={styles.assignedItemPost}>
                            Post: {t.post || 'Task Leader'}
                            {t.branch_name ? ` • Branch: ${t.branch_name}` : ''}
                          </Text>
                        </View>
                        <Pressable onPress={() => handleEditTlEntry(t)} style={styles.miniEditBtn}>
                          <Ionicons name="pencil" size={14} color={colors.brandPrimary} />
                        </Pressable>
                        <Pressable onPress={() => handleDeleteTlEntry(t.id)} style={styles.miniDelBtn}>
                          <Ionicons name="trash-outline" size={14} color={colors.error} />
                        </Pressable>
                      </View>
                    ))}
                  </View>
                )}

                <View style={styles.draftRowBox}>
                  <View style={{ flexDirection: 'row', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                    <Pressable
                      onPress={() => { setStaffSearchQuery(''); setTlPickerOpen(!tlPickerOpen); setTlPostPickerOpen(false); setTlBranchPickerOpen(false); }}
                      style={styles.pickerTriggerBtn}
                    >
                      <Ionicons name="person-add-outline" size={15} color="#059669" />
                      <Text style={styles.pickerTriggerText} numberOfLines={1}>
                        {tlDraftName || 'Select Task Leader'}
                      </Text>
                      <Ionicons name="chevron-down" size={14} color={colors.muted} />
                    </Pressable>

                    <Pressable
                      onPress={() => { setTlPostPickerOpen(!tlPostPickerOpen); setTlPickerOpen(false); setTlBranchPickerOpen(false); }}
                      style={styles.pickerTriggerBtn}
                    >
                      <Ionicons name="ribbon-outline" size={14} color="#059669" />
                      <Text style={styles.pickerTriggerText} numberOfLines={1}>
                        {tlDraftPost || 'Select Post'}
                      </Text>
                      <Ionicons name="chevron-down" size={14} color={colors.muted} />
                    </Pressable>

                    <Pressable
                      onPress={() => { setTlBranchPickerOpen(!tlBranchPickerOpen); setTlPickerOpen(false); setTlPostPickerOpen(false); }}
                      style={styles.pickerTriggerBtn}
                    >
                      <Ionicons name="business-outline" size={14} color="#0369A1" />
                      <Text style={styles.pickerTriggerText} numberOfLines={1}>
                        {tlDraftBranchName || 'Select Branch'}
                      </Text>
                      <Ionicons name="chevron-down" size={14} color={colors.muted} />
                    </Pressable>
                  </View>

                  <View style={{ flexDirection: 'row', gap: 6, marginTop: 6 }}>
                    <TextInput
                      style={[styles.inlineInput, { flex: 1 }]}
                      placeholder="Task Leader Name"
                      value={tlDraftName}
                      onChangeText={t => { setTlDraftName(t); if (!t) { setTlDraftUserId(null); setTlDraftEmpId(null); } }}
                    />
                    <TextInput
                      style={[styles.inlineInput, { flex: 1 }]}
                      placeholder="Post"
                      value={tlDraftPost}
                      onChangeText={setTlDraftPost}
                    />
                    <TextInput
                      style={[styles.inlineInput, { flex: 1 }]}
                      placeholder="Branch Name"
                      value={tlDraftBranchName}
                      onChangeText={setTlDraftBranchName}
                    />
                    <Pressable onPress={handleSaveTlEntry} style={[styles.addEntryBtn, { backgroundColor: '#059669' }]}>
                      <Ionicons name={editingTlId ? 'checkmark' : 'add'} size={16} color="#FFF" />
                      <Text style={styles.addEntryBtnText}>{editingTlId ? 'Update' : 'Add'}</Text>
                    </Pressable>
                  </View>

                  {tlPickerOpen && (
                    <View style={styles.inlineDropdownBox}>
                      <TextInput
                        style={styles.dropdownSearch}
                        placeholder="Search employee name / post / branch..."
                        value={staffSearchQuery}
                        onChangeText={setStaffSearchQuery}
                      />
                      <ScrollView style={{ maxHeight: 150 }} nestedScrollEnabled>
                        {filteredStaff.map((st, idx) => (
                          <Pressable
                            key={st.user_id || st.employee_id || idx}
                            style={styles.dropdownItem}
                            onPress={() => {
                              setTlDraftName(st.name);
                              setTlDraftPost(st.post || 'Task Leader');
                              setTlDraftBranchName(st.branch_name || form.branch_name || '');
                              setTlDraftBranchId(st.branch_id || null);
                              setTlDraftUserId(st.user_id || null);
                              setTlDraftEmpId(st.employee_id || null);
                              setTlDraftPostId(st.post_id || null);
                              setTlPickerOpen(false);
                            }}
                          >
                            <Text style={styles.dropdownItemTitle}>{st.name}</Text>
                            <Text style={styles.dropdownItemSub}>{st.post} {st.branch_name ? `• ${st.branch_name}` : ''}</Text>
                          </Pressable>
                        ))}
                      </ScrollView>
                    </View>
                  )}

                  {tlPostPickerOpen && (
                    <View style={styles.inlineDropdownBox}>
                      <ScrollView style={{ maxHeight: 140 }} nestedScrollEnabled>
                        {postOptions.map((p: any) => (
                          <Pressable
                            key={p.id || p.post_id}
                            style={styles.dropdownItem}
                            onPress={() => {
                              setTlDraftPost(p.title);
                              setTlDraftPostId(p.post_id || p.id);
                              setTlPostPickerOpen(false);
                            }}
                          >
                            <Text style={styles.dropdownItemTitle}>{p.title}</Text>
                            <Text style={styles.dropdownItemSub}>{p.department}</Text>
                          </Pressable>
                        ))}
                      </ScrollView>
                    </View>
                  )}

                  {tlBranchPickerOpen && (
                    <View style={styles.inlineDropdownBox}>
                      <ScrollView style={{ maxHeight: 140 }} nestedScrollEnabled>
                        {branchOptions.map((b: any) => (
                          <Pressable
                            key={b.id || b.branch_id}
                            style={styles.dropdownItem}
                            onPress={() => {
                              setTlDraftBranchName(b.name);
                              setTlDraftBranchId(b.branch_id || b.id);
                              setTlBranchPickerOpen(false);
                            }}
                          >
                            <Text style={styles.dropdownItemTitle}>{b.name}</Text>
                            <Text style={styles.dropdownItemSub}>{b.code || b.city || ''}</Text>
                          </Pressable>
                        ))}
                      </ScrollView>
                    </View>
                  )}
                </View>
              </View>

              <View>
                <Text style={styles.fieldLabel}>Status</Text>
                <View style={{ flexDirection: 'row', gap: 10, marginTop: 4 }}>
                  {['active', 'inactive'].map(st => (
                    <Pressable
                      key={st}
                      onPress={() => setForm(p => ({ ...p, status: st }))}
                      style={[styles.statusOption, form.status === st && styles.statusOptionSelected]}
                    >
                      <Text style={[styles.statusOptionText, form.status === st && { color: colors.brandPrimary, fontWeight: '700' }]}>
                        {st.toUpperCase()}
                      </Text>
                    </Pressable>
                  ))}
                </View>
              </View>

              <View style={{ flexDirection: 'row', gap: spacing.md, marginTop: spacing.lg }}>
                <SecondaryButton label="Cancel" onPress={() => setShowForm(false)} style={{ flex: 1 }} testID="btn-cancel-service" />
                <PrimaryButton label={busy ? 'Saving...' : form.id ? 'Update Service' : 'Create Service'} onPress={save} disabled={busy} loading={busy} style={{ flex: 1 }} testID="btn-save-service" />
              </View>
            </ScrollView>
          </View>
        </KeyboardAvoidingView>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.surfaceSecondary },
  addButton: { width: 38, height: 38, borderRadius: 19, backgroundColor: colors.brandPrimary, alignItems: 'center', justifyContent: 'center' },
  searchBarBox: { padding: spacing.md, backgroundColor: colors.surface, borderBottomWidth: 1, borderBottomColor: colors.border },
  searchBar: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, paddingVertical: 8, backgroundColor: colors.surfaceSecondary, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border },
  searchInput: { flex: 1, fontSize: font.base, color: colors.onSurface },
  listContent: { padding: spacing.lg, gap: spacing.md, paddingBottom: spacing.xxxl },
  cardHeader: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  serviceIcon: { width: 40, height: 40, borderRadius: 8, backgroundColor: colors.brandPrimary + '15', alignItems: 'center', justifyContent: 'center' },
  serviceName: { fontSize: font.lg, fontWeight: '700', color: colors.onSurface },
  serviceCode: { fontSize: font.xs, fontWeight: '700', color: colors.muted, marginTop: 2 },
  badge: { paddingHorizontal: 6, paddingVertical: 2, borderRadius: 4 },
  badgeActive: { backgroundColor: colors.success + '15' },
  badgeInactive: { backgroundColor: colors.muted + '20' },
  badgeText: { fontSize: 10, fontWeight: '800' },
  branchCardBadge: { flexDirection: 'row', alignItems: 'center', gap: 3, paddingHorizontal: 7, paddingVertical: 2, borderRadius: 4, backgroundColor: '#E0F2FE' },
  branchCardBadgeText: { fontSize: 10, fontWeight: '800', color: '#0369A1' },
  priceBox: { alignItems: 'flex-end', marginRight: 6 },
  priceText: { fontSize: font.base, fontWeight: '800', color: colors.brandPrimary },
  gstText: { fontSize: 10, color: colors.muted },
  actionBtns: { flexDirection: 'row', gap: 6 },
  editBtn: { padding: 6, borderRadius: radius.sm, backgroundColor: colors.surfaceSecondary },
  delBtn: { padding: 6, borderRadius: radius.sm, backgroundColor: colors.error + '10' },
  descText: { marginTop: spacing.sm, fontSize: font.sm, color: colors.muted },

  assignSummaryBox: {
    marginTop: spacing.sm,
    paddingTop: spacing.sm,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    gap: 6,
  },
  assignRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
  },
  assignLabelPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
  },
  assignLabelText: { fontSize: 11, fontWeight: '800' },
  unassignedHint: { fontSize: 11, color: colors.muted, fontStyle: 'italic' },
  chipsWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  staffChip: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
    borderWidth: 1,
  },
  staffChipName: { fontSize: 11, fontWeight: '700' },

  modalOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'flex-end' },
  modalBox: { backgroundColor: colors.surface, borderTopLeftRadius: radius.xl, borderTopRightRadius: radius.xl, maxHeight: '92%' },
  modalHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', padding: spacing.lg, borderBottomWidth: 1, borderBottomColor: colors.border },
  modalTitle: { fontSize: font.lg, fontWeight: '700', color: colors.onSurface },
  errorText: { color: colors.error, fontSize: font.sm, marginBottom: 8 },
  fieldLabel: { fontSize: font.sm, fontWeight: '600', color: colors.onSurface, marginBottom: 4 },
  statusOption: { flex: 1, paddingVertical: 8, alignItems: 'center', borderWidth: 1, borderColor: colors.border, borderRadius: radius.md },
  statusOptionSelected: { borderColor: colors.brandPrimary, backgroundColor: colors.brandPrimary + '10' },
  statusOptionText: { fontSize: font.sm, color: colors.muted },

  assignSectionCard: {
    padding: 12,
    borderRadius: radius.md,
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  assignSectionHdr: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginBottom: 8,
  },
  assignSectionTitle: { fontSize: 13, fontWeight: '800', color: '#1E293B' },
  assignedItemRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#FFF',
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  assignedItemName: { fontSize: 13, fontWeight: '700', color: colors.onSurface },
  assignedItemPost: { fontSize: 11, color: colors.muted },
  miniEditBtn: { padding: 6, borderRadius: 6, backgroundColor: '#EFF6FF' },
  miniDelBtn: { padding: 6, borderRadius: 6, backgroundColor: '#FEF2F2' },

  draftRowBox: { gap: 4 },
  pickerTriggerBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: '#FFF',
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.sm,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  pickerTriggerText: { flex: 1, fontSize: 12, fontWeight: '600', color: colors.onSurface },
  inlineInput: {
    backgroundColor: '#FFF',
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.sm,
    paddingHorizontal: 10,
    paddingVertical: 7,
    fontSize: 12,
    color: colors.onSurface,
  },
  addEntryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: colors.brandPrimary,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: radius.sm,
  },
  addEntryBtnText: { color: '#FFF', fontWeight: '800', fontSize: 12 },

  inlineDropdownBox: {
    marginTop: 6,
    backgroundColor: '#FFF',
    borderWidth: 1,
    borderColor: colors.brandPrimary,
    borderRadius: radius.sm,
    padding: 6,
  },
  dropdownSearch: {
    backgroundColor: colors.surfaceSecondary,
    borderRadius: 6,
    paddingHorizontal: 8,
    paddingVertical: 6,
    fontSize: 12,
    marginBottom: 6,
  },
  dropdownItem: {
    paddingVertical: 7,
    paddingHorizontal: 8,
    borderBottomWidth: 1,
    borderBottomColor: '#F1F5F9',
  },
  dropdownItemTitle: { fontSize: 12, fontWeight: '700', color: colors.onSurface },
  dropdownItemSub: { fontSize: 10, color: colors.muted },
});
