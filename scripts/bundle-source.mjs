// The standalone application includes its own UI dependencies. Keep local
// secrets, Wrangler state, logs and environment-specific IDs out of the build.
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const source = [
  '.gitignore', 'LICENSE', 'README.md', 'THIRD_PARTY_NOTICES.md', 'package.json', 'package-lock.json',
  'tsconfig.json', 'vite.config.ts', 'worker-configuration.d.ts', 'index.html',
  'src', 'migrations', 'public', 'scripts', 'tests', 'docs/example-invoice.json',
];
const config = mkdtempSync(join(tmpdir(), 'invoicer-config-'));
try {
  const template = readFileSync('wrangler.jsonc', 'utf8')
    .replace(/"database_id"\s*:\s*"[^"]*"/g, '"database_id": "YOUR_D1_DATABASE_ID"');
  writeFileSync(join(config, 'wrangler.jsonc'), template);
  writeFileSync(join(config, '.dev.vars.example'), 'ADMIN_KEY=\n');
  execFileSync('tar', ['--exclude=.DS_Store', '--exclude=._*', '--exclude=.env*',
    '--exclude=.dev.vars', '-czf', 'dist/source.tar.gz', ...source, '-C', config, 'wrangler.jsonc', '.dev.vars.example'],
    { env: { ...process.env, COPYFILE_DISABLE: '1' } });
  copyFileSync('LICENSE', 'dist/LICENSE.txt');
} finally {
  rmSync(config, { recursive: true, force: true });
}
