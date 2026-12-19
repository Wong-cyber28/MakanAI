import {
    BottomSheetBackdrop,
    BottomSheetModal,
    BottomSheetScrollView,
    type BottomSheetBackdropProps,
} from '@gorhom/bottom-sheet';
import DateTimePicker, {
    type DateTimePickerEvent,
} from '@react-native-community/datetimepicker';
import { Image } from 'expo-image';
import { useFocusEffect, useRouter } from 'expo-router';
import * as Sharing from 'expo-sharing';
import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import {
    Alert,
    BackHandler,
    Platform,
    Pressable,
    SectionList,
    StyleSheet,
    Text,
    View,
    type ImageStyle,
    type StyleProp,
    type ViewStyle,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import ViewShot, { type ViewShotRef } from 'react-native-view-shot';

import { PANDAN, WARM_BEIGE } from '@/constants/brand';
import { useUploadTask, removeMealImage } from '@/context/UploadTaskContext';
import { EditMealForm, type EditableMealValues } from '@/components/edit-meal-form';
import { WebDateOverlay } from '@/components/web-date-overlay';
import { DEFAULT_NUTRITION_TARGETS, loadNutritionTargets } from '@/lib/nutrition-targets';
import { requestFixMeal } from '@/lib/pending-meal-photo';
import { getCurrentUserId } from '@/lib/session-user';
import i18n, { getDateLocale } from '@/locales/i18n';
import type { MealIngredient, MealLog } from '../../types/supabase';
import { supabase } from '../lib/supabase';


const CARD_SHADOW = {
  shadowColor: '#1C1916',
  shadowOffset: { width: 0, height: 8 },
  shadowOpacity: 0.05,
  shadowRadius: 18,
  elevation: 2,
} as const;

function startOfLocalDay(date: Date) {
  const next = new Date(date);
  next.setHours(0, 0, 0, 0);
  return next;
}

function getDayBounds(date: Date) {
  const start = startOfLocalDay(date);
  const next = new Date(start);
  next.setDate(next.getDate() + 1);
  return { start: start.toISOString(), end: next.toISOString() };
}

function shiftDay(date: Date, delta: number) {
  const next = startOfLocalDay(date);
  next.setDate(next.getDate() + delta);
  return next;
}

function isSameLocalDay(a: Date, b: Date) {
  return localDayStamp(a) === localDayStamp(b);
}

function formatHomeDateLabel(date: Date) {
  const today = startOfLocalDay(new Date());
  if (isSameLocalDay(date, today)) {
    return i18n.t('today');
  }
  if (isSameLocalDay(date, shiftDay(today, -1))) {
    return i18n.t('yesterday');
  }
  return date.toLocaleDateString(getDateLocale(), { month: 'short', day: 'numeric' });
}

function localDayStamp(date: Date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function dateKeyFromCreatedAt(iso?: string | null) {
  if (!iso) {
    return localDayStamp(new Date());
  }

  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return localDayStamp(new Date());
  }

  return localDayStamp(date);
}

function formatSectionTitle(dayKey: string) {
  const today = localDayStamp(new Date());
  const yesterdayDate = new Date();
  yesterdayDate.setDate(yesterdayDate.getDate() - 1);
  const yesterday = localDayStamp(yesterdayDate);

  if (dayKey === today) {
    return i18n.t('today');
  }
  if (dayKey === yesterday) {
    return i18n.t('yesterday');
  }

  const parts = dayKey.split('-');
  const year = Number(parts[0]);
  const month = Number(parts[1]);
  const day = Number(parts[2]);
  if (!year || !month || !day) {
    return dayKey;
  }

  return new Date(year, month - 1, day).toLocaleDateString(getDateLocale(), {
    month: 'short',
    day: 'numeric',
  });
}

function groupByDate(meals: MealLog[]): { title: string; data: MealLog[] }[] {
  const groups = new Map<string, MealLog[]>();

  for (const meal of meals) {
    const key = dateKeyFromCreatedAt(meal.created_at);
    const bucket = groups.get(key) ?? [];
    bucket.push(meal);
    groups.set(key, bucket);
  }

  return Array.from(groups.entries()).map(([key, data]) => ({
    title: formatSectionTitle(key),
    data,
  }));
}

function padTime(value: number) {
  return String(value).padStart(2, '0');
}

function formatLogTime(iso?: string | null): string {
  if (!iso) {
    return '';
  }

  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return '';
  }

  let hours = date.getHours();
  const suffix = hours >= 12 ? 'PM' : 'AM';
  hours = hours % 12;
  if (hours === 0) {
    hours = 12;
  }

  return `${padTime(hours)}:${padTime(date.getMinutes())} ${suffix}`;
}

function formatGrams(value: number): string {
  if (!Number.isFinite(value)) {
    return '0';
  }
  return Number.isInteger(value) ? String(Math.round(value)) : value.toFixed(1);
}

function progressRatio(current: number, target: number) {
  if (target <= 0) {
    return 0;
  }
  return Math.min(Math.max(current, 0) / target, 1);
}

function readMacros(macros: MealLog['macros'] | string | null | undefined) {
  try {
    const parsed =
      typeof macros === 'string'
        ? (JSON.parse(macros) as MealLog['macros'])
        : macros;

    return {
      protein: Number(parsed?.protein) || 0,
      carbs: Number(parsed?.carbs) || 0,
      fat: Number(parsed?.fat) || 0,
    };
  } catch {
    return { protein: 0, carbs: 0, fat: 0 };
  }
}

function readIngredients(meal: MealLog | null | undefined): MealIngredient[] {
  if (!meal) {
    return [];
  }

  const fromColumn = parseIngredientList(meal.ingredients);
  if (fromColumn.length > 0) {
    return fromColumn;
  }

  try {
    const macros =
      typeof meal.macros === 'string'
        ? (JSON.parse(meal.macros) as { ingredients?: unknown })
        : (meal.macros as { ingredients?: unknown } | null | undefined);
    return parseIngredientList(macros?.ingredients);
  } catch {
    return [];
  }
}

