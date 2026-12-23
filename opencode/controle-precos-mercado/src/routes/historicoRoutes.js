import { Router } from 'express';

export function createHistoricoRouter(getDb) {
  const router = Router();

  // Pesquisa produtos e retorna os 3 últimos preços de cada um
  router.get('/produtos', async (req, res, next) => {
    try {
      const db = await getDb();
      const q = String(req.query.q || '').trim();

      let sql = `
        SELECT id, nome_padronizado, marca, peso_volume, unidade_referencia, ativo
        FROM produtos
        WHERE 1 = 1
      `;
      const params = [];

      if (q) {
        sql += ` AND (
          UPPER(nome_padronizado) LIKE UPPER(?)
          OR UPPER(COALESCE(marca, '')) LIKE UPPER(?)
          OR EXISTS (
            SELECT 1 FROM produtos_descricoes_alternativas pda
            WHERE pda.produto_id = produtos.id AND UPPER(pda.descricao_original) LIKE UPPER(?)
          )
        )`;
        const like = `%${q}%`;
        params.push(like, like, like);
      }

      sql += ' ORDER BY nome_padronizado ASC LIMIT 50';

      const produtos = await db.all(sql, params);

      const resultados = await Promise.all(
        produtos.map(async (prod) => {
          const ultimosTres = await db.all(
            `SELECT
              MAX(hp.id) AS id,
              MAX(hp.data_compra) AS data_compra,
              hp.data_compra_br,
              nf.numero AS nota_numero,
              hp.descricao_original_nota,
              COALESCE(s.nome_exibicao, s.razao_social, hp.supermercado_nome_momento) AS supermercado_nome,
              hp.preco_unitario_centavos,
              MAX(hp.unidade_comercial) AS unidade_comercial
            FROM historico_precos hp
            JOIN notas_fiscais nf ON nf.id = hp.nota_fiscal_id
            JOIN supermercados s ON s.id = hp.supermercado_id
            WHERE hp.produto_id = ?
            GROUP BY hp.nota_fiscal_id, hp.supermercado_id, hp.data_compra_br, hp.preco_unitario_centavos, hp.descricao_original_nota
            ORDER BY data_compra DESC, id DESC
            LIMIT 3`,
            [prod.id]
          );

          return {
            ...prod,
            ultimosTresPrecos: ultimosTres,
          };
        })
      );

      res.json({ produtos: resultados });
    } catch (err) {
      next(err);
    }
  });

  // Histórico completo de um produto específico
  router.get('/produtos/:produtoId', async (req, res, next) => {
    try {
      const db = await getDb();
      const produtoId = Number(req.params.produtoId);
      if (!Number.isInteger(produtoId)) {
        return res.status(400).json({ erro: 'ID de produto inválido.' });
      }

      const produto = await db.get('SELECT * FROM produtos WHERE id = ?', [produtoId]);
      if (!produto) {
        return res.status(404).json({ erro: 'Produto não encontrado.' });
      }

      const historicoCompleto = await db.all(
        `SELECT
          hp.id,
          hp.item_nota_id,
          hp.nota_fiscal_id,
          nf.numero AS nota_numero,
          hp.data_compra,
          hp.data_compra_br,
          hp.supermercado_id,
          COALESCE(s.nome_exibicao, s.razao_social, hp.supermercado_nome_momento) AS supermercado_nome,
          hp.descricao_original_nota,
          hp.quantidade_milli,
          hp.quantidade_texto,
          hp.unidade_comercial,
          hp.preco_unitario_centavos,
          hp.preco_total_centavos
        FROM historico_precos hp
        JOIN notas_fiscais nf ON nf.id = hp.nota_fiscal_id
        JOIN supermercados s ON s.id = hp.supermercado_id
        WHERE hp.produto_id = ?
        ORDER BY hp.data_compra DESC, hp.id DESC`,
        [produtoId]
      );

      const ultimosTresPrecos = await db.all(
        `SELECT
          MAX(hp.id) AS id,
          MAX(hp.data_compra) AS data_compra,
          hp.data_compra_br,
          nf.numero AS nota_numero,
          hp.descricao_original_nota,
          COALESCE(s.nome_exibicao, s.razao_social, hp.supermercado_nome_momento) AS supermercado_nome,
          hp.preco_unitario_centavos,
          MAX(hp.unidade_comercial) AS unidade_comercial
        FROM historico_precos hp
        JOIN notas_fiscais nf ON nf.id = hp.nota_fiscal_id
        JOIN supermercados s ON s.id = hp.supermercado_id
        WHERE hp.produto_id = ?
        GROUP BY hp.nota_fiscal_id, hp.supermercado_id, hp.data_compra_br, hp.preco_unitario_centavos, hp.descricao_original_nota
        ORDER BY data_compra DESC, id DESC
        LIMIT 3`,
        [produtoId]
      );

      const vistosGrafico = new Set();
      const serieGrafico = [...historicoCompleto]
        .reverse()
        .filter((reg) => {
          const key = `${reg.nota_fiscal_id}|${reg.supermercado_id}|${reg.data_compra_br}|${reg.preco_unitario_centavos}`;
          if (vistosGrafico.has(key)) return false;
          vistosGrafico.add(key);
          return true;
        })
        .map((reg) => ({
          dataBr: reg.data_compra_br,
          dataIso: reg.data_compra,
          supermercado: reg.supermercado_nome,
          precoUnitarioCentavos: reg.preco_unitario_centavos,
          precoUnitarioReais: Number((reg.preco_unitario_centavos / 100).toFixed(2)),
        }));

      return res.json({
        produto,
        ultimosTresPrecos,
        historicoCompleto,
        serieGrafico,
      });
    } catch (err) {
      return next(err);
    }
  });

  return router;
}
