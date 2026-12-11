// An overlay's own code, edited in place in the editor: StreamElements' five
// parts (HTML, CSS, JavaScript, Fields and Data) in one box with a tab for
// each. What you type reaches the live preview and saves a moment after you
// stop, as long as Fields and Data are valid JSON and the whole is small
// enough to save.

import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { CustomCode } from './api';
import { parseFields } from './customWidget';
import { MAX_WIDGET_BYTES, PART_NAMES, PARTS, type Part } from './seImport';
import { Icon } from './ui';

const dataOf = (v: Record<string, unknown>) => JSON.stringify(v, null, 2);
const sizeOf = (c: CustomCode) => new Blob([c.html, c.css, c.js, c.fields, JSON.stringify(c.values)]).size;

const HINTS: Record<Part, string> = {
  html: 'Plain HTML, the way OBS runs it. It fills the whole Browser Source.',
  css: 'Use a setting as {{name}}, and it changes when the setting does.',
  js: 'Moomu.on(\'alert\', fn) for each alert, then Moomu.done() when it ends. Moomu.on(\'chat\'), (\'follow\') and the rest for live events. StreamElements code works as it is.',
  fields: 'The settings form, in StreamElements’ format. Each one shows under Design.',
  data: 'The settings’ values, as JSON. Design changes them too.',
};

export function CodePane({ code, onChange, onImport }: { code: CustomCode; onChange(c: CustomCode): void; onImport(): void }) {
  const [draft, setDraft] = useState(code);
  const [dataText, setDataText] = useState(() => dataOf(code.values));
  const [dataError, setDataError] = useState<string | null>(null);
  const [part, setPart] = useState<Part>('html');
  const area = useRef<HTMLTextAreaElement>(null);
  // What was last handed up, so a change from elsewhere (Undo, Design, an
  // import) replaces the draft, and our own doesn't.
  const sent = useRef(JSON.stringify(code));

  useEffect(() => {
    const s = JSON.stringify(code);
    if (s === sent.current) return;
    sent.current = s;
    setDraft(code);
    setDataText(dataOf(code.values));
    setDataError(null);
  }, [code]);

  const fieldsError = parseFields(draft.fields).error;
  const bytes = sizeOf(draft);
  const tooBig = bytes > MAX_WIDGET_BYTES;
  const problem = fieldsError ?? dataError ?? (tooBig ? `This code is ${Math.round(bytes / 1000)} KB, and the most is ${MAX_WIDGET_BYTES / 1000} KB. It won’t save until it’s smaller.` : null);

  useEffect(() => {
    const s = JSON.stringify(draft);
    if (problem || s === sent.current) return;
    const t = setTimeout(() => { sent.current = s; onChange(draft); }, 500);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft, problem]);

  const setData = (text: string) => {
    setDataText(text);
    if (!text.trim()) { setDataError(null); setDraft((c) => ({ ...c, values: {} })); return; }
    try {
      const v = JSON.parse(text);
      if (!v || typeof v !== 'object' || Array.isArray(v)) { setDataError('Data must be a JSON object, like {"fontSize": 32}.'); return; }
      setDataError(null);
      setDraft((c) => ({ ...c, values: v as Record<string, unknown> }));
    } catch (x) { setDataError(`Data isn’t valid JSON: ${(x as Error).message}`); }
  };
  const write = (text: string) => (part === 'data' ? setData(text) : setDraft((c) => ({ ...c, [part]: text })));

  // Tab types two spaces; Shift+Tab still leaves the box.
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key !== 'Tab' || e.shiftKey) return;
    e.preventDefault();
    const t = e.currentTarget;
    const { selectionStart: a, selectionEnd: b, value } = t;
    write(value.slice(0, a) + '  ' + value.slice(b));
    requestAnimationFrame(() => { t.selectionStart = t.selectionEnd = a + 2; });
  };

  const textOf = (p: Part) => (p === 'data' ? dataText : draft[p]);
  return (
    <div className="cp">
      <div className="cp-head">
        <div className="cp-tabs" role="tablist" aria-label="Code">
          {PARTS.map((p) => (
            <button key={p} type="button" role="tab" id={'cp-' + p} aria-selected={part === p} aria-controls="cp-area"
              onClick={() => { setPart(p); requestAnimationFrame(() => area.current?.focus()); }}>
              {PART_NAMES[p]}
              {(p === 'fields' && fieldsError) || (p === 'data' && dataError) ? <span className="cp-bad" aria-label="has a problem" /> : null}
            </button>
          ))}
        </div>
        <span className={'cp-size mono' + (tooBig ? ' bad-text' : '')} title="Size of all five parts">{Math.max(1, Math.round(bytes / 1000))} KB</span>
        <button className="btn sm" type="button" onClick={onImport}><Icon id="import" />Import</button>
      </div>
      <textarea
        ref={area}
        id="cp-area"
        className="cp-area"
        role="tabpanel"
        aria-labelledby={'cp-' + part}
        spellCheck={false}
        autoCapitalize="off"
        autoComplete="off"
        wrap="off"
        value={textOf(part)}
        onChange={(e) => write(e.target.value)}
        onKeyDown={onKey}
      />
      <p className={'cp-hint' + (problem ? ' bad-text' : '')} role={problem ? 'alert' : undefined}>{problem ?? HINTS[part]}</p>
    </div>
  );
}
