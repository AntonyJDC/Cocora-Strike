// tools/lib/chromeLock.mjs
// Un Chrome a la vez en la máquina (poca memoria): el cerrojo %TEMP%/cocora-chrome.lock, que caduca a los 15 min.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const LOCK = path.join(os.tmpdir(), 'cocora-chrome.lock');
const LOCK_MS = 15 * 60 * 1000;
const mine = (who) => `${who} ${process.pid}`;

/** Espera a que esté libre y lo toma. @param {string} who */
export async function takeChromeLock(who) {
  for (;;) {
    try {
      fs.writeFileSync(LOCK, mine(who), { flag: 'wx' });
      return;
    } catch {
      const age = Date.now() - (fs.statSync(LOCK, { throwIfNoEntry: false })?.mtimeMs ?? Date.now());
      if (age > LOCK_MS) fs.rmSync(LOCK, { force: true });
      else await new Promise((r) => setTimeout(r, 3000));
    }
  }
}

/** Lo suelta si es nuestro. @param {string} who */
export function freeChromeLock(who) {
  try {
    if (fs.readFileSync(LOCK, 'utf8') === mine(who)) fs.rmSync(LOCK, { force: true });
  } catch { /* ya no está */ }
}
