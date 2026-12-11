// Owner-run local reset of an existing operator's dashboard password.
// The new password is typed (hidden) in the terminal: never in chat, argv or a file.
// Usage (from code/):  npm.cmd run reset-password
import { createInterface } from 'node:readline/promises';
import { createClient } from '@supabase/supabase-js';

if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SECRET_KEY)
  throw Error('Configure .env.worker (SUPABASE_URL, SUPABASE_SECRET_KEY) first.');
if (!process.stdin.isTTY) throw Error('Run this directly in your interactive terminal.');

const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SECRET_KEY,
  { auth: { persistSession: false, autoRefreshToken: false } });

// List approved operators so the user picks an existing account (no new account is created).
const { data: operators, error: listError } = await db.from('iot_operators').select('user_id');
if (listError) throw Error('Could not read iot_operators: ' + listError.message);
const accounts = [];
for (const { user_id } of operators) {
  const { data } = await db.auth.admin.getUserById(user_id);
  if (data?.user) accounts.push(data.user);
}
if (!accounts.length) throw Error('No approved operator found. Create one with: npm.cmd run operator');
accounts.forEach((u, i) => console.log(`${i + 1}. ${u.email}`));

const rl = createInterface({ input: process.stdin, output: process.stdout });
const choice = accounts.length === 1 ? '1' : (await rl.question('Account number: ')).trim();
rl.close();
const user = accounts[Number(choice) - 1];
if (!user) throw Error('Invalid choice.');
console.log('Resetting the password of ' + user.email);

// Hidden input: characters are not echoed to the screen.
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
        if (character === '\u0003') { finish(Error('Cancelled. Password unchanged.')); return; }
        if (character === '\r' || character === '\n') { finish(); return; }
        if (character === '\u007f' || character === '\b') value = Array.from(value).slice(0, -1).join('');
        else if (character >= ' ') value += character;
      }
    }
    process.stdin.on('data', onData);
  });
}

const password = await secret('New password (hidden, at least 12 characters): ');
const confirmation = await secret('Repeat password (hidden): ');
if (password.length < 12 || password !== confirmation) throw Error('Passwords must match and contain at least 12 characters. Nothing changed.');

const { error } = await db.auth.admin.updateUserById(user.id, { password });
if (error) throw Error('Password reset failed: ' + error.message);
console.log('Password updated for ' + user.email + '. Log in on the dashboard with it. (Not printed or stored.)');
