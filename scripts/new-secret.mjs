// Writes a new SESSION_SECRET to .dev.vars (ignored by git), for a deployment
// that has none yet. The first deploy uploads it:
//   npm run deploy -- --secrets-file .dev.vars
// An existing value is never replaced: a new secret ends every session.
import { randomBytes } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { root } from './config.mjs';

const path = join(root, '.dev.vars');
const text = existsSync(path) ? readFileSync(path, 'utf8') : '';
if (/^SESSION_SECRET=.+$/m.test(text)) {
	console.log('.dev.vars already has a SESSION_SECRET: left as it is.');
} else {
	appendFileSync(path, `${text && !text.endsWith('\n') ? '\n' : ''}SESSION_SECRET=${randomBytes(32).toString('hex')}\n`);
	console.log('.dev.vars: SESSION_SECRET written. First deploy: npm run deploy -- --secrets-file .dev.vars');
}
