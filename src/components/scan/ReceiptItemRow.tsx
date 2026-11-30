import { StyleSheet, Text, View } from 'react-native';
import { Spacing, Typography, type ThemeColors } from '../../constants/theme';
import { useThemedStyles } from '../../hooks/use-theme';
import { formatRupiah } from '../../lib/currency';
import type { ReceiptItem } from '../../types';

export function ReceiptItemRow({ item }: { item: ReceiptItem }) {
  const styles = useThemedStyles(createStyles);
  const quantity = item.qty === null ? null : String(item.qty).replace('.', ',');
  const unitPrice = item.price === null ? null : formatRupiah(item.price);
  const unitDetail = quantity && unitPrice
    ? `${quantity} × ${unitPrice}`
    : unitPrice ? `${unitPrice} / satuan` : quantity ? `Jumlah ${quantity}` : null;
  const subtotal = item.total === null ? null : formatRupiah(item.total);

  return (
    <View style={styles.row}>
      <View style={styles.description}>
        <Text style={styles.name}>{item.name}</Text>
        {unitDetail && <Text style={styles.secondary}>{unitDetail}</Text>}
        {(item.needsConfirmation || !!item.nameSuggestions?.length) && <Text style={styles.warning}>Perlu dicek</Text>}
      </View>
      <Text
        accessibilityLabel={subtotal ? `Subtotal ${subtotal}` : 'Subtotal belum tersedia'}
        style={subtotal ? styles.subtotal : styles.secondary}
      >
        {subtotal ?? '—'}
      </Text>
    </View>
  );
}

const createStyles = (colors: ThemeColors) => StyleSheet.create({
  row: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: Spacing.md,
    paddingVertical: Spacing.sm,
  },
  description: {
    flex: 1,
    gap: Spacing.xs,
  },
  name: {
    ...Typography.body,
    fontWeight: '600',
    color: colors.text,
  },
  subtotal: {
    ...Typography.body,
    fontWeight: '600',
    color: colors.text,
    fontVariant: ['tabular-nums'],
    maxWidth: '45%',
    textAlign: 'right',
  },
  secondary: {
    ...Typography.caption,
    color: colors.textSecondary,
  },
  warning: {
    ...Typography.caption,
    fontWeight: '600',
    color: colors.text,
    backgroundColor: colors.warningLight,
    borderRadius: 4,
    alignSelf: 'flex-start',
    paddingHorizontal: Spacing.sm,
    paddingVertical: Spacing.xs,
  },
});
