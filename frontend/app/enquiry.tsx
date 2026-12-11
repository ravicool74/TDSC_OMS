import React, { useState } from 'react';
import {
  Image,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { LinearGradient } from 'expo-linear-gradient';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { api } from '@/src/api';
import { colors, font, radius, shadow, spacing } from '@/src/theme';
import { PrimaryButton, SecondaryButton } from '@/src/ui';

const PUBLIC_SERVICES = [
  'Digital Signature Certificates',
  'ISO Certification',
  'Pollution Certification',
  'E-tender Registration',
  'Online/Offline Registration',
  'GST Registration and Return',
  'EPFO Registration and Return',
  'ESIC Registration and Return',
  'New Company Creation',
  'GEM Portal Registration',
  'Start New Registration',
  'General Service Inquiry',
];

export default function PublicEnquiryScreen() {
  const router = useRouter();

  const [service, setService] = useState(PUBLIC_SERVICES[0]);
  const [servicePickerOpen, setServicePickerOpen] = useState(false);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [firm, setFirm] = useState('');
  const [notes, setNotes] = useState('');

  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [submittedResult, setSubmittedResult] = useState<{
    inquiryId: string;
    message: string;
  } | null>(null);

  const handleSubmit = async () => {
    const cleanName = name.trim();
    const cleanPhone = phone.trim();
    const cleanEmail = email.trim();

    if (cleanName.length < 2) {
      setErrorMsg('Please enter your full name.');
      return;
    }
    const digits = cleanPhone.replace(/\D/g, '');
    if (digits.length < 7 || digits.length > 15) {
      setErrorMsg('Please enter a valid 7 to 15 digit mobile / WhatsApp number.');
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setErrorMsg('Please enter a valid email address.');
      return;
    }

    setErrorMsg(null);
    setSubmitting(true);
    try {
      const res = await api.submitPublicInquiry({
        service,
        name: cleanName,
        phone: cleanPhone,
        email: cleanEmail,
        firm: firm.trim() || undefined,
        notes: notes.trim() || undefined,
        source: 'website',
      });
      setSubmittedResult({
        inquiryId: res.inquiryId,
        message: res.message || 'Your enquiry has been received. Our team will contact you shortly.',
      });
    } catch (e: any) {
      setErrorMsg(e?.message || 'Unable to submit enquiry right now. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  const resetForm = () => {
    setSubmittedResult(null);
    setName('');
    setPhone('');
    setEmail('');
    setFirm('');
    setNotes('');
    setErrorMsg(null);
  };

  return (
    <SafeAreaView style={styles.root} edges={['top', 'bottom']} testID="public-enquiry-screen">
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1 }}>
        <ScrollView contentContainerStyle={{ flexGrow: 1, paddingBottom: spacing.xxl }} keyboardShouldPersistTaps="handled">
          <LinearGradient
            colors={[colors.brandSecondary, colors.brandPrimary]}
            start={{ x: 0, y: 0 }}
            end={{ x: 1, y: 1 }}
            style={styles.header}
          >
            <View style={styles.topNavRow}>
              <Pressable
                onPress={() => router.push('/login' as any)}
                style={styles.loginNavBtn}
                testID="btn-go-login"
              >
                <Ionicons name="log-in-outline" size={16} color="#FFFFFF" />
                <Text style={styles.loginNavText}>Staff / Client Login</Text>
              </Pressable>
            </View>

            <View style={styles.logoWrap}>
              <Image source={require('../assets/images/company-logo.jpg')} style={styles.logoImg} resizeMode="contain" />
            </View>
            <Text style={styles.title}>Public Service Enquiry</Text>
            <Text style={styles.subtitle}>
              Triveni DSC & e-Tender Service Pvt. Ltd. • Submit your requirement and our team will reach out shortly.
            </Text>
          </LinearGradient>

          {submittedResult ? (
            <View style={styles.card} testID="enquiry-success-card">
              <View style={styles.successIconWrap}>
                <Ionicons name="checkmark-circle" size={48} color="#059669" />
              </View>
              <Text style={styles.successTitle}>Enquiry Submitted!</Text>
              <Text style={styles.successMsg}>{submittedResult.message}</Text>

              <View style={styles.refBox}>
                <Text style={styles.refLabel}>Enquiry Reference ID</Text>
                <Text style={styles.refCode}>{submittedResult.inquiryId}</Text>
              </View>

              <PrimaryButton label="Submit Another Enquiry" onPress={resetForm} />
              <SecondaryButton label="Go to Login" onPress={() => router.push('/login' as any)} />
            </View>
          ) : (
            <View style={styles.card}>
              <View style={styles.field}>
                <Text style={styles.label}>Select Service *</Text>
                <Pressable
                  onPress={() => setServicePickerOpen(true)}
                  style={styles.selectBox}
                  testID="btn-select-service"
                >
                  <Ionicons name="briefcase-outline" size={18} color={colors.brandPrimary} />
                  <Text style={styles.selectText} numberOfLines={1}>{service}</Text>
                  <Ionicons name="chevron-down" size={18} color={colors.muted} />
                </Pressable>
              </View>

              <View style={styles.field}>
                <Text style={styles.label}>Full Name *</Text>
                <TextInput
                  testID="input-enquiry-name"
                  value={name}
                  onChangeText={setName}
                  placeholder="Enter your full name"
                  placeholderTextColor={colors.muted}
                  style={styles.input}
                />
              </View>

              <View style={styles.field}>
                <Text style={styles.label}>Mobile / WhatsApp Number *</Text>
                <TextInput
                  testID="input-enquiry-phone"
                  value={phone}
                  onChangeText={setPhone}
                  placeholder="e.g. +91 98765 43210"
                  placeholderTextColor={colors.muted}
                  keyboardType="phone-pad"
                  style={styles.input}
                />
              </View>

              <View style={styles.field}>
                <Text style={styles.label}>Email Address *</Text>
                <TextInput
                  testID="input-enquiry-email"
                  value={email}
                  onChangeText={setEmail}
                  placeholder="you@example.com"
                  placeholderTextColor={colors.muted}
                  autoCapitalize="none"
                  keyboardType="email-address"
                  style={styles.input}
                />
              </View>

              <View style={styles.field}>
                <Text style={styles.label}>Firm / Business Name (Optional)</Text>
                <TextInput
                  testID="input-enquiry-firm"
                  value={firm}
                  onChangeText={setFirm}
                  placeholder="Your company or contractor firm name"
                  placeholderTextColor={colors.muted}
                  style={styles.input}
                />
              </View>

              <View style={styles.field}>
                <Text style={styles.label}>Requirements / Notes (Optional)</Text>
                <TextInput
                  testID="input-enquiry-notes"
                  value={notes}
                  onChangeText={setNotes}
                  placeholder="Describe your service requirement, district, or preferred callback time..."
                  placeholderTextColor={colors.muted}
                  multiline
                  numberOfLines={4}
                  textAlignVertical="top"
                  style={[styles.input, { minHeight: 96, paddingTop: 10 }]}
                />
              </View>

              {errorMsg ? (
                <View style={styles.errorBox}>
                  <Ionicons name="alert-circle" size={16} color={colors.error} />
                  <Text style={styles.errorText}>{errorMsg}</Text>
                </View>
              ) : null}

              <PrimaryButton
                testID="btn-submit-enquiry"
                label={submitting ? 'Submitting...' : 'Submit Enquiry'}
                onPress={handleSubmit}
                loading={submitting}
                disabled={submitting}
              />
            </View>
          )}
        </ScrollView>
      </KeyboardAvoidingView>

      <Modal
        visible={servicePickerOpen}
        animationType="slide"
        transparent
        onRequestClose={() => setServicePickerOpen(false)}
      >
        <View style={styles.modalOverlay}>
          <View style={styles.modalBox}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Choose a Service</Text>
              <Pressable onPress={() => setServicePickerOpen(false)}>
                <Ionicons name="close" size={22} color={colors.muted} />
              </Pressable>
            </View>
            <ScrollView style={{ maxHeight: 420 }}>
              {PUBLIC_SERVICES.map((item) => {
                const selected = item === service;
                return (
                  <Pressable
                    key={item}
                    onPress={() => {
                      setService(item);
                      setServicePickerOpen(false);
                    }}
                    style={[styles.modalRow, selected && styles.modalRowActive]}
                  >
                    <Text
                      style={[
                        styles.modalRowText,
                        selected && { color: colors.brandPrimary, fontWeight: '700' },
                      ]}
                    >
                      {item}
                    </Text>
                    {selected && <Ionicons name="checkmark" size={18} color={colors.brandPrimary} />}
                  </Pressable>
                );
              })}
            </ScrollView>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.surfaceSecondary },
  header: {
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.md,
    paddingBottom: spacing.xxxl,
    alignItems: 'center',
  },
  topNavRow: {
    width: '100%',
    flexDirection: 'row',
    justifyContent: 'flex-end',
    marginBottom: spacing.sm,
  },
  loginNavBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: 'rgba(255,255,255,0.18)',
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: radius.pill,
  },
  loginNavText: { color: '#FFFFFF', fontSize: font.xs, fontWeight: '700' },
  logoWrap: {
    width: 72,
    height: 72,
    borderRadius: 16,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: spacing.md,
    padding: 6,
  },
  logoImg: { width: '100%', height: '100%' },
  title: { color: '#FFFFFF', fontSize: font.xxl, fontWeight: '800', textAlign: 'center' },
  subtitle: {
    color: '#FFFFFF',
    opacity: 0.9,
    fontSize: font.sm,
    textAlign: 'center',
    marginTop: 4,
    maxWidth: 480,
    lineHeight: 19,
  },
  card: {
    backgroundColor: colors.surface,
    marginHorizontal: spacing.lg,
    marginTop: -spacing.xl,
    borderRadius: radius.lg,
    padding: spacing.xl,
    gap: spacing.md,
    borderWidth: 1,
    borderColor: colors.border,
    maxWidth: 640,
    alignSelf: 'center',
    width: '92%',
    ...shadow.xs,
  },
  field: { gap: 6 },
  label: { fontSize: font.sm, fontWeight: '700', color: colors.onSurface },
  selectBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    paddingHorizontal: spacing.md,
    paddingVertical: 13,
    backgroundColor: '#EFF6FF',
  },
  selectText: { flex: 1, fontSize: font.base, fontWeight: '700', color: '#1E40AF' },
  input: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    paddingHorizontal: spacing.md,
    paddingVertical: 11,
    fontSize: font.base,
    color: colors.onSurface,
    backgroundColor: colors.surface,
  },
  errorBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: '#FEF2F2',
    borderWidth: 1,
    borderColor: '#FECACA',
    borderRadius: radius.sm,
    padding: spacing.sm,
  },
  errorText: { flex: 1, color: colors.error, fontSize: font.sm, fontWeight: '600' },
  successIconWrap: { alignItems: 'center', marginTop: spacing.sm },
  successTitle: { fontSize: font.xl, fontWeight: '800', color: '#047857', textAlign: 'center' },
  successMsg: { fontSize: font.base, color: colors.onSurface, textAlign: 'center', lineHeight: 21 },
  refBox: {
    backgroundColor: '#ECFDF5',
    borderWidth: 1,
    borderColor: '#A7F3D0',
    borderRadius: radius.md,
    padding: spacing.md,
    alignItems: 'center',
    gap: 2,
  },
  refLabel: { fontSize: font.xs, fontWeight: '700', color: '#065F46', textTransform: 'uppercase' },
  refCode: { fontSize: font.lg, fontWeight: '800', color: '#047857' },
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
});
