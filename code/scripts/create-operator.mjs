// Owner-run local setup. Passwords are entered in the terminal, not in chat or argv.
import { createInterface } from 'node:readline/promises';
import { createClient } from '@supabase/supabase-js';

if (new URL(process.env.SUPABASE_URL || 'https://invalid.local').hostname !== 'hufurwpllxgwkrfkbgsl.supabase.co' || !process.env.SUPABASE_SECRET_KEY)
  throw Error('Configure the IOTIA worker environment before creating an operator.');
if (!process.stdin.isTTY) throw Error('Run this directly in your interactive terminal.');
const rl = createInterface({ input: process.stdin, output: process.stdout });
const email = (await rl.question('Operator email: ')).trim();
rl.close();
if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw Error('Enter a valid email address.');

function secret(prompt) {
  return new Promise((resolve, reject) => {
    process.stdout.write(prompt);
    const previous = process.stdin.isRaw;
    process.stdin.setRawMode(true); process.stdin.setEncoding('utf8'); process.stdin.resume();
    let value = '';
    function finish(error) {
      process.stdin.off('data', onData); process.stdin.setRawMode(Boolean(previous)); process.stdin.pause();
      process.stdout.write('\n'); error ? reject(error) : resolve(value);
    }
    function onData(chunk) {
      for (const character of chunk) {
        if (character === '\u0003') { finish(Error('Cancelled. No account created.')); return; }
        if (character === '\r' || character === '\n') { finish(); return; }
        if (character === '\u007f' || character === '\b') value = Array.from(value).slice(0, -1).join('');
        else if (character >= ' ') value += character;
      }
    }
    process.stdin.on('data', onData);
  });
}
const password = await secret('New application password (hidden, at least 12 characters): ');
const confirmation = await secret('Repeat password (hidden): ');
if (password.length < 12 || password !== confirmation) throw Error('Passwords must match and contain at least 12 characters.');
const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SECRET_KEY,
  { auth: { persistSession: false, autoRefreshToken: false } });
const { data, error } = await db.auth.admin.createUser({ email, password, email_confirm: true });
if (error) throw Error('Account creation failed. The email may already exist; inspect Supabase Authentication before retrying.');
const { error: operatorError } = await db.from('iot_operators').insert({ user_id: data.user.id });
if (operatorError) throw Error('The account exists but operator approval failed. Inspect iot_operators in the dashboard.');
console.log('Application account created and approved as an IoTIA operator. Password not printed; no invitation email requested.');
