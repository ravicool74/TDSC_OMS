import React, { useCallback, useMemo, useState } from 'react';
import { View, Text, StyleSheet, FlatList, Pressable, RefreshControl, ScrollView, Modal, TextInput, Alert, ActivityIndicator } from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { useRouter, useFocusEffect } from 'expo-router';
import { colors, spacing, radius, font } from '@/src/theme';
import { api } from '@/src/api';
import { Card, Chip, EmptyState, ScreenLoader, StatusBadge, PrimaryButton, SecondaryButton } from '@/src/ui';
import { useAuth } from '@/src/AuthContext';
import { confirm, notify } from '@/src/dialog';
import { canView, canWrite } from '@/src/rbac';

const TASK_STATUSES = ['all', 'todo', 'doing', 'done'];
const PAYMENT_STATUSES = ['all', 'pending_dues', 'cleared'];

const WORKFLOW_BUTTONS = [
  { key: 'send_next_level', label: 'Send Next Level', color: '#059669' },
  { key: 'back_previous_level', label: 'Back Previous Level', color: '#D97706' },
  { key: 'finish', label: 'Finish', color: '#10B981' },
  { key: 'reopen', label: 'Reopen', color: '#7C3AED' },
  { key: 'edit', label: 'Edit', color: '#2563EB' },
  { key: 'delete', label: 'Delete', color: '#DC2626' },
  { key: 'update', label: 'Update', color: '#0284C7' },
] as const;

const ALL_BTN_KEYS = WORKFLOW_BUTTONS.map(b => b.key);

const normalizeStatusBucket = (st?: string) => {
  const s = (st || 'todo').toLowerCase();
  if (s === 'done' || s === 'completed') return 'done';
  if (s === 'doing' || s === 'in_progress' || s === 'under_review') return 'doing';
  return 'todo';
};

