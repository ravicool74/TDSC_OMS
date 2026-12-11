import { Stack, useRouter, useSegments } from "expo-router";
import * as SplashScreen from "expo-splash-screen";
import { useEffect } from "react";
import { LogBox } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { SafeAreaProvider } from "react-native-safe-area-context";

import { useIconFonts } from "@/src/hooks/use-icon-fonts";
import { AuthProvider, useAuth } from "@/src/AuthContext";
import { AppUpdateProvider } from "@/src/AppUpdateModal";

LogBox.ignoreAllLogs(true);
SplashScreen.preventAutoHideAsync();

function AuthGate() {
  const { user, loading } = useAuth();
  const segments = useSegments();
  const router = useRouter();

  useEffect(() => {
    if (loading) return;
    const seg0 = segments[0] as string | undefined;
    const inAuth = seg0 === 'login';
    const isPublicRoute = inAuth || seg0 === 'enquiry' || seg0 === 'public-inquiry';
    const isCustomer = user?.role === 'customer';
    if (!user && !isPublicRoute) {
      router.replace('/login');
    } else if (user && inAuth) {
      if (isCustomer) {
        router.replace('/customer/dashboard' as any);
      } else {
        router.replace('/(tabs)/dashboard');
      }
    } else if (user && ((segments as string[]).length === 0 || seg0 === 'index')) {
      if (isCustomer) {
        router.replace('/customer/dashboard' as any);
      } else {
        router.replace('/(tabs)/dashboard');
      }
    } else if (user && isCustomer && seg0 === '(tabs)') {
      router.replace('/customer/dashboard' as any);
    }
  }, [user, loading, segments, router]);

  return (
    <Stack screenOptions={{ headerShown: false }}>
      <Stack.Screen name="index" />
      <Stack.Screen name="login" />
      <Stack.Screen name="enquiry" />
      <Stack.Screen name="public-inquiry" />
      <Stack.Screen name="(tabs)" />
      <Stack.Screen name="customer" />
      <Stack.Screen name="+not-found" />
    </Stack>
  );
}

export default function RootLayout() {
  const [loaded, error] = useIconFonts();

  useEffect(() => {
    if (loaded || error) SplashScreen.hideAsync();
  }, [loaded, error]);

  if (!loaded && !error) return null;

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <AuthProvider>
          <AppUpdateProvider>
            <AuthGate />
          </AppUpdateProvider>
        </AuthProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}
