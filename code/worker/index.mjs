/** Long-running local bridge. Run one instance per broker/device namespace. */
import mqtt from 'mqtt';
import { createClient } from '@supabase/supabase-js';
import { BASE, DEVICE, parseDetection, commandIsFresh } from '../lib/protocol.mjs';

for (const name of ['MQTT_HOST', 'MQTT_USERNAME', 'MQTT_PASSWORD', 'SUPABASE_URL', 'SUPABASE_SECRET_KEY']) {
  if (!process.env[name]) throw Error(`Missing ${name}. Complete .env.worker using the README.`);
}
const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SECRET_KEY,
  { auth: { persistSession: false, autoRefreshToken: false } });
const client = mqtt.connect(`mqtts://${process.env.MQTT_HOST}:${Number(process.env.MQTT_PORT || 8883)}`, {
  username: process.env.MQTT_USERNAME, password: process.env.MQTT_PASSWORD,
  clientId: `iotia-worker-${crypto.randomUUID()}`, reconnectPeriod: 3000,
  rejectUnauthorized: true, clean: true, connectTimeout: 15_000
});
let stopping = false;
let subscribed = false;
function checked(result) { if (result.error) throw Error(result.error.message); return result.data; }
function log(message, details = {}) { console.log(JSON.stringify({ at: new Date().toISOString(), message, ...details })); }

client.on('connect', async () => {
  try {
    const grants = await client.subscribeAsync([`${BASE}/detections`, `${BASE}/status`, `${BASE}/acks`], { qos: 1 });
    if (grants.some(grant => grant.qos === 128)) throw Error('Subscription refused');
    subscribed = true;
    log('MQTT subscriptions active');
  } catch { log('MQTT subscription failed; verify topic permissions'); }
  // Live camera view, subscribed on its own so a refusal never affects detections or commands.
  try {
    const [grant] = await client.subscribeAsync(`${BASE}/frames`, { qos: 0 });
    log(grant.qos === 128 ? 'Live frames subscription refused; allow iotia/pc-01/frames in EMQX' : 'Live frames subscription active');
  } catch { log('Live frames subscription failed'); }
});
client.on('error', () => log('MQTT connection error; verify host, credentials and TLS'));
client.on('offline', () => { subscribed = false; log('MQTT offline'); });
client.on('close', () => { subscribed = false; });

// Sequential handling keeps a command ACK from racing ahead of its DB update.
let incoming = Promise.resolve();
// Live camera view: keep only the newest frame and upload it to the private bucket as
// live/pc-01.jpg (operators read it through signed URLs). Frames that arrive during an upload
// replace each other, so a slow network never builds a backlog.
let latestFrame = null, uploadingFrame = false, frameErrorLogged = false;
async function uploadLatestFrame() {
  if (uploadingFrame || !latestFrame) return;
  uploadingFrame = true;
  const frame = latestFrame; latestFrame = null;
  try {
    const { error } = await db.storage.from('detections').upload(`live/${DEVICE}.jpg`, frame,
      { contentType: 'image/jpeg', upsert: true, cacheControl: '0' });
    if (error) throw error;
    frameErrorLogged = false;
  } catch (error) {
    if (!frameErrorLogged) log('Live frame upload failed', { reason: error.message });
    frameErrorLogged = true;
  } finally { uploadingFrame = false; if (latestFrame) uploadLatestFrame(); }
}

