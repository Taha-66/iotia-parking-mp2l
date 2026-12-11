// Read the already authenticated CLI's keys without printing them to tool/chat logs.
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { createClient } from '@supabase/supabase-js';
const ref = 'hufurwpllxgwkrfkbgsl';
const linked = readFileSync('supabase/.temp/project-ref', 'utf8').trim();
if (linked !== ref) throw Error('Linked project is not IOTIA. No configuration changed.');
const result = spawnSync('cmd.exe', ['/d', '/s', '/c',
  `npx.cmd supabase projects api-keys --remote=${ref} --reveal --output-format json`],
  { encoding: 'utf8', windowsHide: true, maxBuffer: 2_000_000 });
if (result.status !== 0) throw Error('Could not retrieve project keys through the authenticated CLI. No keys were printed.');
let payload;
try { payload = JSON.parse(result.stdout); } catch { throw Error('Unexpected CLI key response; no keys were printed.'); }
const keys = Array.isArray(payload) ? payload : payload.api_keys || payload.keys || payload.data || [];
if (process.argv.includes('--inspect')) {
  console.log(JSON.stringify({ responseFields: Object.keys(payload), keyMetadata: keys.map(k => ({ fields: Object.keys(k), name: k.name, type: k.type, role: k.role })) }));
  process.exit(0);
}
const pub = keys.find(k => k.type === 'publishable') || keys.find(k => k.name === 'anon');
const secret = keys.find(k => k.type === 'secret') || keys.find(k => k.name === 'service_role');
const value = k => k?.api_key || k?.key || k?.value;
if (!value(pub) || !value(secret) || /\*{3}/.test(value(secret))) throw Error('Expected usable publishable and server keys. No secrets printed.');
function setEnv(path, values, fallback = '') {
  let content = existsSync(path) ? readFileSync(path, 'utf8') : fallback;
  for (const [key, val] of Object.entries(values)) {
    const line = `${key}=${JSON.stringify(val)}`;
    const regex = new RegExp(`^${key}=.*$`, 'm');
    content = regex.test(content) ? content.replace(regex, () => line) : `${content.trimEnd()}\n${line}\n`;
  }
  writeFileSync(path, content, { mode: 0o600 });
}
const url = `https://${ref}.supabase.co`;
setEnv('.env.local', { NEXT_PUBLIC_SUPABASE_URL: url, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: value(pub) });
setEnv('.env.worker', { SUPABASE_URL: url, SUPABASE_SECRET_KEY: value(secret) }, readFileSync('.env.worker.example', 'utf8'));
console.log('Saved public frontend settings and server-only worker settings to ignored local files. No key values printed.');
if (process.argv.includes('--bucket')) {
  const db = createClient(url, value(secret), { auth: { persistSession: false, autoRefreshToken: false } });
  const { data: buckets, error } = await db.storage.listBuckets();
  if (error) throw Error('Could not inspect image Storage.');
  const bucket = buckets.find(b => b.id === 'detections');
  if (bucket) {
    if (bucket.public) throw Error('The existing detections bucket is public; review its access before changing it.');
    console.log('Private detections bucket already exists.');
  } else {
    const { error: created } = await db.storage.createBucket('detections', { public: false,
      allowedMimeTypes: ['image/jpeg'], fileSizeLimit: 100_000 });
    if (created) throw Error('Creating the private image bucket failed.');
    console.log('Created private detections bucket: JPEG only, maximum 100000 bytes.');
  }
}
