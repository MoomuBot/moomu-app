// The design's own code, in StreamElements' four parts. Changes reach the
// preview half a second after typing stops.
import { useEffect, useRef, useState } from 'react';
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
  const [draft, setDraft] = useState<Record<Part, string>>({ html: code.html, css: code.css, js: code.js, fields: code.fields });
  const timer = useRef<number>(0);
  const typing = useRef(false);
  const leaving = useRef(false);

  // Someone else changed the code (an import, a reset): show theirs.
  useEffect(() => {
    if (!typing.current) setDraft({ html: code.html, css: code.css, js: code.js, fields: code.fields });
  }, [code.html, code.css, code.js, code.fields]);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const edit = (text: string) => {
    const next = { ...draft, [part]: text };
    setDraft(next);
    typing.current = true;
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      typing.current = false;
      onChange({ [part]: text });
    }, 500);
  };

  const size = codeBytes({ ...code, ...draft });
  const fieldError = readFields(draft.fields).error;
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
