// /s/{login}: the rewards viewers can buy with the channel's points, and the
// leaderboard with a lookup.
import { useEffect } from 'react';
import { SiteFrame } from '@/app/ui/site';
import { ChannelSection } from './Channel';
import { Board, storeOf } from './Leaderboard';
import { Card, Empty, Missing, Waiting, num, ready, useLoad } from './shared';

function every(m: number): string {
  if (m % 1440 === 0) return m === 1440 ? 'day' : m === 10080 ? 'week' : `${m / 1440} days`;
  if (m % 60 === 0) return m === 60 ? 'hour' : `${m / 60} hours`;
  return m === 1 ? 'minute' : `${m} minutes`;
}

export function Store({ login, signedIn }: { login: string; signedIn: boolean }) {
  const data = useLoad(() => storeOf(login, { profile: true }), [login]);
  useEffect(() => { document.title = ready(data) ? `${data.channel}’s ${data.pointsName} · moomu` : 'Rewards · moomu'; }, [data]);

  if (!ready(data)) {
    return (
      <SiteFrame signedIn={signedIn} wide>
        {data === null ? <Waiting label="Loading the rewards" />
          : data === 'missing' ? <Missing title="No points here" lead={`${login} doesn’t keep loyalty points on moomu, or the link has a typo.`} />
          : <Missing title="This page didn’t load" lead="We couldn’t reach moomu. Refresh to try again." />}
      </SiteFrame>
    );
  }
  const pts = data.pointsName || 'points';
  return (
    <ChannelSection login={login} signedIn={signedIn} tab="store" profile={data.profile}>
      <div className="flex flex-col gap-6">
        <div className="max-w-2xl">
          <p className="text-base leading-7 text-muted-foreground">
            Use any account you’ve linked to Moomu to redeem {pts} in {data.channel}’s chat. Type <code className="font-mono text-foreground">!{pts.replace(/ /g, '')}</code> in chat to check your balance.
          </p>
        </div>
        <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_24rem]">
          <Card title="Rewards" lead={data.items.length ? <>Type <code className="font-mono text-foreground">!redeem</code> and the number in chat, like <code className="font-mono text-foreground">!redeem {data.items[0].number}</code>.</> : undefined}>
            {data.items.length ? (
              <ul className="flex flex-col divide-y divide-border">
                {data.items.map((i) => (
                  <li key={i.number} className={`grid grid-cols-[3rem_minmax(0,1fr)_auto] items-start gap-4 py-4 ${i.stock === 0 ? 'opacity-60' : ''}`}>
                    <span className="text-right text-3xl font-extrabold tabular-nums leading-none text-blue dark:text-brand-ink">{i.number}</span>
                    <div className="min-w-0">
                      <p className="font-semibold">{i.name}</p>
                      {i.description && <p className="mt-1 text-sm leading-6 text-muted-foreground">{i.description}</p>}
                      {(i.stock != null || i.cooldown > 0 || i.input) && (
                        <p className="mt-1 text-xs leading-5 text-muted-foreground">
                          {[
                            i.stock === 0 ? 'Sold out' : i.stock != null ? `${num(i.stock)} left` : null,
                            i.cooldown ? `Once a ${every(i.cooldown)}` : null,
                            i.input ? `Add a message after the number` : null,
                          ].filter(Boolean).join(' · ')}
                        </p>
                      )}
                    </div>
                    <span className="font-mono text-base font-bold tabular-nums">{num(i.cost)}<span className="sr-only"> {pts}</span></span>
                  </li>
                ))}
              </ul>
            ) : <Empty>{data.storeOn ? 'No rewards yet.' : 'The rewards are closed right now.'}</Empty>}
          </Card>
          <Board login={login} data={data} />
        </div>
      </div>
    </ChannelSection>
  );
}
