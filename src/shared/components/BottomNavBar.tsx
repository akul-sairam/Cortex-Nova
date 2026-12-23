import React from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { colors, radius, spacing } from '../../core/theme/theme';
import type { BottomTabKey } from '../../core/types/types';

type Props = {
  activeTab: BottomTabKey;
  onSelect: (tab: BottomTabKey) => void;
  pendingCount?: number;
  queuePendingCount?: number;
};

const TABS: Array<{ key: BottomTabKey; label: string }> = [
  { key: 'Record', label: 'Record' },
  { key: 'ViewRecords', label: 'Patients' },
  { key: 'Profile', label: 'Profile' },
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

export default function BottomNavBar({
  activeTab,
  onSelect,
  pendingCount = 0,
  queuePendingCount = 0,
}: Props) {
  return (
    <View style={styles.bar}>
      {TABS.map(tab => {
        const active = tab.key === activeTab;
        const badgeCount =
          tab.key === 'ViewRecords'
            ? pendingCount
            : tab.key === 'Profile'
            ? queuePendingCount
            : 0;
        const showBadge = badgeCount > 0;
        const a11ySuffix =
          tab.key === 'Profile'
            ? `, ${badgeCount} waiting to sync`
            : `, ${badgeCount} pending`;
        return (
          <TouchableOpacity
            key={tab.key}
            style={[styles.tab, active && styles.activeTab]}
            onPress={() => onSelect(tab.key)}
            activeOpacity={0.78}
            accessibilityRole="tab"
            accessibilityState={{ selected: active }}
            accessibilityLabel={showBadge ? `${tab.label}${a11ySuffix}` : tab.label}
            testID={`tab-${tab.key}`}>
            {active ? <View style={styles.activeIndicator} /> : null}
            <View style={styles.iconWrap}>
              <TabMark tab={tab.key} active={active} />
              {showBadge ? (
                <View style={styles.badge}>
                  <Text style={styles.badgeText}>{badgeCount > 99 ? '99+' : badgeCount}</Text>
                </View>
              ) : null}
            </View>
            <Text style={[styles.label, active && styles.activeLabel]} numberOfLines={1}>
              {tab.label}
            </Text>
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
    minHeight: 74,
    paddingHorizontal: spacing.xs,
    paddingTop: spacing.xs,
  },
  tab: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 70,
    gap: spacing.xs,
    borderRadius: spacing.sm,
    overflow: 'hidden',
  },
  activeTab: { backgroundColor: colors.surfaceRaised },
  activeIndicator: {
    position: 'absolute',
    top: 0,
    width: 44,
    height: 3,
    borderRadius: radius.round,
    backgroundColor: colors.primary,
  },
  label: {
    fontSize: 13,
    fontWeight: '800',
    color: colors.textMuted,
  },
  activeLabel: {
    color: colors.primary,
  },
  recordMark: { width: 18, height: 18, borderRadius: 9 },
  historyMark: { width: 22, height: 18, justifyContent: 'space-between', paddingVertical: 1 },
  historyLine: { height: 3, borderRadius: 2, width: 22 },
  profileMark: { width: 22, height: 20, alignItems: 'center', justifyContent: 'flex-end' },
  profileHead: { width: 9, height: 9, borderRadius: 4.5, position: 'absolute', top: 0 },
  profileBody: { width: 20, height: 9, borderTopLeftRadius: 10, borderTopRightRadius: 10 },
  iconWrap: { position: 'relative', alignItems: 'center', justifyContent: 'center' },
  badge: {
    position: 'absolute',
    top: -6,
    right: -14,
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
