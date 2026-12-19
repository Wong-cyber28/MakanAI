import '../locales/i18n';

import { BottomSheetModal, BottomSheetModalProvider } from '@gorhom/bottom-sheet';
import { Tabs, usePathname } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { SymbolView } from 'expo-symbols';
import { PostHogProvider, usePostHog } from 'posthog-react-native';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Modal, Pressable, StyleSheet, View } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AddMealSheet } from '@/components/add-meal-sheet';
import { AnimatedSplashOverlay } from '@/components/animated-icon';
import { MUTED_ICON, PANDAN, WARM_BEIGE } from '@/constants/brand';
import { UploadTaskProvider, useUploadTask } from '@/context/UploadTaskContext';
import { bindAnalyticsClient } from '@/lib/analytics';
import { supabase } from '@/lib/supabase';
import LoginScreen from './login';

export { ErrorBoundary } from 'expo-router';

SplashScreen.preventAutoHideAsync();

function PostHogSessionBinder({
  authReady,
  isSignedIn,
  userId,
}: {
  authReady: boolean;
  isSignedIn: boolean;
  userId: string | null;
}) {
  const posthog = usePostHog();
  const pathname = usePathname();
  const identifiedUserIdRef = useRef<string | null>(null);

  useEffect(() => {
    bindAnalyticsClient(posthog ?? null);
    return () => bindAnalyticsClient(null);
  }, [posthog]);

  useEffect(() => {
    if (!posthog) {
      return;
    }

    const screen = authReady && !isSignedIn ? '/login' : pathname;
    if (!screen) {
      return;
    }

    posthog.screen(screen);
  }, [authReady, isSignedIn, pathname, posthog]);

  useEffect(() => {
    if (!authReady || !posthog) {
      return;
    }

    if (userId) {
      if (identifiedUserIdRef.current !== userId) {
        posthog.identify(userId);
        identifiedUserIdRef.current = userId;
      }
      return;
    }

    if (identifiedUserIdRef.current) {
      posthog.reset();
      identifiedUserIdRef.current = null;
    }
  }, [authReady, posthog, userId]);

  return null;
}

function CameraFab({
  onPress,
  accessibilityLabel,
  accessibilityState,
}: {
  onPress?: () => void;
  accessibilityLabel: string;
  accessibilityState?: { selected?: boolean };
}) {
  const { isProcessing } = useUploadTask();
  const selected = accessibilityState?.selected === true;

  return (
    <Pressable
      onPress={isProcessing ? undefined : onPress}
      disabled={isProcessing}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ ...accessibilityState, disabled: isProcessing }}
      style={styles.fabWrap}>
      <View style={[styles.fab, selected && styles.fabSelected, isProcessing && styles.fabDisabled]}>
        <SymbolView
          name={{ ios: 'camera.fill', android: 'photo_camera', web: 'camera' }}
          tintColor="#ffffff"
          size={26}
        />
      </View>
    </Pressable>
  );
}

function isInvalidSessionError(error: { name?: string; status?: number; message?: string } | null) {
  if (!error) {
    return false;
  }
  if (error.name === 'AuthRetryableFetchError') {
    return false;
  }
  if (error.status === 401 || error.status === 403) {
    return true;
  }
  return /invalid|expired|jwt|session missing|refresh token/i.test(error.message ?? '');
}

