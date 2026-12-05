// Ranked lists on the public pages: the points leaderboard and the chat stats
// lists. Every row carries a thin meter under its name, sized against the
// first row, so the gaps between places read at a glance without reading a
// single number. That meter is the one mark the public pages share.

import { useState, type ReactNode } from 'react';
import { api, type PublicViewer } from './api';
import { num } from './ui';

function Meter({ value, top }: { value: number; top: number }) {
  const w = top > 0 ? Math.max(2, (value / top) * 100) : 0;
  return <span className="meter" aria-hidden="true"><span style={{ width: `${w}%` }} /></span>;
}

/** The points leaderboard as a table: place, viewer, balance. `mine` marks a
 *  viewer found with the lookup when they are on the board. */
export function Board({ rows, unit, mine }: { rows: PublicViewer[]; unit: string; mine?: string }) {
  const top = Math.max(1, ...rows.map((r) => r.balance));
  const me = mine?.toLowerCase();
  return (
    <table className="board">
      <thead>
        <tr><th scope="col" className="board-n">Rank</th><th scope="col">Viewer</th><th scope="col" className="board-v">{unit}</th></tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.rank} className={(r.rank <= 3 ? 'podium' : '') + (me && r.name.toLowerCase() === me ? ' mine' : '')}>
            <td className="board-n">{r.rank}</td>
            <th scope="row" className="board-who"><span className="board-name">{r.name}</span><Meter value={r.balance} top={top} /></th>
            <td className="board-v">{num(r.balance)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** "Find your rank": anyone's balance and place, on the board or not. */
export function RankLookup({ login, unit, onFound }: { login: string; unit: string; onFound?(name: string | null): void }) {
  const [who, setWho] = useState('');
  const [found, setFound] = useState<PublicViewer | null | 'none'>(null);
  const [busy, setBusy] = useState(false);
  const look = async () => {
    const q = who.trim().replace(/^@/, '');
    if (!q) return;
    setBusy(true);
    try {
      const v = (await api.publicStore(login, q)).viewer ?? null;
      setFound(v ?? 'none');
      onFound?.(v && v.balance > 0 ? v.name : null);
    } catch {
      setFound('none');
      onFound?.(null);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="lookup">
      <form className="pub-look" onSubmit={(e) => { e.preventDefault(); void look(); }}>
        <label className="sr-only" htmlFor="rank-who">Your Twitch name</label>
        <input id="rank-who" className="input" placeholder="Your Twitch name" maxLength={26} autoComplete="off" spellCheck={false}
          value={who} onChange={(e) => { setWho(e.target.value); setFound(null); }} />
        <button className="btn primary" type="submit" disabled={busy || !who.trim()}>Find my rank</button>
      </form>
      <p className="pub-found" aria-live="polite">
        {found === 'none' && <>No {unit} found for <b>{who.trim().replace(/^@/, '')}</b> yet.</>}
        {found && found !== 'none' && (found.balance > 0
          ? <><b>{found.name}</b> is <b>#{num(found.rank)}</b> with <b>{num(found.balance)}</b> {unit}.</>
          : <><b>{found.name}</b> has no {unit} yet.</>)}
      </p>
    </div>
  );
}

/** A short ranked list for the chat stats page, with the same meter. */
export function Ranked({ rows, unit }: { rows: { key: string; label: ReactNode; value: number; img?: string }[]; unit?: string }) {
  const top = Math.max(1, ...rows.map((r) => r.value));
  return (
    <ol className="ranked">
      {rows.map((r, i) => (
        <li key={r.key} className={i < 3 ? 'podium' : undefined}>
          <span className="ranked-n">{i + 1}</span>
          {r.img && <img className="ranked-img" src={r.img} alt="" loading="lazy" referrerPolicy="no-referrer" />}
          <span className="ranked-label"><span className="ranked-text">{r.label}</span><Meter value={r.value} top={top} /></span>
          <span className="ranked-v">{num(r.value)}{unit && <span className="sr-only"> {unit}</span>}</span>
        </li>
      ))}
    </ol>
  );
}
