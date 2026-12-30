export const MIGRATIONS = [
  `CREATE TABLE IF NOT EXISTS supermercados (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    cnpj TEXT NOT NULL UNIQUE,
    razao_social TEXT NOT NULL,
    nome_exibicao TEXT,
    criado_em TEXT NOT NULL DEFAULT (datetime('now')),
    atualizado_em TEXT NOT NULL DEFAULT (datetime('now'))
  )`,

  `CREATE TABLE IF NOT EXISTS produtos (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    nome_padronizado TEXT NOT NULL,
    marca TEXT,
    peso_volume TEXT,
    unidade_referencia TEXT NOT NULL DEFAULT 'UN',
    secao TEXT,
    ativo INTEGER NOT NULL DEFAULT 1,
    criado_em TEXT NOT NULL DEFAULT (datetime('now')),
    atualizado_em TEXT NOT NULL DEFAULT (datetime('now'))
  )`,

  `CREATE TABLE IF NOT EXISTS produtos_descricoes_alternativas (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    produto_id INTEGER NOT NULL REFERENCES produtos(id) ON DELETE CASCADE,
    descricao_original TEXT NOT NULL,
    descricao_normalizada TEXT NOT NULL,
    supermercado_id INTEGER REFERENCES supermercados(id) ON DELETE SET NULL,
    criado_em TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(produto_id, descricao_normalizada)
  )`,

  `CREATE TABLE IF NOT EXISTS notas_fiscais (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    chave_acesso TEXT NOT NULL UNIQUE,
    chave_acesso_formatada TEXT NOT NULL,
    modelo TEXT NOT NULL,
    serie TEXT NOT NULL,
    numero TEXT NOT NULL,
    data_emissao TEXT NOT NULL,
    data_emissao_br TEXT NOT NULL,
    valor_total_centavos INTEGER NOT NULL,
    supermercado_id INTEGER NOT NULL REFERENCES supermercados(id),
    criado_em TEXT NOT NULL DEFAULT (datetime('now'))
  )`,

  `CREATE TABLE IF NOT EXISTS itens_nota_fiscal (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    nota_fiscal_id INTEGER NOT NULL REFERENCES notas_fiscais(id) ON DELETE CASCADE,
    numero_item INTEGER NOT NULL,
    descricao_original TEXT NOT NULL,
    produto_id INTEGER NOT NULL REFERENCES produtos(id),
    quantidade_milli INTEGER NOT NULL,
    quantidade_texto TEXT NOT NULL,
    unidade_comercial TEXT NOT NULL,
    valor_unitario_centavos INTEGER NOT NULL,
    valor_total_centavos INTEGER NOT NULL
  )`,

  `CREATE TABLE IF NOT EXISTS historico_precos (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    produto_id INTEGER NOT NULL REFERENCES produtos(id),
    produto_nome_momento TEXT NOT NULL,
    descricao_original_nota TEXT NOT NULL,
    supermercado_id INTEGER NOT NULL REFERENCES supermercados(id),
    supermercado_nome_momento TEXT NOT NULL,
    nota_fiscal_id INTEGER NOT NULL REFERENCES notas_fiscais(id) ON DELETE CASCADE,
    item_nota_id INTEGER NOT NULL REFERENCES itens_nota_fiscal(id) ON DELETE CASCADE,
    data_compra TEXT NOT NULL,
    data_compra_br TEXT NOT NULL,
    quantidade_milli INTEGER NOT NULL,
    quantidade_texto TEXT NOT NULL,
    unidade_comercial TEXT NOT NULL,
    preco_unitario_centavos INTEGER NOT NULL,
    preco_total_centavos INTEGER NOT NULL,
    criado_em TEXT NOT NULL DEFAULT (datetime('now'))
  )`,

  `CREATE INDEX IF NOT EXISTS idx_historico_produto_data ON historico_precos(produto_id, data_compra DESC, id DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_historico_supermercado ON historico_precos(supermercado_id)`,
  `CREATE INDEX IF NOT EXISTS idx_desc_alt_norm ON produtos_descricoes_alternativas(descricao_normalizada)`,
  `CREATE INDEX IF NOT EXISTS idx_produtos_ativo ON produtos(ativo)`,

  `CREATE TABLE IF NOT EXISTS usuarios (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    nome TEXT NOT NULL,
    login TEXT NOT NULL UNIQUE,
    senha_hash TEXT NOT NULL,
    ativo INTEGER NOT NULL DEFAULT 1,
    criado_em TEXT NOT NULL DEFAULT (datetime('now')),
    atualizado_em TEXT NOT NULL DEFAULT (datetime('now'))
  )`,

  `CREATE TABLE IF NOT EXISTS sessoes (
    token TEXT PRIMARY KEY,
    usuario_id INTEGER NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
    expira_em TEXT NOT NULL,
    criado_em TEXT NOT NULL DEFAULT (datetime('now'))
  )`,

  `CREATE INDEX IF NOT EXISTS idx_sessoes_usuario ON sessoes(usuario_id)`,

  `CREATE TABLE IF NOT EXISTS listas_compras (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    nome TEXT NOT NULL,
    finalizada INTEGER NOT NULL DEFAULT 0,
    criado_por_nome TEXT,
    criado_em TEXT NOT NULL DEFAULT (datetime('now')),
    atualizado_em TEXT NOT NULL DEFAULT (datetime('now'))
  )`,

  `CREATE TABLE IF NOT EXISTS listas_compras_itens (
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
  )`,

  `CREATE INDEX IF NOT EXISTS idx_listas_itens_lista ON listas_compras_itens(lista_id)`,
];

export const INCREMENTAL_MIGRATIONS = [
  `ALTER TABLE listas_compras ADD COLUMN finalizada INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE listas_compras ADD COLUMN criado_por_nome TEXT`,
  `ALTER TABLE listas_compras_itens ADD COLUMN adicionado_por_nome TEXT`,
  `ALTER TABLE produtos ADD COLUMN secao TEXT`,
  `ALTER TABLE listas_compras_itens ADD COLUMN levar INTEGER NOT NULL DEFAULT 1`,
  `ALTER TABLE listas_compras_itens ADD COLUMN preco_atual_centavos INTEGER`,
  `ALTER TABLE listas_compras_itens ADD COLUMN descricao_manual TEXT`,
  `ALTER TABLE listas_compras_itens ADD COLUMN secao_manual TEXT`,
];
