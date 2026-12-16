// A small fake of the Twitch endpoints Moomu calls, for tests. Start the
// Worker with `npm run dev:test` so it talks to this instead of Twitch.
//
//   node tools/fake-twitch.mjs          # runs on :8788 until stopped
//   import { startFakeTwitch } from './fake-twitch.mjs'   # from a test
//
// It knows one streamer (FAKE_USER below). The authorize page approves at
// once and sends the browser back, so a test or a browser can sign in with no
// Twitch account. A test signs in as someone else by setting `state.as` to
// one of `state.users`.
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';

export const FAKE_PORT = Number(process.env.FAKE_TWITCH_PORT || 8788);
export const FAKE_USER = {
  id: '424242', login: 'moomutester', display_name: 'MoomuTester',
  profile_image_url: '',
};
/** The one password the fake Have I Been Pwned lists. */
export const BREACHED_PASSWORD = 'correct horse battery staple';
export const CLIENT_ID = 't9z14i1qdp044der47bq7lpu5w0eru';
export const CLIENT_SECRET = 'local-dev-client-secret';
const SCOPES = ['moderator:read:followers', 'channel:read:subscriptions', 'bits:read',
                'user:read:chat', 'user:bot', 'channel:bot'];
export const MOD_SCOPES = ['moderator:manage:chat_messages', 'moderator:manage:banned_users'];
export const LOYALTY_SCOPES = ['moderator:read:chatters'];
export const REDEEM_SCOPE = 'channel:manage:redemptions';
const REDEMPTION_TYPE = 'channel.channel_points_custom_reward_redemption.add';
const ALERT_TYPES = new Set(['channel.charity_campaign.donate', 'channel.ad_break.begin', 'channel.hype_train.begin',
  'channel.hype_train.progress', 'channel.hype_train.end', 'channel.prediction.begin', 'channel.prediction.lock',
  'channel.prediction.end', 'channel.poll.begin', 'channel.poll.end']);
export const COMMAND_SCOPES = ['clips:edit', 'channel:manage:broadcast', 'moderator:read:followers'];
// What Moomu Chat and Moomu Control use, through Moomu (moomu_core::auth::APP_SCOPES).
export const APP_SCOPES = ['chat:read', 'user:write:chat', 'moderator:manage:banned_users', 'moderator:manage:chat_messages',
  'channel:manage:vips', 'channel:manage:moderators', 'moderator:manage:shoutouts', 'moderator:read:suspicious_users',
  'channel:read:redemptions', 'channel:read:hype_train', 'channel:read:polls', 'channel:read:predictions',
  'channel:read:subscriptions', 'moderator:read:followers', 'moderator:read:chatters', 'channel:manage:broadcast',
  'channel:read:ads', 'channel:edit:commercial', 'channel:manage:ads'];

