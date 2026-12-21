import React from 'react';
import { View, TouchableOpacity, Text, StyleSheet } from 'react-native';
import { colors, spacing, radius } from '../theme';
import type { BottomTabKey } from '../types';

type Props = {
  activeTab: BottomTabKey;
  onSelect: (tab: BottomTabKey) => void;
  pendingCount?: number;
  queuePendingCount?: number;
};

const TABS: Array<{ key: BottomTabKey; label: string }> = [
  { key: 'Record', label: 'RECORD' },
  { key: 'ViewRecords', label: 'HISTORY' },
  { key: 'Queue', label: 'QUEUE' },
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
  if (tab === 'Queue') {
    return (
      <View style={styles.queueMark}>
        <View style={[styles.queueArrowHead, { borderTopColor: markColor, borderLeftColor: markColor }]} />
        <View style={[styles.queueArrowStem, { backgroundColor: markColor }]} />
        <View style={[styles.queueTray, { borderColor: markColor }]} />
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
            : tab.key === 'Queue'
            ? queuePendingCount
            : 0;
        const showBadge = badgeCount > 0;
        const a11ySuffix =
          tab.key === 'Queue'
            ? `, ${badgeCount} queued for server`
            : `, ${badgeCount} draft${badgeCount === 1 ? '' : 's'}`;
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
    width: 38,
    height: 3,
    borderRadius: radius.round,
    backgroundColor: colors.primary,
  },
  label: {
    fontSize: 11,
    fontWeight: '800',
    color: colors.textMuted,
    letterSpacing: 0.35,
  },
  activeLabel: {
    color: colors.primary,
  },
  recordMark: { width: 16, height: 16, borderRadius: 8 },
  historyMark: { width: 20, height: 18, justifyContent: 'space-between', paddingVertical: 2 },
  historyLine: { height: 3, borderRadius: 2, width: 20 },
  queueMark: { width: 20, height: 18, alignItems: 'center', justifyContent: 'flex-end' },
  queueArrowHead: {
    width: 8,
    height: 8,
    borderTopWidth: 2.4,
    borderLeftWidth: 2.4,
    transform: [{ rotate: '45deg' }],
    position: 'absolute',
    top: 1,
  },
  queueArrowStem: {
    width: 2.6,
    height: 11,
    borderRadius: 1,
    position: 'absolute',
    top: 2,
  },
  queueTray: {
    width: 18,
    height: 6,
    borderBottomWidth: 2.4,
    borderLeftWidth: 2.4,
    borderRightWidth: 2.4,
    borderBottomLeftRadius: 3,
    borderBottomRightRadius: 3,
  },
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