function parseIngredientList(value: unknown): MealIngredient[] {
  try {
    const raw = typeof value === 'string' ? JSON.parse(value) : value;
    if (!Array.isArray(raw)) {
      return [];
    }

    const items: MealIngredient[] = [];
    for (const entry of raw) {
      if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
        continue;
      }

      const row = entry as { name?: unknown; calories?: unknown };
      const name = typeof row.name === 'string' ? row.name.trim() : '';
      if (!name) {
        continue;
      }

      const calories = Number(row.calories);
      items.push({
        name,
        calories: Number.isFinite(calories) ? Math.max(0, Math.round(calories)) : 0,
      });
    }

    return items;
  } catch {
    return [];
  }
}

function totalsFromMeals(rows: MealLog[]) {
  return {
    calories: rows.reduce((sum, row) => sum + (Number(row.total_calories) || 0), 0),
    protein: rows.reduce((sum, row) => sum + readMacros(row.macros).protein, 0),
    carbs: rows.reduce((sum, row) => sum + readMacros(row.macros).carbs, 0),
    fat: rows.reduce((sum, row) => sum + readMacros(row.macros).fat, 0),
  };
}

const MEAL_COLUMNS =
  'id, dish_name, total_calories, macros, ingredients, extra_note, image_url, created_at';
const MEAL_COLUMNS_NO_NOTE =
  'id, dish_name, total_calories, macros, ingredients, image_url, created_at';
const MEAL_COLUMNS_FALLBACK = 'id, dish_name, total_calories, macros, image_url, created_at';

function missingColumn(
  error: { message?: string; details?: string; hint?: string } | null,
  column: string
) {
  if (!error) {
    return false;
  }
  return new RegExp(column, 'i').test(`${error.message ?? ''} ${error.details ?? ''} ${error.hint ?? ''}`);
}

function isJwtClockError(error: { message?: string; code?: string; details?: string } | null) {
  if (!error) {
    return false;
  }
  return /PGRST303|JWT issued at future/i.test(
    `${error.message ?? ''} ${error.code ?? ''} ${error.details ?? ''}`
  );
}

function readExtraNote(meal: MealLog | null | undefined): string {
  if (!meal) {
    return '';
  }

  if (typeof meal.extra_note === 'string' && meal.extra_note.trim()) {
    return meal.extra_note.trim();
  }

  try {
    const macros =
      typeof meal.macros === 'string'
        ? (JSON.parse(meal.macros) as { extra_note?: unknown; note?: unknown })
        : (meal.macros as { extra_note?: unknown; note?: unknown } | null | undefined);
    const fromMacros =
      (typeof macros?.extra_note === 'string' && macros.extra_note) ||
      (typeof macros?.note === 'string' && macros.note) ||
      '';
    return fromMacros.trim();
  } catch {
    return '';
  }
}

