import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Linking,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import * as DocumentPicker from 'expo-document-picker';
import { api } from '@/src/api';
import { useAuth } from '@/src/AuthContext';
import { CustomerLayout } from '@/src/CustomerLayout';
import { notify } from '@/src/dialog';
import { canDocAction } from '@/src/rbac';
import { colors, font, radius, shadow, spacing } from '@/src/theme';
import { Card, EmptyState, PrimaryButton, ScreenLoader, SecondaryButton } from '@/src/ui';

const CATEGORIES = ['KYC Document', 'Certificate / License', 'Tender Document', 'Tax / GST / Return', 'Bank / Cheque', 'Other'];

function humanSize(bytes: number): string {
  if (!bytes) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export default function CustomerMyDocumentsScreen() {
  const { user } = useAuth();
  const canView = canDocAction(user, 'customer_documents', 'view');
  const canAdd = canDocAction(user, 'customer_documents', 'add');
  const canEdit = canDocAction(user, 'customer_documents', 'edit');
  const canDelete = canDocAction(user, 'customer_documents', 'delete');

  const [docs, setDocs] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Add / Edit Modal
  const [modalOpen, setModalOpen] = useState(false);
  const [editingDoc, setEditingDoc] = useState<any | null>(null);
  const [category, setCategory] = useState(CATEGORIES[0]);
  const [docNo, setDocNo] = useState('');
  const [description, setDescription] = useState('');
  const [remarks, setRemarks] = useState('');
  const [pickedFile, setPickedFile] = useState<{ uri: string; name: string; type?: string; size?: number } | null>(null);

  const loadDocs = useCallback(async () => {
    if (!canView) {
      setLoading(false);
      return;
    }
    try {
      setErrorMsg(null);
      const res = await api.getCustomerOwnDocuments();
      setDocs(Array.isArray(res?.items) ? res.items : []);
    } catch (e: any) {
      setErrorMsg(e?.message || 'Unable to load documents');
    } finally {
      setLoading(false);
    }
  }, [canView]);

  useEffect(() => {
    loadDocs();
  }, [loadDocs]);

  const pickFile = async () => {
    try {
      const res = await DocumentPicker.getDocumentAsync({
        type: ['application/pdf', 'image/*', 'application/msword', 'application/vnd.openxmlformats-officedocument.*', 'application/vnd.ms-excel'],
        copyToCacheDirectory: true,
      });
      if (res.canceled || !res.assets?.[0]) return;
      const a = res.assets[0];
      if ((a.size || 0) > 10 * 1024 * 1024) {
        notify('File Too Large', 'Maximum allowed size is 10 MB.');
        return;
      }
      setPickedFile({ uri: a.uri, name: a.name || 'document.pdf', type: a.mimeType, size: a.size });
    } catch (e: any) {
      notify('Picker Error', e?.message || 'Unable to select file');
    }
  };

  const openAddModal = () => {
    setEditingDoc(null);
    setCategory(CATEGORIES[0]);
    setDocNo('');
    setDescription('');
    setRemarks('');
    setPickedFile(null);
    setModalOpen(true);
  };

  const openEditModal = (doc: any) => {
    setEditingDoc(doc);
    setCategory(doc.category || CATEGORIES[0]);
    setDocNo(doc.document_no || '');
    setDescription(doc.description || doc.name || '');
    setRemarks(doc.remarks || '');
    setPickedFile(null);
    setModalOpen(true);
  };

  const handleSave = async () => {
    if (!editingDoc && !pickedFile) {
      notify('File Required', 'Please choose a file to upload.');
      return;
    }
    setBusy(true);
    try {
      if (editingDoc) {
        await api.updateCustomerOwnDocument(editingDoc.id, {
          file: pickedFile,
          category,
          document_no: docNo.trim(),
          description: description.trim(),
          remarks: remarks.trim(),
        });
        notify('Updated', 'Your document has been updated.');
      } else if (pickedFile) {
        await api.uploadCustomerOwnDocument({
          file: pickedFile,
          category,
          doc_type: 'general',
          document_no: docNo.trim() || undefined,
          description: description.trim() || pickedFile.name,
          remarks: remarks.trim() || undefined,
        });
        notify('Uploaded', 'Your document has been uploaded.');
      }
      setModalOpen(false);
      await loadDocs();
    } catch (e: any) {
      notify('Failed', e?.message || 'Unable to save document');
    } finally {
      setBusy(false);
    }
  };

  const handleDownload = async (doc: any, asDownload: boolean) => {
    try {
      const url = await api.customerOwnDocumentDownloadUrl(doc.id, asDownload);
      if (Platform.OS === 'web' && typeof window !== 'undefined') {
        if (asDownload) {
          const a = document.createElement('a');
          a.href = url;
          a.download = doc.name || 'document';
          document.body.appendChild(a);
          a.click();
          document.body.removeChild(a);
        } else {
          window.open(url, '_blank');
        }
      } else {
        await Linking.openURL(url);
      }
    } catch (e: any) {
      notify('Failed', e?.message || 'Unable to open document');
    }
  };

  const handleDelete = (doc: any) => {
    const run = async () => {
      setBusy(true);
      try {
        await api.deleteCustomerOwnDocument(doc.id);
        notify('Deleted', 'Document removed successfully.');
        await loadDocs();
      } catch (e: any) {
        notify('Failed', e?.message || 'Unable to delete document');
      } finally {
        setBusy(false);
      }
    };
    const msg = `Delete "${doc.name || doc.description}"? This cannot be undone.`;
    if (Platform.OS === 'web') {
      if (window.confirm(msg)) run();
      return;
    }
    Alert.alert('Delete Document?', msg, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: run },
    ]);
  };

  if (loading) {
    return (
      <CustomerLayout title="My Documents" subtitle="Your self-uploaded documents" activeTab="documents">
        <ScreenLoader />
      </CustomerLayout>
    );
  }

  return (
    <CustomerLayout
      title="My Documents"
      subtitle="Upload, view, edit & manage your own uploaded files"
      activeTab="documents"
      rightAction={
        canView && canAdd ? (
          <Pressable onPress={openAddModal} style={styles.uploadTopBtn} testID="btn-customer-upload-doc">
            <Ionicons name="cloud-upload-outline" size={16} color="#FFFFFF" />
            <Text style={styles.uploadTopBtnText}>Upload File</Text>
          </Pressable>
        ) : undefined
      }
    >
      {!canView ? (
        <Card>
          <View style={styles.restrictedBox}>
            <Ionicons name="lock-closed-outline" size={36} color={colors.error} />
            <Text style={styles.restrictedTitle}>Documents Access Restricted</Text>
            <Text style={styles.restrictedSub}>
              Administrator ne Customer Role Matrix me My Documents view right disable kiya hua hai.
            </Text>
          </View>
        </Card>
      ) : errorMsg ? (
        <Card>
          <View style={styles.restrictedBox}>
            <Ionicons name="alert-circle-outline" size={32} color={colors.error} />
            <Text style={styles.restrictedTitle}>{errorMsg}</Text>
            <SecondaryButton label="Retry" onPress={loadDocs} />
          </View>
        </Card>
      ) : (
        <ScrollView contentContainerStyle={{ gap: spacing.md, paddingBottom: spacing.xxl }}>
          <View style={styles.privacyBanner}>
            <Ionicons name="shield-checkmark" size={18} color="#047857" />
            <Text style={styles.privacyText}>
              Yahan sirf aapke dwara upload ki gayi files dikhti hain (Role Matrix permissions ke anusar).
            </Text>
          </View>

          {docs.length === 0 ? (
            <EmptyState
              icon="folder-open-outline"
              title="No Documents Uploaded Yet"
              subtitle={canAdd ? 'Tap "Upload File" to add your personal or tender files.' : 'No self-uploaded documents found.'}
            />
          ) : (
            docs.map((doc) => (
              <View key={doc.id} style={styles.docCard} testID={`cust-doc-card-${doc.id}`}>
                <View style={{ flex: 1 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <View style={styles.catBadge}>
                      <Text style={styles.catBadgeText}>{doc.category || 'Document'}</Text>
                    </View>
                    {doc.document_no ? (
                      <Text style={styles.docNoText}>No: {doc.document_no}</Text>
                    ) : null}
                  </View>
                  <Text style={styles.docTitle}>{doc.description || doc.name}</Text>
                  <Text style={styles.docMeta}>
                    {doc.name} • {doc.size_mb ? `${doc.size_mb} MB` : humanSize(doc.size || 0)}
                  </Text>
                  {doc.remarks ? <Text style={styles.docRemarks}>{doc.remarks}</Text> : null}
                </View>

                <View style={styles.actionsRow}>
                  <Pressable onPress={() => handleDownload(doc, false)} style={styles.actionBtn} testID={`cust-view-${doc.id}`}>
                    <Ionicons name="eye-outline" size={16} color={colors.brandPrimary} />
                    <Text style={[styles.actionBtnText, { color: colors.brandPrimary }]}>View</Text>
                  </Pressable>

                  <Pressable onPress={() => handleDownload(doc, true)} style={[styles.actionBtn, { backgroundColor: '#ECFDF5', borderColor: '#A7F3D0' }]} testID={`cust-dl-${doc.id}`}>
                    <Ionicons name="download-outline" size={16} color="#047857" />
                    <Text style={[styles.actionBtnText, { color: '#047857' }]}>Download</Text>
                  </Pressable>

                  {canEdit && (
                    <Pressable onPress={() => openEditModal(doc)} style={[styles.actionBtn, { backgroundColor: '#FFFBEB', borderColor: '#FDE68A' }]} testID={`cust-edit-${doc.id}`}>
                      <Ionicons name="create-outline" size={16} color="#B45309" />
                      <Text style={[styles.actionBtnText, { color: '#B45309' }]}>Edit</Text>
                    </Pressable>
                  )}

                  {canDelete && (
                    <Pressable onPress={() => handleDelete(doc)} style={[styles.actionBtn, { backgroundColor: '#FEF2F2', borderColor: '#FECACA' }]} testID={`cust-del-${doc.id}`}>
                      <Ionicons name="trash-outline" size={16} color="#DC2626" />
                      <Text style={[styles.actionBtnText, { color: '#DC2626' }]}>Delete</Text>
                    </Pressable>
                  )}
                </View>
              </View>
            ))
          )}
        </ScrollView>
      )}

      {/* Upload / Edit Modal */}
      <Modal visible={modalOpen} animationType="slide" transparent onRequestClose={() => setModalOpen(false)}>
        <View style={styles.modalOverlay}>
          <View style={styles.modalBox}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>{editingDoc ? 'Edit Document' : 'Upload New Document'}</Text>
              <Pressable onPress={() => setModalOpen(false)}>
                <Ionicons name="close" size={22} color={colors.muted} />
              </Pressable>
            </View>

            <ScrollView contentContainerStyle={{ padding: spacing.lg, gap: spacing.md }}>
              <Text style={styles.fieldLabel}>Category</Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                {CATEGORIES.map((cat) => {
                  const sel = category === cat;
                  return (
                    <Pressable key={cat} onPress={() => setCategory(cat)} style={[styles.catChip, sel && styles.catChipActive]}>
                      <Text style={[styles.catChipText, sel && styles.catChipTextActive]}>{cat}</Text>
                    </Pressable>
                  );
                })}
              </View>

              <Text style={styles.fieldLabel}>Description / Title</Text>
              <TextInput
                value={description}
                onChangeText={setDescription}
                placeholder="e.g. PAN Card Copy, GST Certificate"
                style={styles.input}
              />

              <Text style={styles.fieldLabel}>Document Number (Optional)</Text>
              <TextInput
                value={docNo}
                onChangeText={setDocNo}
                placeholder="Reference or certificate number"
                style={styles.input}
              />

              <Text style={styles.fieldLabel}>Remarks (Optional)</Text>
              <TextInput
                value={remarks}
                onChangeText={setRemarks}
                placeholder="Any notes..."
                style={styles.input}
              />

              <Text style={styles.fieldLabel}>{editingDoc ? 'Replace File (Optional, Max 10 MB)' : 'Select File * (Max 10 MB)'}</Text>
              <Pressable onPress={pickFile} style={styles.filePickerBtn}>
                <Ionicons name="attach" size={18} color={colors.brandPrimary} />
                <Text style={styles.filePickerText} numberOfLines={1}>
                  {pickedFile ? `${pickedFile.name}` : editingDoc ? `Keep current: ${editingDoc.name}` : 'Choose PDF, Image, Word or Excel...'}
                </Text>
              </Pressable>

              <View style={{ flexDirection: 'row', gap: spacing.md, marginTop: spacing.sm }}>
                <SecondaryButton label="Cancel" onPress={() => setModalOpen(false)} style={{ flex: 1 }} />
                <PrimaryButton
                  label={busy ? 'Saving...' : editingDoc ? 'Update' : 'Upload'}
                  onPress={handleSave}
                  loading={busy}
                  disabled={busy}
                  style={{ flex: 1.4 }}
                />
              </View>
            </ScrollView>
          </View>
        </View>
      </Modal>
    </CustomerLayout>
  );
}

const styles = StyleSheet.create({
  uploadTopBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: colors.brandPrimary,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: radius.pill,
  },
  uploadTopBtnText: { color: '#FFFFFF', fontSize: 12, fontWeight: '800' },
  restrictedBox: { alignItems: 'center', padding: spacing.xl, gap: spacing.sm },
  restrictedTitle: { fontSize: font.lg, fontWeight: '800', color: colors.onSurface, textAlign: 'center' },
  restrictedSub: { fontSize: font.sm, color: colors.muted, textAlign: 'center', maxWidth: 320 },
  privacyBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#ECFDF5',
    borderWidth: 1,
    borderColor: '#A7F3D0',
    padding: spacing.md,
    borderRadius: radius.md,
  },
  privacyText: { flex: 1, fontSize: font.xs, fontWeight: '700', color: '#065F46' },
  docCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.md,
    gap: spacing.md,
    ...shadow.xs,
  },
  catBadge: { backgroundColor: '#EFF6FF', paddingHorizontal: 8, paddingVertical: 3, borderRadius: radius.sm },
  catBadgeText: { fontSize: 10, fontWeight: '800', color: '#1D4ED8' },
  docNoText: { fontSize: font.xs, fontWeight: '700', color: colors.muted },
  docTitle: { fontSize: font.base, fontWeight: '800', color: colors.onSurface, marginTop: 4 },
  docMeta: { fontSize: font.xs, color: colors.muted, marginTop: 2 },
  docRemarks: { fontSize: font.xs, color: '#475569', marginTop: 4 },
  actionsRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, borderTopWidth: 1, borderTopColor: colors.divider, paddingTop: spacing.sm },
  actionBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: '#EFF6FF',
    borderWidth: 1,
    borderColor: '#BFDBFE',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: radius.sm,
  },
  actionBtnText: { fontSize: font.xs, fontWeight: '700' },
  modalOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'flex-end' },
  modalBox: { backgroundColor: '#FFFFFF', borderTopLeftRadius: radius.xl, borderTopRightRadius: radius.xl, maxHeight: '85%', paddingBottom: spacing.xl },
  modalHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', padding: spacing.lg, borderBottomWidth: 1, borderBottomColor: colors.border },
  modalTitle: { fontSize: font.lg, fontWeight: '800', color: colors.onSurface },
  fieldLabel: { fontSize: font.xs, fontWeight: '700', color: colors.onSurface },
  catChip: { paddingHorizontal: 10, paddingVertical: 6, borderRadius: radius.pill, backgroundColor: colors.surfaceSecondary },
  catChipActive: { backgroundColor: colors.brandPrimary },
  catChipText: { fontSize: font.xs, fontWeight: '700', color: colors.muted },
  catChipTextActive: { color: '#FFFFFF' },
  input: { borderWidth: 1, borderColor: colors.border, borderRadius: radius.sm, paddingHorizontal: spacing.md, paddingVertical: 10, fontSize: font.base, color: colors.onSurface },
  filePickerBtn: { flexDirection: 'row', alignItems: 'center', gap: 8, borderWidth: 1, borderColor: '#BFDBFE', backgroundColor: '#EFF6FF', borderRadius: radius.sm, padding: spacing.md },
  filePickerText: { flex: 1, fontSize: font.sm, fontWeight: '700', color: '#1E40AF' },
});
