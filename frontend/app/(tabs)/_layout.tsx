import { useEffect, useState } from 'react';
import { Tabs } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { colors } from '@/src/theme';
import { useAuth } from '@/src/AuthContext';
import { canView } from '@/src/rbac';
import { api } from '@/src/api';

export default function TabsLayout() {
  const insets = useSafeAreaInsets();
  const { user } = useAuth();
  const [newInquiriesCount, setNewInquiriesCount] = useState(0);

  useEffect(() => {
    if (!user || user.role === 'customer') {
      setNewInquiriesCount(0);
      return;
    }
    let mounted = true;
    const fetchCount = () => {
      api
        .getPublicInquiriesSummary()
        .then((res) => {
          if (mounted && typeof res?.newCount === 'number') {
            setNewInquiriesCount(res.newCount);
          }
        })
        .catch(() => {});
    };
    fetchCount();
    const timer = setInterval(fetchCount, 60000);
    return () => {
      mounted = false;
      clearInterval(timer);
    };
  }, [user]);

  const showDashboard = canView(user, 'dashboard');
  const showBusiness = canView(user, 'business');
  const showTasks = canView(user, 'task');
  const showMore = canView(user, 'more');

  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: colors.brandPrimary,
        tabBarInactiveTintColor: colors.muted,
        tabBarStyle: {
          backgroundColor: colors.surface,
          borderTopColor: colors.border,
          height: 56 + Math.max(insets.bottom, 10),
          paddingTop: 6,
          paddingBottom: Math.max(insets.bottom, 8),
        },
        tabBarLabelStyle: { fontSize: 11, fontWeight: '600' },
      }}
    >
      <Tabs.Screen
        name="dashboard"
        options={{
          href: showDashboard ? undefined : null,
          title: 'Dashboard',
          tabBarIcon: ({ color, size }) => <Ionicons name="grid" size={size} color={color} />,
        }}
      />
      <Tabs.Screen
        name="business"
        options={{
          href: showBusiness ? undefined : null,
          title: 'Business',
          tabBarIcon: ({ color, size }) => <Ionicons name="briefcase" size={size} color={color} />,
        }}
      />
      <Tabs.Screen
        name="tasks"
        options={{
          href: showTasks ? undefined : null,
          title: 'Tasks',
          tabBarIcon: ({ color, size }) => <Ionicons name="checkmark-done" size={size} color={color} />,
        }}
      />
      <Tabs.Screen
        name="more"
        options={{
          href: showMore ? undefined : null,
          title: 'More',
          tabBarBadge: newInquiriesCount > 0 ? newInquiriesCount : undefined,
          tabBarIcon: ({ color, size }) => <Ionicons name="ellipsis-horizontal-circle" size={size} color={color} />,
        }}
      />
    </Tabs>
  );
}
