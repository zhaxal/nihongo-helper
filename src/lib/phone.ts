import type { KeyDetail, PhonePrepResult, PhoneSetup } from '../../shared/types.ts';

/**
 * Merges newly extracted call key details into the accumulated list:
 * - ignores entries with an empty label or with both values empty
 * - updates existing (category, label) entries in place with newer values
 * - deduplicates identical entries
 */
export function mergeKeyDetails(existing: KeyDetail[], incoming: KeyDetail[]): KeyDetail[] {
  const out: KeyDetail[] = existing.map((d) => ({ ...d }));
  const indexByKey = new Map<string, number>();

  for (let i = 0; i < out.length; i++) {
    const item = out[i]!;
    indexByKey.set(`${item.category}:${item.label.trim().toLowerCase()}`, i);
  }

  for (const raw of incoming) {
    const label = raw.label.trim();
    const valueEn = raw.value_en.trim();
    const valueJa = raw.value_ja.trim();
    if (!label || (!valueEn && !valueJa)) continue;

    const key = `${raw.category}:${label.toLowerCase()}`;
    const existingIndex = indexByKey.get(key);
    if (existingIndex !== undefined) {
      const prev = out[existingIndex]!;
      const nextEn = valueEn || prev.value_en;
      const nextJa = valueJa || prev.value_ja;
      if (prev.label !== label || prev.value_en !== nextEn || prev.value_ja !== nextJa) {
        out[existingIndex] = {
          category: raw.category,
          label,
          value_en: nextEn,
          value_ja: nextJa,
        };
      }
      continue;
    }

    indexByKey.set(key, out.length);
    out.push({
      category: raw.category,
      label,
      value_en: valueEn,
      value_ja: valueJa,
    });
  }

  return out;
}

/** Merges saved phone setup vocabulary and optional call prep vocabulary, stripping blanks and case-insensitive duplicates. */
export function phoneVocabulary(setup: PhoneSetup, prep?: PhonePrepResult): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of [...setup.vocabulary, ...(prep?.vocabulary ?? [])]) {
    const term = raw.trim();
    if (!term) continue;
    const lower = term.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    out.push(term);
  }
  return out;
}

/** True when all personal-info text fields and vocabulary terms are blank. */
export function isPhoneSetupEmpty(setup: PhoneSetup): boolean {
  const fields = [
    setup.name,
    setup.nameKatakana,
    setup.phone,
    setup.postalCode,
    setup.addressJa,
    setup.addressRomaji,
    setup.dob,
    setup.email,
    setup.notes,
  ];
  return fields.every((v) => !v.trim()) && setup.vocabulary.every((v) => !v.trim());
}
