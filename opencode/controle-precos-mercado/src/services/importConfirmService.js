import { onlyDigits, parseBrDateTime } from '../utils/formatters.js';
import { normalizeProductText } from './productMatcher.js';

export class ImportValidationError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'ImportValidationError';
    this.status = status;
  }
}

export async function listarProdutosParaMatch(db) {
  const produtos = await db.all(
    `SELECT id, nome_padronizado, marca, peso_volume, unidade_referencia, secao, ativo
     FROM produtos
     WHERE ativo = 1
     ORDER BY COALESCE(NULLIF(secao, ''), 'ZZZ') ASC, nome_padronizado ASC`
  );

  const alternativas = await db.all(
    `SELECT produto_id, descricao_original, descricao_normalizada
     FROM produtos_descricoes_alternativas`
  );

  const mapAlt = new Map();
  for (const alt of alternativas) {
    if (!mapAlt.has(alt.produto_id)) {
      mapAlt.set(alt.produto_id, []);
    }
    mapAlt.get(alt.produto_id).push(alt);
  }

  return produtos.map((p) => ({
    ...p,
    descricoes_alternativas: mapAlt.get(p.id) || [],
  }));
}

/**
 * Valida e grava uma nota fiscal importada de forma atômica (transacional).
 */
export async function confirmarImportacaoNota(db, payload) {
  if (!payload || typeof payload !== 'object') {
    throw new ImportValidationError('Corpo da requisição inválido.');
  }

  const { nota, emitente, itens } = payload;

  if (!nota || !emitente || !Array.isArray(itens) || itens.length === 0) {
    throw new ImportValidationError('Dados da nota fiscal, emitente ou itens estão ausentes.');
  }

  const chaveAcesso = onlyDigits(nota.chaveAcesso);
  if (chaveAcesso.length !== 44) {
    throw new ImportValidationError('Chave de acesso da NFC-e inválida (deve conter 44 dígitos).');
  }

  const cnpj = onlyDigits(emitente.cnpj);
  if (cnpj.length !== 14) {
    throw new ImportValidationError('CNPJ do supermercado inválido (deve conter 14 dígitos).');
  }

  const razaoSocial = String(emitente.razaoSocial || '').trim();
  if (!razaoSocial) {
    throw new ImportValidationError('Razão social do supermercado é obrigatória.');
  }

  const modelo = String(nota.modelo || '').trim();
  const serie = String(nota.serie || '').trim();
  const numero = String(nota.numero || '').trim();
  if (!modelo || !serie || !numero) {
    throw new ImportValidationError('Modelo, série e número da nota fiscal são obrigatórios.');
  }

  let dataEmissaoIso = String(nota.dataEmissaoIso || '').trim();
  let dataEmissaoBr = String(nota.dataEmissaoBr || '').trim();
  if (!dataEmissaoIso || !dataEmissaoBr) {
    const parsed = parseBrDateTime(nota.dataHoraEmissaoBr || nota.dataEmissaoBr);
    if (!parsed) {
      throw new ImportValidationError('Data de emissão da nota fiscal é inválida.');
    }
    dataEmissaoIso = parsed.iso;
    dataEmissaoBr = parsed.dataBr;
  }

  // Valida cada item antes de abrir transação
  for (let i = 0; i < itens.length; i++) {
    const it = itens[i];
    if (!it.produtoId || !Number.isInteger(Number(it.produtoId))) {
      throw new ImportValidationError(`O item ${i + 1} ("${it.descricaoOriginal || ''}") não possui produto associado.`);
    }
    if (!it.descricaoOriginal || !String(it.descricaoOriginal).trim()) {
      throw new ImportValidationError(`O item ${i + 1} está sem descrição original.`);
    }
    if (!Number.isInteger(Number(it.quantidadeMilli)) || Number(it.quantidadeMilli) <= 0) {
      throw new ImportValidationError(`Quantidade inválida no item ${i + 1}.`);
    }
    if (!Number.isInteger(Number(it.valorUnitarioCentavos)) || Number(it.valorUnitarioCentavos) < 0) {
      throw new ImportValidationError(`Preço unitário inválido no item ${i + 1}.`);
    }
    if (!Number.isInteger(Number(it.valorTotalCentavos)) || Number(it.valorTotalCentavos) < 0) {
      throw new ImportValidationError(`Preço total inválido no item ${i + 1}.`);
    }
  }

  const valorTotalNotaCentavos = Number.isInteger(Number(nota.valorTotalCentavos))
    ? Number(nota.valorTotalCentavos)
    : itens.reduce((acc, it) => acc + Number(it.valorTotalCentavos), 0);

  return db.transaction(async (tx) => {
    // 1. Prevenção de duplicidade pela chave de acesso
    const existente = await tx.get(
      'SELECT id, numero, data_emissao_br FROM notas_fiscais WHERE chave_acesso = ?',
      [chaveAcesso]
    );
    if (existente) {
      throw new ImportValidationError(
        `Esta nota fiscal (Nº ${existente.numero}, emitida em ${existente.data_emissao_br}) já foi importada anteriormente.`,
        409
      );
    }

    // 2. Localiza ou cria supermercado pelo CNPJ
    const nomeExibicaoInformado = String(emitente.nomeExibicao || '').trim();
    let supermercado = await tx.get(
      'SELECT id, cnpj, razao_social, nome_exibicao FROM supermercados WHERE cnpj = ?',
      [cnpj]
    );

    if (!supermercado) {
      const nomePadrao = nomeExibicaoInformado || razaoSocial;
      const resSup = await tx.run(
        'INSERT INTO supermercados (cnpj, razao_social, nome_exibicao) VALUES (?, ?, ?)',
        [cnpj, razaoSocial, nomePadrao]
      );
      supermercado = {
        id: resSup.lastInsertRowid,
        cnpj,
        razao_social: razaoSocial,
        nome_exibicao: nomePadrao,
      };
    } else if (nomeExibicaoInformado && nomeExibicaoInformado !== supermercado.nome_exibicao) {
      await tx.run(
        'UPDATE supermercados SET nome_exibicao = ?, atualizado_em = datetime(\'now\') WHERE id = ?',
        [nomeExibicaoInformado, supermercado.id]
      );
      supermercado.nome_exibicao = nomeExibicaoInformado;
    }

    const nomeMercadoMomento = supermercado.nome_exibicao || supermercado.razao_social;

    // 3. Insere a nota fiscal
    const resNota = await tx.run(
      `INSERT INTO notas_fiscais (
        chave_acesso, chave_acesso_formatada, modelo, serie, numero,
        data_emissao, data_emissao_br, valor_total_centavos, supermercado_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        chaveAcesso,
        String(nota.chaveAcessoFormatada || chaveAcesso),
        modelo,
        serie,
        numero,
        dataEmissaoIso,
        dataEmissaoBr,
        valorTotalNotaCentavos,
        supermercado.id,
      ]
    );

    const notaFiscalId = resNota.lastInsertRowid;

    // 4. Insere itens, histórico de preços e aprende descrições alternativas
    for (let idx = 0; idx < itens.length; idx++) {
      const it = itens[idx];
      const produtoId = Number(it.produtoId);
      const produto = await tx.get(
        'SELECT id, nome_padronizado, ativo FROM produtos WHERE id = ?',
        [produtoId]
      );

      if (!produto) {
        throw new ImportValidationError(`Produto ID ${produtoId} não encontrado no cadastro.`);
      }
      if (produto.ativo === 0) {
        throw new ImportValidationError(`Produto "${produto.nome_padronizado}" está inativo no cadastro.`);
      }

      const numeroItem = Number(it.numeroItem) || idx + 1;
      const descricaoOriginal = String(it.descricaoOriginal).trim();
      const quantidadeMilli = Number(it.quantidadeMilli);
      const quantidadeTexto = String(it.quantidadeTexto || (quantidadeMilli / 1000).toFixed(3).replace('.', ','));
      const unidadeComercial = String(it.unidadeComercial || 'UN').trim().toUpperCase();
      const valorUnitarioCentavos = Number(it.valorUnitarioCentavos);
      const valorTotalCentavos = Number(it.valorTotalCentavos);

      const resItem = await tx.run(
        `INSERT INTO itens_nota_fiscal (
          nota_fiscal_id, numero_item, descricao_original, produto_id,
          quantidade_milli, quantidade_texto, unidade_comercial,
          valor_unitario_centavos, valor_total_centavos
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          notaFiscalId,
          numeroItem,
          descricaoOriginal,
          produto.id,
          quantidadeMilli,
          quantidadeTexto,
          unidadeComercial,
          valorUnitarioCentavos,
          valorTotalCentavos,
        ]
      );

      await tx.run(
        `INSERT INTO historico_precos (
          produto_id, produto_nome_momento, descricao_original_nota,
          supermercado_id, supermercado_nome_momento,
          nota_fiscal_id, item_nota_id,
          data_compra, data_compra_br,
          quantidade_milli, quantidade_texto, unidade_comercial,
          preco_unitario_centavos, preco_total_centavos
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          produto.id,
          produto.nome_padronizado,
          descricaoOriginal,
          supermercado.id,
          nomeMercadoMomento,
          notaFiscalId,
          resItem.lastInsertRowid,
          dataEmissaoIso,
          dataEmissaoBr,
          quantidadeMilli,
          quantidadeTexto,
          unidadeComercial,
          valorUnitarioCentavos,
          valorTotalCentavos,
        ]
      );

      const descNorm = normalizeProductText(descricaoOriginal);
      if (descNorm) {
        await tx.run(
          `INSERT OR IGNORE INTO produtos_descricoes_alternativas (
            produto_id, descricao_original, descricao_normalizada, supermercado_id
          ) VALUES (?, ?, ?, ?)`,
          [produto.id, descricaoOriginal, descNorm, supermercado.id]
        );
      }
    }

    return {
      notaFiscalId,
      supermercadoId: supermercado.id,
      quantidadeItens: itens.length,
    };
  });
}