export default function RootLayout() {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const addMealSheetRef = useRef<BottomSheetModal>(null);
  const [authReady, setAuthReady] = useState(false);
  const [isSignedIn, setIsSignedIn] = useState(false);
  const [sessionUserId, setSessionUserId] = useState<string | null>(null);
  const tabBarStyle = {
    backgroundColor: WARM_BEIGE,
    borderTopWidth: 0,
    elevation: 0,
    shadowOpacity: 0,
    height: 72 + insets.bottom,
    paddingBottom: insets.bottom,
  };

  useEffect(() => {
    let ignore = false;

    const applySession = (session: { user?: { id?: string } | null } | null) => {
      setIsSignedIn(Boolean(session));
      setSessionUserId(session?.user?.id ?? null);
    };

    void (async () => {
      let session: { user?: { id?: string } | null } | null = null;

      try {
        const { data } = await supabase.auth.getSession();
        session = data.session;

        if (session) {
          try {
            const { data: userData, error } = await supabase.auth.getUser();
            if (userData.user) {
              session = { ...session, user: userData.user };
            } else if (isInvalidSessionError(error)) {
              await supabase.auth.signOut();
              session = null;
            }
          } catch {
            // Keep the cached session when the network check fails.
          }
        }
      } catch {
        session = null;
      }

      if (!ignore) {
        applySession(session);
        setAuthReady(true);
      }
    })();

    const { data } = supabase.auth.onAuthStateChange((_event, session) => {
      applySession(session);
    });

    return () => {
      ignore = true;
      data.subscription.unsubscribe();
    };
  }, []);

  const openAddMealSheet = useCallback(() => {
    addMealSheetRef.current?.present();
  }, []);

  const handleLoginContinue = useCallback(() => {
    setIsSignedIn(true);
  }, []);

  return (
    <GestureHandlerRootView style={styles.root}>
      <PostHogProvider
        apiKey={process.env.EXPO_PUBLIC_POSTHOG_API_KEY}
        options={{
          host: process.env.EXPO_PUBLIC_POSTHOG_HOST,
          enableSessionReplay: false,
        }}
        autocapture={{
          captureTouches: false,
          captureScreens: false,
        }}>
        <PostHogSessionBinder
          authReady={authReady}
          isSignedIn={isSignedIn}
          userId={sessionUserId}
        />
      <BottomSheetModalProvider>
        <AnimatedSplashOverlay />
        <UploadTaskProvider key={sessionUserId ?? 'signed-out'}>
          <View style={styles.root}>
            {authReady && isSignedIn ? (
            <Tabs
            screenOptions={{
              headerShown: false,
              tabBarShowLabel: false,
              tabBarActiveTintColor: PANDAN,
              tabBarInactiveTintColor: MUTED_ICON,
              tabBarStyle,
            }}>
            <Tabs.Screen
              name="index"
              options={{
                title: t('home'),
                tabBarIcon: ({ color }) => (
                  <SymbolView
                    name={{ ios: 'house.fill', android: 'home', web: 'home' }}
                    tintColor={color}
                    size={24}
                  />
                ),
              }}
            />
            <Tabs.Screen
              name="camera"
              options={{
                title: t('camera'),
                tabBarButton: (props) => (
                  <CameraFab
                    onPress={openAddMealSheet}
                    accessibilityLabel={t('addMeal')}
                    accessibilityState={props.accessibilityState}
                  />
                ),
                tabBarStyle: { display: 'none' },
              }}
            />
            <Tabs.Screen
              name="settings"
              options={{
                title: t('settings'),
                tabBarIcon: ({ color }) => (
                  <SymbolView
                    name={{ ios: 'gearshape.fill', android: 'settings', web: 'settings' }}
                    tintColor={color}
                    size={24}
                  />
                ),
              }}
            />
            <Tabs.Screen
              name="login"
              options={{
                href: null,
                headerShown: false,
                tabBarStyle: { display: 'none' },
              }}
            />
          </Tabs>
            ) : (
              <View style={[styles.root, styles.authHold]} />
            )}
          </View>
          {isSignedIn ? <AddMealSheet sheetRef={addMealSheetRef} /> : null}
        </UploadTaskProvider>
        <Modal
          visible={authReady && !isSignedIn}
          animationType="fade"
          presentationStyle="fullScreen"
          statusBarTranslucent
          onRequestClose={() => {}}>
          <LoginScreen onContinue={handleLoginContinue} />
        </Modal>
      </BottomSheetModalProvider>
      </PostHogProvider>
    </GestureHandlerRootView>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  authHold: {
    backgroundColor: WARM_BEIGE,
  },
  fabWrap: {
    top: -18,
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  fab: {
    width: 64,
    height: 64,
    borderRadius: 32,
    backgroundColor: PANDAN,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#1C1C1A',
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.18,
    shadowRadius: 12,
    elevation: 8,
  },
  fabSelected: {
    transform: [{ scale: 1.04 }],
  },
  fabDisabled: {
    backgroundColor: MUTED_ICON,
    shadowOpacity: 0,
    elevation: 0,
  },
});
