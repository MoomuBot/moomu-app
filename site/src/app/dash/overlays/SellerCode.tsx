import { Picker } from '@/app/ui/Picker';
import { Button } from '@/components/motion/button/base';
import { useState } from 'react';
import { Play } from 'lucide-react';
import { FileDrop } from '@/app/ui/FileDrop';
import { type Part } from './catalog';
import { type Source } from './marketClient';
import { readFields } from './model';

const tabs = {html:'HTML',css:'CSS',js:'JS',fields:'Fields'};
type FileKey = keyof typeof tabs;
const keys = Object.keys(tabs) as FileKey[];
export const emptySource:Source = {format:'moomu',html:'',css:'',js:'',fields:''};
const bytes = (src:Source)=>new Blob(keys.map(k=>src[k])).size;
const limit = 95000;
const filenames: Record<string,FileKey> = {
  'html.txt':'html','css.txt':'css','js.txt':'js','fields.txt':'fields','fields.json':'fields',
};

export function sourceIssue(src:Source) {
  if (bytes(src)>limit) return 'Keep the four files under 95 KB per piece.';
  if (!src.html.trim() && !src.js.trim()) return 'Add HTML or JavaScript for this piece.';
  return readFields(src.fields).error;
}
export function SellerCode({part,src,readOnly,change,run,running}:{
  part:Part;src:Source;readOnly:boolean;change:(source:Source)=>void;run:()=>void;running:boolean;
}) {
  const [key,select] = useState<FileKey>('html');
  const [error,fail] = useState('');
  const [busy,wait] = useState(false);
  const issue = sourceIssue(src);
  const screen = part.id==='screen';
  async function importFiles(files:File[]) {
    if (!files.length) return;
    fail(''); wait(true);
    try {
      if (files.length>4 || files.reduce((sum,file)=>sum+file.size,0)>limit) throw Error('Choose up to four files totaling 95 KB or less.');
      const values:Partial<Record<FileKey,string>> = {};
      for (const file of files) {
        const name=file.name.toLowerCase();
        const ext=name.split('.').at(-1);
        const target = Object.hasOwn(filenames,name) ? filenames[name] : ext==='json' ? 'fields' :
          ext==='html' || ext==='css' || ext==='js' ? ext : undefined;
        if (!target || target in values) throw Error('Use one file per tab. Choose .html, .css, .js or fields.json, or use HTML.txt, CSS.txt and JS.txt.');
        values[target]=await file.text();
      }
      const next = {...src,...values};
      if (bytes(next)>limit) throw Error('The combined files exceed 95 KB.');
      if (keys.some(k=>values[k]!==undefined && src[k].trim() && src[k]!=='{}') &&
          !confirm('Replace the matching tabs with the selected files?')) return;
      select(keys.find(k=>k in values)!);
      change(next);
    } catch(e) { fail((e as Error).message); }
    finally { wait(false); }
  }
  return <section className="seller-code">
    <div className="seller-code-head">
      <h3>{part.name} code</h3>
      {screen ? <span>Offline screen</span> :
        <Picker label="Widget format" disabled={readOnly} value={src.format} onChange={v=>change({...src,format:v as Source['format']})}
          options={[{value:'moomu',label:'Moomu'},{value:'streamelements',label:'StreamElements'}]}/>}
    </div>
    <div className="seller-code-files" role="group" aria-label="Source tabs">
      {keys.map(k=><Button variant="plain" key={k} aria-pressed={key===k} onClick={()=>select(k)}>{tabs[k]}</Button>)}
    </div>
    <textarea key={key} aria-label={tabs[key]+' source'} spellCheck={false} autoCorrect="off" autoCapitalize="off" wrap="off"
      value={src[key]} readOnly={readOnly || busy}
      onChange={e=>{fail('');change({...src,[key]:e.target.value});}}
      onKeyDown={e=>{
        if (e.key==='Enter' && (e.ctrlKey || e.metaKey) && !issue) {e.preventDefault();run();}
      }}/>
    <div className="seller-code-head">
      <span>{(bytes(src)/1000).toFixed(1)} / 95 KB</span>
      <Button variant="plain" className="seller-primary" disabled={!!issue || busy} onClick={run}><Play/>{running?'Restart':'Run preview'}</Button>
    </div>
    {(error || (bytes(src)>0 && issue)) && <p role="alert">{error || issue}</p>}
    {!readOnly && <FileDrop label="Source files" title={busy ? 'Reading files…' : 'Drop source files or browse'}
      accept=".html,.txt,.css,.js,.json" description="HTML, CSS, JS and fields.json or .txt files · 95 KB total"
      maxFiles={4} compact disabled={busy} onFiles={importFiles}/>}
    <details><summary>Writing and exporting this piece</summary>
      <p>Use self-contained code. Moomu runs each custom piece in an isolated frame with external scripts, requests and remote assets restricted. Keep private keys, source URLs and personal data out of the files.</p>
      {screen ? <p>Build a standalone screen using HTML, CSS, JavaScript and Moomu.fields defaults. The OBS file has no event feed.</p>
        : src.format==='streamelements' ? <p>Listen for onWidgetLoad and onEventReceived. The ZIP contains your four files as written. Test in StreamElements before publishing.</p>
        : <p>Read Moomu.fields for settings. Use Moomu.on to listen for {part.id==='alert'?'alert events and call Moomu.done(id) when finished':part.id==='chat'?'chat events':'event updates'}. The StreamElements export adapts the supported event types. Test the export before publishing.</p>}
      <p>Use the Fields tab for one JSON object of settings. Press Ctrl or Command and Enter to run the preview with sample events.</p>
    </details>
  </section>;
}
