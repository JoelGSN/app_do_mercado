import { Router } from 'express';
import { normalizeProductText } from '../services/productMatcher.js';

function normalizeSearch(str) {
  return String(str ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

export function createProdutosRouter(getDb) {
  const router = Router();

  router.get('/', async (req, res, next) => {
    try {
      const db = await getDb();
      const qNorm = normalizeSearch(req.query.q || '');
      const incluirInativos = req.query.incluirInativos === '1';

      let sql = `
        SELECT
          p.id,
          p.nome_padronizado,
          p.marca,
          p.peso_volume,
          p.unidade_referencia,
          p.secao,
          p.ativo,
          p.criado_em,
          p.atualizado_em,
          (SELECT COUNT(*) FROM historico_precos hp WHERE hp.produto_id = p.id) AS total_compras
        FROM produtos p
        WHERE 1 = 1
      `;
      if (!incluirInativos) {
        sql += ' AND p.ativo = 1';
      }
      sql += ' ORDER BY COALESCE(NULLIF(p.secao, \'\'), \'ZZZ\') ASC, p.nome_padronizado ASC';

      const produtos = await db.all(sql);
      const alternativas = await db.all(
        'SELECT id, produto_id, descricao_original, descricao_normalizada FROM produtos_descricoes_alternativas ORDER BY id DESC'
      );

      const mapAlt = new Map();
      for (const alt of alternativas) {
        if (!mapAlt.has(alt.produto_id)) mapAlt.set(alt.produto_id, []);
        mapAlt.get(alt.produto_id).push(alt);
      }

      let resultado = produtos.map((p) => ({
        ...p,
        descricoes_alternativas: mapAlt.get(p.id) || [],
      }));

      if (qNorm) {
        resultado = resultado.filter((p) => {
          if (normalizeSearch(p.nome_padronizado).includes(qNorm)) return true;
          if (p.secao && normalizeSearch(p.secao).includes(qNorm)) return true;
          if (p.marca && normalizeSearch(p.marca).includes(qNorm)) return true;
          return p.descricoes_alternativas.some((a) => normalizeSearch(a.descricao_original).includes(qNorm));
        });
      }

      res.json({ produtos: resultado });
    } catch (err) {
      next(err);
    }
  });

  router.post('/', async (req, res, next) => {
    try {
      const db = await getDb();
      const nomePadronizado = String(req.body?.nomePadronizado || '').trim().toUpperCase();
      const marca = req.body?.marca ? String(req.body.marca).trim().toUpperCase() : null;
      const pesoVolume = req.body?.pesoVolume ? String(req.body.pesoVolume).trim().toUpperCase() : null;
      const unidadeReferencia = String(req.body?.unidadeReferencia || 'UN').trim().toUpperCase();
      const secao = req.body?.secao ? String(req.body.secao).trim().toUpperCase() : null;

      if (!nomePadronizado) {
        return res.status(400).json({ erro: 'O nome padronizado do produto é obrigatório.' });
      }
      if (!unidadeReferencia) {
        return res.status(400).json({ erro: 'A unidade de referência é obrigatória.' });
      }

      // Evita duplicidade exata no cadastro
      const normNome = normalizeProductText(nomePadronizado);
      const existentes = await db.all(
        'SELECT id, nome_padronizado, marca, peso_volume FROM produtos WHERE ativo = 1'
      );
      const duplicado = existentes.find((p) => {
        const sameName = normalizeProductText(p.nome_padronizado) === normNome;
        const sameBrand = normalizeProductText(p.marca || '') === normalizeProductText(marca || '');
        const sameWeight = normalizeProductText(p.peso_volume || '') === normalizeProductText(pesoVolume || '');
        return sameName && sameBrand && sameWeight;
      });

      if (duplicado) {
        return res.status(409).json({
          erro: `Já existe um produto cadastrado com essas características: "${duplicado.nome_padronizado}".`,
          produtoExistente: duplicado,
        });
      }

      const info = await db.run(
        `INSERT INTO produtos (nome_padronizado, marca, peso_volume, unidade_referencia, secao, ativo)
         VALUES (?, ?, ?, ?, ?, 1)`,
        [nomePadronizado, marca, pesoVolume, unidadeReferencia, secao]
      );

      const criado = await db.get('SELECT * FROM produtos WHERE id = ?', [info.lastInsertRowid]);
      return res.status(201).json({ produto: { ...criado, descricoes_alternativas: [] } });
    } catch (err) {
      return next(err);
    }
  });

  router.put('/:id', async (req, res, next) => {
    try {
      const db = await getDb();
      const id = Number(req.params.id);
      if (!Number.isInteger(id)) {
        return res.status(400).json({ erro: 'ID de produto inválido.' });
      }

      const atual = await db.get('SELECT * FROM produtos WHERE id = ?', [id]);
      if (!atual) {
        return res.status(404).json({ erro: 'Produto não encontrado.' });
      }

      const nomePadronizado = req.body?.nomePadronizado !== undefined
        ? String(req.body.nomePadronizado).trim().toUpperCase()
        : atual.nome_padronizado;
      const marca = req.body?.marca !== undefined
        ? (req.body.marca ? String(req.body.marca).trim().toUpperCase() : null)
        : atual.marca;
      const pesoVolume = req.body?.pesoVolume !== undefined
        ? (req.body.pesoVolume ? String(req.body.pesoVolume).trim().toUpperCase() : null)
        : atual.peso_volume;
      const unidadeReferencia = req.body?.unidadeReferencia !== undefined
        ? String(req.body.unidadeReferencia).trim().toUpperCase()
        : atual.unidade_referencia;
      const secao = req.body?.secao !== undefined
        ? (req.body.secao ? String(req.body.secao).trim().toUpperCase() : null)
        : atual.secao;
      const ativo = req.body?.ativo !== undefined ? (req.body.ativo ? 1 : 0) : atual.ativo;

      if (!nomePadronizado) {
        return res.status(400).json({ erro: 'O nome padronizado do produto é obrigatório.' });
      }

      await db.run(
        `UPDATE produtos
         SET nome_padronizado = ?, marca = ?, peso_volume = ?, unidade_referencia = ?, secao = ?, ativo = ?, atualizado_em = datetime('now')
         WHERE id = ?`,
        [nomePadronizado, marca, pesoVolume, unidadeReferencia, secao, ativo, id]
      );

      const atualizado = await db.get('SELECT * FROM produtos WHERE id = ?', [id]);
      return res.json({ produto: atualizado });
    } catch (err) {
      return next(err);
    }
  });

  router.delete('/:id', async (req, res, next) => {
    try {
      const db = await getDb();
      const id = Number(req.params.id);
      if (!Number.isInteger(id)) {
        return res.status(400).json({ erro: 'ID de produto inválido.' });
      }

      const historico = await db.get(
        'SELECT COUNT(*) AS total FROM historico_precos WHERE produto_id = ?',
        [id]
      );
      if (Number(historico?.total || 0) > 0) {
        return res.status(409).json({
          erro: 'Não é possível excluir este produto porque ele possui histórico de compras registrado. Você pode inativá-lo.',
        });
      }

      const resDel = await db.run('DELETE FROM produtos WHERE id = ?', [id]);
      if (resDel.changes === 0) {
        return res.status(404).json({ erro: 'Produto não encontrado.' });
      }

      return res.json({ sucesso: true });
    } catch (err) {
      return next(err);
    }
  });

  // Permite corrigir a associação de um item já importado
  router.put('/itens/:itemId/associacao', async (req, res, next) => {
    try {
      const db = await getDb();
      const itemId = Number(req.params.itemId);
      const novoProdutoId = Number(req.body?.produtoId);

      if (!Number.isInteger(itemId) || !Number.isInteger(novoProdutoId)) {
        return res.status(400).json({ erro: 'IDs de item e produto inválidos.' });
      }

      const result = await db.transaction(async (tx) => {
        const item = await tx.get(
          `SELECT inf.*, nf.supermercado_id
           FROM itens_nota_fiscal inf
           JOIN notas_fiscais nf ON nf.id = inf.nota_fiscal_id
           WHERE inf.id = ?`,
          [itemId]
        );
        if (!item) return { erro: 'Item de nota fiscal não encontrado.', status: 404 };

        const produto = await tx.get('SELECT * FROM produtos WHERE id = ?', [novoProdutoId]);
        if (!produto) return { erro: 'Novo produto não encontrado.', status: 404 };

        await tx.run('UPDATE itens_nota_fiscal SET produto_id = ? WHERE id = ?', [novoProdutoId, itemId]);
        await tx.run(
          'UPDATE historico_precos SET produto_id = ?, produto_nome_momento = ? WHERE item_nota_id = ?',
          [novoProdutoId, produto.nome_padronizado, itemId]
        );

        const descNorm = normalizeProductText(item.descricao_original);
        if (descNorm) {
          await tx.run(
            `INSERT OR IGNORE INTO produtos_descricoes_alternativas (
              produto_id, descricao_original, descricao_normalizada, supermercado_id
            ) VALUES (?, ?, ?, ?)`,
            [novoProdutoId, item.descricao_original, descNorm, item.supermercado_id]
          );
        }

        return { sucesso: true };
      });

      if (result.erro) {
        return res.status(result.status).json({ erro: result.erro });
      }

      return res.json(result);
    } catch (err) {
      return next(err);
    }
  });

  return router;
}
