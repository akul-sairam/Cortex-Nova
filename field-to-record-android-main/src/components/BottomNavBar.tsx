import React from 'react';
import { View, TouchableOpacity, Text, StyleSheet } from 'react-native';
import { colors, spacing, radius, font } from '../theme';
import type { BottomTabKey } from '../types';

type Props = {
  activeTab: BottomTabKey;
  onSelect: (tab: BottomTabKey) => void;
  pendingCount?: number;
};

const TABS: Array<{ key: BottomTabKey; label: string }> = [
  { key: 'Record', label: 'RECORD' },
  { key: 'ViewRecords', label: 'HISTORY' },
  { key: 'Profile', label: 'PROFILE' },
];

function TabMark({ tab, active }: { tab: BottomTabKey; active: boolean }) {
  const markColor = active ? colors.primary : colors.textMuted;
  if (tab === 'Record') {
    return <View style={[styles.recordMark, { backgroundColor: markColor }]} />;
  }
  if (tab === 'ViewRecords') {
    return (
      <View style={styles.historyMark}>
        <View style={[styles.historyLine, { backgroundColor: markColor }]} />
        <View style={[styles.historyLine, { backgroundColor: markColor }]} />
        <View style={[styles.historyLine, { backgroundColor: markColor }]} />
      </View>
    );
  }
  return (
    <View style={styles.profileMark}>
      <View style={[styles.profileHead, { backgroundColor: markColor }]} />
      <View style={[styles.profileBody, { backgroundColor: markColor }]} />
    </View>
  );
}

export default function BottomNavBar({ activeTab, onSelect, pendingCount = 0 }: Props) {
  return (
    <View style={styles.bar}>
      {TABS.map(tab => {
        const active = tab.key === activeTab;
        const showBadge = tab.key === 'ViewRecords' && pendingCount > 0;
        return (
          <TouchableOpacity
            key={tab.key}
            style={[
              styles.tab,
              active && styles.activeTab,
            ]}
            onPress={() => onSelect(tab.key)}
            activeOpacity={0.78}
            accessibilityRole="tab"
            accessibilityState={{ selected: active }}
            accessibilityLabel={showBadge ? `${tab.label}, ${pendingCount} draft${pendingCount === 1 ? '' : 's'}` : tab.label}
            testID={`tab-${tab.key}`}>
            {active ? <View style={styles.activeIndicator} /> : null}
            <View style={styles.iconWrap}>
              <TabMark tab={tab.key} active={active} />
              {showBadge ? (
                <View style={styles.badge}>
                  <Text style={styles.badgeText}>{pendingCount > 99 ? '99+' : pendingCount}</Text>
                </View>
              ) : null}
            </View>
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
    borderTopWidth: 1.5,
    borderTopColor: colors.border,
    minHeight: 72,
    paddingHorizontal: spacing.xs,
    paddingTop: spacing.xs,
  },
  tab: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 68,
    gap: spacing.xs,
    borderRadius: spacing.sm,
    overflow: 'hidden',
  },
  activeTab: { backgroundColor: colors.surfaceRaised },
  activeIndicator: {
    position: 'absolute',
    top: 0,
    width: 42,
    height: 3,
    borderRadius: radius.round,
    backgroundColor: colors.primary,
  },
  label: {
    fontSize: font.small,
    fontWeight: '800',
    color: colors.textMuted,
    letterSpacing: 0.4,
  },
  activeLabel: {
    color: colors.primary,
  },
  recordMark: { width: 16, height: 16, borderRadius: 8 },
  historyMark: { width: 20, height: 18, justifyContent: 'space-between', paddingVertical: 2 },
  historyLine: { height: 3, borderRadius: 2, width: 20 },
  profileMark: { width: 22, height: 20, alignItems: 'center', justifyContent: 'flex-end' },
  profileHead: { width: 8, height: 8, borderRadius: 4, position: 'absolute', top: 0 },
  profileBody: { width: 18, height: 9, borderTopLeftRadius: 9, borderTopRightRadius: 9 },
  iconWrap: { position: 'relative', alignItems: 'center', justifyContent: 'center' },
  badge: {
    position: 'absolute',
    top: -6,
    right: -12,
    minWidth: 18,
    height: 18,
    borderRadius: 9,
    backgroundColor: colors.warning,
    paddingHorizontal: 4,
    alignItems: 'center',
    justifyContent: 'center',
  },
  badgeText: { color: '#000000', fontSize: 10, fontWeight: '900' },
});
