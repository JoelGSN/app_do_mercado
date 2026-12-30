import fs from 'node:fs';
import path from 'node:path';
import { createClient } from '@libsql/client/web';
import { config } from '../config/env.js';
import { INCREMENTAL_MIGRATIONS, MIGRATIONS } from './migrations.js';

/**
 * Cria uma abstração assíncrona unificada sobre node:sqlite (local) ou @libsql/client (Turso/Vercel).
 */
export async function createDatabase(options = {}) {
  const tursoUrl = (options.tursoUrl ?? config.tursoUrl ?? '').replace(/\s+/g, '').trim();
  const tursoAuthToken = (options.tursoAuthToken ?? config.tursoAuthToken ?? '').replace(/\s+/g, '').trim();
  const dbPath = options.dbPath ?? config.dbPath;

  let dbAdapter;

  if (tursoUrl) {
    const client = createClient({
      url: tursoUrl,
      authToken: tursoAuthToken || undefined,
    });

    const wrapExecutor = (execTarget) => ({
      async all(sql, params = []) {
        const res = await execTarget.execute({ sql, args: params });
        return res.rows.map((r) => ({ ...r }));
      },
      async get(sql, params = []) {
        const res = await execTarget.execute({ sql, args: params });
        return res.rows[0] ? { ...res.rows[0] } : undefined;
      },
      async run(sql, params = []) {
        const res = await execTarget.execute({ sql, args: params });
        return {
          changes: Number(res.rowsAffected || 0),
          lastInsertRowid: res.lastInsertRowid !== undefined ? Number(res.lastInsertRowid) : undefined,
        };
      },
    });

    const base = wrapExecutor(client);

    dbAdapter = {
      driver: 'libsql',
      ...base,
      async transaction(fn) {
        const tx = await client.transaction('write');
        try {
          const txWrapper = wrapExecutor(tx);
          const result = await fn(txWrapper);
          await tx.commit();
          return result;
        } catch (err) {
          await tx.rollback();
          throw err;
        }
      },
      async checkIntegrity() {
        const row = await base.get('SELECT 1 AS ok');
        return row?.ok === 1;
      },
      async close() {
        client.close();
      },
    };
  } else {
    const { DatabaseSync } = await import('node:sqlite');
    if (dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    const sqlite = new DatabaseSync(dbPath);
    sqlite.exec('PRAGMA foreign_keys = ON;');
    if (dbPath !== ':memory:') {
      sqlite.exec('PRAGMA journal_mode = WAL;');
    }

    const executor = {
      async all(sql, params = []) {
        const stmt = sqlite.prepare(sql);
        return stmt.all(...params);
      },
      async get(sql, params = []) {
        const stmt = sqlite.prepare(sql);
        return stmt.get(...params);
      },
      async run(sql, params = []) {
        const stmt = sqlite.prepare(sql);
        const info = stmt.run(...params);
        return {
          changes: Number(info.changes || 0),
          lastInsertRowid: info.lastInsertRowid !== undefined ? Number(info.lastInsertRowid) : undefined,
        };
      },
    };

    dbAdapter = {
      driver: 'node:sqlite',
      dbPath,
      ...executor,
      async transaction(fn) {
        sqlite.exec('BEGIN IMMEDIATE;');
        try {
          const result = await fn(executor);
          sqlite.exec('COMMIT;');
          return result;
        } catch (err) {
          try {
            sqlite.exec('ROLLBACK;');
          } catch {
            // ignora erro secundário de rollback
          }
          throw err;
        }
      },
      async checkIntegrity() {
        const row = sqlite.prepare('PRAGMA integrity_check;').get();
        return row?.integrity_check === 'ok';
      },
      async close() {
        sqlite.close();
      },
    };
  }

  for (const ddl of MIGRATIONS) {
    await dbAdapter.run(ddl);
  }

  for (const alterSql of INCREMENTAL_MIGRATIONS) {
    try {
      await dbAdapter.run(alterSql);
    } catch (err) {
      // Ignora erro caso a coluna já exista em bancos previamente criados
      if (!/duplicate column/i.test(String(err?.message || ''))) {
        throw err;
      }
    }
  }

  // Permite produto_id NULL em bancos antigos onde listas_compras_itens foi criada com NOT NULL
  const lciCols = await dbAdapter.all('PRAGMA table_info(listas_compras_itens)');
  const prodIdCol = lciCols.find((c) => c.name === 'produto_id');
  if (prodIdCol && Number(prodIdCol.notnull) === 1) {
    await dbAdapter.transaction(async (tx) => {
      await tx.run(
        `CREATE TABLE listas_compras_itens_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          lista_id INTEGER NOT NULL REFERENCES listas_compras(id) ON DELETE CASCADE,
          produto_id INTEGER REFERENCES produtos(id),
          descricao_manual TEXT,
          secao_manual TEXT,
          quantidade_desejada TEXT,
          pegou INTEGER NOT NULL DEFAULT 0,
          levar INTEGER NOT NULL DEFAULT 1,
          preco_atual_centavos INTEGER,
          adicionado_por_nome TEXT,
          criado_em TEXT NOT NULL DEFAULT (datetime('now'))
        )`
      );
      await tx.run(
        `INSERT INTO listas_compras_itens_new (
          id, lista_id, produto_id, descricao_manual, secao_manual,
          quantidade_desejada, pegou, levar, preco_atual_centavos, adicionado_por_nome, criado_em
        )
        SELECT
          id, lista_id, produto_id, descricao_manual, secao_manual,
          quantidade_desejada, pegou, COALESCE(levar, 1), preco_atual_centavos, adicionado_por_nome, criado_em
        FROM listas_compras_itens`
      );
      await tx.run('DROP TABLE listas_compras_itens');
      await tx.run('ALTER TABLE listas_compras_itens_new RENAME TO listas_compras_itens');
      await tx.run('CREATE INDEX IF NOT EXISTS idx_listas_itens_lista ON listas_compras_itens(lista_id)');
    });
  }

  return dbAdapter;
}

let sharedDbPromise = null;

export function getDb() {
  if (!sharedDbPromise) {
    sharedDbPromise = createDatabase();
  }
  return sharedDbPromise;
}
