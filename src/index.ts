/**
 * Main Worker Entry Point - cf_ai_finsight
 * ============================================================================
 * This is the main Cloudflare Worker that handles all incoming requests.
 * It routes API requests to the appropriate Durable Object or Workflow,
 * and serves static frontend assets.
 * 
 * Architecture:
 * - /api/* routes → Backend logic (Durable Objects, Workflows)
 * - /* routes → Static frontend assets (React SPA)
 * ============================================================================
 */

import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { isCrisis, LIMITS, readVisitorId } from './guard';

// Re-export Durable Object and Workflow classes for Wrangler
export { UserSession } from './UserSession';
export { BriefingWorkflow } from './BriefingWorkflow';

interface Env {
  AI: Ai;
  USER_SESSION: DurableObjectNamespace;
  BRIEFING_WORKFLOW: Workflow;
  ENVIRONMENT: string;
}
type App = { Bindings: Env; Variables: { visitor: string } };

const app = new Hono<App>();
const HOUR = 60 * 60 * 1000;

const session = (env: Env, name: string) => env.USER_SESSION.get(env.USER_SESSION.idFromName(name));

/**
 * Each visitor gets a random id in a cookie that page scripts cannot read, so nobody shares a chat or profile.
 * There is no CORS header: only this site's own pages can use the API.
 */
app.use('/api/*', bodyLimit({ maxSize: 16 * 1024, onError: (c) => c.json({ error: 'That is too long.' }, 413) }));
app.use('/api/*', async (c, next) => {
  const origin = c.req.header('origin');
  if (c.req.method !== 'GET' && origin && origin !== new URL(c.req.url).origin && c.env.ENVIRONMENT === 'production') {
    return c.json({ error: 'Not allowed.' }, 403);
  }
  const known = readVisitorId(c.req.header('cookie'));
  const visitor = known ?? crypto.randomUUID();
  c.set('visitor', visitor);
  await next();
  c.header('Cache-Control', 'no-store');
  c.header('X-Content-Type-Options', 'nosniff');
  if (!known) {
    const secure = new URL(c.req.url).protocol === 'https:' ? '; Secure' : '';
    c.header('Set-Cookie', `finsight_id=${visitor}; Path=/; Max-Age=2592000; HttpOnly; SameSite=Strict${secure}`);
  }
});

/** One use per visitor, per address and for the whole app. Returns a message when a limit is reached. */
async function overLimit(c: Context<App>): Promise<string | undefined> {
  const address = c.req.header('cf-connecting-ip') ?? 'unknown';
  const checks: Array<[string, number, number]> = [
    [`visitor-limit:${c.get('visitor')}`, LIMITS.messagesPerHour, HOUR],
    [`address-limit:${address}`, LIMITS.addressPerHour, HOUR],
    ['app-limit', LIMITS.aiCallsPerDay, 24 * HOUR],
  ];
  for (const [name, max, windowMs] of checks) {
    const response = await session(c.env, name).fetch('http://internal/take', { method: 'POST', body: JSON.stringify({ max, windowMs }) });
    if (!((await response.json()) as { ok: boolean }).ok) {
      return name === 'app-limit' ? 'FinSight has reached its limit for today. Please try again tomorrow.' : 'You have sent a lot of messages. Please try again in an hour.';
    }
  }
  return undefined;
}

async function forward(c: Context<App>, path: string, body?: unknown) {
  const response = await session(c.env, c.get('visitor')).fetch(`http://internal${path}`, {
    method: c.req.method,
    ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  });
  return c.json((await response.json()) as object, response.status as 200);
}
const readBody = (c: Context<App>): Promise<{ message?: unknown } | null> => c.req.json<{ message?: unknown }>().catch(() => null);

app.post('/api/chat', async (c) => {
  const body = await readBody(c);
  // A crisis message always gets its fixed reply, even after the limit.
  const problem = isCrisis(String(body?.message ?? '').slice(0, LIMITS.messageChars)) ? undefined : await overLimit(c);
  return problem ? c.json({ error: problem }, 429) : forward(c, '/chat', body);
});
app.get('/api/history', (c) => forward(c, '/history'));
app.get('/api/profile', (c) => forward(c, '/profile'));
app.post('/api/profile', async (c) => forward(c, '/profile', await readBody(c)));
app.post('/api/clear', (c) => forward(c, '/clear', {}));

app.post('/api/trigger-briefing', async (c) => {
  const problem = await overLimit(c);
  if (problem) return c.json({ error: problem }, 429);
  try {
    await c.env.BRIEFING_WORKFLOW.create({ params: { userId: c.get('visitor'), timestamp: new Date().toISOString() } });
    return c.json({ success: true });
  } catch (error) {
    console.error('Failed to start the briefing:', error);
    return c.json({ error: 'The briefing could not start. Please try again.' }, 500);
  }
});

app.get('/api/health', (c) => c.json({ status: 'healthy' }));
app.all('/api/*', (c) => c.json({ error: 'Not found.' }, 404));

// Every other path is a file in public/, served by Cloudflare (see [assets] in wrangler.toml).
export default app;
