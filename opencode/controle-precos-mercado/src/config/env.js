import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..', '..');

export const config = {
  rootDir: ROOT_DIR,
  port: Number(process.env.PORT) || 3000,
  isVercel: process.env.VERCEL === '1',
  dbPath: process.env.DB_PATH || (
    process.env.VERCEL === '1'
      ? '/tmp/controle_precos.sqlite'
      : path.join(ROOT_DIR, 'data', 'controle_precos.sqlite')
  ),
  tursoUrl: (process.env.TURSO_DATABASE_URL || '').replace(/\s+/g, '').trim(),
  tursoAuthToken: (process.env.TURSO_AUTH_TOKEN || '').replace(/\s+/g, '').trim(),
  maxPdfSizeBytes: 5 * 1024 * 1024, // 5 MB
  frontendDir: path.join(ROOT_DIR, 'frontend'),
};
