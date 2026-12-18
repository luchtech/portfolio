# playlist-refresh

Cloudflare Worker that rebuilds the portfolio's Pages project nightly (03:00 UTC)
so new videos in the YouTube playlist show up without a push.

One-time setup:

1. Pages project → Settings → Builds → Deploy hooks → add one for `main`, copy the URL.
2. From this folder:

   ```bash
   npx wrangler login
   npx wrangler secret put DEPLOY_HOOK_URL   # paste the hook URL
   npx wrangler deploy                        # uploads the Worker + cron trigger
   ```

Test without waiting for 03:00: `npx wrangler dev --test-scheduled`, then
`curl "http://localhost:8787/__scheduled?cron=0+3+*+*+*"` (this really triggers a build).
Check runs: `npx wrangler tail` or the Worker's Logs tab.
