import { useState } from 'react';
import type { PhoneSetup } from '../../shared/types';
import { useStore } from '../lib/store';
import { phoneSetup, updatePhoneSetup } from '../state/phoneSetup';
import { Icon } from './Icon';

type TextFieldKey = Exclude<keyof PhoneSetup, 'notes' | 'vocabulary'>;

interface FieldSpec {
  key: TextFieldKey;
  label: string;
  placeholder: string;
  type?: 'text' | 'tel' | 'email';
  lang?: string;
}

const FIELDS: FieldSpec[] = [
  { key: 'name', label: 'Full name', placeholder: 'e.g. Taro Yamada / 山田太郎' },
  { key: 'nameKatakana', label: 'Name (Katakana)', placeholder: 'e.g. ヤマダ タロウ', lang: 'ja' },
  { key: 'phone', label: 'Phone number', placeholder: 'e.g. 090-1234-5678', type: 'tel' },
  { key: 'postalCode', label: 'Postal code', placeholder: 'e.g. 150-0001' },
  { key: 'addressJa', label: 'Address (Japanese)', placeholder: 'e.g. 東京都渋谷区神南1-2-3 〇〇マンション101', lang: 'ja' },
  { key: 'addressRomaji', label: 'Address (Romaji)', placeholder: 'e.g. 1-2-3 Jinnan, Shibuya-ku, Tokyo' },
  { key: 'dob', label: 'Date of birth', placeholder: 'e.g. 1994-05-12 / 平成6年5月12日' },
  { key: 'email', label: 'Email', placeholder: 'e.g. taro@example.com', type: 'email' },
];

const parseTerms = (text: string) => text.split(/[\n,、]/).map((t) => t.trim()).filter(Boolean);

/**
 * Personal details used when a caller asks to verify identity, delivery
 * address, or contact details. Edits save as you type.
 */
export function PhoneSetupPanel({ onClose }: { onClose(): void }) {
  const { loaded, data, save, saveError } = useStore(phoneSetup, (s) => s);

  return (
    <div className="setup phone-setup">
      <div className="setup__head">
        <h2>Personal Info</h2>
        <SaveState state={save} error={saveError} />
        <button className="icon-btn" onClick={onClose} aria-label="Close personal info">
          <Icon name="close" size={16} />
        </button>
      </div>

      <p className="phone-setup__lead">
        Saved locally on this machine and only shared with the assistant when a call needs your details
        (delivery, appointments, bank or ward office verification). Leave anything blank if you don’t want it used.
      </p>

      <div className="phone-setup__grid">
        {FIELDS.map((f) => (
          <label
            key={f.key}
            className={`field ${f.key === 'addressJa' || f.key === 'addressRomaji' || f.key === 'email' || f.key === 'dob' ? 'field--wide' : ''}`}
          >
            <span>{f.label}</span>
            <input
              type={f.type ?? 'text'}
              lang={f.lang}
              value={data[f.key]}
              disabled={!loaded}
              onChange={(e) => updatePhoneSetup({ [f.key]: e.target.value })}
              placeholder={f.placeholder}
            />
          </label>
        ))}
      </div>

      <label className="field">
        <span>Notes</span>
        <small>Account or reference IDs, building intercom instructions, preferred delivery windows, etc.</small>
        <textarea
          rows={4}
          value={data.notes}
          disabled={!loaded}
          onChange={(e) => updatePhoneSetup({ notes: e.target.value })}
          placeholder="e.g. Ring 101# at entrance. Prefer weekday evenings after 19:00."
        />
      </label>

      {loaded && <PhoneTermsField initial={data.vocabulary} />}
    </div>
  );
}

/**
 * Keeps the user's line formatting while typing; persists the parsed term list.
 */
function PhoneTermsField({ initial }: { initial: string[] }) {
  const [text, setText] = useState(() => initial.join('\n'));

  const onChange = (next: string) => {
    setText(next);
    updatePhoneSetup({ vocabulary: parseTerms(next) });
  };

  return (
    <div className="field">
      <label htmlFor="phone-terms"><span>Names &amp; terms to listen for</span></label>
      <small>
        One per line. Your surname, building or street name, clinics, delivery companies, or services —
        used to bias transcription in phone calls.
      </small>
      <textarea
        id="phone-terms"
        lang="ja"
        rows={5}
        value={text}
        onChange={(e) => onChange(e.target.value)}
        placeholder={'ヤマト運輸\n渋谷区役所\n〇〇クリニック'}
      />
    </div>
  );
}

function SaveState({ state, error }: { state: string; error?: string }) {
  if (state === 'saving') return <span className="save">Saving…</span>;
  if (state === 'saved') return <span className="save save--ok"><Icon name="check" size={13} />Saved</span>;
  if (state === 'error') return <span className="save save--bad" title={error}>Not saved</span>;
  return null;
}
