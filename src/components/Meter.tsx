import { useStore } from '../lib/store';
import { levels, type Source } from '../state/sources';

/** Three bars of input level. Subscribes on its own, so only it re-renders
 *  at ten frames a second. */
export function Meter({ which }: { which: Source }) {
  const level = useStore(levels, (l) => l[which]);
  return (
    <span className="meter" aria-hidden="true">
      {[0, 1, 2].map((i) => (
        <i key={i} style={{ opacity: 0.22 + Math.min(level * (5 + i * 3), 1) * 0.78 }} />
      ))}
    </span>
  );
}
