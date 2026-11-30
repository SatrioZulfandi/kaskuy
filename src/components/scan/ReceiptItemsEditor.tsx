import { useState } from 'react';
import { Keyboard, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { Radius, Spacing, Typography, type ThemeColors } from '../../constants/theme';
import { useTheme, useThemedStyles } from '../../hooks/use-theme';
import { formatRupiah, parseRupiahInput } from '../../lib/currency';
import type { ReceiptItem } from '../../types';
import { Button } from '../ui/Button';
import { Icon } from '../ui/Icon';
import { ReceiptItemRow } from './ReceiptItemRow';

type Props = {
  items: ReceiptItem[];
  receiptTotal: number | null;
  editingIndex: number | null;
  disabled: boolean;
  onEdit: (index: number | null) => void;
  onChange: (items: ReceiptItem[]) => void;
};

export function ReceiptItemsEditor({ items, receiptTotal, editingIndex, disabled, onEdit, onChange }: Props) {
  const colors = useTheme();
  const styles = useThemedStyles(createStyles);
  const isEditing = editingIndex !== null;
  const lineSum = items.length > 0 && items.every(({ total }) => total !== null)
    ? items.reduce((sum, { total }) => sum + (total ?? 0), 0)
    : null;

  const closeEditor = () => {
    Keyboard.dismiss();
    onEdit(null);
  };
  const apply = (item: ReceiptItem) => {
    if (editingIndex === items.length) onChange([...items, item]);
    else onChange(items.map((current, index) => index === editingIndex ? item : current));
    closeEditor();
  };
  const remove = () => {
    onChange(items.filter((_, index) => index !== editingIndex));
    closeEditor();
  };
  const applyNameSuggestion = (itemIndex: number, name: string) => {
    onChange(items.map((item, index) => index === itemIndex
      ? { ...item, name, nameSuggestions: undefined }
      : item));
  };

  return (
    <View style={styles.section}>
      <Text accessibilityRole="header" style={styles.heading}>Rincian Barang</Text>
      {!items.length && editingIndex === null && (
        <Text style={styles.hint}>Rincian barang belum terbaca.</Text>
      )}
      {items.map((item, index) => (
        <View key={index} style={styles.item}>
          <Pressable
            accessibilityRole="button"
            accessibilityHint="Buka untuk mengubah rincian barang"
            accessibilityState={{ expanded: editingIndex === index, disabled: disabled || isEditing }}
            disabled={disabled || isEditing}
            onPress={() => onEdit(index)}
            style={styles.itemButton}
          >
            <ReceiptItemRow item={item} />
            <Icon name="chevDown" size={16} color={colors.primary} />
          </Pressable>
          {!!item.nameSuggestions?.length && editingIndex !== index && (
            <View style={styles.suggestions}>
              <Text style={styles.hint}>Saran nama barang</Text>
              <View style={styles.actions}>
                {item.nameSuggestions.map((name) => (
                  <Button
                    key={name}
                    title={name}
                    variant="outline"
                    size="sm"
                    disabled={disabled || isEditing}
                    onPress={() => applyNameSuggestion(index, name)}
                    style={styles.suggestionButton}
                  />
                ))}
              </View>
            </View>
          )}
          {editingIndex === index && (
            <ReceiptItemForm item={item} onApply={apply} onClose={closeEditor} onRemove={remove} />
          )}
        </View>
      ))}
      {editingIndex === items.length ? (
        <ReceiptItemForm onApply={apply} onClose={closeEditor} />
      ) : (
        <Button title="Tambah Barang" variant="outline" size="sm" disabled={disabled || isEditing} onPress={() => onEdit(items.length)} />
      )}
      {receiptTotal !== null && lineSum !== null && Number.isSafeInteger(lineSum) && lineSum !== receiptTotal && (
        <Text style={styles.hint}>
          Subtotal barang {formatRupiah(lineSum)}. Periksa diskon, pajak, atau barang yang belum lengkap.
        </Text>
      )}
    </View>
  );
}

type FormProps = {
  item?: ReceiptItem;
  onApply: (item: ReceiptItem) => void;
  onClose: () => void;
  onRemove?: () => void;
};

function ReceiptItemForm({ item, onApply, onClose, onRemove }: FormProps) {
  const styles = useThemedStyles(createStyles);
  const colors = useTheme();
  const [name, setName] = useState(item?.name ?? '');
  const [quantity, setQuantity] = useState(item?.qty?.toString().replace('.', ',') ?? '');
  const [unitPrice, setUnitPrice] = useState(item?.price?.toString() ?? '');
  const [subtotal, setSubtotal] = useState(item?.total?.toString() ?? '');
  const [error, setError] = useState<string | null>(null);

  const saveItem = () => {
    const trimmedName = name.trim();
    if (!trimmedName) {
      setError('Isi nama barang.');
      return;
    }
    const quantityText = quantity.trim();
    const parsedQuantity = /^\d+(?:[.,]\d{1,3})?$/.test(quantityText) ? Number(quantityText.replace(',', '.')) : 0;
    const qty = parsedQuantity > 0 && parsedQuantity <= Number.MAX_SAFE_INTEGER ? parsedQuantity : null;
    const price = parseRupiahInput(unitPrice);
    const total = parseRupiahInput(subtotal);
    if ((quantityText && qty === null) ||
        (unitPrice.trim() && (price === null || price < 0)) ||
        (subtotal.trim() && (total === null || total < 0))) {
      setError('Isi jumlah yang valid dan harga dalam Rupiah bulat, atau kosongkan kolom yang belum diketahui.');
      return;
    }
    const amountsDiffer = qty !== null && price !== null && total !== null && Math.round(qty * price) !== total;
    onApply({
      name: trimmedName,
      qty,
      price,
      total,
      needsConfirmation: amountsDiffer || total === null,
    });
  };

  return (
    <View style={styles.form}>
      <Text style={styles.label}>Nama barang</Text>
      <TextInput
        accessibilityLabel="Nama barang"
        value={name}
        onChangeText={setName}
        style={styles.input}
      />
      <View style={styles.fields}>
        {[
          { label: 'Jumlah', value: quantity, update: setQuantity, inputMode: 'decimal' },
          { label: 'Harga satuan (Rp)', value: unitPrice, update: setUnitPrice, inputMode: 'numeric' },
          { label: 'Subtotal (Rp)', value: subtotal, update: setSubtotal, inputMode: 'numeric' },
        ].map(({ label, value, update, inputMode }) => (
          <View key={label} style={styles.numericField}>
            <Text style={styles.label}>{label}</Text>
            <TextInput
              accessibilityLabel={label}
              inputMode={inputMode as 'decimal' | 'numeric'}
              value={value}
              onChangeText={update}
              placeholder="Opsional"
              placeholderTextColor={colors.textSecondary}
              style={styles.input}
            />
          </View>
        ))}
      </View>
      {error && <Text accessibilityLiveRegion="polite" style={styles.error}>{error}</Text>}
      <View style={styles.actions}>
        <Button title="Batal" variant="outline" size="sm" onPress={onClose} />
        <Button title="Terapkan" size="sm" onPress={saveItem} />
        {onRemove && <Button title="Hapus Barang" variant="danger" size="sm" onPress={onRemove} />}
      </View>
    </View>
  );
}

const createStyles = (colors: ThemeColors) => StyleSheet.create({
  section: { gap: Spacing.sm },
  heading: { ...Typography.subtitle, color: colors.text, fontWeight: '700' },
  hint: { ...Typography.caption, color: colors.textSecondary },
  item: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  itemButton: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, minHeight: 44 },
  suggestions: { gap: Spacing.xs, paddingBottom: Spacing.sm },
  suggestionButton: { minHeight: 44, maxWidth: '100%' },
  form: { backgroundColor: colors.background, borderRadius: Radius.md, padding: Spacing.md, gap: Spacing.sm, marginBottom: Spacing.sm },
  label: { ...Typography.caption, color: colors.text, fontWeight: '600' },
  input: {
    minHeight: 44,
    paddingVertical: Spacing.sm,
    paddingHorizontal: Spacing.md,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: Radius.sm,
    backgroundColor: colors.surface,
    fontSize: 16,
    color: colors.text,
  },
  fields: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.sm },
  numericField: { flexGrow: 1, flexBasis: 94, gap: Spacing.xs },
  error: { ...Typography.caption, color: colors.text, backgroundColor: colors.dangerLight, padding: Spacing.sm, borderRadius: Radius.sm },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.sm },
});
