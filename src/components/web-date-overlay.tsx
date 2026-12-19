import { createElement } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { PANDAN, WARM_BEIGE } from '@/constants/brand';

function localDayStamp(date: Date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function dateFromDayStamp(stamp: string) {
  const [year, month, day] = stamp.split('-').map(Number);
  const next = new Date(year, (month ?? 1) - 1, day ?? 1);
  next.setHours(0, 0, 0, 0);
  return next;
}

type Props = {
  value: Date;
  maximumDate?: Date;
  doneLabel: string;
  onChange: (next: Date) => void;
  onClose: () => void;
};

export function WebDateOverlay({ value, maximumDate, doneLabel, onChange, onClose }: Props) {
  return (
    <View style={styles.root} pointerEvents="box-none">
      <Pressable style={styles.backdrop} onPress={onClose} />
      <View style={styles.card}>
        {createElement('input', {
          type: 'date',
          value: localDayStamp(value),
          max: maximumDate ? localDayStamp(maximumDate) : undefined,
          onChange: (event: { target: { value: string } }) => {
            if (!event.target.value) {
              return;
            }
            onChange(dateFromDayStamp(event.target.value));
          },
          style: {
            width: '100%',
            boxSizing: 'border-box',
            fontSize: 18,
            lineHeight: '24px',
            padding: 10,
            borderRadius: 12,
            border: '1px solid #E4DDD4',
            color: '#2C2A26',
            backgroundColor: WARM_BEIGE,
          },
        })}
        <Pressable onPress={onClose} hitSlop={12} style={styles.done}>
          <Text style={styles.doneText}>{doneLabel}</Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    ...StyleSheet.absoluteFillObject,
    zIndex: 50,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 24,
  },
  backdrop: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(28, 25, 22, 0.28)',
  },
  card: {
    width: '100%',
    maxWidth: 360,
    backgroundColor: '#FFFFFF',
    borderRadius: 18,
    padding: 20,
    gap: 16,
    zIndex: 1,
  },
  done: {
    alignSelf: 'flex-end',
  },
  doneText: {
    color: PANDAN,
    fontSize: 16,
    fontWeight: '600',
  },
});
