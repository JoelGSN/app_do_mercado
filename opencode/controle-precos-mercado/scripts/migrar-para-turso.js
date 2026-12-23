import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createClient } from '@libsql/client/web';
import { config } from '../src/config/env.js';
import { MIGRATIONS } from '../src/database/migrations.js';

const TABELAS_EM_ORDEM = [
  {
    nome: 'supermercados',
    colunas: ['id', 'cnpj', 'razao_social', 'nome_exibicao', 'criado_em', 'atualizado_em'],
  },
  {
    nome: 'produtos',
    colunas: ['id', 'nome_padronizado', 'marca', 'peso_volume', 'unidade_referencia', 'ativo', 'criado_em', 'atualizado_em'],
  },
  {
    nome: 'produtos_descricoes_alternativas',
    colunas: ['id', 'produto_id', 'descricao_original', 'descricao_normalizada', 'supermercado_id', 'criado_em'],
  },
  {
    nome: 'notas_fiscais',
    colunas: [
      'id', 'chave_acesso', 'chave_acesso_formatada', 'modelo', 'serie', 'numero',
      'data_emissao', 'data_emissao_br', 'valor_total_centavos', 'supermercado_id', 'criado_em',
    ],
  },
  {
    nome: 'itens_nota_fiscal',
    colunas: [
      'id', 'nota_fiscal_id', 'numero_item', 'descricao_original', 'produto_id',
      'quantidade_milli', 'quantidade_texto', 'unidade_comercial',
      'valor_unitario_centavos', 'valor_total_centavos',
    ],
  },
  {
    nome: 'historico_precos',
    colunas: [
      'id', 'produto_id', 'produto_nome_momento', 'descricao_original_nota',
      'supermercado_id', 'supermercado_nome_momento', 'nota_fiscal_id', 'item_nota_id',
      'data_compra', 'data_compra_br', 'quantidade_milli', 'quantidade_texto',
      'unidade_comercial', 'preco_unitario_centavos', 'preco_total_centavos', 'criado_em',
    ],
  },
];

async function main() {
  const tursoUrl = (process.env.TURSO_DATABASE_URL || '').replace(/\s+/g, '').trim();
  const tursoAuthToken = (process.env.TURSO_AUTH_TOKEN || '').replace(/\s+/g, '').trim();

  if (!tursoUrl || !tursoAuthToken) {
    console.error('Erro: defina TURSO_DATABASE_URL e TURSO_AUTH_TOKEN antes de executar este script.');
    process.exit(1);
  }

  const localDbPath = process.env.DB_PATH || path.join(config.rootDir, 'data', 'controle_precos.sqlite');
  console.log(`Lendo banco local: ${localDbPath}`);
  const localDb = new DatabaseSync(localDbPath);

  console.log(`Conectando ao Turso: ${tursoUrl}`);
  const turso = createClient({ url: tursoUrl, authToken: tursoAuthToken });

  for (const ddl of MIGRATIONS) {
    await turso.execute(ddl);
  }

  const tx = await turso.transaction('write');
  try {
    for (const tabela of TABELAS_EM_ORDEM) {
      const rows = localDb.prepare(`SELECT ${tabela.colunas.join(', ')} FROM ${tabela.nome} ORDER BY id ASC`).all();
      const placeholders = tabela.colunas.map(() => '?').join(', ');
      const sqlInsert = `INSERT OR IGNORE INTO ${tabela.nome} (${tabela.colunas.join(', ')}) VALUES (${placeholders})`;

      for (const row of rows) {
        const args = tabela.colunas.map((col) => (row[col] === undefined ? null : row[col]));
        await tx.execute({ sql: sqlInsert, args });
      }

      console.log(`- ${tabela.nome}: ${rows.length} registro(s) processado(s).`);
    }

    await tx.commit();
  } catch (err) {
    await tx.rollback();
    throw err;
  }

  console.log('\nConferência no Turso:');
  for (const tabela of TABELAS_EM_ORDEM) {
    const res = await turso.execute(`SELECT COUNT(*) AS total FROM ${tabela.nome}`);
    console.log(`- ${tabela.nome}: ${res.rows[0].total} registro(s)`);
  }

  localDb.close();
  turso.close();
  console.log('\nTransferência concluída com sucesso!');
}

main().catch((err) => {
  console.error('Falha na migração:', err);
  process.exit(1);
});
