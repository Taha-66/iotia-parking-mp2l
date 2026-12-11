import { createInterface } from 'node:readline/promises';
import { parseEnv } from 'node:util';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

export async function text(prompt) {
  if (!process.stdin.isTTY) throw Error('Run this directly in your interactive terminal.');
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try { return (await rl.question(prompt)).trim(); } finally { rl.close(); }
}
export function secret(prompt) {
  if (!process.stdin.isTTY) throw Error('Run this directly in your interactive terminal.');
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
        if (character === '\u0003') { finish(Error('Cancelled.')); return; }
        if (character === '\r' || character === '\n') { finish(); return; }
        if (character === '\u007f' || character === '\b') value = Array.from(value).slice(0, -1).join('');
        else if (character >= ' ') value += character;
      }
    }
    process.stdin.on('data', onData);
  });
}
export function envLiteral(value) {
  for (const candidate of [`'${value}'`, `"${value}"`, '`'+value+'`', value]) {
    if (parseEnv('VALUE='+candidate).VALUE === value) return candidate;
  }
  throw Error('This value cannot be represented safely in the local environment file. Use a different password character combination.');
}
export function saveEnv(path, values) {
  let content = existsSync(path) ? readFileSync(path, 'utf8') : '';
  const lines = Object.entries(values).map(([key, value]) => [key, `${key}=${envLiteral(value)}`]);
  for (const [key, line] of lines) {
    const regex = new RegExp(`^${key}=.*$`, 'm');
    content = regex.test(content) ? content.replace(regex, () => line) : `${content.trimEnd()}\n${line}\n`;
  }
  writeFileSync(path, content, { mode: 0o600 });
}