client.on('message', (topic, payload, packet) => {
  if (topic === `${BASE}/frames`) {
    // Accept only a plausible JPEG (FF D8 start marker) under the bucket's 100 KB limit.
    if (payload.length < 90_000 && payload[0] === 0xff && payload[1] === 0xd8) { latestFrame = payload; uploadLatestFrame(); }
    return;
  }
  if ((packet.retain && topic !== `${BASE}/status`) || payload.length > 16_384) return;
  incoming = incoming.then(async () => {
    if (topic === `${BASE}/detections`) {
      const event = parseDetection(payload.toString());
      const existing = checked(await db.from('iot_allowlist').select('id').eq('plate_key', event.plate_key || '').maybeSingle());
      // A duplicate QoS-1 delivery does not create another history record.
      const { occurred_at, ...fields } = event;
      checked(await db.from('detections').upsert({ ...fields, object_index: 0, label: 'plate', detected_at: occurred_at,
        authorized: Boolean(existing) }, { onConflict: 'event_id,object_index', ignoreDuplicates: true }));
      log('Detection received through MQTT and stored', { event_id: event.event_id, source: event.source });
    } else if (topic === `${BASE}/status`) {
      if (payload.toString() === 'offline') {
        checked(await db.from('devices').update({ status: 'offline', state: 'unknown' }).eq('id', DEVICE));
        return;
      }
      const state = JSON.parse(payload.toString());
      if (state.device_id !== DEVICE || !['open', 'closed', 'unknown'].includes(state.state) ||
          !['simulation', 'inference', 'replay'].includes(state.mode) ||
          !Number.isFinite(Date.parse(state.at)) || Math.abs(Date.now() - Date.parse(state.at)) > 30_000) return;
      checked(await db.from('devices').update({ status: 'online', state: state.state, mode: state.mode, last_seen: new Date().toISOString() }).eq('id', DEVICE));
    } else if (topic === `${BASE}/acks`) {
      const ack = JSON.parse(payload.toString());
      if (ack.device_id !== DEVICE || ack.command !== 'OPEN_BARRIER' || ack.status !== 'executed' ||
          !Number.isFinite(Date.parse(ack.at)) || Math.abs(Date.now() - Date.parse(ack.at)) > 30_000) return;
      checked(await db.from('commands').update({ status: 'executed', acked_at: new Date().toISOString(), ack_message: 'Barrière ouverte (simulation)' })
        .eq('id', ack.id).eq('device_id', DEVICE).in('status', ['publishing', 'sent']).gt('expires_at', new Date().toISOString()));
      log('Device acknowledgement received', { command_id: ack.id });
    }
  }).catch(() => log('Incoming event rejected or database operation failed; inspect schema and payload'));
});

// Commands are dispatched as soon as Realtime reports an INSERT; the 2.5 s loop is a backup
// (missed Realtime events, reconnects) and also handles heartbeats and expiry.
let dispatching = null;
function dispatchQueued(via) {
  if (!dispatching) dispatching = publishQueued(via).finally(() => { dispatching = null; });
  return dispatching;
}
async function publishQueued(via) {
  if (!(client.connected && subscribed)) return;
  const commands = checked(await db.from('commands').select('*').eq('status', 'queued').eq('action', 'OPEN_BARRIER').order('issued_at').limit(10));
  for (const command of commands) {
    if (!commandIsFresh({ ...command, command: command.action })) continue;
    // The conditional update is the claim: only one dispatcher can move a command out of "queued".
    const claimed = checked(await db.from('commands').update({ status: 'publishing' }).eq('id', command.id).eq('status', 'queued').select('id'));
    if (!claimed.length) continue;
    try {
      await client.publishAsync(`${BASE}/commands`, JSON.stringify({ id: command.id, device_id: DEVICE,
        command: 'OPEN_BARRIER', expires_at: command.expires_at }), { qos: 1, retain: false });
      // Preserve an ACK that arrived before the publish promise settled.
      checked(await db.from('commands').update({ status: 'sent', published_at: new Date().toISOString() })
        .eq('id', command.id).eq('status', 'publishing'));
      log('Barrier command published; waiting for device ACK', { command_id: command.id,
        via, db_clock_queue_ms: Date.now() - Date.parse(command.issued_at) });
    } catch { checked(await db.from('commands').update({ status: 'failed' }).eq('id', command.id).eq('status', 'publishing')); }
  }
}
db.channel('worker-commands')
  .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'commands', filter: `device_id=eq.${DEVICE}` },
    () => dispatchQueued('realtime').catch(() => log('Realtime-triggered dispatch failed; the backup loop will retry')))
  .subscribe(status => log('Realtime commands channel', { status }));
// Faster trigger: the dashboard broadcasts "queued" right after its insert. The message carries no
// authority: it only causes a database read, and dispatch stays single-flight.
db.channel('iotia-pc-01-commands')
  .on('broadcast', { event: 'queued' }, () => dispatchQueued('broadcast').catch(() => log('Broadcast-triggered dispatch failed; the backup loop will retry')))
  .subscribe(status => log('Broadcast nudge channel', { status }));

async function tick() {
  if (stopping) return;
  try {
    const now = new Date().toISOString();
    checked(await db.from('devices').update({ status: client.connected && subscribed ? 'online' : 'offline',
      state: client.connected && subscribed ? 'connected' : 'offline', mode: 'worker', last_seen: now }).eq('id', 'worker'));
    checked(await db.from('commands').update({ status: 'expired' }).in('status', ['queued', 'publishing', 'sent']).lte('expires_at', now));
    await dispatchQueued('backup-loop');
  } catch { log('Worker cycle failed; verify active Supabase project, secret key and schema'); }
  if (!stopping) setTimeout(tick, 2500);
}
tick();
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { stopping = true; client.end(false, {}, () => process.exit(0)); });
