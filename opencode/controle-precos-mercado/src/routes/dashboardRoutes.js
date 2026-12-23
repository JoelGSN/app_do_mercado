import { Router } from 'express';

export function createDashboardRouter(getDb) {
  const router = Router();

  router.get('/', async (req, res, next) => {
    try {
      const db = await getDb();

      const dataInicio = String(req.query.dataInicio || '').trim();
      const dataFim = String(req.query.dataFim || '').trim();
      const nota = String(req.query.nota || '').trim();
      const mercado = String(req.query.mercado || '').trim();
      const produto = String(req.query.produto || '').trim();

      const where = ['1 = 1'];
      const params = [];

      if (/^\d{4}-\d{2}-\d{2}$/.test(dataInicio)) {
        where.push('substr(hp.data_compra, 1, 10) >= ?');
        params.push(dataInicio);
      }
      if (/^\d{4}-\d{2}-\d{2}$/.test(dataFim)) {
        where.push('substr(hp.data_compra, 1, 10) <= ?');
        params.push(dataFim);
      }
      if (nota) {
        where.push('nf.numero LIKE ?');
        params.push(`%${nota}%`);
      }
      if (mercado) {
        if (/^\d+$/.test(mercado)) {
          where.push('s.id = ?');
          params.push(Number(mercado));
        } else {
          where.push('UPPER(COALESCE(s.nome_exibicao, s.razao_social, hp.supermercado_nome_momento)) LIKE UPPER(?)');
          params.push(`%${mercado}%`);
        }
      }
      if (produto) {
        where.push('(UPPER(p.nome_padronizado) LIKE UPPER(?) OR UPPER(hp.descricao_original_nota) LIKE UPPER(?))');
        params.push(`%${produto}%`, `%${produto}%`);
      }

      const [notasCount, produtosCount, supermercadosCount, supermercadosLista, ultimasCompras] = await Promise.all([
        db.get('SELECT COUNT(*) AS total FROM notas_fiscais'),
        db.get('SELECT COUNT(*) AS total FROM produtos WHERE ativo = 1'),
        db.get('SELECT COUNT(*) AS total FROM supermercados'),
        db.all('SELECT id, COALESCE(nome_exibicao, razao_social) AS nome FROM supermercados ORDER BY nome ASC'),
        db.all(
          `SELECT
            hp.id,
            hp.nota_fiscal_id,
            nf.numero AS nota_numero,
            hp.produto_id,
            p.nome_padronizado AS produto_nome,
            hp.descricao_original_nota,
            hp.supermercado_id,
            COALESCE(s.nome_exibicao, s.razao_social, hp.supermercado_nome_momento) AS supermercado_nome,
            hp.data_compra,
            hp.data_compra_br,
            hp.quantidade_milli,
            hp.quantidade_texto,
            hp.unidade_comercial,
            hp.preco_unitario_centavos,
            hp.preco_total_centavos
          FROM historico_precos hp
          JOIN notas_fiscais nf ON nf.id = hp.nota_fiscal_id
          JOIN produtos p ON p.id = hp.produto_id
          JOIN supermercados s ON s.id = hp.supermercado_id
          WHERE ${where.join(' AND ')}
          ORDER BY hp.data_compra DESC, hp.id DESC`,
          params
        ),
      ]);

      res.json({
        totais: {
          notasImportadas: Number(notasCount?.total || 0),
          produtosCadastrados: Number(produtosCount?.total || 0),
          supermercadosCadastrados: Number(supermercadosCount?.total || 0),
        },
        supermercados: supermercadosLista,
        ultimasCompras,
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
