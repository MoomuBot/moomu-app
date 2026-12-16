// The parent owns the live draft so a tab change never drops pending edits.
// Only refreshing the preview and writing to the server are debounced.
import { useMemo, useRef, useState } from 'react';
import { Tabs, TabsList, TabsTrigger } from '@/components/motion/tabs';
import { type Code, codeBytes, MAX_CODE_BYTES, readFields } from './model';

type Part = 'html' | 'css' | 'js' | 'fields';
const PARTS: { id: Part; label: string; hint: string }[] = [
  { id: 'html', label: 'HTML', hint: 'What goes on the canvas. {{field}} puts a setting in.' },
  { id: 'css', label: 'CSS', hint: 'How it looks. {{field}} works here too.' },
  { id: 'js', label: 'JS', hint: 'Moomu.on(\'alert\', fn) or Moomu.on(\'follow\', fn), Moomu.fields for settings. StreamElements code works as it is.' },
  { id: 'fields', label: 'Fields', hint: 'StreamElements fields JSON. Audio settings appear in Events, visual settings in Design.' },
];

export function CodeEditor({ code, onChange, readOnly }: { code: Code; onChange: (patch: Partial<Code>) => void; readOnly?: boolean }) {
  const [part, setPart] = useState<Part>('html');
  // Preserve oversized pastes locally so they can be trimmed or copied out.
  const [overflow, setOverflow] = useState<{ base: Code; text: Record<Part, string> }>();
  const draft = overflow && PARTS.every(({ id }) => code[id] === overflow.base[id]) ? overflow.text : code;
  const leaving = useRef(false);

  const edit = (text: string) => {
    const { html, css, js, fields } = draft;
    const next = { html, css, js, fields, [part]: text };
    if (codeBytes({ ...code, ...next }) > MAX_CODE_BYTES) {
      setOverflow({ base: code, text: next });
      return;
    }
    setOverflow(undefined);
    onChange(next);
  };

  const size = useMemo(() => codeBytes({ ...code, ...draft }), [code, draft]);
  const fieldError = useMemo(() => readFields(draft.fields).error, [draft.fields]);
  const hint = PARTS.find((p) => p.id === part)!.hint;

  return (
    <div className="flex min-h-0 flex-col gap-4">
      <Tabs value={part} onValueChange={(v) => setPart(v as Part)} variant="segment" className="self-start">
        <TabsList aria-label="Part of the code">
          {PARTS.map((p) => (
            <TabsTrigger key={p.id} value={p.id} className="min-h-11 px-4">{p.label}</TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      <p className="text-sm leading-6 text-muted-foreground">{hint}</p>
      <textarea
        value={draft[part]}
        onChange={(e) => edit(e.target.value)}
        readOnly={readOnly}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        aria-label={`${PARTS.find((p) => p.id === part)!.label} code`}
        className="min-h-[24rem] w-full flex-1 resize-y rounded-xl bg-muted p-4 text-[13px] leading-6 text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
        style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', tabSize: 2 }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') { leaving.current = true; return; }
          const leave = leaving.current;
          leaving.current = false;
          if (e.key !== 'Tab' || readOnly || e.shiftKey || leave) return;
          // Tab indents here; Escape then Tab leaves the box, as browsers expect.
          e.preventDefault();
          const el = e.currentTarget;
          const { selectionStart: a, selectionEnd: b, value } = el;
          edit(value.slice(0, a) + '  ' + value.slice(b));
          requestAnimationFrame(() => el.setSelectionRange(a + 2, a + 2));
        }}
      />
      <div className="flex flex-wrap justify-between gap-2 text-sm text-muted-foreground">
        <span className={part === 'fields' && fieldError ? 'text-danger' : undefined}>{part === 'fields' && fieldError ? fieldError : 'Tab indents. Escape, then Tab, moves on.'}</span>
        <span className={size > MAX_CODE_BYTES ? 'text-danger' : undefined}>
          {Math.ceil(size / 1000)} of {MAX_CODE_BYTES / 1000} KB{size > MAX_CODE_BYTES ? '. Too big to save.' : ''}
        </span>
      </div>
    </div>
  );
}