const fmtCurr = (v: number | string | null | undefined) => {
  const n = Number(v || 0);
  return `₹${n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
};

export default function TasksScreen() {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin' || user?.role === 'super_admin';

  const canViewPaymentFollowup = canView(user, 'task', 'payment_followup');
  const canViewTaskFollowup = canView(user, 'task', 'task_followup');
  const canWritePaymentFollowup = canWrite(user, 'task', 'payment_followup');
  const canWriteTaskFollowup = canWrite(user, 'task', 'task_followup');

  // Two Main Parts: (i) Payment Follow-up & (ii) Task Follow-up
  const defaultTab = canViewPaymentFollowup ? 'payment_followup' : (canViewTaskFollowup ? 'task_followup' : 'payment_followup');
  const [activeTab, setActiveTab] = useState<'payment_followup' | 'task_followup'>(defaultTab);

  React.useEffect(() => {
    if (!canViewPaymentFollowup && canViewTaskFollowup && activeTab === 'payment_followup') {
      setActiveTab('task_followup');
    } else if (canViewPaymentFollowup && !canViewTaskFollowup && activeTab === 'task_followup') {
      setActiveTab('payment_followup');
    }
  }, [canViewPaymentFollowup, canViewTaskFollowup]);

  const canWriteCurrent = activeTab === 'payment_followup' ? canWritePaymentFollowup : canWriteTaskFollowup;
  const canEdit = canWriteCurrent;

  const [tasks, setTasks] = useState<any[] | null>(null);
  const [filter, setFilter] = useState<string>('all');
  const [refreshing, setRefreshing] = useState(false);

  // Bulk select mode & actions
  const [selectMode, setSelectMode] = useState(false);
  const [selected, setSelected] = useState<Record<string, boolean>>({});
  const [busyBulk, setBusyBulk] = useState(false);
  const [bulkModal, setBulkModal] = useState<'stage' | 'assign' | 'priority' | null>(null);
  const [staffList, setStaffList] = useState<any[]>([]);

  // Service Workflow Configuration Modal for Admin
  const [workflowModal, setWorkflowModal] = useState(false);
  const [workflows, setWorkflows] = useState<any[]>([]);
  const [loadingWorkflows, setLoadingWorkflows] = useState(false);
  const [selectedService, setSelectedService] = useState<any | null>(null);
  const [savingWorkflow, setSavingWorkflow] = useState(false);

  // Catalog services, staff & posts options for Workflow Engine
  const [catalogServices, setCatalogServices] = useState<any[]>([]);
  const [wfStaffOptions, setWfStaffOptions] = useState<any[]>([]);
  const [wfPostOptions, setWfPostOptions] = useState<any[]>([]);

  // New / Edit Workflow Service Picker Modal
  const [showAddWfService, setShowAddWfService] = useState(false);
  const [newWfServiceName, setNewWfServiceName] = useState('');
  const [showLinkMultiServices, setShowLinkMultiServices] = useState(false);

  // Stage Form (Add / Edit Stage in Workflow Engine)
  const [editingStageIdx, setEditingStageIdx] = useState<number | null>(null);
  const [newStageName, setNewStageName] = useState('');
  const [newStageEmployeeId, setNewStageEmployeeId] = useState<string | null>(null);
  const [newStageEmployeeName, setNewStageEmployeeName] = useState('');
  const [newStagePost, setNewStagePost] = useState('');
  const [newStagePostId, setNewStagePostId] = useState<string | null>(null);
  const [newStageActionPerformed, setNewStageActionPerformed] = useState('');
  const [newStageAllowedButtons, setNewStageAllowedButtons] = useState<string[]>([...ALL_BTN_KEYS]);
  const [showStageEmpPicker, setShowStageEmpPicker] = useState(false);
  const [showStagePostPicker, setShowStagePostPicker] = useState(false);
  const [stageEmpSearch, setStageEmpSearch] = useState('');

  // Admin Button Control Panel (Per-User permissions in Workflow Engine)
  const [permUserId, setPermUserId] = useState<string>('');
  const [permUserSearch, setPermUserSearch] = useState('');
  const [permTargetStageIdx, setPermTargetStageIdx] = useState<number | 'workflow'>('workflow');

  const load = useCallback(async () => {
    try {
      const data = await api.get<any[]>('/tasks');
      setTasks(data || []);
    } catch {
      setTasks([]);
    }
  }, []);

  useFocusEffect(useCallback(() => { load(); }, [load]));

  // Categorize tasks
  const paymentTasks = useMemo(() => {
    if (!tasks) return [];
    return tasks.filter(t => {
      const cat = t.task_category;
      if (cat) return cat === 'payment_followup';
      return (t.title && t.title.toLowerCase().includes('payment follow-up')) || ((t.dues_amount || 0) > 0 && !t.service_name);
    });
  }, [tasks]);

  const serviceTasks = useMemo(() => {
    if (!tasks) return [];
    return tasks.filter(t => {
      const cat = t.task_category;
      if (cat) return cat === 'task_followup';
      return !(t.title && t.title.toLowerCase().includes('payment follow-up')) && (!((t.dues_amount || 0) > 0 && !t.service_name));
    });
  }, [tasks]);

  const currentTabTasks = activeTab === 'payment_followup' ? paymentTasks : serviceTasks;

  const filtered = useMemo(() => {
    if (!tasks) return null;
    let list = currentTabTasks;
    if (activeTab === 'payment_followup') {
      if (filter === 'pending_dues') {
        list = list.filter(t => (t.dues_amount || 0) > 0);
      } else if (filter === 'cleared') {
        list = list.filter(t => (t.dues_amount || 0) <= 0);
      }
    } else {
      if (filter !== 'all') {
        list = list.filter(t => normalizeStatusBucket(t.status) === filter);
      }
    }
    return list;
  }, [tasks, currentTabTasks, activeTab, filter]);

  const selectedCount = useMemo(() => Object.values(selected).filter(Boolean).length, [selected]);
  const allSelected = useMemo(() => filtered && filtered.length > 0 && filtered.every(t => selected[t.id]), [filtered, selected]);

  const toggleSelect = (id: string) => setSelected(p => ({ ...p, [id]: !p[id] }));
  const enterSelectMode = (initialId?: string) => {
    if (!canWriteCurrent) return;
    setSelectMode(true);
    if (initialId) setSelected({ [initialId]: true });
  };
  const exitSelectMode = () => { setSelectMode(false); setSelected({}); };
  const toggleSelectAll = () => {
    if (!filtered) return;
    if (allSelected) { setSelected({}); return; }
    const next: Record<string, boolean> = {};
    filtered.forEach(t => { next[t.id] = true; });
    setSelected(next);
  };

  const bulkDelete = async () => {
    if (!canWriteCurrent) {
      notify('Permission Denied', 'Aapke pass bulk delete karne ka right nahi hai.');
      return;
    }
    const ids = Object.keys(selected).filter(k => selected[k]);
    if (ids.length === 0) return;
    const ok = await confirm('Delete Selected Tasks?', `${ids.length} task${ids.length > 1 ? 's' : ''} permanently delete kar diye jayenge. Kya aap sure hain?`, { confirmText: 'Delete All', destructive: true });
    if (!ok) return;
    setBusyBulk(true);
    try {
      const res: any = await api.post('/tasks/bulk-action', { ids, action: 'delete' });
      notify('Deleted', res?.message || `${res?.deleted || 0} tasks deleted`);
      exitSelectMode();
      await load();
    } catch (e: any) { notify('Failed', e?.message || 'Try again'); }
    finally { setBusyBulk(false); }
  };

  const handleBulkAction = async (action: 'move_stage' | 'assign' | 'set_priority', extra: any) => {
    if (!canWriteCurrent) {
      notify('Permission Denied', 'Aapke pass bulk action lene ka right nahi hai.');
      return;
    }
    const ids = Object.keys(selected).filter(k => selected[k]);
    if (ids.length === 0) return;
    setBusyBulk(true);
    try {
      const payload = { ids, action, ...extra };
      const res: any = await api.post('/tasks/bulk-action', payload);
      notify('Updated', res?.message || `${res?.modified || res?.count || 0} tasks updated`);
      setBulkModal(null);
      exitSelectMode();
      await load();
    } catch (e: any) {
      notify('Failed', e?.message || 'Bulk action failed');
    } finally {
      setBusyBulk(false);
    }
  };

  const openAssignModal = async () => {
    setBulkModal('assign');
    try {
      const opts = await api.getServiceAssignmentOptions().catch(() => ({ staff: [] }));
      if (opts?.staff?.length) {
        setStaffList(opts.staff);
      } else {
        const emps = await api.get<any[]>('/employees').catch(() => []);
        setStaffList(emps || []);
      }
    } catch {}
  };

  const deleteOne = async (id: string, taskNo: string) => {
    if (!canWriteCurrent) {
      notify('Permission Denied', 'Aapke pass task delete karne ka right nahi hai.');
      return;
    }
    const ok = await confirm('Delete Task?', `${taskNo} delete kar diya jayega. Yeh action undo nahi ho sakta.`, { confirmText: 'Delete', destructive: true });
    if (!ok) return;
    try { await api.del(`/tasks/${id}`); await load(); }
    catch (e: any) { notify('Failed', e?.message || 'Try again'); }
  };

  // ================= Workflow Engine Functions =================
  const resetStageDraft = () => {
    setEditingStageIdx(null);
    setNewStageName('');
    setNewStageEmployeeId(null);
    setNewStageEmployeeName('');
    setNewStagePost('');
    setNewStagePostId(null);
    setNewStageActionPerformed('');
    setNewStageAllowedButtons([...ALL_BTN_KEYS]);
    setShowStageEmpPicker(false);
    setShowStagePostPicker(false);
  };

  const openWorkflowConfig = async () => {
    if (!canWriteTaskFollowup && !isAdmin) {
      notify('Permission Denied', 'Aapke pass service workflows configure karne ka right nahi hai.');
      return;
    }
    setWorkflowModal(true);
    setLoadingWorkflows(true);
    resetStageDraft();
    setShowAddWfService(false);
    setShowLinkMultiServices(false);
    try {
      const [list, svcs, opts] = await Promise.all([
        api.getServiceWorkflows(),
        api.get<any[]>('/services').catch(() => []),
        api.getServiceAssignmentOptions().catch(() => ({ staff: [], posts: [] })),
      ]);
      setWorkflows(list || []);
      setCatalogServices(svcs || []);
      setWfStaffOptions(opts?.staff || []);
      setWfPostOptions(opts?.posts || []);
      if (list && list.length > 0) setSelectedService(list[0]);
    } catch (e: any) {
      notify('Failed to load workflows', e?.message);
    } finally {
      setLoadingWorkflows(false);
    }
  };

  const handleSelectWorkflow = (wf: any) => {
    setSelectedService(wf);
    resetStageDraft();
    setPermTargetStageIdx('workflow');
    setPermUserId('');
    setShowLinkMultiServices(false);
  };

  const handleCreateNewServiceWorkflow = (svcName: string, svcId?: string) => {
    const clean = svcName.trim();
    if (!clean) return;
    const exists = workflows.find(w => (w.service_name || '').toLowerCase() === clean.toLowerCase());
    if (exists) {
      handleSelectWorkflow(exists);
      setShowAddWfService(false);
      setNewWfServiceName('');
      return;
    }
    const blankWf = {
      id: undefined,
      service_id: svcId || null,
      service_name: clean,
      linked_services: svcId ? [{ service_id: svcId, service_name: clean }] : [],
      service_names: [clean],
      user_button_permissions: {},
      stages: [
        {
          order: 0,
          name: 'Initial Review & Execution',
          role: 'Task Leader',
          post: 'Task Leader',
          action_performed: `Execute ${clean} step`,
          description: `Execute ${clean} step`,
          color: '#3B82F6',
          allowed_buttons: [...ALL_BTN_KEYS],
          button_permissions: {},
        },
      ],
    };
    setWorkflows(prev => [blankWf, ...prev]);
    handleSelectWorkflow(blankWf);
    setShowAddWfService(false);
    setNewWfServiceName('');
  };

  const toggleLinkedServiceOnSelected = (svc: any) => {
    if (!selectedService) return;
    const currentLinked: any[] = selectedService.linked_services || [];
    const exists = currentLinked.some((ls: any) => ls.service_name === svc.name || (svc.id && ls.service_id === svc.id));
    let nextLinked: any[];
    if (exists) {
      nextLinked = currentLinked.filter((ls: any) => ls.service_name !== svc.name && (!svc.id || ls.service_id !== svc.id));
    } else {
      nextLinked = [...currentLinked, { service_id: svc.id, service_name: svc.name }];
    }
    const nextNames = Array.from(new Set([
      selectedService.service_name,
      ...nextLinked.map((ls: any) => ls.service_name),
    ].filter(Boolean)));
    setSelectedService({
      ...selectedService,
      linked_services: nextLinked,
      service_names: nextNames,
    });
  };

  const toggleStageAllowedButton = (btnKey: string) => {
    setNewStageAllowedButtons(prev =>
      prev.includes(btnKey) ? prev.filter(k => k !== btnKey) : [...prev, btnKey]
    );
  };

  const saveStageToSelected = () => {
    if (!newStageName.trim() || !selectedService) {
      notify('Validation', 'Stage name is required.');
      return;
    }
    const currentStages = [...(selectedService.stages || [])];
    const existingStage = editingStageIdx !== null ? currentStages[editingStageIdx] : null;
    const stageObj = {
      order: editingStageIdx !== null ? editingStageIdx : currentStages.length,
      name: newStageName.trim(),
      employee_id: newStageEmployeeId,
      employee_name: newStageEmployeeName.trim() || null,
      post: newStagePost.trim() || 'Staff',
      post_id: newStagePostId,
      role: newStagePost.trim() || 'Staff',
      action_performed: newStageActionPerformed.trim() || `Perform ${newStageName.trim()}`,
      description: newStageActionPerformed.trim() || `Perform ${newStageName.trim()}`,
      color: '#3B82F6',
      allowed_buttons: newStageAllowedButtons.length ? newStageAllowedButtons : [...ALL_BTN_KEYS],
      button_permissions: existingStage?.button_permissions || {},
    };
    if (editingStageIdx !== null) {
      currentStages[editingStageIdx] = stageObj;
    } else {
      currentStages.push(stageObj);
    }
    setSelectedService({
      ...selectedService,
      stages: currentStages.map((s: any, i: number) => ({ ...s, order: i })),
    });
    resetStageDraft();
  };

  const startEditStage = (stg: any, idx: number) => {
    setEditingStageIdx(idx);
    setNewStageName(stg.name || '');
    setNewStageEmployeeId(stg.employee_id || null);
    setNewStageEmployeeName(stg.employee_name || '');
    setNewStagePost(stg.post || stg.role || '');
    setNewStagePostId(stg.post_id || null);
    setNewStageActionPerformed(stg.action_performed || stg.description || '');
    setNewStageAllowedButtons(stg.allowed_buttons?.length ? [...stg.allowed_buttons] : [...ALL_BTN_KEYS]);
  };

  const removeStageFromSelected = (idx: number) => {
    if (!selectedService) return;
    const updated = (selectedService.stages || []).filter((_: any, i: number) => i !== idx);
    setSelectedService({
      ...selectedService,
      stages: updated.map((s: any, i: number) => ({ ...s, order: i })),
    });
    if (editingStageIdx === idx) resetStageDraft();
  };

  // Admin Button Control Panel per-user toggle helpers
  const getEffectivePermMapForTarget = (): Record<string, string[]> => {
    if (!selectedService) return {};
    if (permTargetStageIdx === 'workflow') {
      return selectedService.user_button_permissions || {};
    }
    const stg = (selectedService.stages || [])[permTargetStageIdx];
    return (stg && stg.button_permissions) || {};
  };

  const toggleUserWorkflowButton = (uid: string, btnKey: string) => {
    if (!selectedService || !uid) return;
    const currMap = { ...getEffectivePermMapForTarget() };
    const currList = currMap[uid] !== undefined ? [...currMap[uid]] : [...ALL_BTN_KEYS];
    const nextList = currList.includes(btnKey)
      ? currList.filter(b => b !== btnKey)
      : [...currList, btnKey];
    currMap[uid] = nextList;

    if (permTargetStageIdx === 'workflow') {
      setSelectedService({ ...selectedService, user_button_permissions: currMap });
    } else {
      const stages = [...(selectedService.stages || [])];
      if (stages[permTargetStageIdx]) {
        stages[permTargetStageIdx] = { ...stages[permTargetStageIdx], button_permissions: currMap };
        setSelectedService({ ...selectedService, stages });
      }
    }
  };

  const clearUserWorkflowOverride = (uid: string) => {
    if (!selectedService || !uid) return;
    const currMap = { ...getEffectivePermMapForTarget() };
    delete currMap[uid];
    if (permTargetStageIdx === 'workflow') {
      setSelectedService({ ...selectedService, user_button_permissions: currMap });
    } else {
      const stages = [...(selectedService.stages || [])];
      if (stages[permTargetStageIdx]) {
        stages[permTargetStageIdx] = { ...stages[permTargetStageIdx], button_permissions: currMap };
        setSelectedService({ ...selectedService, stages });
      }
    }
  };

  const saveSelectedWorkflow = async () => {
    if (!selectedService) return;
    setSavingWorkflow(true);
    try {
      const saved = await api.saveServiceWorkflow({
        id: selectedService.id,
        service_id: selectedService.service_id,
        service_name: selectedService.service_name,
        linked_services: selectedService.linked_services || [],
        service_names: selectedService.service_names || [selectedService.service_name],
        stages: selectedService.stages || [],
        user_button_permissions: selectedService.user_button_permissions || {},
      });
      notify('Saved', `Workflow for ${selectedService.service_name} updated successfully!`);
      const list = await api.getServiceWorkflows();
      setWorkflows(list || []);
      const refreshed = (list || []).find((w: any) => w.id === saved.id) || saved;
      setSelectedService(refreshed);
    } catch (e: any) {
      notify('Save Failed', e?.message || 'Try again');
    } finally {
      setSavingWorkflow(false);
    }
  };

  const deleteSelectedWorkflow = async () => {
    if (!selectedService || !selectedService.id) return;
    const ok = await confirm('Delete Workflow?', `Delete workflow template for "${selectedService.service_name}"?`, { confirmText: 'Delete', destructive: true });
    if (!ok) return;
    try {
      await api.deleteServiceWorkflow(selectedService.id);
      const list = await api.getServiceWorkflows();
      setWorkflows(list || []);
      setSelectedService(list && list.length > 0 ? list[0] : null);
      notify('Deleted', 'Workflow deleted.');
    } catch (e: any) {
      notify('Delete Failed', e?.message || 'Try again');
    }
  };

  const filteredStageStaff = useMemo(() => {
    if (!stageEmpSearch.trim()) return wfStaffOptions;
    const q = stageEmpSearch.trim().toLowerCase();
    return wfStaffOptions.filter(s =>
      (s.name && s.name.toLowerCase().includes(q)) ||
      (s.post && s.post.toLowerCase().includes(q))
    );
  }, [wfStaffOptions, stageEmpSearch]);

  const filteredPermUsers = useMemo(() => {
    const activeUsers = wfStaffOptions.filter(s => !!s.user_id);
    if (!permUserSearch.trim()) return activeUsers;
    const q = permUserSearch.trim().toLowerCase();
    return activeUsers.filter(s =>
      (s.name && s.name.toLowerCase().includes(q)) ||
      (s.post && s.post.toLowerCase().includes(q)) ||
      (s.role && s.role.toLowerCase().includes(q))
    );
  }, [wfStaffOptions, permUserSearch]);

  if (!canViewPaymentFollowup && !canViewTaskFollowup) {
    return (
      <SafeAreaView edges={['top']} style={styles.root} testID="tasks-screen">
        <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center', padding: spacing.xl }}>
          <View style={{ width: 72, height: 72, borderRadius: 36, backgroundColor: '#FEF2F2', alignItems: 'center', justifyContent: 'center', marginBottom: spacing.md }}>
            <Ionicons name="lock-closed" size={36} color={colors.error} />
          </View>
          <Text style={[styles.h1, { fontSize: 20, textAlign: 'center' }]}>Tasks Access Restricted</Text>
          <Text style={{ color: colors.muted, textAlign: 'center', marginTop: spacing.sm, maxWidth: 320, lineHeight: 20 }}>
            Administrator ne aapke account ke liye Task module (Payment Follow-up aur Task Follow-up) view karne ki permission disable ki hui hai.
          </Text>
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView edges={['top']} style={styles.root} testID="tasks-screen">
      {/* Top Header */}
      <View style={styles.header}>
        {selectMode ? (
          <>
            <Pressable onPress={exitSelectMode} testID="exit-select" hitSlop={10}>
              <Ionicons name="close" size={26} color={colors.onSurface} />
            </Pressable>
            <Text style={styles.h1}>{selectedCount} selected</Text>
            <Pressable onPress={toggleSelectAll} testID="select-all" style={styles.selBtn}>
              <Ionicons name={allSelected ? 'checkbox' : 'square-outline'} size={20} color={colors.brandPrimary} />
              <Text style={styles.selBtnTxt}>{allSelected ? 'Deselect All' : 'Select All'}</Text>
            </Pressable>
          </>
        ) : (
          <>
            <View>
              <Text style={styles.h1}>Tasks & Workflows</Text>
              <Text style={styles.subTitle}>Follow-ups, Online Chat & Service Engine</Text>
            </View>
            <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
              <Pressable
                testID="btn-customer-service-requests"
                style={styles.customerQueueBtn}
                onPress={() => router.push('/tasks/service-requests' as any)}
              >
                <Ionicons name="clipboard-outline" size={17} color="#FFF" />
                <Text style={styles.customerQueueBtnText}>Customer Requests</Text>
              </Pressable>
              {(canWriteTaskFollowup || isAdmin) && activeTab === 'task_followup' ? (
                <Pressable testID="btn-service-workflows" style={styles.workflowConfigBtn} onPress={openWorkflowConfig}>
                  <Ionicons name="git-network-outline" size={18} color="#FFF" />
                  <Text style={styles.workflowConfigBtnText}>Workflows</Text>
                </Pressable>
              ) : null}
              {canWriteCurrent ? (
                <Pressable testID="enter-select" style={styles.iconBtn} onPress={() => enterSelectMode()} hitSlop={8}>
                  <Ionicons name="checkbox-outline" size={22} color={colors.brandPrimary} />
                </Pressable>
              ) : null}
              {canWriteCurrent ? (
                <Pressable
                  testID="add-task"
                  style={styles.addBtn}
                  onPress={() => router.push({ pathname: '/tasks/new', params: { category: activeTab } } as any)}
                >
                  <Ionicons name="add" size={24} color={colors.onBrandPrimary} />
                </Pressable>
              ) : null}
            </View>
          </>
        )}
      </View>

      {/* Two-Part Menu Division Segment Control */}
      {!selectMode && canViewPaymentFollowup && canViewTaskFollowup && (
        <View style={styles.segmentedContainer}>
          <Pressable
            testID="tab-payment-followup"
            style={[styles.segmentBtn, activeTab === 'payment_followup' && styles.segmentBtnActivePay]}
            onPress={() => { setActiveTab('payment_followup'); setFilter('all'); }}
          >
            <Ionicons
              name={activeTab === 'payment_followup' ? 'cash' : 'cash-outline'}
              size={18}
              color={activeTab === 'payment_followup' ? '#B45309' : colors.muted}
            />
            <Text style={[styles.segmentText, activeTab === 'payment_followup' && styles.segmentTextActivePay]}>
              (i) Payment Follow-up
            </Text>
            <View style={[styles.segmentBadge, activeTab === 'payment_followup' ? { backgroundColor: '#FEF3C7' } : { backgroundColor: '#F1F5F9' }]}>
              <Text style={[styles.segmentBadgeText, activeTab === 'payment_followup' ? { color: '#B45309' } : { color: colors.muted }]}>
                {paymentTasks.length}
              </Text>
            </View>
          </Pressable>

          <Pressable
            testID="tab-task-followup"
            style={[styles.segmentBtn, activeTab === 'task_followup' && styles.segmentBtnActiveTask]}
            onPress={() => { setActiveTab('task_followup'); setFilter('all'); }}
          >
            <Ionicons
              name={activeTab === 'task_followup' ? 'git-commit' : 'git-commit-outline'}
              size={18}
              color={activeTab === 'task_followup' ? colors.brandPrimary : colors.muted}
            />
            <Text style={[styles.segmentText, activeTab === 'task_followup' && styles.segmentTextActiveTask]}>
              (ii) Task Follow-up
            </Text>
            <View style={[styles.segmentBadge, activeTab === 'task_followup' ? { backgroundColor: '#DBEAFE' } : { backgroundColor: '#F1F5F9' }]}>
              <Text style={[styles.segmentBadgeText, activeTab === 'task_followup' ? { color: colors.brandPrimary } : { color: colors.muted }]}>
                {serviceTasks.length}
              </Text>
            </View>
          </Pressable>
        </View>
      )}

      {/* Filter Chips - Fixed non-shrinking wrapper so All / TODO / DOING / DONE never clip or hide */}
      {!selectMode && (
        <View style={styles.filterBarWrapper}>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            style={{ flexGrow: 0, flexShrink: 0 }}
            contentContainerStyle={styles.chipsRow}
          >
            {(activeTab === 'payment_followup' ? PAYMENT_STATUSES : TASK_STATUSES).map(s => {
              const label = s === 'all' ? 'All' :
                            s === 'pending_dues' ? 'Pending Dues' :
                            s === 'cleared' ? 'Cleared' : s.toUpperCase();
              return (
                <Chip
                  key={s}
                  label={label}
                  selected={filter === s}
                  onPress={() => setFilter(s)}
                  testID={`filter-${s}`}
                />
              );
            })}
          </ScrollView>
        </View>
      )}

      {/* Task List */}
      {filtered === null ? (
        <ScreenLoader />
      ) : filtered.length === 0 ? (
        <EmptyState
          testID="tasks-empty"
          icon={activeTab === 'payment_followup' ? 'cash-outline' : 'git-network-outline'}
          title={activeTab === 'payment_followup' ? 'No Payment Follow-ups' : 'No Service Tasks'}
          subtitle={
            activeTab === 'payment_followup'
              ? 'Invoices with pending balance and payment follow-ups will appear here.'
              : 'Create service operational workflow tasks or configure service stages.'
          }
          actionLabel={
            activeTab === 'payment_followup'
              ? (canWritePaymentFollowup ? 'New Payment Follow-up' : undefined)
              : (canWriteTaskFollowup ? 'Create Task' : undefined)
          }
          onAction={
            activeTab === 'payment_followup'
              ? (canWritePaymentFollowup ? () => router.push({ pathname: '/tasks/new', params: { category: activeTab } } as any) : undefined)
              : (canWriteTaskFollowup ? () => router.push({ pathname: '/tasks/new', params: { category: activeTab } } as any) : undefined)
          }
        />
      ) : (
        <FlatList
          testID="task-list"
          style={{ flex: 1 }}
          data={filtered}
          keyExtractor={(i) => i.id}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={async () => { setRefreshing(true); await load(); setRefreshing(false); }} />}
          contentContainerStyle={{ padding: spacing.lg, gap: spacing.md, paddingBottom: selectMode ? 120 : spacing.xxxl }}
          renderItem={({ item }) => {
            const isPay = activeTab === 'payment_followup';
            const stagesLen = (item.workflow_stages || item.stages || []).length;
            const idx = item.current_stage_index ?? (item.stages || []).findIndex((s: any) => s.id === item.current_stage_id);
            const progress = stagesLen > 0 ? Math.max(0, (idx + 1) / stagesLen) : 0;
            const isSelected = !!selected[item.id];
            const hasDues = (item.dues_amount || 0) > 0;
            const multiServices: any[] = item.service_items || [];

            return (
              <Pressable
                testID={`task-${item.id}`}
                onLongPress={() => enterSelectMode(item.id)}
                onPress={() => selectMode ? toggleSelect(item.id) : router.push(`/tasks/${item.id}` as any)}
              >
                <Card style={[
                  styles.taskCard,
                  isPay && styles.paymentCardBorder,
                  selectMode && isSelected && { borderColor: colors.brandPrimary, borderWidth: 2 }
                ]}>
                  {/* Card Header */}
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                    {selectMode ? (
                      <Pressable onPress={() => toggleSelect(item.id)} testID={`check-${item.id}`} hitSlop={8} style={{ marginRight: 10, marginTop: 2 }}>
                        <Ionicons name={isSelected ? 'checkbox' : 'square-outline'} size={24} color={isSelected ? colors.brandPrimary : colors.muted} />
                      </Pressable>
                    ) : null}

                    <View style={{ flex: 1, paddingRight: spacing.sm }}>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <Text style={[styles.taskNo, isPay && { color: '#B45309' }]}>
                          {item.task_id || item.task_no || 'TSK'}
                        </Text>
                        {item.voucher_no ? (
                          <View style={[styles.serviceTag, { backgroundColor: '#EEF2FF' }]}>
                            <Text style={[styles.serviceTagText, { color: '#4338CA' }]}>Voucher: {item.voucher_no}</Text>
                          </View>
                        ) : null}
                        {item.service_name || item.task_type_name ? (
                          <View style={styles.serviceTag}>
                            <Text style={styles.serviceTagText}>{item.service_name || item.task_type_name}</Text>
                          </View>
                        ) : null}
                      </View>

                      <Text style={styles.title} numberOfLines={2}>{item.title}</Text>

                      {/* Multi-service chips if voucher has multiple services under 1 Task */}
                      {!isPay && multiServices.length > 1 && (
                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 4, marginTop: 4 }}>
                          {multiServices.map((si: any, siIdx: number) => {
                            const isMine = si.task_leader_id === user?.user_id || si.abm_id === user?.user_id;
                            return (
                              <View
                                key={siIdx}
                                style={[
                                  styles.multiSvcPill,
                                  isMine && { backgroundColor: '#DBEAFE', borderColor: '#93C5FD' }
                                ]}
                              >
                                <Text style={[styles.multiSvcPillText, isMine && { color: '#1D4ED8' }]}>
                                  {siIdx + 1}. {si.service_name}{si.task_leader_name ? ` → ${si.task_leader_name}` : ''}
                                </Text>
                              </View>
                            );
                          })}
                        </View>
                      )}

                      {/* Customer / Party details */}
                      {item.customer_name ? (
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 3 }}>
                          <Ionicons name="business" size={13} color={colors.muted} />
                          <Text style={styles.customerName}>{item.customer_name}</Text>
                          {item.customer_mobile ? <Text style={styles.muted}>• {item.customer_mobile}</Text> : null}
                        </View>
                      ) : null}

                      {/* Assigned Employee / Task Leader */}
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 3, flexWrap: 'wrap' }}>
                        <Ionicons name="person-circle-outline" size={14} color={colors.brandPrimary} />
                        <Text style={styles.assigneeText}>
                          {item.assigned_name || item.assignee_name || 'Unassigned'}
                        </Text>
                        {item.deadline || item.due_date ? (
                          <>
                            <Ionicons name="calendar-outline" size={13} color={colors.muted} style={{ marginLeft: 8 }} />
                            <Text style={styles.muted}>Due: {item.deadline || item.due_date}</Text>
                          </>
                        ) : null}
                      </View>
                    </View>

                    <StatusBadge status={item.status} />
                  </View>

                  {/* Workflow Stepper Bar for Service Tasks */}
                  {!isPay && stagesLen > 0 && (
                    <View style={styles.progressWrap}>
                      <View style={styles.progressBar}>
                        <View style={[styles.progressFill, { width: `${progress * 100}%` }]} />
                      </View>
                      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                        <Text style={styles.progressLabel}>
                          Stage {Math.max(idx + 1, 1)}/{stagesLen}: <Text style={{ fontWeight: '800', color: colors.brandPrimary }}>{item.current_stage_name || 'In Progress'}</Text>
                        </Text>
                        <Text style={styles.progressPercent}>{Math.round(progress * 100)}%</Text>
                      </View>
                    </View>
                  )}

                  {/* Amounts Row */}
                  {((item.total_amount || 0) > 0 || (item.dues_amount || 0) > 0 || isPay) && (
                    <View style={styles.amountBar}>
                      <View style={styles.amountPill}>
                        <Text style={styles.amountLbl}>Total:</Text>
                        <Text style={styles.amountVal}>{fmtCurr(item.total_amount)}</Text>
                      </View>
                      <View style={styles.amountPill}>
                        <Text style={styles.amountLbl}>Paid:</Text>
                        <Text style={[styles.amountVal, { color: colors.success }]}>{fmtCurr(item.paid_amount)}</Text>
                      </View>
                      <View style={[styles.amountPill, hasDues && styles.duesAlertPill]}>
                        <Text style={[styles.amountLbl, hasDues && { color: colors.error }]}>Dues:</Text>
                        <Text style={[styles.amountVal, { color: hasDues ? colors.error : colors.success }]}>
                          {fmtCurr(item.dues_amount)}
                        </Text>
                      </View>
                    </View>
                  )}

                  {/* Action Bar */}
                  <View style={styles.bottomRow}>
                    <View style={[styles.priority, {
                      backgroundColor: item.priority === 'high' ? colors.error + '20' : item.priority === 'low' ? colors.success + '20' : colors.warning + '20'
                    }]}>
                      <Text style={{
                        color: item.priority === 'high' ? colors.error : item.priority === 'low' ? colors.success : colors.warning,
                        fontSize: 10,
                        fontWeight: '800'
                      }}>
                        {(item.priority || 'medium').toUpperCase()}
                      </Text>
                    </View>

                    <Pressable
                      testID={`chat-${item.id}`}
                      style={[styles.chatBtn, isPay ? styles.chatBtnPay : styles.chatBtnTask]}
                      onPress={(e) => {
                        e?.stopPropagation?.();
                        router.push({ pathname: `/tasks/${item.id}`, params: { openChat: 'true' } } as any);
                      }}
                    >
                      <Ionicons name="chatbubbles" size={15} color="#FFF" />
                      <Text style={styles.chatBtnText}>
                        {isPay ? 'Online Chat' : 'Chat & Notes'}
                      </Text>
                    </Pressable>

                    {!selectMode ? (
                      <View style={{ flex: 1, flexDirection: 'row', justifyContent: 'flex-end', gap: 6 }}>
                        <Pressable
                          testID={`view-${item.id}`}
                          onPress={(e) => { e?.stopPropagation?.(); router.push(`/tasks/${item.id}` as any); }}
                          style={styles.viewBtn}
                        >
                          <Ionicons name="chevron-forward-circle-outline" size={15} color={colors.brandPrimary} />
                          <Text style={styles.viewBtnText}>Workflow</Text>
                        </Pressable>

                        {canEdit ? (
                          <Pressable
                            testID={`edit-${item.id}`}
                            onPress={(e) => { e?.stopPropagation?.(); router.push({ pathname: '/tasks/new', params: { edit_id: item.id } } as any); }}
                            style={styles.rowActBtn}
                          >
                            <Ionicons name="create-outline" size={14} color="#B45309" />
                          </Pressable>
                        ) : null}

                        {canWriteCurrent ? (
                          <Pressable
                            testID={`del-${item.id}`}
                            onPress={(e) => { e?.stopPropagation?.(); deleteOne(item.id, item.task_no || item.task_id); }}
                            style={[styles.rowActBtn, { backgroundColor: '#FEE2E2' }]}
                          >
                            <Ionicons name="trash-outline" size={14} color={colors.error} />
                          </Pressable>
                        ) : null}
                      </View>
                    ) : null}
                  </View>
                </Card>
              </Pressable>
            );
          }}
        />
      )}

      {/* Bulk-action bar */}
      {selectMode ? (
        <View style={[styles.bulkBar, { paddingBottom: Math.max(insets.bottom, spacing.md) }]} testID="bulk-bar">
          <Pressable
            disabled={selectedCount === 0 || busyBulk}
            onPress={() => setBulkModal('stage')}
            style={[styles.bulkBtn, { backgroundColor: '#EFF6FF', borderColor: '#BFDBFE', borderWidth: 1 }]}
          >
            <Ionicons name="git-branch-outline" size={15} color={colors.brandPrimary} />
            <Text style={{ color: colors.brandPrimary, fontWeight: '800', fontSize: 12 }}>Stage</Text>
          </Pressable>

          <Pressable
            disabled={selectedCount === 0 || busyBulk}
            onPress={openAssignModal}
            style={[styles.bulkBtn, { backgroundColor: '#F0FDF4', borderColor: '#BBF7D0', borderWidth: 1 }]}
          >
            <Ionicons name="person-outline" size={15} color="#15803D" />
            <Text style={{ color: '#15803D', fontWeight: '800', fontSize: 12 }}>Assign</Text>
          </Pressable>

          <Pressable
            disabled={selectedCount === 0 || busyBulk}
            onPress={() => setBulkModal('priority')}
            style={[styles.bulkBtn, { backgroundColor: '#FFFBEB', borderColor: '#FDE68A', borderWidth: 1 }]}
          >
            <Ionicons name="flag-outline" size={15} color="#B45309" />
            <Text style={{ color: '#B45309', fontWeight: '800', fontSize: 12 }}>Priority</Text>
          </Pressable>

          <Pressable
            testID="bulk-delete"
            disabled={selectedCount === 0 || busyBulk}
            onPress={bulkDelete}
            style={[styles.bulkBtn, { backgroundColor: '#FEF2F2', borderColor: '#FECACA', borderWidth: 1 }]}
          >
            <Ionicons name="trash-outline" size={15} color={colors.error} />
            <Text style={{ color: colors.error, fontWeight: '800', fontSize: 12 }}>Delete ({selectedCount})</Text>
          </Pressable>

          <Pressable testID="bulk-cancel" onPress={exitSelectMode} style={[styles.bulkBtn, { backgroundColor: '#F1F5F9', flex: 0.8 }]}>
            <Text style={{ color: colors.onSurface, fontWeight: '700', fontSize: 12 }}>Cancel</Text>
          </Pressable>
        </View>
      ) : null}

      {/* Bulk Action Options Modal */}
      <Modal visible={!!bulkModal} animationType="fade" transparent onRequestClose={() => setBulkModal(null)}>
        <View style={styles.modalBackdrop}>
          <View style={[styles.wfModalCard, { maxHeight: '75%', padding: spacing.lg }]}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: spacing.md }}>
              <View>
                <Text style={styles.wfModalTitle}>
                  {bulkModal === 'stage' ? 'Bulk Move Stage' :
                   bulkModal === 'assign' ? 'Bulk Assign Staff' : 'Bulk Set Priority'}
                </Text>
                <Text style={styles.wfModalSubtitle}>Apply to {selectedCount} selected tasks</Text>
              </View>
              <Pressable onPress={() => setBulkModal(null)} hitSlop={10}>
                <Ionicons name="close" size={24} color={colors.onSurface} />
              </Pressable>
            </View>

            <ScrollView contentContainerStyle={{ gap: 8, paddingVertical: 4 }}>
              {bulkModal === 'stage' && (
                ['todo', 'doing', 'done'].map(st => (
                  <Pressable
                    key={st}
                    onPress={() => handleBulkAction('move_stage', { stage_id: st, stage_name: st.toUpperCase() })}
                    style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', padding: 14, borderRadius: radius.md, backgroundColor: '#F8FAFC', borderWidth: 1, borderColor: '#E2E8F0' }}
                  >
                    <Text style={{ fontSize: 14, fontWeight: '700', color: colors.onSurface }}>
                      {st === 'todo' ? 'To Do (Pending)' : st === 'doing' ? 'In Progress (Doing)' : 'Completed (Done)'}
                    </Text>
                    <Ionicons name="arrow-forward" size={18} color={colors.brandPrimary} />
                  </Pressable>
                ))
              )}

              {bulkModal === 'priority' && (
                [
                  { label: 'Urgent', val: 'urgent', color: '#DC2626' },
                  { label: 'High', val: 'high', color: '#EA580C' },
                  { label: 'Medium', val: 'medium', color: '#D97706' },
                  { label: 'Low', val: 'low', color: '#16A34A' },
                ].map(p => (
                  <Pressable
                    key={p.val}
                    onPress={() => handleBulkAction('set_priority', { priority: p.val })}
                    style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', padding: 14, borderRadius: radius.md, backgroundColor: '#F8FAFC', borderWidth: 1, borderColor: '#E2E8F0' }}
                  >
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                      <Ionicons name="flag" size={16} color={p.color} />
                      <Text style={{ fontSize: 14, fontWeight: '700', color: colors.onSurface }}>{p.label}</Text>
                    </View>
                    <Ionicons name="checkmark-circle-outline" size={18} color={p.color} />
                  </Pressable>
                ))
              )}

              {bulkModal === 'assign' && (
                <>
                  <Pressable
                    onPress={() => handleBulkAction('assign', { assignee_id: null, assignee_name: 'Unassigned' })}
                    style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', padding: 14, borderRadius: radius.md, backgroundColor: '#FEF2F2', borderWidth: 1, borderColor: '#FECACA' }}
                  >
                    <Text style={{ fontSize: 14, fontWeight: '700', color: colors.error }}>Unassign (Clear Assignee)</Text>
                    <Ionicons name="close-circle-outline" size={18} color={colors.error} />
                  </Pressable>
                  {staffList.length === 0 ? (
                    <Text style={{ textAlign: 'center', color: colors.muted, marginVertical: 20 }}>No staff members available</Text>
                  ) : (
                    staffList.map((s, idx) => (
                      <Pressable
                        key={s.user_id || s.id || idx}
                        onPress={() => handleBulkAction('assign', { assignee_id: s.user_id || s.id, assignee_name: s.name })}
                        style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', padding: 12, borderRadius: radius.md, backgroundColor: '#F8FAFC', borderWidth: 1, borderColor: '#E2E8F0' }}
                      >
                        <View>
                          <Text style={{ fontSize: 14, fontWeight: '700', color: colors.onSurface }}>{s.name}</Text>
                          <Text style={{ fontSize: 11, color: colors.muted }}>{s.post || s.designation || s.role || 'Staff'}</Text>
                        </View>
                        <Ionicons name="person-add-outline" size={18} color={colors.brandPrimary} />
                      </Pressable>
                    ))
                  )}
                </>
              )}
            </ScrollView>

            <SecondaryButton label="Cancel" onPress={() => setBulkModal(null)} style={{ marginTop: spacing.md }} />
          </View>
        </View>
      </Modal>

      {/* ===================================================================== */}
      {/* UPGRADED ADMIN SERVICE WORKFLOW CHART ENGINE MODAL                    */}
      {/* ===================================================================== */}
      <Modal visible={workflowModal} animationType="slide" transparent onRequestClose={() => setWorkflowModal(false)}>
        <View style={styles.modalBackdrop}>
          <View style={styles.wfModalCard}>
            <View style={styles.wfModalHeader}>
              <View style={{ flex: 1 }}>
                <Text style={styles.wfModalTitle}>Service Workflow Chart Engine</Text>
                <Text style={styles.wfModalSubtitle}>Multiple services, stages with Employee / Post / Action & Admin User Button Control</Text>
              </View>
              <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
                {isAdmin && (
                  <Pressable
                    onPress={() => setShowAddWfService(!showAddWfService)}
                    style={styles.wfAddServiceBtn}
                    testID="btn-wf-add-service"
                  >
                    <Ionicons name="add-circle-outline" size={16} color="#FFF" />
                    <Text style={styles.wfAddServiceBtnText}>+ Add Service</Text>
                  </Pressable>
                )}
                <Pressable onPress={() => setWorkflowModal(false)} hitSlop={10}>
                  <Ionicons name="close" size={24} color={colors.onSurface} />
                </Pressable>
              </View>
            </View>

            {loadingWorkflows ? (
              <ActivityIndicator size="large" color={colors.brandPrimary} style={{ marginVertical: 40 }} />
            ) : (
              <View style={{ flex: 1 }}>
                {/* Add New Service to Workflow Engine Panel */}
                {showAddWfService && (
                  <View style={styles.wfNewServicePanel}>
                    <Text style={{ fontSize: 12, fontWeight: '800', color: '#0F172A', marginBottom: 6 }}>
                      Add Workflow from Service Management or Custom Service Name:
                    </Text>
                    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6, marginBottom: 8 }}>
                      {catalogServices.map(svc => (
                        <Pressable
                          key={svc.id}
                          style={styles.catalogPickChip}
                          onPress={() => handleCreateNewServiceWorkflow(svc.name, svc.id)}
                        >
                          <Ionicons name="add" size={13} color={colors.brandPrimary} />
                          <Text style={styles.catalogPickChipText}>{svc.name}</Text>
                        </Pressable>
                      ))}
                    </ScrollView>
                    <View style={{ flexDirection: 'row', gap: 8 }}>
                      <TextInput
                        style={[styles.input, { flex: 1 }]}
                        placeholder="Or type custom service workflow name..."
                        value={newWfServiceName}
                        onChangeText={setNewWfServiceName}
                      />
                      <Pressable
                        onPress={() => handleCreateNewServiceWorkflow(newWfServiceName)}
                        style={styles.addStageBtn}
                      >
                        <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 12 }}>Create</Text>
                      </Pressable>
                    </View>
                  </View>
                )}

                {/* Fixed-height Horizontal Service Selector (No more giant vertical ovals!) */}
                <View style={styles.wfServiceBarWrapper}>
                  <ScrollView
                    horizontal
                    showsHorizontalScrollIndicator={false}
                    style={{ flexGrow: 0, flexShrink: 0 }}
                    contentContainerStyle={styles.wfServiceRow}
                  >
                    {workflows.map((wf, wIdx) => {
                      const active = selectedService?.service_name === wf.service_name;
                      const linkedCnt = (wf.linked_services || []).length;
                      return (
                        <Pressable
                          key={wf.id || wf.service_name || wIdx}
                          onPress={() => handleSelectWorkflow(wf)}
                          style={[styles.wfServiceChip, active && styles.wfServiceChipActive]}
                        >
                          <Text style={[styles.wfServiceChipText, active && { color: '#FFF' }]}>
                            {wf.service_name}{linkedCnt > 0 ? ` (+${linkedCnt})` : ''}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </ScrollView>
                </View>

                {/* Selected Workflow Editor */}
                {selectedService && (
                  <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: spacing.md, gap: 14 }}>
                    {/* Multiple Services Linking Bar */}
                    <View style={styles.linkedServicesBox}>
                      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                        <View style={{ flex: 1 }}>
                          <Text style={styles.sectionHeader}>
                            {selectedService.service_name}
                          </Text>
                          <Text style={{ fontSize: 11, color: colors.muted }}>
                            Linked Services: {(selectedService.service_names || [selectedService.service_name]).join(', ')}
                          </Text>
                        </View>
                        <View style={{ flexDirection: 'row', gap: 6 }}>
                          {isAdmin && (
                            <Pressable
                              onPress={() => setShowLinkMultiServices(!showLinkMultiServices)}
                              style={styles.linkMultiBtn}
                            >
                              <Ionicons name="layers-outline" size={14} color={colors.brandPrimary} />
                              <Text style={styles.linkMultiBtnText}>Link Multiple Services</Text>
                            </Pressable>
                          )}
                          {isAdmin && selectedService.id && (
                            <Pressable onPress={deleteSelectedWorkflow} style={[styles.miniActBtn, { backgroundColor: '#FEE2E2' }]}>
                              <Ionicons name="trash-outline" size={15} color={colors.error} />
                            </Pressable>
                          )}
                        </View>
                      </View>

                      {showLinkMultiServices && (
                        <View style={{ marginTop: 10, paddingTop: 10, borderTopWidth: 1, borderTopColor: '#E2E8F0' }}>
                          <Text style={{ fontSize: 11, fontWeight: '700', color: '#334155', marginBottom: 6 }}>
                            Select multiple services that will follow this same workflow:
                          </Text>
                          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                            {catalogServices.map(svc => {
                              const isLinked = (selectedService.linked_services || []).some((ls: any) => ls.service_name === svc.name) ||
                                selectedService.service_name === svc.name;
                              return (
                                <Pressable
                                  key={svc.id}
                                  onPress={() => toggleLinkedServiceOnSelected(svc)}
                                  style={[styles.multiLinkChip, isLinked && styles.multiLinkChipActive]}
                                >
                                  <Ionicons
                                    name={isLinked ? 'checkbox' : 'square-outline'}
                                    size={14}
                                    color={isLinked ? '#FFF' : colors.muted}
                                  />
                                  <Text style={[styles.multiLinkChipText, isLinked && { color: '#FFF' }]}>
                                    {svc.name}
                                  </Text>
                                </Pressable>
                              );
                            })}
                          </View>
                        </View>
                      )}
                    </View>

                    {/* Defined Workflow Stages List */}
                    <View style={{ gap: 8 }}>
                      <Text style={styles.sectionHeader}>
                        Defined Workflow Stages ({(selectedService.stages || []).length})
                      </Text>

                      {(selectedService.stages || []).map((stg: any, sIdx: number) => {
                        const allowedList: string[] = stg.allowed_buttons || ALL_BTN_KEYS;
                        const stageUserPermsCount = Object.keys(stg.button_permissions || {}).length;
                        return (
                          <View key={sIdx} style={[styles.stageItemCard, editingStageIdx === sIdx && { borderColor: colors.brandPrimary, borderWidth: 2 }]}>
                            <View style={styles.stageNumCircle}>
                              <Text style={styles.stageNumText}>{sIdx + 1}</Text>
                            </View>
                            <View style={{ flex: 1, gap: 2 }}>
                              <Text style={styles.stageItemTitle}>{stg.name}</Text>
                              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                                {stg.employee_name ? (
                                  <Text style={styles.stageItemMeta}>
                                    Employee: <Text style={{ fontWeight: '800', color: '#0F172A' }}>{stg.employee_name}</Text>
                                  </Text>
                                ) : null}
                                <Text style={styles.stageItemRole}>
                                  Post: {stg.post || stg.role || 'Staff'}
                                </Text>
                              </View>
                              {(stg.action_performed || stg.description) ? (
                                <Text style={styles.stageItemDesc}>
                                  Action Performed: {stg.action_performed || stg.description}
                                </Text>
                              ) : null}
                              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 4, marginTop: 4 }}>
                                {WORKFLOW_BUTTONS.filter(b => allowedList.includes(b.key)).map(b => (
                                  <View key={b.key} style={[styles.stageBtnTag, { borderColor: b.color + '40', backgroundColor: b.color + '12' }]}>
                                    <Text style={[styles.stageBtnTagText, { color: b.color }]}>{b.label}</Text>
                                  </View>
                                ))}
                                {stageUserPermsCount > 0 && (
                                  <View style={[styles.stageBtnTag, { borderColor: '#7C3AED40', backgroundColor: '#F3E8FF' }]}>
                                    <Text style={[styles.stageBtnTagText, { color: '#7C3AED' }]}>{stageUserPermsCount} User Custom Rules</Text>
                                  </View>
                                )}
                              </View>
                            </View>
                            <View style={{ flexDirection: 'row', gap: 6 }}>
                              <Pressable
                                onPress={() => startEditStage(stg, sIdx)}
                                style={[styles.miniActBtn, { backgroundColor: '#EFF6FF' }]}
                                accessibilityLabel="Edit Stage"
                              >
                                <Ionicons name="pencil" size={15} color={colors.brandPrimary} />
                              </Pressable>
                              <Pressable
                                onPress={() => { setPermTargetStageIdx(sIdx); }}
                                style={[styles.miniActBtn, { backgroundColor: '#F3E8FF' }]}
                                accessibilityLabel="Stage Button Permissions"
                              >
                                <Ionicons name="shield-checkmark" size={15} color="#7C3AED" />
                              </Pressable>
                              <Pressable
                                onPress={() => removeStageFromSelected(sIdx)}
                                style={[styles.miniActBtn, { backgroundColor: '#FEF2F2' }]}
                                accessibilityLabel="Delete Stage"
                              >
                                <Ionicons name="trash-outline" size={15} color={colors.error} />
                              </Pressable>
                            </View>
                          </View>
                        );
                      })}
                    </View>

                    {/* Add / Edit Stage Form */}
                    <View style={styles.addStageBox}>
                      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                        <Text style={{ fontWeight: '800', fontSize: 13, color: colors.onSurface }}>
                          {editingStageIdx !== null ? `Edit Stage #${editingStageIdx + 1}` : '+ Add New Stage to Workflow'}
                        </Text>
                        {editingStageIdx !== null && (
                          <Pressable onPress={resetStageDraft}>
                            <Text style={{ fontSize: 11, fontWeight: '700', color: colors.error }}>Cancel Edit</Text>
                          </Pressable>
                        )}
                      </View>

                      <View style={{ gap: 8, marginTop: 8 }}>
                        <TextInput
                          style={styles.input}
                          placeholder="Stage Name * (e.g. Document Verification)"
                          value={newStageName}
                          onChangeText={setNewStageName}
                        />

                        <View style={{ flexDirection: 'row', gap: 8 }}>
                          <Pressable
                            onPress={() => { setShowStageEmpPicker(!showStageEmpPicker); setShowStagePostPicker(false); }}
                            style={[styles.input, { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }]}
                          >
                            <Text style={{ fontSize: 12, color: newStageEmployeeName ? colors.onSurface : colors.muted }} numberOfLines={1}>
                              {newStageEmployeeName || 'Select Employee'}
                            </Text>
                            <Ionicons name="chevron-down" size={14} color={colors.muted} />
                          </Pressable>

                          <Pressable
                            onPress={() => { setShowStagePostPicker(!showStagePostPicker); setShowStageEmpPicker(false); }}
                            style={[styles.input, { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }]}
                          >
                            <Text style={{ fontSize: 12, color: newStagePost ? colors.onSurface : colors.muted }} numberOfLines={1}>
                              {newStagePost || 'Select Post'}
                            </Text>
                            <Ionicons name="chevron-down" size={14} color={colors.muted} />
                          </Pressable>
                        </View>

                        {showStageEmpPicker && (
                          <View style={styles.inlineDropdown}>
                            <TextInput
                              style={styles.dropdownSearchInput}
                              placeholder="Search employee name / post..."
                              value={stageEmpSearch}
                              onChangeText={setStageEmpSearch}
                            />
                            <ScrollView style={{ maxHeight: 140 }} nestedScrollEnabled>
                              {filteredStageStaff.map((st, idx) => (
                                <Pressable
                                  key={st.user_id || st.employee_id || idx}
                                  style={styles.dropdownRow}
                                  onPress={() => {
                                    setNewStageEmployeeId(st.user_id || st.employee_id || null);
                                    setNewStageEmployeeName(st.name);
                                    setNewStagePost(st.post || '');
                                    setNewStagePostId(st.post_id || null);
                                    setShowStageEmpPicker(false);
                                  }}
                                >
                                  <Text style={{ fontSize: 12, fontWeight: '700', color: colors.onSurface }}>{st.name}</Text>
                                  <Text style={{ fontSize: 10, color: colors.muted }}>{st.post}</Text>
                                </Pressable>
                              ))}
                            </ScrollView>
                          </View>
                        )}

                        {showStagePostPicker && (
                          <View style={styles.inlineDropdown}>
                            <ScrollView style={{ maxHeight: 130 }} nestedScrollEnabled>
                              {wfPostOptions.map((p: any) => (
                                <Pressable
                                  key={p.id || p.post_id}
                                  style={styles.dropdownRow}
                                  onPress={() => {
                                    setNewStagePost(p.title);
                                    setNewStagePostId(p.post_id || p.id);
                                    setShowStagePostPicker(false);
                                  }}
                                >
                                  <Text style={{ fontSize: 12, fontWeight: '700', color: colors.onSurface }}>{p.title}</Text>
                                  <Text style={{ fontSize: 10, color: colors.muted }}>{p.department}</Text>
                                </Pressable>
                              ))}
                            </ScrollView>
                          </View>
                        )}

                        <View style={{ flexDirection: 'row', gap: 8 }}>
                          <TextInput
                            style={[styles.input, { flex: 1 }]}
                            placeholder="Post (editable, e.g. DEO / Manager)"
                            value={newStagePost}
                            onChangeText={setNewStagePost}
                          />
                        </View>

                        <TextInput
                          style={styles.input}
                          placeholder="Action Performed by Employee (e.g. Verify KYC & upload documents)"
                          value={newStageActionPerformed}
                          onChangeText={setNewStageActionPerformed}
                        />

                        {/* Action Buttons Enabled on Stage */}
                        <View>
                          <Text style={{ fontSize: 11, fontWeight: '700', color: '#475569', marginBottom: 4 }}>
                            Stage Action Buttons (Enable / Disable):
                          </Text>
                          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                            {WORKFLOW_BUTTONS.map(b => {
                              const active = newStageAllowedButtons.includes(b.key);
                              return (
                                <Pressable
                                  key={b.key}
                                  onPress={() => toggleStageAllowedButton(b.key)}
                                  style={[
                                    styles.btnToggleChip,
                                    active
                                      ? { backgroundColor: b.color, borderColor: b.color }
                                      : { backgroundColor: '#FFF', borderColor: '#CBD5E1' }
                                  ]}
                                >
                                  <Ionicons
                                    name={active ? 'checkmark-circle' : 'ellipse-outline'}
                                    size={13}
                                    color={active ? '#FFF' : colors.muted}
                                  />
                                  <Text style={{ fontSize: 11, fontWeight: '700', color: active ? '#FFF' : colors.muted }}>
                                    {b.label}
                                  </Text>
                                </Pressable>
                              );
                            })}
                          </View>
                        </View>

                        <Pressable onPress={saveStageToSelected} style={styles.saveStageFullBtn}>
                          <Ionicons name={editingStageIdx !== null ? 'checkmark-done' : 'add-circle'} size={18} color="#FFF" />
                          <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 13 }}>
                            {editingStageIdx !== null ? 'Update Stage' : 'Add Stage to Workflow'}
                          </Text>
                        </Pressable>
                      </View>
                    </View>

                    {/* ============================================================= */}
                    {/* ADMIN PANEL: PER-USER BUTTON ACCESS CONTROL COMMAND           */}
                    {/* ============================================================= */}
                    {isAdmin && (
                      <View style={styles.adminBtnControlBox}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 6 }}>
                          <Ionicons name="shield-checkmark" size={18} color="#7C3AED" />
                          <Text style={{ fontSize: 13, fontWeight: '900', color: '#4C1D95' }}>
                            Admin Command: User Button Control
                          </Text>
                        </View>
                        <Text style={{ fontSize: 11, color: '#6D28D9', marginBottom: 8 }}>
                          Decide which user gets control of Send Next Level, Back Previous Level, Finish, Reopen, Edit, Delete, Update buttons.
                        </Text>

                        {/* Scope selector: Whole Workflow vs Specific Stage */}
                        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6, marginBottom: 8 }}>
                          <Pressable
                            onPress={() => setPermTargetStageIdx('workflow')}
                            style={[styles.scopeChip, permTargetStageIdx === 'workflow' && styles.scopeChipActive]}
                          >
                            <Text style={[styles.scopeChipText, permTargetStageIdx === 'workflow' && { color: '#FFF' }]}>
                              All Stages (Default for User)
                            </Text>
                          </Pressable>
                          {(selectedService.stages || []).map((st: any, sIdx: number) => (
                            <Pressable
                              key={sIdx}
                              onPress={() => setPermTargetStageIdx(sIdx)}
                              style={[styles.scopeChip, permTargetStageIdx === sIdx && styles.scopeChipActive]}
                            >
                              <Text style={[styles.scopeChipText, permTargetStageIdx === sIdx && { color: '#FFF' }]}>
                                Stage {sIdx + 1}: {st.name}
                              </Text>
                            </Pressable>
                          ))}
                        </ScrollView>

                        {/* Search User to Configure */}
                        <TextInput
                          style={[styles.input, { marginBottom: 6 }]}
                          placeholder="Search user to configure button permissions..."
                          value={permUserSearch}
                          onChangeText={setPermUserSearch}
                        />
                        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6, marginBottom: 10 }}>
                          {filteredPermUsers.map(u => {
                            const selectedU = permUserId === u.user_id;
                            const hasOverride = u.user_id in getEffectivePermMapForTarget();
                            return (
                              <Pressable
                                key={u.user_id}
                                onPress={() => setPermUserId(u.user_id)}
                                style={[
                                  styles.userPickChip,
                                  selectedU && styles.userPickChipActive,
                                  hasOverride && !selectedU && { borderColor: '#7C3AED', backgroundColor: '#F3E8FF' }
                                ]}
                              >
                                <Text style={[styles.userPickChipText, selectedU && { color: '#FFF' }]}>
                                  {u.name} ({u.post || u.role}){hasOverride ? ' ★' : ''}
                                </Text>
                              </Pressable>
                            );
                          })}
                        </ScrollView>

                        {/* Selected User Button Switches */}
                        {permUserId ? (() => {
                          const targetUser = wfStaffOptions.find(u => u.user_id === permUserId);
                          const permMap = getEffectivePermMapForTarget();
                          const userAllowed = permMap[permUserId] !== undefined ? permMap[permUserId] : ALL_BTN_KEYS;
                          return (
                            <View style={styles.userPermCard}>
                              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                                <Text style={{ fontSize: 12, fontWeight: '800', color: '#0F172A' }}>
                                  Button Access for: {targetUser?.name || permUserId}
                                </Text>
                                {permMap[permUserId] !== undefined && (
                                  <Pressable onPress={() => clearUserWorkflowOverride(permUserId)}>
                                    <Text style={{ fontSize: 11, fontWeight: '700', color: colors.error }}>Reset Default</Text>
                                  </Pressable>
                                )}
                              </View>
                              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                                {WORKFLOW_BUTTONS.map(b => {
                                  const granted = userAllowed.includes(b.key);
                                  return (
                                    <Pressable
                                      key={b.key}
                                      onPress={() => toggleUserWorkflowButton(permUserId, b.key)}
                                      style={[
                                        styles.btnToggleChip,
                                        granted
                                          ? { backgroundColor: b.color, borderColor: b.color }
                                          : { backgroundColor: '#FFF', borderColor: '#CBD5E1' }
                                      ]}
                                    >
                                      <Ionicons
                                        name={granted ? 'checkmark-circle' : 'close-circle-outline'}
                                        size={14}
                                        color={granted ? '#FFF' : '#94A3B8'}
                                      />
                                      <Text style={{ fontSize: 11, fontWeight: '700', color: granted ? '#FFF' : '#64748B' }}>
                                        {b.label}
                                      </Text>
                                    </Pressable>
                                  );
                                })}
                              </View>
                            </View>
                          );
                        })() : (
                          <Text style={{ fontSize: 11, color: colors.muted, fontStyle: 'italic' }}>
                            Tap any user above to customize their allowed action buttons.
                          </Text>
                        )}
                      </View>
                    )}
                  </ScrollView>
                )}

                {/* Footer Save */}
                <View style={styles.wfModalFooter}>
                  <SecondaryButton label="Close" onPress={() => setWorkflowModal(false)} style={{ flex: 1 }} />
                  <PrimaryButton
                    label={savingWorkflow ? 'Saving...' : 'Save Workflow'}
                    onPress={saveSelectedWorkflow}
                    loading={savingWorkflow}
                    style={{ flex: 2 }}
                  />
                </View>
              </View>
            )}
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.surfaceSecondary },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: spacing.lg, paddingTop: spacing.md, paddingBottom: spacing.sm, gap: 12, flexShrink: 0 },
  h1: { fontSize: font.xl, fontWeight: '900', color: colors.onSurface, letterSpacing: -0.5 },
  subTitle: { fontSize: font.xs, color: colors.muted, marginTop: 1 },
  addBtn: { width: 44, height: 44, borderRadius: 22, backgroundColor: colors.brandPrimary, alignItems: 'center', justifyContent: 'center' },
  iconBtn: { width: 44, height: 44, borderRadius: 22, backgroundColor: '#EFF6FF', alignItems: 'center', justifyContent: 'center' },
  workflowConfigBtn: { flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: '#1E293B', paddingHorizontal: 12, paddingVertical: 9, borderRadius: radius.pill },
  workflowConfigBtnText: { color: '#FFF', fontWeight: '800', fontSize: 12 },
  customerQueueBtn: { flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: '#059669', paddingHorizontal: 12, paddingVertical: 9, borderRadius: radius.pill },
  customerQueueBtnText: { color: '#FFF', fontWeight: '800', fontSize: 12 },
  selBtn: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 10, paddingVertical: 6, borderRadius: radius.pill, backgroundColor: '#EFF6FF' },
  selBtnTxt: { color: colors.brandPrimary, fontWeight: '800', fontSize: 12 },

  // Two Part Segmented Control
  segmentedContainer: { flexDirection: 'row', paddingHorizontal: spacing.lg, gap: 10, marginTop: 4, marginBottom: 4, flexShrink: 0 },
  segmentBtn: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingVertical: 10, paddingHorizontal: 8, borderRadius: radius.lg, backgroundColor: '#FFF', borderWidth: 1.5, borderColor: '#E2E8F0' },
  segmentBtnActivePay: { borderColor: '#F59E0B', backgroundColor: '#FFFBEB' },
  segmentBtnActiveTask: { borderColor: colors.brandPrimary, backgroundColor: '#EFF6FF' },
  segmentText: { fontSize: 12, fontWeight: '700', color: colors.muted },
  segmentTextActivePay: { color: '#B45309', fontWeight: '900' },
  segmentTextActiveTask: { color: colors.brandPrimary, fontWeight: '900' },
  segmentBadge: { paddingHorizontal: 6, paddingVertical: 2, borderRadius: radius.pill },
  segmentBadgeText: { fontSize: 11, fontWeight: '800' },

  // Fixed Filter Bar Container so All / TODO / DOING / DONE never clip
  filterBarWrapper: { flexShrink: 0, flexGrow: 0, minHeight: 50, justifyContent: 'center' },
  chipsRow: { paddingHorizontal: spacing.lg, gap: spacing.sm, paddingVertical: spacing.sm, alignItems: 'center' },

  taskCard: { borderRadius: radius.lg, padding: spacing.md, backgroundColor: '#FFF' },
  paymentCardBorder: { borderLeftWidth: 4, borderLeftColor: '#F59E0B' },
  taskNo: { color: colors.brandPrimary, fontWeight: '800', fontSize: font.sm },
  serviceTag: { backgroundColor: '#F1F5F9', paddingHorizontal: 8, paddingVertical: 2, borderRadius: 6 },
  serviceTagText: { color: '#475569', fontSize: 11, fontWeight: '700' },
  title: { fontSize: font.base, fontWeight: '800', color: colors.onSurface, marginTop: 4 },
  multiSvcPill: { paddingHorizontal: 7, paddingVertical: 3, borderRadius: 6, backgroundColor: '#F8FAFC', borderWidth: 1, borderColor: '#E2E8F0' },
  multiSvcPillText: { fontSize: 10, fontWeight: '700', color: '#334155' },
  customerName: { color: '#1E293B', fontWeight: '700', fontSize: 12 },
  assigneeText: { color: colors.brandPrimary, fontWeight: '700', fontSize: 12 },
  muted: { color: colors.muted, fontSize: 12 },

  progressWrap: { marginTop: spacing.sm, gap: 4, backgroundColor: '#F8FAFC', padding: 8, borderRadius: radius.md },
  progressBar: { height: 6, borderRadius: 3, backgroundColor: '#E2E8F0', overflow: 'hidden' },
  progressFill: { height: '100%', backgroundColor: colors.brandPrimary, borderRadius: 3 },
  progressLabel: { color: '#475569', fontSize: 11 },
  progressPercent: { color: colors.brandPrimary, fontSize: 11, fontWeight: '800' },

  amountBar: { flexDirection: 'row', gap: 6, marginTop: spacing.sm, flexWrap: 'wrap' },
  amountPill: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 8, paddingVertical: 4, borderRadius: 6, backgroundColor: '#F8FAFC', borderWidth: 1, borderColor: '#E2E8F0' },
  duesAlertPill: { backgroundColor: '#FEF2F2', borderColor: '#FECACA' },
  amountLbl: { color: colors.muted, fontSize: 11, fontWeight: '600' },
  amountVal: { color: colors.onSurface, fontWeight: '800', fontSize: 12 },

  bottomRow: { flexDirection: 'row', gap: 8, marginTop: spacing.md, alignItems: 'center' },
  priority: { paddingHorizontal: 8, paddingVertical: 4, borderRadius: 6 },
  chatBtn: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 10, paddingVertical: 6, borderRadius: radius.pill },
  chatBtnPay: { backgroundColor: '#D97706' },
  chatBtnTask: { backgroundColor: colors.brandPrimary },
  chatBtnText: { color: '#FFF', fontWeight: '800', fontSize: 11 },
  viewBtn: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 8, paddingVertical: 6, borderRadius: radius.pill, backgroundColor: '#EFF6FF' },
  viewBtnText: { color: colors.brandPrimary, fontWeight: '700', fontSize: 11 },
  rowActBtn: { width: 30, height: 30, borderRadius: 15, alignItems: 'center', justifyContent: 'center', backgroundColor: '#FEF3C7' },

  bulkBar: { position: 'absolute', bottom: 0, left: 0, right: 0, flexDirection: 'row', gap: 8, padding: spacing.lg, backgroundColor: '#FFF', borderTopWidth: 1, borderTopColor: colors.border },
  bulkBtn: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingVertical: 14, borderRadius: radius.md },

  // Workflow Modal
  modalBackdrop: { flex: 1, backgroundColor: 'rgba(15,23,42,0.6)', justifyContent: 'center', padding: spacing.md },
  wfModalCard: { backgroundColor: '#FFF', borderRadius: radius.xl, maxHeight: '92%', overflow: 'hidden', flex: 1 },
  wfModalHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', padding: spacing.lg, borderBottomWidth: 1, borderBottomColor: colors.border, gap: 10 },
  wfModalTitle: { fontSize: font.lg, fontWeight: '800', color: '#0F172A' },
  wfModalSubtitle: { fontSize: font.xs, color: colors.muted, marginTop: 2 },
  wfAddServiceBtn: { flexDirection: 'row', alignItems: 'center', gap: 4, backgroundColor: colors.brandPrimary, paddingHorizontal: 10, paddingVertical: 7, borderRadius: radius.pill },
  wfAddServiceBtnText: { color: '#FFF', fontWeight: '800', fontSize: 11 },
  wfNewServicePanel: { padding: spacing.md, backgroundColor: '#EFF6FF', borderBottomWidth: 1, borderBottomColor: '#BFDBFE' },
  catalogPickChip: { flexDirection: 'row', alignItems: 'center', gap: 4, backgroundColor: '#FFF', borderWidth: 1, borderColor: '#BFDBFE', paddingHorizontal: 10, paddingVertical: 6, borderRadius: radius.pill },
  catalogPickChipText: { fontSize: 11, fontWeight: '700', color: colors.brandPrimary },

  wfServiceBarWrapper: { flexShrink: 0, flexGrow: 0, height: 54, justifyContent: 'center', borderBottomWidth: 1, borderBottomColor: colors.border, backgroundColor: '#F8FAFC' },
  wfServiceRow: { paddingHorizontal: spacing.md, gap: 8, alignItems: 'center' },
  wfServiceChip: { paddingHorizontal: 14, paddingVertical: 7, height: 34, justifyContent: 'center', borderRadius: radius.pill, backgroundColor: '#E2E8F0' },
  wfServiceChipActive: { backgroundColor: colors.brandPrimary },
  wfServiceChipText: { fontSize: 12, fontWeight: '700', color: '#334155' },

  linkedServicesBox: { padding: 10, borderRadius: radius.md, backgroundColor: '#F8FAFC', borderWidth: 1, borderColor: '#E2E8F0' },
  linkMultiBtn: { flexDirection: 'row', alignItems: 'center', gap: 4, backgroundColor: '#EFF6FF', paddingHorizontal: 10, paddingVertical: 6, borderRadius: radius.sm, borderWidth: 1, borderColor: '#BFDBFE' },
  linkMultiBtnText: { fontSize: 11, fontWeight: '700', color: colors.brandPrimary },
  multiLinkChip: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 9, paddingVertical: 5, borderRadius: radius.sm, backgroundColor: '#FFF', borderWidth: 1, borderColor: '#CBD5E1' },
  multiLinkChipActive: { backgroundColor: colors.brandPrimary, borderColor: colors.brandPrimary },
  multiLinkChipText: { fontSize: 11, fontWeight: '700', color: '#334155' },

  sectionHeader: { fontSize: 13, fontWeight: '800', color: '#0F172A' },
  stageItemCard: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, padding: 10, borderRadius: radius.md, backgroundColor: '#F8FAFC', borderWidth: 1, borderColor: '#E2E8F0' },
  stageNumCircle: { width: 26, height: 26, borderRadius: 13, backgroundColor: colors.brandPrimary, alignItems: 'center', justifyContent: 'center', marginTop: 2 },
  stageNumText: { color: '#FFF', fontWeight: '800', fontSize: 12 },
  stageItemTitle: { fontSize: 13, fontWeight: '800', color: '#0F172A' },
  stageItemMeta: { fontSize: 11, color: '#475569' },
  stageItemRole: { fontSize: 11, fontWeight: '700', color: colors.brandPrimary },
  stageItemDesc: { fontSize: 11, color: colors.muted, marginTop: 1 },
  stageBtnTag: { paddingHorizontal: 6, paddingVertical: 2, borderRadius: 4, borderWidth: 1 },
  stageBtnTagText: { fontSize: 9, fontWeight: '800' },
  miniActBtn: { width: 28, height: 28, borderRadius: 6, alignItems: 'center', justifyContent: 'center' },

  addStageBox: { padding: spacing.md, borderRadius: radius.md, backgroundColor: '#F1F5F9', borderWidth: 1, borderColor: '#E2E8F0' },
  input: { backgroundColor: '#FFF', borderWidth: 1, borderColor: colors.border, borderRadius: radius.md, paddingHorizontal: 10, paddingVertical: 8, fontSize: 12 },
  addStageBtn: { paddingHorizontal: 14, height: 36, borderRadius: radius.md, backgroundColor: colors.brandPrimary, alignItems: 'center', justifyContent: 'center' },
  saveStageFullBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, backgroundColor: colors.brandPrimary, paddingVertical: 10, borderRadius: radius.md, marginTop: 4 },

  inlineDropdown: { backgroundColor: '#FFF', borderWidth: 1, borderColor: colors.brandPrimary, borderRadius: radius.md, padding: 6 },
  dropdownSearchInput: { backgroundColor: colors.surfaceSecondary, borderRadius: 6, paddingHorizontal: 8, paddingVertical: 6, fontSize: 12, marginBottom: 4 },
  dropdownRow: { paddingVertical: 7, paddingHorizontal: 8, borderBottomWidth: 1, borderBottomColor: '#F1F5F9' },
  btnToggleChip: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 8, paddingVertical: 5, borderRadius: radius.sm, borderWidth: 1 },

  adminBtnControlBox: { padding: spacing.md, borderRadius: radius.md, backgroundColor: '#F5F3FF', borderWidth: 1, borderColor: '#DDD6FE' },
  scopeChip: { paddingHorizontal: 10, paddingVertical: 6, borderRadius: radius.pill, backgroundColor: '#FFF', borderWidth: 1, borderColor: '#DDD6FE' },
  scopeChipActive: { backgroundColor: '#7C3AED', borderColor: '#7C3AED' },
  scopeChipText: { fontSize: 11, fontWeight: '700', color: '#5B21B6' },
  userPickChip: { paddingHorizontal: 10, paddingVertical: 6, borderRadius: radius.pill, backgroundColor: '#FFF', borderWidth: 1, borderColor: '#CBD5E1' },
  userPickChipActive: { backgroundColor: '#4C1D95', borderColor: '#4C1D95' },
  userPickChipText: { fontSize: 11, fontWeight: '700', color: '#334155' },
  userPermCard: { backgroundColor: '#FFF', padding: 10, borderRadius: radius.md, borderWidth: 1, borderColor: '#DDD6FE' },

  wfModalFooter: { flexDirection: 'row', gap: 10, padding: spacing.md, borderTopWidth: 1, borderTopColor: colors.border },
});