export function startFakeTwitch(port = FAKE_PORT) {
  const state = {
    subscriptions: [],
    codes: new Map(),     // code -> scopes granted
    userTokens: new Map(), // token -> scopes
    tokenRequests: [],
    // Set to a status (such as 403) to make every subscription request fail.
    failSubscriptions: null,
    // Set to a status (such as 503) to make deleting subscriptions fail.
    failDeletes: null,
    revoked: [],
    // Chat lines Moomu's bot sent.
    chatSent: [],
    // Clips made: { broadcaster, by } (the user whose token made it).
    clips: [],
    // User ids the channel does not let clip; Twitch answers 403.
    noClipping: [],
    // Twitch shoutout cards Moomu sent: the query of each.
    shoutouts: [],
    // Ad breaks Moomu started: { broadcaster_id, length }.
    commercials: [],
    // Scopes authorize may grant: what was asked for, limited to these.
    // Tests narrow it to check "scopes".
    grant: [...SCOPES, ...MOD_SCOPES, ...LOYALTY_SCOPES, ...COMMAND_SCOPES, ...APP_SCOPES, REDEEM_SCOPE],
    // Channel point rewards Moomu made: id -> the body last sent.
    rewards: new Map(),
    // Redemptions Moomu settled: { reward_id, id, status }.
    settled: [],
    // The channel's title and category, changed by !settitle and !setgame.
    channelInfo: { title: 'Cozy builds', game_id: '509658', game_name: 'Just Chatting' },
    // user id -> followed_at, for !followage.
    follows: new Map(),
    refreshTokens: new Map(), // refresh token -> scopes
    // Seconds new user tokens last. A test sets 0 to make Moomu refresh.
    tokenTtl: 14000,
    // Deletes, timeouts and unbans, as Moomu asked for them.
    modActions: [],
    banned: new Set(),
    // Who is in each channel's chat: broadcaster id -> [{ user_id, user_login, user_name }].
    chatters: new Map(),
    // Twitch users besides FAKE_USER, found by login: login -> { id, login, display_name }.
    users: new Map(),
    // Who the next sign in is, when not FAKE_USER: one of `users`.
    as: null,
    tokenUsers: new Map(), // token -> user
  };

  const json = (res, status, body) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  const readBody = (req) => new Promise((resolve) => {
    let b = '';
    req.on('data', (c) => { b += c; });
    req.on('end', () => resolve(b));
  });

  const issue = (scopes, user = FAKE_USER) => {
    const token = 'user-' + randomUUID();
    const refresh = 'refresh-' + randomUUID();
    state.userTokens.set(token, scopes);
    state.tokenUsers.set(token, user);
    state.refreshTokens.set(refresh, scopes);
    return { access_token: token, refresh_token: refresh, expires_in: state.tokenTtl,
             scope: scopes, token_type: 'bearer' };
  };

  // Kick: one streamer, webhooks signed with this key.
  const kickKeys = generateKeyPairSync('rsa', { modulusLength: 2048 });
  state.kick = {
    user: { user_id: 777001, name: 'KickHaru', email: '', profile_picture: '' },
    slug: 'kickharu',
    codes: new Map(),     // code -> scope asked
    asked: [],            // every scope string an authorize page was asked for
    refreshScopes: new Map(),
    tokens: new Set(),
    subscriptions: [],
    chat: [],
    bans: [],
    deleted: [],
    verifiers: [],
    tokenScopes: new Map(), // token -> scope string
    rewards: new Map(),     // id -> the body last sent
    settled: [],            // { action, ids }
    publicKey: kickKeys.publicKey.export({ type: 'spki', format: 'pem' }),
    /** Kick's signature over `id.timestamp.body`. */
    sign: (id, timestamp, body) => sign('sha256', Buffer.from(`${id}.${timestamp}.${body}`), kickKeys.privateKey).toString('base64'),
  };
  function kick(req, res, url, body, auth) {
    const k = state.kick;
    const path = url.pathname.slice('/kick'.length);
    const authed = () => k.tokens.has(auth.replace(/^Bearer /, ''));
    if (req.method === 'GET' && path === '/oauth/authorize') {
      const redirect = new URL(url.searchParams.get('redirect_uri'));
      if (url.searchParams.get('code_challenge_method') !== 'S256') return json(res, 400, { message: 'PKCE needed' });
      const code = 'kick-code-' + randomUUID();
      k.codes.set(code, url.searchParams.get('scope') || '');
      k.asked.push(url.searchParams.get('scope') || '');
      redirect.searchParams.set('code', code);
      redirect.searchParams.set('state', url.searchParams.get('state'));
      res.writeHead(302, { Location: redirect.toString() });
      return res.end();
    }
    if (req.method === 'POST' && path === '/oauth/token') {
      const p = new URLSearchParams(body);
      if (p.get('client_secret') !== 'local-dev-kick-secret') return json(res, 401, { error: 'bad secret' });
      if (p.get('grant_type') === 'authorization_code') {
        if (!k.codes.has(p.get('code'))) return json(res, 400, { error: 'bad code' });
        k.verifiers.push(p.get('code_verifier'));
      }
      // Kick grants what was asked, and a renewal keeps it.
      const scope = p.get('grant_type') === 'authorization_code'
        ? k.codes.get(p.get('code'))
        : (k.refreshScopes.get(p.get('refresh_token')) ?? 'user:read chat:write');
      k.codes.delete(p.get('code'));
      const token = 'kick-token-' + randomUUID();
      const refresh = 'kick-refresh-' + randomUUID();
      k.tokens.add(token);
      k.tokenScopes.set(token, scope);
      k.refreshScopes.set(refresh, scope);
      return json(res, 200, { access_token: token, refresh_token: refresh,
                              expires_in: 7200, scope, token_type: 'Bearer' });
    }
    if (req.method === 'POST' && path === '/oauth/revoke') return json(res, 200, {});
    if (path === '/api/public-key') return json(res, 200, { data: { public_key: k.publicKey } });
    if (!authed()) return json(res, 401, { message: 'Unauthorized' });
    if (req.method === 'GET' && path === '/api/users') return json(res, 200, { data: [k.user] });
    if (req.method === 'GET' && path === '/api/channels') {
      return json(res, 200, { data: [{ broadcaster_user_id: k.user.user_id, slug: k.slug, stream: { is_live: true, viewer_count: 7 } }] });
    }
    if (path === '/api/events/subscriptions') {
      if (req.method === 'POST') {
        const b = JSON.parse(body);
        const made = b.events.map((e) => ({ name: e.name, version: e.version, subscription_id: randomUUID() }));
        k.subscriptions.push(...made.map((m) => ({ ...m, id: m.subscription_id })));
        return json(res, 200, { data: made, message: 'OK' });
      }
      if (req.method === 'GET') {
        return json(res, 200, { data: k.subscriptions.map((s) => ({ id: s.id, event: s.name, version: s.version, method: 'webhook' })) });
      }
      if (req.method === 'DELETE') {
        const ids = url.searchParams.getAll('id');
        k.subscriptions = k.subscriptions.filter((s) => !ids.includes(s.id));
        res.writeHead(204); return res.end();
      }
    }
    if (req.method === 'POST' && path === '/api/chat') {
      k.chat.push(JSON.parse(body));
      return json(res, 200, { data: { is_sent: true, message_id: randomUUID() }, message: 'OK' });
    }
    if (req.method === 'DELETE' && path.startsWith('/api/chat/')) {
      k.deleted.push(path.slice('/api/chat/'.length));
      res.writeHead(204); return res.end();
    }
    if (req.method === 'POST' && path === '/api/moderation/bans') {
      k.bans.push(JSON.parse(body));
      return json(res, 200, { data: {}, message: 'OK' });
    }
    if (path.startsWith('/api/channels/rewards')) {
      const scope = k.tokenScopes.get(auth.replace(/^Bearer /, '')) || '';
      if (!scope.split(' ').includes('channel:rewards:write')) return json(res, 403, { message: 'Forbidden' });
      const rest = path.slice('/api/channels/rewards'.length);
      if (req.method === 'POST' && (rest === '/redemptions/accept' || rest === '/redemptions/reject')) {
        k.settled.push({ action: rest.slice('/redemptions/'.length), ids: JSON.parse(body).ids });
        return json(res, 200, { data: [], message: 'OK' });
      }
      if (req.method === 'POST' && rest === '') {
        const made = 'kr-' + randomUUID();
        k.rewards.set(made, JSON.parse(body));
        return json(res, 200, { data: { id: made, ...JSON.parse(body) }, message: 'OK' });
      }
      const id = decodeURIComponent(rest.slice(1));
      if (!k.rewards.has(id)) return json(res, 404, { message: 'Not found' });
      if (req.method === 'PATCH') {
        k.rewards.set(id, { ...k.rewards.get(id), ...JSON.parse(body) });
        return json(res, 200, { data: { id, ...k.rewards.get(id) }, message: 'OK' });
      }
      if (req.method === 'DELETE') { k.rewards.delete(id); res.writeHead(204); return res.end(); }
    }
    return json(res, 404, { message: 'not found' });
  }

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, `http://localhost:${port}`);
    const auth = req.headers.authorization || '';
    const body = await readBody(req);

    // For browser runs, where the test cannot reach `state`: add a Twitch
    // user (?login=&id=) and sign in as them next, or ?login= alone to go
    // back to FAKE_USER.
    if (req.method === 'POST' && url.pathname === '/_test/as') {
      const login = (url.searchParams.get('login') || '').toLowerCase();
      const id = url.searchParams.get('id');
      if (id) state.users.set(login, { id, login, display_name: url.searchParams.get('name') || login, profile_image_url: '' });
      state.as = id ? state.users.get(login) : null;
      return json(res, 200, { as: state.as });
    }

    if (req.method === 'GET' && url.pathname === '/oauth2/authorize') {
      const redirect = new URL(url.searchParams.get('redirect_uri'));
      if (url.searchParams.get('client_id') !== CLIENT_ID) return json(res, 400, { message: 'bad client id' });
      const code = 'code-' + randomUUID();
      const asked = (url.searchParams.get('scope') || '').split(' ').filter(Boolean);
      state.codes.set(code, asked.filter((s) => state.grant.includes(s)));
      state.codeUsers = state.codeUsers || new Map();
      state.codeUsers.set(code, state.as || FAKE_USER);
      state.lastAuthorize = Object.fromEntries(url.searchParams);
      redirect.searchParams.set('code', code);
      redirect.searchParams.set('scope', state.codes.get(code).join(' '));
      redirect.searchParams.set('state', url.searchParams.get('state'));
      res.writeHead(302, { Location: redirect.toString() });
      return res.end();
    }

    if (req.method === 'POST' && url.pathname === '/oauth2/token') {
      const p = new URLSearchParams(body);
      state.tokenRequests.push(Object.fromEntries(p));
      if (p.get('client_id') !== CLIENT_ID || p.get('client_secret') !== CLIENT_SECRET) {
        return json(res, 403, { status: 403, message: 'invalid client secret' });
      }
      if (p.get('grant_type') === 'client_credentials') {
        return json(res, 200, { access_token: 'app-token', expires_in: 5000000, token_type: 'bearer' });
      }
      if (p.get('grant_type') === 'authorization_code') {
        const scopes = state.codes.get(p.get('code'));
        if (!scopes) return json(res, 400, { status: 400, message: 'Invalid authorization code' });
        state.codes.delete(p.get('code'));
        return json(res, 200, issue(scopes, state.codeUsers.get(p.get('code'))));
      }
      if (p.get('grant_type') === 'refresh_token') {
        const scopes = state.refreshTokens.get(p.get('refresh_token'));
        if (!scopes) return json(res, 400, { status: 400, message: 'Invalid refresh token' });
        state.refreshTokens.delete(p.get('refresh_token'));
        return json(res, 200, issue(scopes));
      }
      return json(res, 400, { message: 'unsupported grant' });
    }

    if (req.method === 'POST' && url.pathname === '/oauth2/revoke') {
      const p = new URLSearchParams(body);
      if (p.get('client_id') !== CLIENT_ID) return json(res, 400, { status: 400, message: 'Invalid client' });
      if (!state.userTokens.delete(p.get('token'))) return json(res, 400, { status: 400, message: 'Invalid token' });
      state.revoked.push(p.get('token'));
      res.writeHead(200);
      return res.end();
    }

    if (req.method === 'GET' && url.pathname === '/oauth2/validate') {
      const token = auth.replace(/^OAuth /, '');
      const scopes = state.userTokens.get(token);
      if (!scopes) return json(res, 401, { status: 401, message: 'invalid access token' });
      const user = state.tokenUsers.get(token) || FAKE_USER;
      return json(res, 200, { client_id: CLIENT_ID, login: user.login, scopes,
                              user_id: user.id, expires_in: 14000 });
    }

    // Helix: needs a Client-Id and a token Twitch knows.
    if (url.pathname.startsWith('/helix/')) {
      const token = auth.replace(/^Bearer /, '');
      if (req.headers['client-id'] !== CLIENT_ID) return json(res, 401, { message: 'bad client id' });
      const isApp = token === 'app-token';
      if (!isApp && !state.userTokens.has(token)) return json(res, 401, { message: 'invalid token' });
      const path = url.pathname.slice('/helix'.length);

      if (req.method === 'GET' && path === '/users') {
        const logins = url.searchParams.getAll('login').map((l) => l.toLowerCase());
        const ids = url.searchParams.getAll('id');
        if (!logins.length && !ids.length) {
          if (isApp) return json(res, 400, { message: 'login or id required' });
          return json(res, 200, { data: [state.tokenUsers.get(token) || FAKE_USER] });
        }
        const known = [FAKE_USER, ...state.users.values()];
        return json(res, 200, { data: known.filter((u) => logins.includes(u.login) || ids.includes(u.id)) });
      }
      if (req.method === 'GET' && path === '/chat/chatters') {
        if (isApp) return json(res, 401, { message: 'user token required' });
        if (!state.userTokens.get(token).includes(LOYALTY_SCOPES[0])) return json(res, 401, { message: 'missing scope ' + LOYALTY_SCOPES[0] });
        const q = Object.fromEntries(url.searchParams);
        if (!q.broadcaster_id || !q.moderator_id) return json(res, 400, { message: 'missing ids' });
        const all = state.chatters.get(q.broadcaster_id) || [];
        const first = Number(q.first || 100);
        const from = Number(q.after || 0);
        const data = all.slice(from, from + first);
        const next = from + first < all.length ? String(from + first) : undefined;
        return json(res, 200, { data, pagination: next ? { cursor: next } : {}, total: all.length });
      }
      if (req.method === 'GET' && path === '/streams') {
        const id = url.searchParams.get('user_id');
        return json(res, 200, { data: [{ user_id: id, type: 'live', viewer_count: 40 + Math.floor(Math.random() * 30) }] });
      }
      if (req.method === 'GET' && path === '/eventsub/conduits') {
        return json(res, 200, { data: [{ id: 'fake-conduit', shard_count: 1 }] });
      }
      if (req.method === 'POST' && path === '/eventsub/subscriptions') {
        if (!isApp) return json(res, 400, { message: 'conduits need an app token' });
        if (state.failSubscriptions) return json(res, state.failSubscriptions, { message: 'subscription missing proper authorization' });
        const s = JSON.parse(body);
        // These need scopes from Allow alerts, which a plain sign in does not give.
        if (ALERT_TYPES.has(s.type) && ![...state.userTokens.values()].some((sc) => sc.includes('channel:read:polls'))) {
          return json(res, 403, { message: 'subscription missing proper authorization' });
        }
        if (s.type === REDEMPTION_TYPE && ![...state.userTokens.values()].some((sc) => sc.includes(REDEEM_SCOPE))) {
          return json(res, 403, { message: 'subscription missing proper authorization' });
        }
        const same = state.subscriptions.find((x) => x.type === s.type
          && JSON.stringify(x.condition) === JSON.stringify(s.condition));
        if (same) return json(res, 409, { status: 409, message: 'subscription already exists' });
        const sub = { id: randomUUID(), status: 'enabled', type: s.type, version: s.version,
                      condition: s.condition, transport: s.transport, created_at: new Date().toISOString(), cost: 0 };
        state.subscriptions.push(sub);
        return json(res, 202, { data: [sub], total: state.subscriptions.length });
      }
      if (req.method === 'GET' && path === '/eventsub/subscriptions') {
        const uid = url.searchParams.get('user_id');
        const data = state.subscriptions.filter((s) => !uid || Object.values(s.condition).includes(uid));
        return json(res, 200, { data, total: data.length, pagination: {} });
      }
      if (req.method === 'DELETE' && path === '/eventsub/subscriptions') {
        if (!isApp) return json(res, 401, { message: 'app token required' });
        if (state.failDeletes) return json(res, state.failDeletes, { message: 'try again' });
        const i = state.subscriptions.findIndex((s) => s.id === url.searchParams.get('id'));
        if (i < 0) return json(res, 404, { message: 'subscription not found' });
        state.subscriptions.splice(i, 1);
        res.writeHead(204);
        return res.end();
      }
      if (req.method === 'POST' && path === '/chat/messages') {
        // Sent with the app token, as Moomu's bot does.
        if (!isApp) return json(res, 400, { message: 'expected the app token' });
        const m = JSON.parse(body);
        if (!m.broadcaster_id || !m.sender_id || !m.message) return json(res, 400, { message: 'missing fields' });
        const id = randomUUID();
        state.chatSent.push({ ...m, message_id: id });
        return json(res, 200, { data: [{ message_id: id, is_sent: true }] });
      }
      if (path === '/moderation/chat' || path === '/moderation/bans') {
        // Moderation needs the moderator's own token with the right scope.
        if (isApp) return json(res, 401, { message: 'user token required' });
        const need = path === '/moderation/chat' ? MOD_SCOPES[0] : MOD_SCOPES[1];
        if (!state.userTokens.get(token).includes(need)) return json(res, 401, { message: 'missing scope ' + need });
        const q = Object.fromEntries(url.searchParams);
        if (!q.broadcaster_id || !q.moderator_id) return json(res, 400, { message: 'missing ids' });
        if (req.method === 'DELETE' && path === '/moderation/chat') {
          state.modActions.push({ type: 'delete', ...q });
          res.writeHead(204);
          return res.end();
        }
        if (req.method === 'POST') {
          const { data } = JSON.parse(body);
          if (!data?.user_id) return json(res, 400, { message: 'missing user_id' });
          state.banned.add(data.user_id);
          state.modActions.push({ type: 'timeout', ...q, ...data });
          return json(res, 200, { data: [{ broadcaster_id: q.broadcaster_id, moderator_id: q.moderator_id,
                                           user_id: data.user_id, created_at: new Date().toISOString(), end_time: null }] });
        }
        if (req.method === 'DELETE') {
          if (!state.banned.delete(q.user_id)) return json(res, 400, { status: 400, message: 'The user specified in the user_id field is not banned.' });
          state.modActions.push({ type: 'unban', ...q });
          res.writeHead(204);
          return res.end();
        }
      }
      if (path === '/chat/shoutouts' && req.method === 'POST') {
        // Twitch's own shoutout card: a moderator's token with its own scope.
        if (isApp || !state.userTokens.get(token).includes('moderator:manage:shoutouts')) return json(res, 401, { message: 'missing scope moderator:manage:shoutouts' });
        const q = Object.fromEntries(url.searchParams);
        if (!q.from_broadcaster_id || !q.to_broadcaster_id || !q.moderator_id) return json(res, 400, { message: 'missing ids' });
        state.shoutouts.push(q);
        res.writeHead(204);
        return res.end();
      }
      if (path === '/channels' && req.method === 'GET') {
        return json(res, 200, { data: [{ broadcaster_id: url.searchParams.get('broadcaster_id'), ...state.channelInfo }] });
      }
      if (path === '/channels' && req.method === 'PATCH') {
        if (isApp || !state.userTokens.get(token).includes('channel:manage:broadcast')) return json(res, 401, { message: 'missing scope' });
        const b = JSON.parse(body);
        if (b.title) state.channelInfo.title = b.title;
        if (b.game_id) Object.assign(state.channelInfo, { game_id: b.game_id, game_name: b.game_id === '27471' ? 'Minecraft' : 'Game ' + b.game_id });
        res.writeHead(204);
        return res.end();
      }
      if (path === '/search/categories') {
        const q = (url.searchParams.get('query') || '').toLowerCase();
        return json(res, 200, { data: q.startsWith('minecraft') ? [{ id: '27471', name: 'Minecraft' }] : [] });
      }
      if (path === '/channels/followers') {
        if (isApp || !state.userTokens.get(token).includes('moderator:read:followers')) return json(res, 401, { message: 'missing scope' });
        const at = state.follows.get(url.searchParams.get('user_id'));
        return json(res, 200, { total: state.follows.size, data: at ? [{ user_id: url.searchParams.get('user_id'), followed_at: at }] : [] });
      }
      if (path === '/clips' && req.method === 'POST') {
        if (isApp || !state.userTokens.get(token).includes('clips:edit')) return json(res, 401, { message: 'missing scope' });
        const clipper = (state.tokenUsers.get(token) || FAKE_USER).id;
        if (state.noClipping?.includes(clipper)) return json(res, 403, { message: 'clipping is restricted' });
        state.clips.push({ broadcaster: url.searchParams.get('broadcaster_id'), by: clipper, title: url.searchParams.get('title') });
        return json(res, 202, { data: [{ id: 'FakeClipSlug', edit_url: 'https://clips.twitch.tv/FakeClipSlug/edit' }] });
      }
      if (path === '/channels/commercial' && req.method === 'POST') {
        if (isApp || !state.userTokens.get(token).includes('channel:edit:commercial')) return json(res, 401, { message: 'missing scope channel:edit:commercial' });
        const b = JSON.parse(body);
        if (b.broadcaster_id !== FAKE_USER.id) return json(res, 403, { message: 'not your channel' });
        state.commercials.push(b);
        return json(res, 200, { data: [{ length: Math.min(b.length, 180), message: '', retry_after: 480 }] });
      }
      if (path === '/chat/emotes') return json(res, 200, { data: [{ name: 'mapleHi' }, { name: 'mapleGG' }] });
      if (path === '/channel_points/custom_rewards' || path === '/channel_points/custom_rewards/redemptions') {
        if (isApp || !state.userTokens.get(token).includes(REDEEM_SCOPE)) return json(res, 401, { message: 'missing scope ' + REDEEM_SCOPE });
        if (url.searchParams.get('broadcaster_id') !== FAKE_USER.id) return json(res, 403, { message: 'not your channel' });
        const id = url.searchParams.get('id');
        if (path.endsWith('/redemptions')) {
          if (req.method !== 'PATCH' || !id) return json(res, 400, { message: 'bad request' });
          state.settled.push({ reward_id: url.searchParams.get('reward_id'), id, status: JSON.parse(body).status });
          return json(res, 200, { data: [{ id, status: JSON.parse(body).status }] });
        }
        if (req.method === 'POST') {
          const b = JSON.parse(body);
          if ([...state.rewards.values()].some((r) => r.title.toLowerCase() === b.title.toLowerCase())) {
            return json(res, 400, { message: 'CREATE_CUSTOM_REWARD_DUPLICATE_REWARD' });
          }
          const made = randomUUID();
          state.rewards.set(made, b);
          return json(res, 200, { data: [{ id: made, ...b }] });
        }
        if (!id || !state.rewards.has(id)) return json(res, 404, { message: 'reward not found' });
        if (req.method === 'PATCH') {
          state.rewards.set(id, { ...state.rewards.get(id), ...JSON.parse(body) });
          return json(res, 200, { data: [{ id, ...state.rewards.get(id) }] });
        }
        if (req.method === 'DELETE') { state.rewards.delete(id); res.writeHead(204); return res.end(); }
      }
      return json(res, 404, { message: 'not faked: ' + path });
    }

    // A fake Discord webhook API. Any numeric id with a long enough token is
    // a webhook; posts are kept so the tests can read them with
    // GET /_test/discord.
    const hook = url.pathname.match(/^\/discord\/api\/webhooks\/(\d+)\/([\w-]+)(?:\/messages\/(\d+))?$/);
    if (hook) {
      const [, hid, , mid] = hook;
      const posts = (state.discord ??= []);
      if (req.method === 'GET' && !mid) return json(res, 200, { id: hid, name: 'Moomu', channel_id: String(hid), guild_id: '600' });
      if (req.method === 'POST' && !mid) {
        const id = String(900000 + posts.length);
        posts.push({ id, hook: hid, edits: [], ...JSON.parse(body || '{}') });
        return json(res, 200, { id });
      }
      if (req.method === 'PATCH' && mid) {
        const post = posts.find((p) => p.id === mid);
        if (!post) return json(res, 404, { message: 'Unknown Message', code: 10008 });
        post.edits.push(JSON.parse(body || '{}'));
        return json(res, 200, { id: mid });
      }
    }
    if (req.method === 'GET' && url.pathname === '/_test/discord') return json(res, 200, state.discord ?? []);
    // The bot's view of server 600's roles: @everyone, a bot's own role and two for people.
    if (req.method === 'GET' && url.pathname === '/discord/api/guilds/600/roles') {
      if (req.headers.authorization !== 'Bot local-dev-discord-bot') return json(res, 401, { message: '401: Unauthorized' });
      return json(res, 200, [
        { id: '600', name: '@everyone', position: 0, color: 0, managed: false },
        { id: '611', name: 'Stream pings', position: 2, color: 3101398, managed: false },
        { id: '612', name: 'Moomu', position: 3, color: 0, managed: true },
        { id: '613', name: 'Mods', position: 5, color: 0, managed: false },
      ]);
    }

    // Email sign-in: the Worker posts mail here instead of sending it, and
    // the tests read it back with GET /_test/outbox?to=.
    if (req.method === 'POST' && url.pathname === '/outbox') {
      (state.outbox ??= []).push(JSON.parse(body || '{}'));
      return json(res, 200, { messageId: 'fake-' + state.outbox.length });
    }
    if (req.method === 'GET' && url.pathname === '/_test/outbox') {
      const to = url.searchParams.get('to');
      return json(res, 200, (state.outbox ?? []).filter((m) => !to || m.to === to));
    }
    // A fake Have I Been Pwned range API: only BREACHED_PASSWORD is listed.
    if (req.method === 'GET' && url.pathname.startsWith('/pwned/range/')) {
      const prefix = url.pathname.slice('/pwned/range/'.length).toUpperCase();
      const full = createHash('sha1').update(BREACHED_PASSWORD).digest('hex').toUpperCase();
      const lines = ['0018A45C4D1DEF81644B54AB7F969B88D65:0', '00D4F6E8FA6EECAD2A3AA415EEC418D38EC:2'];
      if (full.startsWith(prefix)) lines.push(full.slice(5) + ':3533661');
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      return res.end(lines.join('\r\n'));
    }

    // A stand-in for StreamElements' API, for the import.
    // A fake Kick (id.kick.com under /kick, api.kick.com under /kick/api).
    if (url.pathname.startsWith('/kick/')) return kick(req, res, url, body, auth);

    if (url.pathname.startsWith('/se/')) {
      if (auth !== 'Bearer se-test-jwt') return json(res, 401, { message: 'Unauthorized' });
      const p = url.pathname.slice(3);
      if (p === '/channels/me') return json(res, 200, { _id: 'se123', username: FAKE_USER.login });
      if (p === '/bot/commands/se123') return json(res, 200, [
        { command: 'discord', reply: 'Join us, ${user.name}!', accessLevel: 100, cooldown: { global: 30, user: 60 }, aliases: ['dc'], enabled: true },
        { command: 'lurk', reply: 'already here' },
      ]);
      if (p === '/bot/timers/se123') return json(res, 200, [{ name: 'Socials', messages: ['Follow!'], onlineInterval: 15, chatLines: 5, enabled: true }]);
      if (p === '/points/se123/top') return json(res, 200, { _total: 2, users: [{ username: FAKE_USER.login, points: 500 }, { username: 'nobody_here', points: 9 }] });
      if (p === '/points/se123/watchtime') return json(res, 200, { _total: 1, users: [{ username: FAKE_USER.login, minutes: 125 }] });
    }

    // Stand-ins for the public services the bot's built-in commands read.
    if (url.pathname.startsWith('/lookup/')) {
      const [kind, arg] = url.pathname.slice('/lookup/'.length).split('/');
      if (kind === 'dadjoke') return json(res, 200, { id: 'j1', joke: 'What do you call a fake noodle? An impasta.', status: 200 });
      if (kind === 'geo') return json(res, 200, decodeURIComponent(arg).toLowerCase() === 'austin' ? { results: [{ name: 'Austin', admin1: 'Minnesota', country: 'United States', country_code: 'US', latitude: 43.6, longitude: -92.9 }, { name: 'Austin', admin1: 'Texas', country: 'United States', country_code: 'US', latitude: 30.27, longitude: -97.74 }] } : {});
      if (kind === 'weather') return json(res, 200, { current: { temperature_2m: 21.4, apparent_temperature: 20, relative_humidity_2m: 55, weather_code: 2, wind_speed_10m: 16.1, wind_direction_10m: 200 } });
      // An OpenRouter-shaped AI, as !translate asks it: Spanish with "hola" in it, else already the language.
      if (kind === 'ai' && req.method === 'POST') {
        const asked = JSON.parse(body || '{}').messages?.at(-1)?.content ?? '';
        const content = /hola/i.test(asked) ? '[Spanish] Hello from the AI' : 'SAME';
        return json(res, 200, { choices: [{ message: { role: 'assistant', content } }] });
      }
      // Google Translate's free endpoint: Spanish with "hola" in it, everything else English.
      if (kind === 'translate') {
        const q = url.searchParams.get('q') ?? '';
        const tl = url.searchParams.get('tl');
        const spanish = /hola/i.test(q);
        const out = tl === 'fr' ? 'Bonjour à tous' : spanish ? 'Hello everyone' : q;
        return json(res, 200, [[[out, q, null, null, 3]], null, tl === 'fr' && !spanish ? 'en' : spanish ? 'es' : 'en']);
      }
      if (kind === 'fact') return json(res, 200, { text: 'Octopuses have three hearts.' });
      // YouTube's oEmbed: a video called `nopenope123` can't be embedded.
      if (kind === 'youtube' && arg === 'oembed') {
        const v = new URL(url.searchParams.get('url') ?? '').searchParams.get('v') ?? '';
        if (v === 'nopenope123') return json(res, 401, {});
        return json(res, 200, { title: `Video ${v}`, author_name: 'Fake channel' });
      }
      if (kind === 'dictionary') {
        if (arg !== 'kappa') return json(res, 404, { title: 'No Definitions Found' });
        return json(res, 200, [{ word: 'kappa', meanings: [{ partOfSpeech: 'noun', definitions: [{ definition: 'The tenth letter of the Greek alphabet.' }] }] }]);
      }
      if (kind === 'urban') return json(res, 200, { list: [{ word: url.searchParams.get('term'), definition: 'Something [people] say in a [streamer]s chat.' }] });
      if (kind === '7tv') return json(res, 200, { emote_set: { emotes: [{ name: 'GAMBA' }] } });
      if (kind === 'bttv') return json(res, 200, { channelEmotes: [{ code: 'catJAM' }], sharedEmotes: [] });
      if (kind === 'ffz') return json(res, 200, { room: { set: 1 }, sets: { 1: { emoticons: [{ name: 'WideHard' }] } } });
      if (kind === 'file.txt') { res.writeHead(200, { 'Content-Type': 'text/plain' }); return res.end('first line\n\nsecond line\n'); }
    }

    json(res, 404, { message: 'not found' });
  });

  return new Promise((resolve) => {
    server.listen(port, () => resolve({ state, close: () => new Promise((r) => server.close(r)) }));
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await startFakeTwitch();
  console.log(`Fake Twitch on http://localhost:${FAKE_PORT} (user ${FAKE_USER.login}, id ${FAKE_USER.id})`);
}
