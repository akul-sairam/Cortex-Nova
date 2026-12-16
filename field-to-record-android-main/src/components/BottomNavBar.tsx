import React from 'react';
import { View, TouchableOpacity, Text, StyleSheet } from 'react-native';
import { colors, spacing } from '../theme';
import type { BottomTabKey } from '../types';

type Props = {
  activeTab: BottomTabKey;
  onSelect: (tab: BottomTabKey) => void;
};

const TABS: Array<{ key: BottomTabKey; label: string }> = [
  { key: 'Record', label: 'REC' },
  { key: 'ViewRecords', label: 'VIEW REC' },
  { key: 'Profile', label: 'PROFILE' },
];

export default function BottomNavBar({ activeTab, onSelect }: Props) {
  return (
    <View style={styles.bar}>
      {TABS.map((tab, index) => {
        const active = tab.key === activeTab;
        return (
          <TouchableOpacity
            key={tab.key}
            style={[
              styles.tab,
              index < TABS.length - 1 && styles.divider,
              active && styles.activeTab,
            ]}
            onPress={() => onSelect(tab.key)}
            activeOpacity={0.75}>
            <Text style={[styles.label, active && styles.activeLabel]}>{tab.label}</Text>
          </TouchableOpacity>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: 'row',
    backgroundColor: colors.surface,
    borderTopWidth: 2,
    borderTopColor: colors.text,
    minHeight: 58,
  },
  tab: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: spacing.md,
  },
  divider: {
    borderRightWidth: 2,
    borderRightColor: colors.text,
  },
  activeTab: {
    backgroundColor: '#EBF2FF',
  },
  label: {
    fontSize: 14,
    fontWeight: '700',
    color: colors.textMuted,
    letterSpacing: 0.4,
  },
  activeLabel: {
    color: colors.primary,
  },
});
