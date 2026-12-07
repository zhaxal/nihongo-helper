import { useState } from 'react';
import type { KeyDetailCategory } from '../../shared/types';
import { useStore } from '../lib/store';
import { dismissPhoneKeyDetail, session } from '../state/session';
import { Icon } from './Icon';

const CATEGORY_LABELS: Record<KeyDetailCategory, string> = {
  price: 'Price',
  date: 'Date',
  number: 'Number',
  name: 'Name',
  action: 'Next step',
  other: 'Note',
};

/**
 * Compact 1-row ticker above the transcript showing concrete details extracted
 * during a phone call, expandable to a full list when reviewing details.
 */
export function KeyDetailsStrip() {
  const phone = useStore(session, (s) => s.phone);
  const [collapsed, setCollapsed] = useState(false);
  const [expanded, setExpanded] = useState(false);

  if (!phone) return null;

  const details = phone.keyDetails;
  if (!details.length) return null;

  return (
    <div className="key-details" aria-label="Key details">
      <div className="key-details__head">
        <span className="key-details__title">Key details ({details.length})</span>
        <div className="key-details__controls">
          {!collapsed && (
            <button
              type="button"
              className="key-details__toggle"
              onClick={() => setExpanded((v) => !v)}
              aria-expanded={expanded}
            >
              <span>{expanded ? 'Compact' : 'All'}</span>
            </button>
          )}
          <button
            type="button"
            className="key-details__toggle"
            onClick={() => setCollapsed((v) => !v)}
            aria-expanded={!collapsed}
          >
            <Icon name={collapsed ? 'down' : 'minus'} size={12} />
            <span>{collapsed ? 'Show' : 'Hide'}</span>
          </button>
        </div>
      </div>

      {!collapsed && (
        <ul className={`key-details__list ${expanded ? 'key-details__list--expanded' : 'key-details__list--compact'}`}>
          {details.map((item, i) => {
            const valEn = item.value_en.trim();
            const valJa = item.value_ja.trim();
            const primary = valEn || valJa;
            const secondaryJa = valEn && valJa && valJa !== valEn ? valJa : '';
            const categoryLabel = CATEGORY_LABELS[item.category] ?? 'Note';
            return (
              <li
                key={`${item.category}-${item.label}-${i}`}
                className={`key-detail key-detail--${item.category}`}
                title={!expanded && secondaryJa ? `${categoryLabel} · ${item.label}: ${primary} (${secondaryJa})` : undefined}
              >
                {expanded ? (
                  <>
                    <span className="key-detail__cat">{categoryLabel}</span>
                    <span className="key-detail__label">{item.label}</span>
                    <span className="key-detail__val" lang={valEn ? undefined : 'ja'}>
                      {primary}
                      {secondaryJa && <span className="key-detail__ja" lang="ja"> ({secondaryJa})</span>}
                    </span>
                    <button
                      type="button"
                      className="key-detail__dismiss"
                      onClick={() => dismissPhoneKeyDetail(i)}
                      aria-label={`Dismiss ${item.label}`}
                      title="Dismiss"
                    >
                      <Icon name="close" size={12} />
                    </button>
                  </>
                ) : (
                  <>
                    <span className="key-detail__dot" aria-hidden="true" />
                    <span className="key-detail__label">{item.label}:</span>
                    <span className="key-detail__val" lang={valEn ? undefined : 'ja'}>{primary}</span>
                  </>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
