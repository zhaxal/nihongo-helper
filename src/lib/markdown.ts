import type { SessionFile, Vocab } from '../../shared/types.ts';

const time = (ms: number) =>
  new Date(ms).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });

const escapeCell = (s: string) => s.replace(/\|/g, '/');

/**
 * The phone call as a document to review afterwards: what was asked, what
 * you were offered to say, key call details, and vocabulary.
 */
export function sessionToMarkdown(s: SessionFile): string {
  const start = new Date(s.startedAt);
  const end = Math.max(s.updatedAt, ...s.turns.map((t) => t.at));
  const minutes = Math.max(1, Math.round((end - s.startedAt) / 60_000));
  const otherTurns = s.turns.filter((t) => t.speaker === 'interviewer').length;

  const out: string[] = [
    `# Phone Call — ${start.toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' })}, ${time(s.startedAt)}`,
    '',
    `${minutes} min · ${otherTurns} caller turns · ${s.drafts.length} drafted replies`,
    '',
  ];

  if (s.phone) {
    const { goal, summary, details, keyDetails } = s.phone;
    if (goal || summary || details) {
      out.push('## Call Details', '');
      if (goal) out.push(`- **Goal:** ${goal}`);
      if (summary) out.push(`- **Summary:** ${summary}`);
      if (details) out.push(`- **Details:** ${details}`);
      out.push('');
    }
    if (keyDetails.length) {
      out.push('## Key Details', '', '| Category | Label | English | Japanese |', '|---|---|---|---|');
      for (const d of keyDetails) {
        out.push(
          `| ${escapeCell(d.category)} | ${escapeCell(d.label)} | ${escapeCell(d.value_en)} | ${escapeCell(d.value_ja)} |`,
        );
      }
      out.push('');
    }
  }

  out.push('## Conversation', '');
  for (const t of s.turns) {
    const who = t.speaker === 'interviewer' ? 'Caller' : 'You';
    out.push(`**${time(t.at)} · ${who}**  `, t.ja);
    if (t.en) out.push(`> ${t.en}`);
    out.push('');
  }

  if (s.drafts.length) {
    out.push('## Suggested replies', '');
    for (const d of s.drafts) {
      const title = d.understood || d.note || (d.is_ivr ? 'Automated menu' : 'Reply');
      out.push(`### ${time(d.at)} — ${title}`);
      if (d.prepared) out.push('_Prepared reply_');
      else if (d.note && d.note !== title) out.push(`_${d.note}_`);

      if (d.is_ivr && d.ivr_options?.length) {
        out.push('');
        for (const opt of d.ivr_options) {
          out.push(`- [${opt.key}] ${opt.label_en} (${opt.label_ja})`);
        }
      } else {
        out.push('', `- ${d.romaji}`, `- ${d.japanese}`, `- ${d.english}`);
        if (d.followup_risk) out.push(`- Likely follow-up: ${d.followup_risk}`);
      }
      out.push('');
    }
  }

  const vocab = new Map<string, Vocab>();
  for (const d of s.drafts) for (const v of d.key_vocab) if (!vocab.has(v.term)) vocab.set(v.term, v);
  if (vocab.size) {
    out.push('## Vocabulary', '', '| Term | Reading | Meaning |', '|---|---|---|');
    for (const v of vocab.values()) out.push(`| ${v.term} | ${v.reading} | ${escapeCell(v.meaning)} |`);
    out.push('');
  }

  return out.join('\n');
}

export function downloadMarkdown(s: SessionFile) {
  const blob = new Blob([sessionToMarkdown(s)], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `call-${s.id}.md`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
