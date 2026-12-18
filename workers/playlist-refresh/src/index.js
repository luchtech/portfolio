// POSTs to the portfolio Worker's build deploy hook on the cron in wrangler.jsonc.
// DEPLOY_HOOK_URL is a secret (anyone holding it can trigger builds).
export default {
  async scheduled(event, env, ctx) {
    if (!env.DEPLOY_HOOK_URL) throw new Error('DEPLOY_HOOK_URL secret is not set');
    const res = await fetch(env.DEPLOY_HOOK_URL, { method: 'POST' });
    if (!res.ok) throw new Error(`Deploy hook failed: ${res.status} ${await res.text()}`);
  },
};
