import { sendWebPush } from './webpush.js';

const KV_KEY = 'mela_push_config';
const KV_BACKUP_LATEST = 'mela_backup_latest';
const KV_BACKUP_PREV = 'mela_backup_prev';

function getCorsHeaders(request, env) {
  const origin = request.headers.get('Origin') || '';
  const allowedOrigin = env.ALLOWED_ORIGIN || 'https://macduy.github.io';
  const isAllowed =
    origin === allowedOrigin ||
    origin.startsWith('http://localhost:') ||
    origin.startsWith('http://127.0.0.1:');

  return {
    'Access-Control-Allow-Origin': isAllowed ? origin : allowedOrigin,
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    Vary: 'Origin'
  };
}

function constantTimeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const enc = new TextEncoder();
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  if (ab.length !== bb.length) return false;
  let diff = 0;
  for (let i = 0; i < ab.length; i++) {
    diff |= ab[i] ^ bb[i];
  }
  return diff === 0;
}

function verifyBackupAuth(request, env, corsHeaders) {
  if (!env.BACKUP_SECRET) {
    return jsonResponse({ error: 'Backup secret not configured on server' }, 503, corsHeaders);
  }
  const auth = request.headers.get('Authorization') || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  if (!token || !constantTimeEqual(token, env.BACKUP_SECRET)) {
    return jsonResponse({ error: 'Invalid backup passphrase' }, 401, corsHeaders);
  }
  return null;
}

function jsonResponse(data, status, corsHeaders) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json',
      ...corsHeaders
    }
  });
}

function getLocalDateAndTime(date, timeZone) {
  const tz = timeZone || 'UTC';
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  }).formatToParts(date);

  const map = {};
  for (const p of parts) {
    if (p.type !== 'literal') map[p.type] = p.value;
  }
  const hour = map.hour === '24' ? '00' : map.hour;
  return {
    dateStr: `${map.year}-${map.month}-${map.day}`,
    timeStr: `${hour}:${map.minute}`
  };
}

