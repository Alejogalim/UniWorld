/**
 * Reads `{"<key>":[{…},{…}]}` as it streams in and hands back each object the
 * moment it closes. A cut-off stream still yields the objects that fully arrived.
 *
 * Pure string scanning: no JSON.parse until an object is balanced, so a partial
 * object is never reported as a broken one.
 */
export class JsonArrayStream {
  private buffer = '';
  /** Index in `buffer` just past the last complete object (or the array start). */
  private cursor = 0;
  private inArray = false;
  /** False once the array closed or a stray character makes it unusable. */
  private usable = true;

  constructor(private readonly key: string) {}

  /** Feeds new text; returns every object completed by this chunk. */
  push(chunk: string): unknown[] {
    this.buffer += chunk;
    return this.drain();
  }

  /** Whatever completed since the last push (same as push('')). */
  finish(): unknown[] {
    return this.drain();
  }

  private drain(): unknown[] {
    if (!this.usable) return [];
    const out: unknown[] = [];
    if (!this.inArray) {
      const escaped = this.key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const open = new RegExp(`"${escaped}"\\s*:\\s*\\[`, 'i').exec(this.buffer);
      if (!open) return out;
      this.inArray = true;
      this.cursor = open.index + open[0].length;
    }
    for (;;) {
      const rest = this.buffer.slice(this.cursor);
      let i = 0;
      while (i < rest.length && /[\s,]/.test(rest[i]!)) i++;
      if (i >= rest.length) {
        this.cursor += i;
        return out;
      }
      // The array closed, or the text is not JSON: nothing more to read.
      if (rest[i] !== '{') {
        this.usable = false;
        return out;
      }
      const end = objectEnd(rest, i);
      if (end === -1) {
        // Wait for the rest of this object; the whitespace before it is consumed.
        this.cursor += i;
        return out;
      }
      const text = rest.slice(i, end + 1);
      this.cursor += end + 1;
      try {
        out.push(JSON.parse(text));
      } catch {
        // A balanced but unparsable object will not improve with more text.
      }
    }
  }
}

/** Index of the `}` that closes the object starting at `start`, or -1 while it is still open. */
function objectEnd(text: string, start: number): number {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const char = text[i]!;
    if (inString) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === '{') depth++;
    else if (char === '}') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}
