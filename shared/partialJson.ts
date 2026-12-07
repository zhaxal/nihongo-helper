/**
 * Parses JSON that is still arriving.
 *
 * Drafts stream in as schema-constrained JSON, and the romaji is worth showing
 * the moment it starts rather than after the vocabulary and follow-up behind
 * it have finished. So this closes whatever is open -- the string being
 * written, then each object and array -- and drops any member that is too
 * incomplete to mean anything yet (a key with no value, half of `true`).
 */

interface Frame {
  kind: 'obj' | 'arr';
  /** obj: key -> colon -> value -> comma. arr: value -> comma. */
  expect: 'key' | 'colon' | 'value' | 'comma';
  /** End of the last complete member: where an incomplete one gets cut. */
  cut: number;
}

/** Returns `text` made into valid JSON, or undefined if no value has begun. */
export function completeJson(text: string): string | undefined {
  const stack: Frame[] = [];
  // Where the outermost value begins; anything before it is ignored.
  let root = -1;
  let i = 0;

  // Set while the text ends inside a string.
  let inString = false;
  let stringIsKey = false;
  // Where a half-written escape begins, if the text ends in one.
  let escapeCut = -1;

  const endValue = (end: number) => {
    const top = stack[stack.length - 1];
    if (top) {
      top.expect = 'comma';
      top.cut = end;
    }
  };

  scan: while (i < text.length) {
    const ch = text[i]!;

    if (inString) {
      if (ch === '\\') {
        const width = text[i + 1] === 'u' ? 6 : 2;
        if (i + width > text.length) {
          escapeCut = i;
          break scan;
        }
        i += width;
        continue;
      }
      if (ch === '"') {
        inString = false;
        if (stringIsKey) stack[stack.length - 1]!.expect = 'colon';
        else endValue(i + 1);
      }
      i++;
      continue;
    }

    switch (ch) {
      case '"': {
        const top = stack[stack.length - 1];
        inString = true;
        stringIsKey = top?.kind === 'obj' && top.expect === 'key';
        i++;
        continue;
      }
      case '{':
      case '[':
        if (root < 0) root = i;
        stack.push({ kind: ch === '{' ? 'obj' : 'arr', expect: ch === '{' ? 'key' : 'value', cut: i + 1 });
        i++;
        continue;
      case '}':
      case ']':
        stack.pop();
        if (stack.length === 0) return text.slice(root, i + 1);
        endValue(i + 1);
        i++;
        continue;
      case ':':
        if (stack.length) stack[stack.length - 1]!.expect = 'value';
        i++;
        continue;
      case ',': {
        const top = stack[stack.length - 1];
        if (top) top.expect = top.kind === 'obj' ? 'key' : 'value';
        i++;
        continue;
      }
    }

    if (/\s/.test(ch)) {
      i++;
      continue;
    }

    // A bare literal or number. It is only known to be whole once something
    // follows it, so one that runs to the end of the text is left out.
    let j = i;
    while (j < text.length && /[\w.+-]/.test(text[j]!)) j++;
    if (j === i) {
      i++; // stray character (a code fence, say) outside any value
      continue;
    }
    if (j === text.length) break;
    if (stack.length) endValue(j);
    i = j;
  }

  if (root < 0 || stack.length === 0) return undefined;

  const top = stack[stack.length - 1]!;
  let out: string;
  if (inString && !stringIsKey) {
    // Mid-value: keep what has arrived, minus a half-written escape.
    out = text.slice(root, escapeCut >= 0 ? escapeCut : text.length) + '"';
  } else {
    // A dangling key, colon or comma: back to the last whole member.
    out = text.slice(root, top.cut);
  }

  for (let k = stack.length - 1; k >= 0; k--) out += stack[k]!.kind === 'obj' ? '}' : ']';
  return out;
}

export function parsePartialJson<T = unknown>(text: string): T | undefined {
  const completed = completeJson(text);
  if (completed === undefined) return undefined;
  try {
    return JSON.parse(completed) as T;
  } catch {
    return undefined;
  }
}