function formatDisplayTime(hhmm, timeFormat = '12h') {
  if (!hhmm || !hhmm.includes(':')) return hhmm || '';
  const [hStr, mStr] = hhmm.split(':');
  const h24 = Number(hStr);
  if (timeFormat === '24h') {
    return `${String(h24).padStart(2, '0')}:${mStr}`;
  }
  const suffix = h24 >= 12 ? 'PM' : 'AM';
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${h12}:${mStr} ${suffix}`;
}

export function subtractMinutes(hhmm, mins) {
  if (!hhmm || !hhmm.includes(':')) return null;
  const [hStr, mStr] = hhmm.split(':');
  const h = Number(hStr);
  const m = Number(mStr);
  if (Number.isNaN(h) || Number.isNaN(m)) return null;
  const total = (((h * 60 + m - (Number(mins) || 0)) % 1440) + 1440) % 1440;
  const outH = Math.floor(total / 60);
  const outM = total % 60;
  return `${String(outH).padStart(2, '0')}:${String(outM).padStart(2, '0')}`;
}

function sanitizeGraceMinutes(val, fallback = 15) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(90, Math.round(n)));
}

export async function runScheduledCheck(env, now = new Date()) {
  const raw = await env.MELA_KV.get(KV_KEY);
  if (!raw) return { checked: true, sent: [] };

  const config = JSON.parse(raw);
  if (!config.enabled || !config.subscription) {
    return { checked: true, sent: [] };
  }

  const grace = sanitizeGraceMinutes(config.graceMinutes, 15);
  const bedNotifyTime = config.bedTime ? subtractMinutes(config.bedTime, grace) : null;
  const wakeNotifyTime = config.wakeTime ? subtractMinutes(config.wakeTime, grace) : null;

  const { dateStr, timeStr } = getLocalDateAndTime(now, config.timeZone);
  const lastSent = config.lastSent || {};
  const sent = [];
  let updated = false;

  if (bedNotifyTime && timeStr === bedNotifyTime && lastSent.bed !== dateStr) {
    try {
      await sendWebPush(
        config.subscription,
        {
          title: 'Mela — Time for Bed',
          body: `Your bedtime window starts now (target ${formatDisplayTime(config.bedTime, config.timeFormat)} ±${grace}m). Tap to prefill bedtime.`,
          tag: `mela-bed-${dateStr}`,
          action: 'bed',
          url: 'https://macduy.github.io/mela/?action=bed'
        },
        env
      );
      lastSent.bed = dateStr;
      sent.push('bed');
      updated = true;
    } catch (err) {
      if (err.status === 404 || err.status === 410) {
        config.enabled = false;
        config.subscription = null;
        updated = true;
      } else {
        throw err;
      }
    }
  }

  if (wakeNotifyTime && timeStr === wakeNotifyTime && lastSent.wake !== dateStr && config.subscription) {
    try {
      await sendWebPush(
        config.subscription,
        {
          title: 'Mela — Good Morning',
          body: `Your wake window starts now (target ${formatDisplayTime(config.wakeTime, config.timeFormat)} ±${grace}m). Tap to prefill wake time.`,
          tag: `mela-wake-${dateStr}`,
          action: 'wake',
          url: 'https://macduy.github.io/mela/?action=wake'
        },
        env
      );
      lastSent.wake = dateStr;
      sent.push('wake');
      updated = true;
    } catch (err) {
      if (err.status === 404 || err.status === 410) {
        config.enabled = false;
        config.subscription = null;
        updated = true;
      } else {
        throw err;
      }
    }
  }

  if (updated) {
    config.lastSent = lastSent;
    await env.MELA_KV.put(KV_KEY, JSON.stringify(config));
  }

  return { checked: true, dateStr, timeStr, sent };
}

export default {
  async fetch(request, env) {
    const corsHeaders = getCorsHeaders(request, env);

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    const url = new URL(request.url);

    try {
      if (request.method === 'GET' && url.pathname === '/vapid-public-key') {
        if (!env.VAPID_PUBLIC_KEY) {
          return jsonResponse({ error: 'VAPID_PUBLIC_KEY not configured' }, 500, corsHeaders);
        }
        return jsonResponse({ publicKey: env.VAPID_PUBLIC_KEY }, 200, corsHeaders);
      }

      if (request.method === 'GET' && url.pathname === '/status') {
        const raw = await env.MELA_KV.get(KV_KEY);
        const cfg = raw ? JSON.parse(raw) : null;
        const grace = sanitizeGraceMinutes(cfg?.graceMinutes, 15);
        return jsonResponse(
          {
            configured: Boolean(cfg && cfg.subscription && cfg.enabled),
            bedTime: cfg?.bedTime || null,
            wakeTime: cfg?.wakeTime || null,
            graceMinutes: grace,
            bedNotifyTime: cfg?.bedTime ? subtractMinutes(cfg.bedTime, grace) : null,
            wakeNotifyTime: cfg?.wakeTime ? subtractMinutes(cfg.wakeTime, grace) : null,
            timeZone: cfg?.timeZone || null
          },
          200,
          corsHeaders
        );
      }

      if (request.method === 'POST' && url.pathname === '/subscribe') {
        const body = await request.json();
        const raw = await env.MELA_KV.get(KV_KEY);
        const existing = raw ? JSON.parse(raw) : {};

        const subscription = body.subscription || existing.subscription;
        if (!subscription || !subscription.endpoint || !subscription.keys?.p256dh || !subscription.keys?.auth) {
          return jsonResponse({ error: 'Missing valid PushSubscription' }, 400, corsHeaders);
        }

        const existingGrace = sanitizeGraceMinutes(existing.graceMinutes, 15);
        const nextGrace = body.graceMinutes !== undefined
          ? sanitizeGraceMinutes(body.graceMinutes, existingGrace)
          : existingGrace;

        const nextConfig = {
          subscription,
          bedTime: body.bedTime || existing.bedTime || '22:45',
          wakeTime: body.wakeTime || existing.wakeTime || '06:00',
          graceMinutes: nextGrace,
          timeFormat: body.timeFormat || existing.timeFormat || '12h',
          timeZone: body.timeZone || existing.timeZone || 'UTC',
          enabled: body.enabled !== undefined ? Boolean(body.enabled) : true,
          lastSent: existing.lastSent || {}
        };

        // Reset lastSent if user changed bedtime/wakeTime/graceMinutes/timeZone so the newly chosen schedule can fire today
        if (body.timeZone && body.timeZone !== existing.timeZone) {
          delete nextConfig.lastSent.bed;
          delete nextConfig.lastSent.wake;
        }
        if (nextGrace !== existingGrace) {
          delete nextConfig.lastSent.bed;
          delete nextConfig.lastSent.wake;
        }
        if (body.bedTime && body.bedTime !== existing.bedTime) {
          delete nextConfig.lastSent.bed;
        }
        if (body.wakeTime && body.wakeTime !== existing.wakeTime) {
          delete nextConfig.lastSent.wake;
        }

        await env.MELA_KV.put(KV_KEY, JSON.stringify(nextConfig));
        return jsonResponse(
          {
            ok: true,
            enabled: nextConfig.enabled,
            bedTime: nextConfig.bedTime,
            wakeTime: nextConfig.wakeTime,
            graceMinutes: nextConfig.graceMinutes,
            bedNotifyTime: subtractMinutes(nextConfig.bedTime, nextConfig.graceMinutes),
            wakeNotifyTime: subtractMinutes(nextConfig.wakeTime, nextConfig.graceMinutes),
            timeZone: nextConfig.timeZone
          },
          200,
          corsHeaders
        );
      }

      if (request.method === 'DELETE' && url.pathname === '/subscribe') {
        await env.MELA_KV.delete(KV_KEY);
        return jsonResponse({ ok: true, enabled: false }, 200, corsHeaders);
      }

      if (request.method === 'POST' && url.pathname === '/test') {
        const body = await request.json().catch(() => ({}));
        const raw = await env.MELA_KV.get(KV_KEY);
        const existing = raw ? JSON.parse(raw) : {};
        const subscription = body.subscription || existing.subscription;

        if (!subscription) {
          return jsonResponse({ error: 'No active push subscription found' }, 404, corsHeaders);
        }

        const bedTime = existing.bedTime || body.bedTime || '22:45';
        const wakeTime = existing.wakeTime || body.wakeTime || '06:00';
        const grace = sanitizeGraceMinutes(
          body.graceMinutes !== undefined ? body.graceMinutes : existing.graceMinutes,
          15
        );
        const fmt = existing.timeFormat || body.timeFormat || '12h';
        const bedNotify = subtractMinutes(bedTime, grace) || bedTime;
        const wakeNotify = subtractMinutes(wakeTime, grace) || wakeTime;

        await sendWebPush(
          subscription,
          {
            title: 'Mela — Test Notification',
            body: `Notifications are working! Scheduled for ${formatDisplayTime(bedNotify, fmt)} bed & ${formatDisplayTime(wakeNotify, fmt)} wake (start of ±${grace}m window).`,
            tag: 'mela-test',
            url: 'https://macduy.github.io/mela/'
          },
          env
        );

        return jsonResponse({ ok: true }, 200, corsHeaders);
      }

      if (request.method === 'GET' && url.pathname === '/backup/meta') {
        const authErr = verifyBackupAuth(request, env, corsHeaders);
        if (authErr) return authErr;

        const [rawLatest, rawPrev] = await Promise.all([
          env.MELA_KV.get(KV_BACKUP_LATEST),
          env.MELA_KV.get(KV_BACKUP_PREV)
        ]);
        if (!rawLatest) {
          return jsonResponse(
            { ok: true, exists: false, updatedAt: null, entryCount: 0, hasPrev: Boolean(rawPrev) },
            200,
            corsHeaders
          );
        }
        const latest = JSON.parse(rawLatest);
        return jsonResponse(
          {
            ok: true,
            exists: true,
            updatedAt: latest.updatedAt || null,
            entryCount: Array.isArray(latest.entries) ? latest.entries.length : (latest.entryCount || 0),
            hasPrev: Boolean(rawPrev)
          },
          200,
          corsHeaders
        );
      }

      if (request.method === 'GET' && url.pathname === '/backup') {
        const authErr = verifyBackupAuth(request, env, corsHeaders);
        if (authErr) return authErr;

        const key = url.searchParams.get('snapshot') === 'prev' ? KV_BACKUP_PREV : KV_BACKUP_LATEST;
        const raw = await env.MELA_KV.get(key);
        if (!raw) {
          return jsonResponse({ error: 'No cloud backup found yet' }, 404, corsHeaders);
        }
        return jsonResponse({ ok: true, backup: JSON.parse(raw) }, 200, corsHeaders);
      }

      if (request.method === 'POST' && url.pathname === '/backup') {
        const authErr = verifyBackupAuth(request, env, corsHeaders);
        if (authErr) return authErr;

        const body = await request.json().catch(() => null);
        if (!body || !Array.isArray(body.entries) || typeof body.targets !== 'object' || body.targets === null) {
          return jsonResponse({ error: 'Invalid backup payload (entries array and targets object required)' }, 400, corsHeaders);
        }

        const existingRaw = await env.MELA_KV.get(KV_BACKUP_LATEST);
        if (existingRaw) {
          try {
            const existing = JSON.parse(existingRaw);
            const existingCount = Array.isArray(existing.entries) ? existing.entries.length : (existing.entryCount || 0);
            if (existingCount > 0 && body.entries.length === 0 && !body.allowEmpty) {
              return jsonResponse(
                { error: 'Refusing to overwrite non-empty cloud backup with 0 entries' },
                409,
                corsHeaders
              );
            }
          } catch {
            // Proceed if existing value was malformed
          }
          await env.MELA_KV.put(KV_BACKUP_PREV, existingRaw);
        }

        const payload = {
          version: 1,
          updatedAt: new Date().toISOString(),
          entryCount: body.entries.length,
          entries: body.entries,
          targets: body.targets
        };

        await env.MELA_KV.put(KV_BACKUP_LATEST, JSON.stringify(payload));
        return jsonResponse(
          { ok: true, updatedAt: payload.updatedAt, entryCount: payload.entryCount },
          200,
          corsHeaders
        );
      }

      return jsonResponse({ error: 'Not found' }, 404, corsHeaders);
    } catch (err) {
      return jsonResponse({ error: err.message || 'Internal error' }, 500, corsHeaders);
    }
  },

  async scheduled(_event, env, ctx) {
    ctx.waitUntil(runScheduledCheck(env));
  }
};
