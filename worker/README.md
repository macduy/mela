# Mela Push Worker (Cloudflare Workers — Free Tier)

Sends iOS background Web Push notifications at your configured Mela bedtime and wake time using Cloudflare Workers Cron Triggers (`* * * * *`) and Workers KV.

- **Cost:** Guaranteed \$0 on Cloudflare's Free plan (1,440 cron runs/day vs. 100,000/day free limit; ~1,440 KV reads/day vs. 100,000/day free limit; no credit card required).

## One-time Setup (3 minutes)

From the `worker/` directory:

1. **Log in to Cloudflare:**
   ```bash
   npx wrangler login
   ```

2. **Create the KV namespace:**
   ```bash
   npx wrangler kv namespace create MELA_KV
   ```
   Copy the `id` from the output and replace `REPLACE_WITH_YOUR_KV_NAMESPACE_ID` in `worker/wrangler.toml`.

3. **Generate VAPID keys and save them as Worker secrets:**
   ```bash
   node -e 'const c=require("crypto"),e=c.createECDH("prime256v1");e.generateKeys();console.log("PUBLIC:",e.getPublicKey().toString("base64url"));console.log("PRIVATE:",e.getPrivateKey().toString("base64url"));'
   ```
   Then set both secrets:
   ```bash
   npx wrangler secret put VAPID_PUBLIC_KEY
   npx wrangler secret put VAPID_PRIVATE_KEY
   ```

4. **Deploy:**
   ```bash
   npx wrangler deploy
   ```
   Copy the deployed Worker URL (e.g., `https://mela-push.<your-subdomain>.workers.dev`).

5. **Connect in Mela on iOS:**
   - Open the installed **Mela** Home Screen app on your iPhone.
   - Tap **Targets** → paste your Worker URL under **Push Notifications** → tap **Enable Notifications** → allow notifications when iOS prompts.
   - Tap **Send Test** to verify a lock-screen notification arrives immediately!