function mealPhotoUrl(value?: string | null) {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function RingProgress({
  progress,
  size,
  color,
  trackColor,
  tickCount,
  tickWidth,
  tickHeight,
  children,
}: {
  progress: number;
  size: number;
  color: string;
  trackColor: string;
  tickCount: number;
  tickWidth: number;
  tickHeight: number;
  children?: ReactNode;
}) {
  const filled = Math.round(progressRatio(progress, 1) * tickCount);

  return (
    <View style={[styles.ringWrap, { width: size, height: size }]}>
      {Array.from({ length: tickCount }, (_, index) => (
        <View
          key={index}
          pointerEvents="none"
          style={[
            styles.ringTickSlot,
            {
              width: size,
              height: size,
              transform: [{ rotate: `${(index / tickCount) * 360}deg` }],
            },
          ]}>
          <View
            style={{
              width: tickWidth,
              height: tickHeight,
              borderRadius: tickWidth,
              backgroundColor: index < filled ? color : trackColor,
            }}
          />
        </View>
      ))}
      <View style={styles.ringCenter}>{children}</View>
    </View>
  );
}

function MealPhoto({
  uri,
  imageStyle,
  fallbackStyle,
}: {
  uri: string | null;
  imageStyle: StyleProp<ImageStyle>;
  fallbackStyle: StyleProp<ViewStyle>;
}) {
  const [failed, setFailed] = useState(false);

  if (!uri || failed) {
    return <View style={fallbackStyle} />;
  }

  return (
    <Image
      source={{ uri }}
      style={imageStyle}
      contentFit="cover"
      transition={200}
      onError={() => setFailed(true)}
    />
  );
}

function MacroMiniCard({
  grams,
  targetGrams,
  label,
  icon,
  progress,
  color,
}: {
  grams: number;
  targetGrams: number;
  label: string;
  icon: string;
  progress: number;
  color: string;
}) {
  return (
    <View style={styles.macroCard}>
      <View style={styles.macroValueRow}>
        <Text style={styles.macroGrams}>{Math.round(grams)}</Text>
        <Text style={styles.macroTarget}> / {Math.round(targetGrams)}g</Text>
      </View>
      <Text style={styles.macroName}>{label}</Text>
      <View style={styles.macroRingSlot}>
        <RingProgress
          progress={progress}
          size={44}
          color={color}
          trackColor="#EFEAE3"
          tickCount={24}
          tickWidth={2.5}
          tickHeight={5}>
          <Text style={styles.macroRingIcon}>{icon}</Text>
        </RingProgress>
      </View>
    </View>
  );
}

export default function HomeScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const [recordedDays, setRecordedDays] = useState(0);
  const [todayCalories, setTodayCalories] = useState(0);
  const [todayProtein, setTodayProtein] = useState(0);
  const [todayCarbs, setTodayCarbs] = useState(0);
  const [todayFat, setTodayFat] = useState(0);
  const [meals, setMeals] = useState<MealLog[]>([]);
  const [targets, setTargets] = useState(DEFAULT_NUTRITION_TARGETS);
  const [selectedMeal, setSelectedMeal] = useState<MealLog | null>(null);
  const [selectedDate, setSelectedDate] = useState(() => startOfLocalDay(new Date()));
  const [showDatePicker, setShowDatePicker] = useState(false);
  const [isFetching, setIsFetching] = useState(true);
  const [fetchError, setFetchError] = useState(false);
  const [isEditingMeal, setIsEditingMeal] = useState(false);
  const [isSavingMeal, setIsSavingMeal] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const mealSheetRef = useRef<BottomSheetModal>(null);
  const viewShotRef = useRef<ViewShotRef>(null);
  const wasProcessingRef = useRef(false);
  const { isProcessing, processProgress, processingImage } = useUploadTask();
  const snapPoints = useMemo(() => ['50%', '90%'], []);

  const handleSheetChange = useCallback((index: number) => {
    if (index === -1) {
      setSelectedMeal(null);
      setIsEditingMeal(false);
    }
  }, []);

  const renderBackdrop = useCallback(
    (props: BottomSheetBackdropProps) => (
      <BottomSheetBackdrop
        {...props}
        appearsOnIndex={0}
        disappearsOnIndex={-1}
        opacity={0.4}
        pressBehavior="close"
      />
    ),
    []
  );

  const openMealDetails = useCallback((meal: MealLog) => {
    setSelectedMeal(meal);
    setIsEditingMeal(false);
    requestAnimationFrame(() => {
      mealSheetRef.current?.present();
    });
  }, []);

  const handleFixResults = useCallback(() => {
    if (isProcessing || !selectedMeal?.id) {
      return;
    }

    const imageUrl = mealPhotoUrl(selectedMeal.image_url);
    if (!imageUrl) {
      Alert.alert(t('captureFailed'), t('captureFailedHint'));
      return;
    }

    requestFixMeal({
      mealId: selectedMeal.id,
      imageUrl,
      extraNote: readExtraNote(selectedMeal),
    });
    mealSheetRef.current?.dismiss();
    router.push('/camera');
  }, [isProcessing, router, selectedMeal, t]);

  const handleDeleteMeal = useCallback(() => {
    if (!selectedMeal?.id) {
      return;
    }

    Alert.alert(t('deleteMeal'), t('deleteMealConfirm'), [
      { text: t('cancel'), style: 'cancel' },
      {
        text: t('delete'),
        style: 'destructive',
        onPress: () => {
          void (async () => {
            try {
              const userId = await getCurrentUserId();
              if (!userId) {
                throw new Error('Not signed in');
              }

              const { error } = await supabase
                .from('meal_logs')
                .delete()
                .eq('id', selectedMeal.id)
                .eq('user_id', userId);

              if (error) {
                throw error;
              }

              const remaining = meals.filter((meal) => meal.id !== selectedMeal.id);
              const totals = totalsFromMeals(remaining);
              setMeals(remaining);
              setTodayCalories(totals.calories);
              setTodayProtein(totals.protein);
              setTodayCarbs(totals.carbs);
              setTodayFat(totals.fat);
              if (remaining.length === 0) {
                setRecordedDays((current) => Math.max(0, current - 1));
              }
              mealSheetRef.current?.dismiss();
              setSelectedMeal(null);
              setIsEditingMeal(false);

              try {
                await removeMealImage(selectedMeal.image_url);
              } catch (storageError) {
                console.warn('删除餐食图片失败', storageError);
              }
            } catch (error) {
              console.error('删除餐食失败', error);
              Alert.alert(t('deleteMeal'), t('deleteMealFailed'));
            }
          })();
        },
      },
    ]);
  }, [meals, selectedMeal, t]);

  const handleRetryFetch = useCallback(() => {
    setIsFetching(true);
    setFetchError(false);
    setRefreshKey((current) => current + 1);
  }, []);

  const handleSaveMeal = useCallback(
    async (values: EditableMealValues) => {
      if (!selectedMeal?.id || isSavingMeal) {
        return;
      }

      setIsSavingMeal(true);
      try {
        const userId = await getCurrentUserId();
        if (!userId) {
          throw new Error('Not signed in');
        }

        const previousMacros =
          typeof selectedMeal.macros === 'string'
            ? (() => {
                try {
                  return JSON.parse(selectedMeal.macros) as Record<string, unknown>;
                } catch {
                  return {};
                }
              })()
            : ((selectedMeal.macros as Record<string, unknown> | null | undefined) ?? {});

        const row = {
          dish_name: values.dish_name,
          total_calories: values.total_calories,
          macros: {
            ...(previousMacros && typeof previousMacros === 'object' ? previousMacros : {}),
            protein: values.macros.protein,
            carbs: values.macros.carbs,
            fat: values.macros.fat,
            ingredients: values.ingredients,
          },
          ingredients: values.ingredients,
        };

        let { error } = await supabase
          .from('meal_logs')
          .update(row)
          .eq('id', selectedMeal.id)
          .eq('user_id', userId);

        if (missingColumn(error, 'ingredients')) {
          const { ingredients: _ignored, ...withoutIngredients } = row;
          const fallback = await supabase
            .from('meal_logs')
            .update(withoutIngredients)
            .eq('id', selectedMeal.id)
            .eq('user_id', userId);
          error = fallback.error;
        }

        if (error) {
          throw error;
        }

        const updated: MealLog = {
          ...selectedMeal,
          ...row,
        };
        const nextMeals = meals.map((meal) => (meal.id === selectedMeal.id ? updated : meal));
        const totals = totalsFromMeals(nextMeals);
        setMeals(nextMeals);
        setTodayCalories(totals.calories);
        setTodayProtein(totals.protein);
        setTodayCarbs(totals.carbs);
        setTodayFat(totals.fat);
        setSelectedMeal(updated);
        setIsEditingMeal(false);
      } catch (error) {
        console.error('保存餐食失败', error);
        Alert.alert(t('edit'), t('saveFailed'));
      } finally {
        setIsSavingMeal(false);
      }
    },
    [isSavingMeal, meals, selectedMeal, t]
  );

  const handleShareMeal = useCallback(async () => {
    try {
      const capture = viewShotRef.current?.capture;
      if (!capture) {
        return;
      }

      const uri = await capture();
      const canShare = await Sharing.isAvailableAsync();
      if (!canShare) {
        Alert.alert(t('shareUnavailable'), t('shareUnavailable'));
        return;
      }

      await Sharing.shareAsync(uri, {
        dialogTitle: t('share'),
        mimeType: 'image/jpeg',
        UTI: 'public.jpeg',
      });
    } catch (error) {
      console.error('分享失败', error);
      Alert.alert(t('shareFailed'), t('shareFailed'));
    }
  }, [t]);

  const commitSelectedDate = useCallback((next: Date) => {
    const today = startOfLocalDay(new Date());
    const clamped = startOfLocalDay(next) > today ? today : startOfLocalDay(next);
    setIsFetching(true);
    setSelectedDate(clamped);
  }, []);

  const goToPreviousDay = useCallback(() => {
    commitSelectedDate(shiftDay(selectedDate, -1));
  }, [commitSelectedDate, selectedDate]);

  const goToNextDay = useCallback(() => {
    if (isSameLocalDay(selectedDate, new Date())) {
      return;
    }
    commitSelectedDate(shiftDay(selectedDate, 1));
  }, [commitSelectedDate, selectedDate]);

  const openDatePicker = useCallback(() => {
    setShowDatePicker(true);
  }, []);

  const handleHomeDateChange = useCallback(
    (event: DateTimePickerEvent, nextDate?: Date) => {
      if (event.type === 'dismissed') {
        setShowDatePicker(false);
        return;
      }

      if (nextDate) {
        commitSelectedDate(nextDate);
      }

      if (Platform.OS === 'android' && event.type === 'set') {
        setShowDatePicker(false);
      }
    },
    [commitSelectedDate]
  );

  useEffect(() => {
    if (wasProcessingRef.current && !isProcessing) {
      setRefreshKey((current) => current + 1);
    }
    wasProcessingRef.current = isProcessing;
  }, [isProcessing]);

  useFocusEffect(
    useCallback(() => {
      if (Platform.OS !== 'android') {
        return;
      }

      const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
        if (!selectedMeal) {
          return false;
        }
        mealSheetRef.current?.dismiss();
        return true;
      });

      return () => {
        subscription.remove();
      };
    }, [selectedMeal])
  );

  useFocusEffect(
    useCallback(() => {
      let ignore = false;
      setIsFetching(true);

      void (async () => {
        const { start, end } = getDayBounds(selectedDate);
        const nextTargets = await loadNutritionTargets();
        if (ignore) {
          return;
        }
        setTargets(nextTargets);

        const userId = await getCurrentUserId();
        if (!userId) {
          setTodayCalories(0);
          setTodayProtein(0);
          setTodayCarbs(0);
          setTodayFat(0);
          setMeals([]);
          setRecordedDays(0);
          setFetchError(false);
          if (!ignore) {
            setIsFetching(false);
          }
          return;
        }

        let [dayResult, daysResult] = await Promise.all([
          supabase
            .from('meal_logs')
            .select(MEAL_COLUMNS)
            .eq('user_id', userId)
            .gte('created_at', start)
            .lt('created_at', end)
            .order('created_at', { ascending: false }),
          supabase.from('meal_logs').select('created_at').eq('user_id', userId),
        ]);

        if (ignore) {
          return;
        }

        const retryDay = isJwtClockError(dayResult.error);
        const retryDays = isJwtClockError(daysResult.error);
        if (retryDay || retryDays) {
          await supabase.auth.refreshSession();
          if (ignore) {
            return;
          }
          if (retryDay) {
            dayResult = await supabase
              .from('meal_logs')
              .select(MEAL_COLUMNS)
              .eq('user_id', userId)
              .gte('created_at', start)
              .lt('created_at', end)
              .order('created_at', { ascending: false });
          }
          if (retryDays) {
            daysResult = await supabase.from('meal_logs').select('created_at').eq('user_id', userId);
          }
          if (ignore) {
            return;
          }
        }

          const dayRows =
          dayResult.error && missingColumn(dayResult.error, 'extra_note')
            ? await supabase
                .from('meal_logs')
                .select(MEAL_COLUMNS_NO_NOTE)
                .eq('user_id', userId)
                .gte('created_at', start)
                .lt('created_at', end)
                .order('created_at', { ascending: false })
            : dayResult.error && missingColumn(dayResult.error, 'ingredients')
            ? await supabase
                .from('meal_logs')
                .select(MEAL_COLUMNS_FALLBACK)
                .eq('user_id', userId)
                .gte('created_at', start)
                .lt('created_at', end)
                .order('created_at', { ascending: false })
            : dayResult;

        if (ignore) {
          return;
        }

        if (dayRows.error) {
          console.error('读取当日餐食失败', dayRows.error);
          setFetchError(true);
        } else {
          const rows = (dayRows.data ?? []) as MealLog[];
          const totals = totalsFromMeals(rows);
          setTodayCalories(totals.calories);
          setTodayProtein(totals.protein);
          setTodayCarbs(totals.carbs);
          setTodayFat(totals.fat);
          setMeals(rows);
          setFetchError(false);
        }

        if (daysResult.error) {
          console.error('读取记录天数失败', daysResult.error);
        } else {
          const days = new Set(
            (daysResult.data ?? []).map((row) => dateKeyFromCreatedAt(String(row.created_at)))
          );
          setRecordedDays(days.size);
        }

        if (!ignore) {
          setIsFetching(false);
        }
      })();

      return () => {
        ignore = true;
      };
    }, [refreshKey, selectedDate])
  );

  const selectedMacros = selectedMeal ? readMacros(selectedMeal.macros) : null;
  const selectedCalories = selectedMeal
    ? Math.round(Number(selectedMeal.total_calories) || 0)
    : 0;
  const selectedIngredients = readIngredients(selectedMeal);
  const selectedNote = readExtraNote(selectedMeal);
  const mealSections = useMemo(() => groupByDate(meals), [meals, t]);
  const viewingToday = isSameLocalDay(selectedDate, new Date());
  const canGoForward = !viewingToday;

  return (
    <View style={styles.screen}>
      <StatusBar style="dark" />
      <SectionList
        style={styles.list}
        sections={isFetching ? [] : mealSections}
        keyExtractor={(item, index) => item.id ?? `${item.created_at}-${index}`}
        contentContainerStyle={[
          styles.listContent,
          {
            paddingTop: insets.top + 16,
            paddingBottom: 32,
            flexGrow: 1,
          },
        ]}
        showsVerticalScrollIndicator={false}
        stickySectionHeadersEnabled={false}
        ListHeaderComponent={
          <View>
            <View style={styles.dateNav}>
              <Pressable
                onPress={goToPreviousDay}
                hitSlop={12}
                style={({ pressed }) => [styles.dateNavArrow, pressed && styles.pressed]}>
                <Text style={styles.dateNavArrowText}>‹</Text>
              </Pressable>
              <Pressable
                onPress={openDatePicker}
                style={({ pressed }) => [styles.dateNavCenter, pressed && styles.pressed]}>
                <Text style={styles.dateNavLabel}>{formatHomeDateLabel(selectedDate)}</Text>
              </Pressable>
              <Pressable
                disabled={!canGoForward}
                onPress={goToNextDay}
                hitSlop={12}
                style={({ pressed }) => [styles.dateNavArrow, pressed && styles.pressed]}>
                <Text style={[styles.dateNavArrowText, !canGoForward && styles.dateNavArrowMuted]}>
                  ›
                </Text>
              </Pressable>
            </View>
            <Text style={styles.daysLabel}>{t('recordedDays', { count: recordedDays })}</Text>

            <View style={styles.calorieCard}>
              <View style={styles.calorieCopy}>
                <Text style={styles.calorieValue}>{Math.round(todayCalories)}</Text>
                <Text style={styles.calorieTarget}>/ {Math.round(targets.calories)} kcal</Text>
                <Text style={styles.calorieEstimate}>{t('estimate')}</Text>
              </View>
              <RingProgress
                progress={progressRatio(todayCalories, targets.calories)}
                size={96}
                color={PANDAN}
                trackColor="#E8E2D8"
                tickCount={40}
                tickWidth={3}
                tickHeight={8}>
                <Text style={styles.calorieRingIcon}>🔥</Text>
              </RingProgress>
            </View>

            <View style={styles.macroGrid}>
              <MacroMiniCard
                grams={todayProtein}
                targetGrams={targets.protein}
                label={t('protein')}
                icon="🍖"
                progress={progressRatio(todayProtein, targets.protein)}
                color="#6E7F73"
              />
              <MacroMiniCard
                grams={todayCarbs}
                targetGrams={targets.carbs}
                label={t('carbs')}
                icon="🌾"
                progress={progressRatio(todayCarbs, targets.carbs)}
                color="#C4A574"
              />
              <MacroMiniCard
                grams={todayFat}
                targetGrams={targets.fat}
                label={t('fats')}
                icon="🥑"
                progress={progressRatio(todayFat, targets.fat)}
                color="#8FA08A"
              />
            </View>

            <View style={styles.sectionHeader}>
              <Text style={styles.sectionTitle}>
                {viewingToday ? `${t('recentMeals')} ` : `${formatHomeDateLabel(selectedDate)} `}
              </Text>
              <Text style={styles.sectionTitleMuted}>
                {viewingToday ? t('recentlyUploaded') : t('thisDay')}
              </Text>
            </View>

            {fetchError && !isFetching && meals.length > 0 ? (
              <View style={styles.loadErrorCard}>
                <Text style={styles.loadErrorText}>{t('couldntLoadMeals')}</Text>
                <Pressable
                  onPress={handleRetryFetch}
                  hitSlop={8}
                  style={({ pressed }) => pressed && styles.pressed}>
                  <Text style={styles.loadErrorRetry}>{t('retry')}</Text>
                </Pressable>
              </View>
            ) : null}

            {viewingToday && isProcessing ? (
              <View style={styles.processingCard}>
                <View style={styles.processingPhotoWrap}>
                  {processingImage ? (
                    <Image
                      source={{ uri: processingImage }}
                      style={styles.processingPhoto}
                      contentFit="cover"
                    />
                  ) : (
                    <View style={styles.processingPhotoFallback} />
                  )}
                  <View style={styles.processingPhotoMask} />
                </View>

                <View style={styles.processingBody}>
                  <Text style={styles.processingTitle}>{t('analyzingMeal')}</Text>
                  <View style={styles.processingTrack}>
                    <View
                      style={[
                        styles.processingFill,
                        { width: `${Math.min(Math.max(processProgress, 0), 100)}%` },
                      ]}
                    />
                  </View>
                  <Text style={styles.processingPercent}>{Math.round(processProgress)}%</Text>
                </View>
              </View>
            ) : null}
          </View>
        }
        renderSectionHeader={({ section }) => (
          <Text style={styles.dateHeader}>{section.title}</Text>
        )}
        renderItem={({ item }) => {
          const macros = readMacros(item.macros);

          return (
            <Pressable
              onPress={() => openMealDetails(item)}
              style={({ pressed }) => [styles.mealCard, pressed && styles.pressed]}>
              <View style={styles.mealPhotoWrap}>
                <MealPhoto
                  uri={mealPhotoUrl(item.image_url)}
                  imageStyle={styles.mealPhoto}
                  fallbackStyle={styles.mealPhotoFallback}
                />
              </View>

              <View style={styles.mealBody}>
                <View style={styles.mealTopRow}>
                  <Text style={styles.mealName} numberOfLines={1}>
                    {item.dish_name}
                  </Text>
                  <Text style={styles.mealTime}>{formatLogTime(item.created_at)}</Text>
                </View>

                <View style={styles.mealCalorieRow}>
                  <Text style={styles.mealCalorieIcon}>🔥</Text>
                  <Text style={styles.mealCalories}>
                    {Math.round(Number(item.total_calories) || 0)}
                  </Text>
                </View>

                <View style={styles.mealMacroRow}>
                  <Text style={styles.mealMacroChip}>🍖 {formatGrams(macros.protein)}g</Text>
                  <Text style={styles.mealMacroChip}>🌾 {formatGrams(macros.carbs)}g</Text>
                  <Text style={styles.mealMacroChip}>🥑 {formatGrams(macros.fat)}g</Text>
                </View>
              </View>
            </Pressable>
          );
        }}
        ListEmptyComponent={
          isFetching ? (
            <View>
              {[0, 1, 2].map((slot) => (
                <View key={slot} style={styles.mealCard}>
                  <View style={[styles.mealPhotoWrap, styles.skeletonBlock]} />
                  <View style={styles.skeletonCopy}>
                    <View style={styles.skeletonLineWide} />
                    <View style={styles.skeletonLine} />
                    <View style={styles.skeletonChips} />
                  </View>
                </View>
              ))}
            </View>
          ) : fetchError ? (
            <View style={styles.emptyWrap}>
              <View style={styles.emptyCard}>
                <Text style={styles.emptyText}>{t('couldntLoadMeals')}</Text>
                <Pressable
                  onPress={handleRetryFetch}
                  style={({ pressed }) => [styles.retryButton, pressed && styles.pressed]}>
                  <Text style={styles.retryButtonText}>{t('retry')}</Text>
                </Pressable>
              </View>
            </View>
          ) : viewingToday && isProcessing ? null : (
            <View style={styles.emptyWrap}>
              <View style={styles.emptyCard}>
                <Text style={styles.emptyIcon}>🍽️</Text>
                <Text style={styles.emptyText}>
                  {t('noMealsLogged')}
                </Text>
              </View>
            </View>
          )
        }
      />

      <BottomSheetModal
        ref={mealSheetRef}
        snapPoints={snapPoints}
        enableDynamicSizing={false}
        enablePanDownToClose
        bottomInset={insets.bottom}
        onChange={handleSheetChange}
        onDismiss={() => {
          setSelectedMeal(null);
          setIsEditingMeal(false);
        }}
        backdropComponent={renderBackdrop}
        backgroundStyle={styles.sheetBackground}
        handleIndicatorStyle={styles.sheetHandle}>
        <BottomSheetScrollView
          contentContainerStyle={[
            styles.sheetScrollContent,
            { paddingBottom: 24 },
          ]}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}>
          {selectedMeal && selectedMacros ? (
            <>
              {/* @ts-ignore */}
              <ViewShot
                ref={viewShotRef}
                // @ts-ignore
                collapsable={false}
                options={{ format: 'jpg', quality: 0.9 }}
                style={styles.shareCard}>
                <View style={styles.shareCardPhotoWrap}>
                  <MealPhoto
                    uri={mealPhotoUrl(selectedMeal.image_url)}
                    imageStyle={styles.sheetPhoto}
                    fallbackStyle={styles.sheetPhotoFallback}
                  />
                </View>

                {isEditingMeal ? null : (
                <View style={styles.shareCardBody}>
                  <Text style={styles.sheetTitle}>{selectedMeal.dish_name}</Text>
                  <Text style={styles.sheetTime}>{formatLogTime(selectedMeal.created_at)}</Text>

                  <View style={styles.sheetCapsuleRow}>
                    <View style={styles.sheetCapsule}>
                      <Text style={styles.sheetCapsuleText}>
                        🍖 {formatGrams(selectedMacros.protein)}g
                      </Text>
                    </View>
                    <View style={styles.sheetCapsule}>
                      <Text style={styles.sheetCapsuleText}>
                        🌾 {formatGrams(selectedMacros.carbs)}g
                      </Text>
                    </View>
                    <View style={styles.sheetCapsule}>
                      <Text style={styles.sheetCapsuleText}>
                        🥑 {formatGrams(selectedMacros.fat)}g
                      </Text>
                    </View>
                    <View style={styles.sheetCapsule}>
                      <Text style={styles.sheetCapsuleText}>🔥 {selectedCalories}</Text>
                    </View>
                  </View>

                  <Text style={styles.shareWatermark}>{t('recordedWithMakanAI')}</Text>
                </View>
                )}
              </ViewShot>

              <View style={styles.sheetBody}>
                {isEditingMeal ? (
                  <EditMealForm
                    key={selectedMeal.id}
                    initialName={selectedMeal.dish_name}
                    initialCalories={selectedCalories}
                    initialProtein={selectedMacros.protein}
                    initialCarbs={selectedMacros.carbs}
                    initialFat={selectedMacros.fat}
                    initialIngredients={selectedIngredients}
                    isSaving={isSavingMeal}
                    onCancel={() => setIsEditingMeal(false)}
                    onSave={(values) => {
                      void handleSaveMeal(values);
                    }}
                  />
                ) : (
                <>
                {selectedNote ? (
                  <View style={styles.noteBlock}>
                    <Text style={styles.noteHeading}>{t('yourNote')}</Text>
                    <Text style={styles.noteBody}>{selectedNote}</Text>
                  </View>
                ) : null}

                {selectedIngredients.length > 0 ? (
                  <>
                    <Text style={styles.ingredientsHeading}>{t('ingredients')}</Text>
                    <View style={styles.ingredientList}>
                      {selectedIngredients.map((ingredient, index) => (
                        <View
                          key={`${ingredient.name}-${index}`}
                          style={[
                            styles.ingredientRow,
                            index === selectedIngredients.length - 1 && styles.ingredientRowLast,
                          ]}>
                          <Text style={styles.ingredientName} numberOfLines={1}>
                            {ingredient.name}
                          </Text>
                          <Text style={styles.ingredientCalories}>{ingredient.calories} cal</Text>
                        </View>
                      ))}
                    </View>
                  </>
                ) : null}

                <Text style={styles.calorieEstimate}>{t('estimate')}</Text>
                <Pressable
                  onPress={() => setIsEditingMeal(true)}
                  style={({ pressed }) => [styles.secondaryButton, pressed && styles.pressed]}>
                  <Text style={styles.secondaryButtonText}>{t('edit')}</Text>
                </Pressable>
                <Pressable
                  onPress={handleFixResults}
                  disabled={isProcessing}
                  style={({ pressed }) => [
                    styles.secondaryButton,
                    isProcessing && styles.secondaryButtonDisabled,
                    pressed && !isProcessing && styles.pressed,
                  ]}>
                  <Text style={[styles.secondaryButtonText, isProcessing && styles.secondaryButtonTextDisabled]}>
                    {t('fixResults')}
                  </Text>
                </Pressable>
                <Pressable
                  onPress={() => {
                    void handleShareMeal();
                  }}
                  style={({ pressed }) => [styles.primaryButton, pressed && styles.pressed]}>
                  <Text style={styles.primaryButtonText}>📤 {t('share')}</Text>
                </Pressable>
                <Pressable
                  onPress={handleDeleteMeal}
                  style={({ pressed }) => [styles.deleteButton, pressed && styles.pressed]}>
                  <Text style={styles.deleteButtonText}>{t('deleteMeal')}</Text>
                </Pressable>
                </>
                )}
              </View>
            </>
          ) : null}
        </BottomSheetScrollView>
      </BottomSheetModal>

      {showDatePicker ? (
        Platform.OS === 'web' ? (
          <WebDateOverlay
            value={selectedDate}
            maximumDate={new Date()}
            doneLabel={t('done')}
            onChange={commitSelectedDate}
            onClose={() => setShowDatePicker(false)}
          />
        ) : Platform.OS === 'ios' ? (
          <View style={[styles.iosPickerSheet, { paddingBottom: Math.max(insets.bottom, 12) }]}>
            <View style={styles.iosPickerToolbar}>
              <Pressable onPress={() => setShowDatePicker(false)} hitSlop={12}>
                <Text style={styles.iosPickerDone}>{t('done')}</Text>
              </Pressable>
            </View>
            <DateTimePicker
              value={selectedDate}
              mode="date"
              display="spinner"
              maximumDate={new Date()}
              onChange={handleHomeDateChange}
            />
          </View>
        ) : (
          <DateTimePicker
            value={selectedDate}
            mode="date"
            display="spinner"
            maximumDate={new Date()}
            onChange={handleHomeDateChange}
          />
        )
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: WARM_BEIGE,
  },
  list: {
    flex: 1,
  },
  listContent: {
    paddingHorizontal: 20,
  },
  dateNav: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    paddingHorizontal: 10,
    paddingVertical: 8,
    marginBottom: 12,
    ...CARD_SHADOW,
  },
  dateNavArrow: {
    width: 40,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dateNavArrowText: {
    color: PANDAN,
    fontSize: 28,
    lineHeight: 30,
  },
  dateNavArrowMuted: {
    color: '#E4DDD4',
  },
  dateNavCenter: {
    flex: 1,
    alignItems: 'center',
    paddingVertical: 4,
  },
  dateNavLabel: {
    color: '#2C2A26',
    fontSize: 16,
    fontWeight: '600',
  },
  iosPickerSheet: {
    backgroundColor: '#FFFFFF',
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
  },
  iosPickerToolbar: {
    alignItems: 'flex-end',
    paddingHorizontal: 20,
    paddingTop: 10,
  },
  iosPickerDone: {
    color: PANDAN,
    fontSize: 16,
    fontWeight: '600',
  },
  daysLabel: {
    color: '#8A847A',
    fontSize: 13,
    fontWeight: '500',
    marginBottom: 14,
  },
  calorieCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 24,
    paddingVertical: 22,
    paddingHorizontal: 22,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 12,
    ...CARD_SHADOW,
  },
  calorieCopy: {
    flex: 1,
    paddingRight: 12,
  },
  calorieValue: {
    color: '#2C2A26',
    fontSize: 56,
    fontWeight: '300',
    letterSpacing: -2,
    lineHeight: 60,
  },
  calorieTarget: {
    color: '#9A958C',
    fontSize: 15,
    marginTop: 4,
  },
  calorieEstimate: {
    color: '#9A958C',
    fontSize: 12,
    marginTop: 2,
    marginBottom: 10,
  },
  calorieRingIcon: {
    fontSize: 22,
  },
  ringWrap: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  ringTickSlot: {
    position: 'absolute',
    alignItems: 'center',
  },
  ringCenter: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  macroGrid: {
    flexDirection: 'row',
    gap: 10,
    marginBottom: 28,
  },
  macroCard: {
    flex: 1,
    backgroundColor: '#FFFFFF',
    borderRadius: 24,
    paddingTop: 16,
    paddingBottom: 14,
    paddingHorizontal: 8,
    alignItems: 'center',
    ...CARD_SHADOW,
  },
  macroValueRow: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'center',
    flexWrap: 'wrap',
    maxWidth: '100%',
  },
  macroGrams: {
    color: '#2C2A26',
    fontSize: 22,
    fontWeight: '700',
    letterSpacing: -0.4,
  },
  macroTarget: {
    color: '#B0AAA2',
    fontSize: 11,
    fontWeight: '500',
  },
  macroName: {
    color: '#9A958C',
    fontSize: 11,
    marginTop: 2,
    marginBottom: 10,
  },
  macroRingSlot: {
    marginTop: 2,
  },
  macroRingIcon: {
    fontSize: 13,
  },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'baseline',
    flexWrap: 'wrap',
    marginBottom: 12,
  },
  sectionTitle: {
    color: '#2C2A26',
    fontSize: 20,
    fontWeight: '700',
  },
  sectionTitleMuted: {
    color: '#9A958C',
    fontSize: 15,
    fontWeight: '600',
  },
  dateHeader: {
    color: '#6B6560',
    fontSize: 14,
    fontWeight: '600',
    paddingTop: 18,
    paddingBottom: 10,
  },
  mealCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 24,
    padding: 12,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    marginBottom: 10,
    ...CARD_SHADOW,
  },
  processingCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 24,
    padding: 12,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    marginBottom: 10,
    ...CARD_SHADOW,
  },
  processingPhotoWrap: {
    width: 80,
    height: 80,
    borderRadius: 16,
    overflow: 'hidden',
    backgroundColor: '#EDE6DC',
  },
  processingPhoto: {
    width: 80,
    height: 80,
    opacity: 0.72,
  },
  processingPhotoFallback: {
    width: 80,
    height: 80,
    backgroundColor: '#EDE6DC',
  },
  processingPhotoMask: {
    ...StyleSheet.absoluteFill,
    backgroundColor: 'rgba(28, 24, 20, 0.38)',
  },
  processingBody: {
    flex: 1,
    minWidth: 0,
  },
  processingTitle: {
    color: '#2C2A26',
    fontSize: 15,
    fontWeight: '600',
    marginBottom: 10,
  },
  processingTrack: {
    height: 6,
    borderRadius: 999,
    backgroundColor: '#EFEAE3',
    overflow: 'hidden',
    marginBottom: 8,
  },
  processingFill: {
    height: '100%',
    borderRadius: 999,
    backgroundColor: PANDAN,
  },
  processingPercent: {
    color: '#9A958C',
    fontSize: 12,
  },
  mealPhotoWrap: {
    width: 80,
    height: 80,
    borderRadius: 16,
    overflow: 'hidden',
    backgroundColor: '#EDE6DC',
  },
  mealPhoto: {
    width: 80,
    height: 80,
  },
  mealPhotoFallback: {
    width: 80,
    height: 80,
    backgroundColor: '#EDE6DC',
  },
  skeletonBlock: {
    backgroundColor: '#EDE6DC',
  },
  skeletonCopy: {
    flex: 1,
    gap: 8,
  },
  skeletonLineWide: {
    height: 14,
    width: '72%',
    borderRadius: 8,
    backgroundColor: '#EDE6DC',
  },
  skeletonLine: {
    height: 12,
    width: '40%',
    borderRadius: 8,
    backgroundColor: '#EFEAE3',
  },
  skeletonChips: {
    height: 18,
    width: '88%',
    borderRadius: 8,
    backgroundColor: '#EFEAE3',
    marginTop: 4,
  },
  mealBody: {
    flex: 1,
    minWidth: 0,
  },
  mealTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginBottom: 6,
  },
  mealName: {
    flex: 1,
    color: '#2C2A26',
    fontSize: 16,
    fontWeight: '600',
  },
  mealTime: {
    color: '#9A958C',
    fontSize: 12,
  },
  mealCalorieRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    marginBottom: 8,
  },
  mealCalorieIcon: {
    fontSize: 12,
  },
  mealCalories: {
    color: '#2C2A26',
    fontSize: 15,
    fontWeight: '600',
  },
  mealMacroRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  mealMacroChip: {
    color: '#8A847A',
    fontSize: 11,
    backgroundColor: '#F6F1EA',
    overflow: 'hidden',
    borderRadius: 8,
    paddingHorizontal: 7,
    paddingVertical: 3,
  },
  emptyWrap: {
    flexGrow: 1,
    minHeight: 220,
    justifyContent: 'center',
  },
  emptyCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 24,
    paddingHorizontal: 28,
    paddingVertical: 32,
    alignItems: 'center',
    ...CARD_SHADOW,
  },
  emptyIcon: {
    fontSize: 36,
    marginBottom: 12,
    opacity: 0.72,
  },
  emptyText: {
    color: '#9A958C',
    fontSize: 15,
    lineHeight: 22,
    textAlign: 'center',
  },
  pressed: {
    opacity: 0.82,
  },
  sheetBackground: {
    backgroundColor: '#FFFFFF',
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
  },
  sheetHandle: {
    width: 40,
    backgroundColor: '#E4DDD4',
  },
  sheetScrollContent: {
    paddingBottom: 8,
    paddingTop: 4,
  },
  shareCard: {
    marginHorizontal: 16,
    backgroundColor: '#FFFFFF',
    borderRadius: 20,
    padding: 14,
    overflow: 'hidden',
  },
  shareCardPhotoWrap: {
    overflow: 'hidden',
    borderRadius: 16,
    backgroundColor: '#EDE6DC',
  },
  shareCardBody: {
    paddingTop: 16,
    paddingHorizontal: 4,
    paddingBottom: 6,
  },
  shareWatermark: {
    color: '#C4BEB5',
    fontSize: 11,
    letterSpacing: 0.2,
    marginTop: 8,
    textAlign: 'center',
  },
  sheetPhoto: {
    width: '100%',
    height: 188,
  },
  sheetPhotoFallback: {
    width: '100%',
    height: 188,
    backgroundColor: '#EDE6DC',
  },
  sheetBody: {
    paddingHorizontal: 20,
    paddingTop: 22,
  },
  sheetTime: {
    color: '#9A958C',
    fontSize: 13,
    marginBottom: 16,
  },
  sheetTitle: {
    color: '#2C2A26',
    fontSize: 26,
    fontWeight: '600',
    lineHeight: 32,
    marginBottom: 6,
  },
  sheetCapsuleRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginBottom: 14,
  },
  sheetCapsule: {
    backgroundColor: '#F6F1EA',
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  sheetCapsuleText: {
    color: '#6B6560',
    fontSize: 13,
    fontWeight: '500',
  },
  ingredientsHeading: {
    color: '#2C2A26',
    fontSize: 16,
    fontWeight: '600',
    marginBottom: 12,
  },
  ingredientList: {
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    marginBottom: 24,
    overflow: 'hidden',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: '#EDE6DC',
  },
  ingredientRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#F1ECE4',
  },
  ingredientRowLast: {
    borderBottomWidth: 0,
  },
  ingredientName: {
    flex: 1,
    color: '#2C2A26',
    fontSize: 15,
  },
  ingredientCalories: {
    color: '#8A847A',
    fontSize: 14,
  },
  secondaryButton: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 15,
    borderRadius: 999,
    backgroundColor: '#F3EEE6',
    marginBottom: 10,
  },
  secondaryButtonDisabled: {
    opacity: 0.45,
  },
  secondaryButtonText: {
    color: '#2C2A26',
    fontSize: 16,
    fontWeight: '600',
  },
  secondaryButtonTextDisabled: {
    color: '#8A847A',
  },
  primaryButton: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 15,
    borderRadius: 999,
    backgroundColor: PANDAN,
  },
  primaryButtonText: {
    color: '#FFFFFF',
    fontSize: 16,
    fontWeight: '600',
  },
  noteBlock: {
    marginBottom: 22,
  },
  noteHeading: {
    color: '#2C2A26',
    fontSize: 16,
    fontWeight: '600',
    marginBottom: 8,
  },
  noteBody: {
    color: '#6B6560',
    fontSize: 15,
    lineHeight: 22,
  },
  deleteButton: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 15,
    borderRadius: 999,
    backgroundColor: '#C2453D',
    marginTop: 10,
  },
  deleteButtonText: {
    color: '#FFFFFF',
    fontSize: 16,
    fontWeight: '600',
  },
  loadErrorCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 24,
    paddingHorizontal: 16,
    paddingVertical: 14,
    marginBottom: 10,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    ...CARD_SHADOW,
  },
  loadErrorText: {
    flex: 1,
    color: '#9A958C',
    fontSize: 15,
    lineHeight: 22,
  },
  loadErrorRetry: {
    color: PANDAN,
    fontSize: 16,
    fontWeight: '600',
  },
  retryButton: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 15,
    borderRadius: 999,
    backgroundColor: '#F3EEE6',
    marginTop: 16,
    alignSelf: 'stretch',
  },
  retryButtonText: {
    color: '#2C2A26',
    fontSize: 16,
    fontWeight: '600',
  },
});
