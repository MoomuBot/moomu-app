// /s/{login}: the rewards viewers can buy with the channel's points, and the
// leaderboard with a lookup.
import { useEffect } from 'react';
import { Board } from './Leaderboard';
import { Card, Failed, Missing, Waiting, num, ready } from './shared';
import { usePage, usePages } from './pages';

function every(m: number): string {
  if (m % 1440 === 0) return m === 1440 ? 'day' : m === 10080 ? 'week' : `${m / 1440} days`;
  if (m % 60 === 0) return m === 60 ? 'hour' : `${m / 60} hours`;
  return m === 1 ? 'minute' : `${m} minutes`;
}

export function Store({ login }: { login: string }) {
  const [data, retry] = usePage(usePages().store);
  useEffect(() => { document.title = ready(data) ? `${data.channel}’s ${data.pointsName} · moomu` : 'Rewards · moomu'; }, [data]);

  if (data === null) return <Waiting label="Loading rewards"/>;
  if (data === 'failed') return <Failed what="rewards" retry={retry}/>;
  if (!ready(data)) return <Missing title="No points here" lead={`${login} doesn’t keep loyalty points on moomu, or the link has a typo.`}/>;
  const pts = data.pointsName || 'points';
  return (
    <div className="flex flex-col gap-6">
      <Card title="Rewards" lead={<>
        {data.items.length
          ? <>Use any linked account to type <code className="font-mono text-foreground">!redeem</code> and the reward number in {data.channel}'s chat, like <code className="font-mono text-foreground">!redeem {data.items[0].number}</code>.</>
          : data.storeOn ? 'No rewards yet.' : 'The rewards are closed right now.'}
        {' '}Type <code className="font-mono text-foreground">!{pts.replace(/ /g, '')}</code> in chat to check your balance.
      </>}>
        {data.items.length > 0 && (
          <ul className="flex flex-col divide-y divide-border">
            {data.items.map((i) => (
              <li key={i.number} className={`grid grid-cols-[2.5rem_minmax(0,1fr)_auto] items-start gap-3 py-4 ${i.stock === 0 ? 'opacity-60' : ''}`}>
                <span className="text-right text-lg font-semibold tabular-nums leading-6 text-brand-ink">{i.number}</span>
                <div className="min-w-0">
                  <p className="font-semibold">{i.name}</p>
                  {i.description && <p className="mt-1 text-sm leading-6 text-muted-foreground">{i.description}</p>}
                  {(i.stock != null || i.cooldown > 0 || i.input) && (
                    <p className="mt-1 text-xs leading-5 text-muted-foreground">
                      {[
                        i.stock === 0 ? 'Sold out' : i.stock != null ? `${num(i.stock)} left` : null,
                        i.cooldown ? `Once a ${every(i.cooldown)}` : null,
                        i.tts ? 'Read your message aloud on stream · !tts your message' : i.input ? 'Add a message after the number' : null,
                      ].filter(Boolean).join(' · ')}
                    </p>
                  )}
                </div>
                <span className="text-sm font-semibold tabular-nums">{num(i.cost)}<span className="max-sm:sr-only"> {pts}</span></span>
              </li>
            ))}
          </ul>
        )}
      </Card>
      <Board login={login} data={data} />
    </div>
  );
}
