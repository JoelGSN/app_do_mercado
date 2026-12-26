import { Router } from 'express';
import { normalizeProductText } from '../services/productMatcher.js';
import { parseMoneyToCents, parseQuantityToMilli } from '../utils/formatters.js';

export function createNotasRouter(getDb) {
  const router = Router();

  // Lista todas as notas importadas (com filtros opcionais e somatória do período)
  router.get('/', async (req, res, next) => {
    try {
      const db = await getDb();
      const dataInicio = String(req.query.dataInicio || '').trim();
      const dataFim = String(req.query.dataFim || '').trim();
      const nota = String(req.query.nota || '').trim();
      const mercado = String(req.query.mercado || '').trim();

      const where = ['1 = 1'];
      const params = [];

      if (/^\d{4}-\d{2}-\d{2}$/.test(dataInicio)) {
        where.push('substr(nf.data_emissao, 1, 10) >= ?');
        params.push(dataInicio);
      }
      if (/^\d{4}-\d{2}-\d{2}$/.test(dataFim)) {
        where.push('substr(nf.data_emissao, 1, 10) <= ?');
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
          where.push('UPPER(COALESCE(s.nome_exibicao, s.razao_social)) LIKE UPPER(?)');
          params.push(`%${mercado}%`);
        }
      }

      const [notas, estabelecimentos] = await Promise.all([
        db.all(
          `SELECT
            nf.id,
            nf.chave_acesso,
            nf.chave_acesso_formatada,
            nf.modelo,
            nf.serie,
            nf.numero,
            nf.data_emissao,
            nf.data_emissao_br,
            nf.valor_total_centavos,
            nf.supermercado_id,
            COALESCE(s.nome_exibicao, s.razao_social) AS supermercado_nome,
            s.razao_social,
            s.cnpj,
            (SELECT COUNT(*) FROM itens_nota_fiscal inf WHERE inf.nota_fiscal_id = nf.id) AS quantidade_itens
          FROM notas_fiscais nf
          JOIN supermercados s ON s.id = nf.supermercado_id
          WHERE ${where.join(' AND ')}
          ORDER BY nf.data_emissao DESC, nf.id DESC`,
          params
        ),
        db.all('SELECT id, COALESCE(nome_exibicao, razao_social) AS nome FROM supermercados ORDER BY nome ASC'),
      ]);

      const totalPeriodoCentavos = notas.reduce((acc, n) => acc + Number(n.valor_total_centavos || 0), 0);
      const totalItens = notas.reduce((acc, n) => acc + Number(n.quantidade_itens || 0), 0);

      res.json({
        notas,
        estabelecimentos,
        resumo: {
          totalPeriodoCentavos,
          totalNotas: notas.length,
          totalItens,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  // Resumo de gasto total por dia (agrupado pelas notas fiscais importadas)
  router.get('/gastos-por-dia', async (req, res, next) => {
    try {
      const db = await getDb();
      const dataInicio = String(req.query.dataInicio || '').trim();
      const dataFim = String(req.query.dataFim || '').trim();
      const mercado = String(req.query.mercado || '').trim();

      const where = ['1 = 1'];
      const params = [];

      if (/^\d{4}-\d{2}-\d{2}$/.test(dataInicio)) {
        where.push('substr(nf.data_emissao, 1, 10) >= ?');
        params.push(dataInicio);
      }
      if (/^\d{4}-\d{2}-\d{2}$/.test(dataFim)) {
        where.push('substr(nf.data_emissao, 1, 10) <= ?');
        params.push(dataFim);
      }
      if (mercado) {
        if (/^\d+$/.test(mercado)) {
          where.push('s.id = ?');
          params.push(Number(mercado));
        } else {
          where.push('UPPER(COALESCE(s.nome_exibicao, s.razao_social)) LIKE UPPER(?)');
          params.push(`%${mercado}%`);
        }
      }

      const [dias, estabelecimentos] = await Promise.all([
        db.all(
          `SELECT
            substr(nf.data_emissao, 1, 10) AS data_iso,
            nf.data_emissao_br AS data_br,
            s.id AS estabelecimento_id,
            COALESCE(s.nome_exibicao, s.razao_social) AS estabelecimento_nome,
            COUNT(nf.id) AS quantidade_notas,
            COALESCE(SUM(nf.valor_total_centavos), 0) AS total_dia_centavos
          FROM notas_fiscais nf
          JOIN supermercados s ON s.id = nf.supermercado_id
          WHERE ${where.join(' AND ')}
          GROUP BY substr(nf.data_emissao, 1, 10), nf.data_emissao_br, s.id, COALESCE(s.nome_exibicao, s.razao_social)
          ORDER BY data_iso DESC, estabelecimento_nome ASC`,
          params
        ),
        db.all('SELECT id, COALESCE(nome_exibicao, razao_social) AS nome FROM supermercados ORDER BY nome ASC'),
      ]);

      const totalPeriodoCentavos = dias.reduce((acc, d) => acc + Number(d.total_dia_centavos || 0), 0);
      const totalNotas = dias.reduce((acc, d) => acc + Number(d.quantidade_notas || 0), 0);
      const diasDistintos = new Set(dias.map((d) => d.data_iso)).size;

      res.json({
        dias,
        estabelecimentos,
        resumo: {
          totalPeriodoCentavos,
          totalNotas,
          totalDias: diasDistintos,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  // Detalhes de uma nota importada com seus itens
  router.get('/:id', async (req, res, next) => {
    try {
      const db = await getDb();
      const id = Number(req.params.id);
      if (!Number.isInteger(id)) {
        return res.status(400).json({ erro: 'ID de nota fiscal inválido.' });
      }

      const nota = await db.get(
        `SELECT
          nf.*,
          COALESCE(s.nome_exibicao, s.razao_social) AS supermercado_nome,
          s.nome_exibicao,
          s.razao_social,
          s.cnpj
        FROM notas_fiscais nf
        JOIN supermercados s ON s.id = nf.supermercado_id
        WHERE nf.id = ?`,
        [id]
      );

      if (!nota) {
        return res.status(404).json({ erro: 'Nota fiscal não encontrada.' });
      }

      const itens = await db.all(
        `SELECT
          inf.*,
          p.nome_padronizado AS produto_nome
        FROM itens_nota_fiscal inf
        JOIN produtos p ON p.id = inf.produto_id
        WHERE inf.nota_fiscal_id = ?
        ORDER BY inf.numero_item ASC, inf.id ASC`,
        [id]
      );

      return res.json({ nota, itens });
    } catch (err) {
      return next(err);
    }
  });

  // Edita nome padronizado do mercado e/ou associações de produtos da nota inteira
  router.put('/:id', async (req, res, next) => {
    try {
      const db = await getDb();
      const id = Number(req.params.id);
      if (!Number.isInteger(id)) {
        return res.status(400).json({ erro: 'ID de nota fiscal inválido.' });
      }

      const nomeMercadoPadronizado = req.body?.nomeMercadoPadronizado !== undefined
        ? String(req.body.nomeMercadoPadronizado).trim()
        : null;
      const itensAtualizados = Array.isArray(req.body?.itens) ? req.body.itens : [];

      const result = await db.transaction(async (tx) => {
        const nota = await tx.get(
          'SELECT * FROM notas_fiscais WHERE id = ?',
          [id]
        );
        if (!nota) {
          return { erro: 'Nota fiscal não encontrada.', status: 404 };
        }

        if (nomeMercadoPadronizado) {
          await tx.run(
            `UPDATE supermercados
             SET nome_exibicao = ?, atualizado_em = datetime('now')
             WHERE id = ?`,
            [nomeMercadoPadronizado, nota.supermercado_id]
          );
          await tx.run(
            'UPDATE historico_precos SET supermercado_nome_momento = ? WHERE supermercado_id = ?',
            [nomeMercadoPadronizado, nota.supermercado_id]
          );
        }

        const itensAtuais = await tx.all(
          'SELECT * FROM itens_nota_fiscal WHERE nota_fiscal_id = ?',
          [id]
        );
        const mapItens = new Map(itensAtuais.map((item) => [Number(item.id), item]));

        const produtosTodos = await tx.all('SELECT id, nome_padronizado FROM produtos');
        const mapProdutos = new Map(produtosTodos.map((p) => [Number(p.id), p]));

        for (const it of itensAtualizados) {
          const itemId = Number(it.itemId);
          const produtoId = Number(it.produtoId);
          if (!Number.isInteger(itemId) || !Number.isInteger(produtoId) || produtoId <= 0) continue;

          const itemAtual = mapItens.get(itemId);
          if (!itemAtual) continue;

          const prod = mapProdutos.get(produtoId);
          if (!prod) {
            return { erro: `Produto ID ${produtoId} não encontrado.`, status: 400 };
          }

          let quantidadeMilli = itemAtual.quantidade_milli;
          let quantidadeTexto = itemAtual.quantidade_texto;
          if (it.quantidade !== undefined) {
            const qtdParsed = parseQuantityToMilli(it.quantidade);
            if (!qtdParsed) {
              return { erro: `Quantidade inválida no item ${itemAtual.numero_item}.`, status: 400 };
            }
            quantidadeMilli = qtdParsed.milli;
            quantidadeTexto = qtdParsed.texto;
          }

          let valorUnitarioCentavos = itemAtual.valor_unitario_centavos;
          if (it.valorUnitario !== undefined) {
            const unitParsed = parseMoneyToCents(it.valorUnitario);
            if (unitParsed === null || unitParsed < 0) {
              return { erro: `Preço unitário inválido no item ${itemAtual.numero_item}.`, status: 400 };
            }
            valorUnitarioCentavos = unitParsed;
          }

          let valorTotalCentavos = itemAtual.valor_total_centavos;
          if (it.valorTotal !== undefined) {
            const totalParsed = parseMoneyToCents(it.valorTotal);
            if (totalParsed === null || totalParsed < 0) {
              return { erro: `Preço total inválido no item ${itemAtual.numero_item}.`, status: 400 };
            }
            valorTotalCentavos = totalParsed;
          }

          const mudou =
            Number(itemAtual.produto_id) !== produtoId ||
            Number(itemAtual.quantidade_milli) !== quantidadeMilli ||
            String(itemAtual.quantidade_texto) !== quantidadeTexto ||
            Number(itemAtual.valor_unitario_centavos) !== valorUnitarioCentavos ||
            Number(itemAtual.valor_total_centavos) !== valorTotalCentavos;

          if (!mudou) continue;

          await tx.run(
            `UPDATE itens_nota_fiscal
             SET produto_id = ?, quantidade_milli = ?, quantidade_texto = ?,
                 valor_unitario_centavos = ?, valor_total_centavos = ?
             WHERE id = ?`,
            [produtoId, quantidadeMilli, quantidadeTexto, valorUnitarioCentavos, valorTotalCentavos, itemId]
          );

          await tx.run(
            `UPDATE historico_precos
             SET produto_id = ?, produto_nome_momento = ?, quantidade_milli = ?,
                 quantidade_texto = ?, preco_unitario_centavos = ?, preco_total_centavos = ?
             WHERE item_nota_id = ?`,
            [produtoId, prod.nome_padronizado, quantidadeMilli, quantidadeTexto, valorUnitarioCentavos, valorTotalCentavos, itemId]
          );

          if (Number(itemAtual.produto_id) !== produtoId) {
            const descNorm = normalizeProductText(itemAtual.descricao_original);
            if (descNorm) {
              await tx.run(
                `INSERT OR IGNORE INTO produtos_descricoes_alternativas (
                  produto_id, descricao_original, descricao_normalizada, supermercado_id
                ) VALUES (?, ?, ?, ?)`,
                [produtoId, itemAtual.descricao_original, descNorm, nota.supermercado_id]
              );
            }
          }
        }

        return { sucesso: true };
      });

      if (result.erro) {
        return res.status(result.status).json({ erro: result.erro });
      }

      return res.json({ sucesso: true, mensagem: 'Nota fiscal atualizada com sucesso.' });
    } catch (err) {
      return next(err);
    }
  });

  // Exclui uma nota fiscal inteira (itens e histórico de preços dessa nota)
  router.delete('/:id', async (req, res, next) => {
    try {
      const db = await getDb();
      const id = Number(req.params.id);
      if (!Number.isInteger(id)) {
        return res.status(400).json({ erro: 'ID de nota fiscal inválido.' });
      }

      const result = await db.transaction(async (tx) => {
        const nota = await tx.get('SELECT id FROM notas_fiscais WHERE id = ?', [id]);
        if (!nota) {
          return { erro: 'Nota fiscal não encontrada.', status: 404 };
        }

        await tx.run('DELETE FROM historico_precos WHERE nota_fiscal_id = ?', [id]);
        await tx.run('DELETE FROM itens_nota_fiscal WHERE nota_fiscal_id = ?', [id]);
        await tx.run('DELETE FROM notas_fiscais WHERE id = ?', [id]);

        return { sucesso: true };
      });

      if (result.erro) {
        return res.status(result.status).json({ erro: result.erro });
      }

      return res.json({ sucesso: true, mensagem: 'Nota fiscal excluída com sucesso.' });
    } catch (err) {
      return next(err);
    }
  });

  return router;
}
