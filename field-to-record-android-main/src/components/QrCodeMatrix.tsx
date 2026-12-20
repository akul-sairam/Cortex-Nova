import React, { useMemo } from 'react';
import { StyleSheet, View } from 'react-native';
import { encodeQrMatrix } from '../utils/qrCode';

type Props = {
  value: string;
  size?: number;
};

/**
 * Pure React Native vector QR view with 4-module white quiet zone.
 * Zero SVG/native dependencies; scans directly from any camera in Airplane Mode.
 */
export default function QrCodeMatrix({ value, size = 196 }: Props) {
  const matrix = useMemo(() => encodeQrMatrix(value), [value]);
  const count = matrix.length;
  const moduleSize = size / (count + 8); // 4-module quiet zone on each side
  const innerSize = moduleSize * count;

  return (
    <View
      style={[
        styles.quietZone,
        {
          width: innerSize + moduleSize * 8,
          height: innerSize + moduleSize * 8,
          padding: moduleSize * 4,
        },
      ]}
      accessibilityLabel="Offline QR handover code">
      <View style={{ width: innerSize, height: innerSize }}>
        {matrix.map((row, r) => (
          <View key={r} style={[styles.row, { height: moduleSize }]}>
            {row.map((dark, c) => (
              <View
                key={c}
                style={[
                  dark ? styles.darkCell : styles.lightCell,
                  { width: moduleSize, height: moduleSize },
                ]}
              />
            ))}
          </View>
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  quietZone: {
    backgroundColor: '#FFFFFF',
    borderRadius: 8,
    alignSelf: 'center',
    alignItems: 'center',
    justifyContent: 'center',
  },
  row: {
    flexDirection: 'row',
  },
  darkCell: {
    backgroundColor: '#000000',
  },
  lightCell: {
    backgroundColor: '#FFFFFF',
  },
});
