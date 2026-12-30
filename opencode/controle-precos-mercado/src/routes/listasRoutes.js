import { Router } from 'express';
import { normalizeProductText } from '../services/productMatcher.js';
import { parseMoneyToCents } from '../utils/formatters.js';

async function buscarUltimosPrecosProduto(db, produtoId) {
  return db.all(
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
}

export function createListasRouter(getDb) {
  const router = Router();

  // Lista todas as listas de compras
  router.get('/', async (_req, res, next) => {
    try {
      const db = await getDb();
      const listas = await db.all(
        `SELECT
          lc.id,
          lc.nome,
          lc.finalizada,
          lc.criado_por_nome,
          lc.criado_em,
          lc.atualizado_em,
          (SELECT COUNT(*) FROM listas_compras_itens lci WHERE lci.lista_id = lc.id AND COALESCE(lci.levar, 1) = 1) AS total_itens,
          (SELECT COUNT(*) FROM listas_compras_itens lci WHERE lci.lista_id = lc.id AND COALESCE(lci.levar, 1) = 1 AND lci.pegou = 1) AS total_pegos
        FROM listas_compras lc
        ORDER BY lc.finalizada ASC, lc.atualizado_em DESC, lc.id DESC`
      );
      res.json({ listas });
    } catch (err) {
      next(err);
    }
  });

  // Cria uma nova lista de compras
  router.post('/', async (req, res, next) => {
    try {
      const db = await getDb();
      const nome = String(req.body?.nome || '').trim();
      const criadoPorNome = req.usuario?.nome || null;
      if (!nome) {
        return res.status(400).json({ erro: 'O nome da lista de compras é obrigatório.' });
      }

      const info = await db.run(
        'INSERT INTO listas_compras (nome, finalizada, criado_por_nome) VALUES (?, 0, ?)',
        [nome, criadoPorNome]
      );
      const criada = await db.get('SELECT * FROM listas_compras WHERE id = ?', [info.lastInsertRowid]);
      return res.status(201).json({
        lista: { ...criada, total_itens: 0, total_pegos: 0 },
      });
    } catch (err) {
      return next(err);
    }
  });

  // Detalhes da lista com itens e últimos preços de cada produto
  router.get('/:id', async (req, res, next) => {
    try {
      const db = await getDb();
      const id = Number(req.params.id);
      if (!Number.isInteger(id)) {
        return res.status(400).json({ erro: 'ID de lista inválido.' });
      }

      const lista = await db.get('SELECT * FROM listas_compras WHERE id = ?', [id]);
      if (!lista) {
        return res.status(404).json({ erro: 'Lista de compras não encontrada.' });
      }

      const itens = await db.all(
        `SELECT
          lci.id,
          lci.lista_id,
          lci.produto_id,
          lci.descricao_manual,
          lci.secao_manual,
          lci.quantidade_desejada,
          lci.pegou,
          COALESCE(lci.levar, 1) AS levar,
          lci.preco_atual_centavos,
          lci.adicionado_por_nome,
          COALESCE(p.nome_padronizado, lci.descricao_manual) AS nome_padronizado,
          p.marca,
          p.peso_volume,
          p.unidade_referencia,
          COALESCE(p.secao, lci.secao_manual) AS secao,
          CASE WHEN lci.produto_id IS NULL THEN 1 ELSE 0 END AS item_manual
        FROM listas_compras_itens lci
        LEFT JOIN produtos p ON p.id = lci.produto_id
        WHERE lci.lista_id = ?
        ORDER BY COALESCE(NULLIF(COALESCE(p.secao, lci.secao_manual), ''), 'ZZZ') ASC, COALESCE(lci.levar, 1) DESC, lci.pegou ASC, lci.id ASC`,
        [id]
      );

      const itensComPrecos = await Promise.all(
        itens.map(async (it) => ({
          ...it,
          ultimosPrecos: it.produto_id ? await buscarUltimosPrecosProduto(db, it.produto_id) : [],
        }))
      );

      return res.json({ lista, itens: itensComPrecos });
    } catch (err) {
      return next(err);
    }
  });

  // Atualiza nome da lista
  router.put('/:id', async (req, res, next) => {
    try {
      const db = await getDb();
      const id = Number(req.params.id);
      const nome = String(req.body?.nome || '').trim();
      if (!Number.isInteger(id) || !nome) {
        return res.status(400).json({ erro: 'ID e nome da lista são obrigatórios.' });
      }

      const info = await db.run(
        `UPDATE listas_compras SET nome = ?, atualizado_em = datetime('now') WHERE id = ?`,
        [nome, id]
      );
      if (info.changes === 0) {
        return res.status(404).json({ erro: 'Lista de compras não encontrada.' });
      }

      const lista = await db.get('SELECT * FROM listas_compras WHERE id = ?', [id]);
      return res.json({ lista });
    } catch (err) {
      return next(err);
    }
  });

  // Exclui uma lista inteira
  router.delete('/:id', async (req, res, next) => {
    try {
      const db = await getDb();
      const id = Number(req.params.id);
      if (!Number.isInteger(id)) {
        return res.status(400).json({ erro: 'ID de lista inválido.' });
      }

      const result = await db.transaction(async (tx) => {
        const lista = await tx.get('SELECT id FROM listas_compras WHERE id = ?', [id]);
        if (!lista) return { erro: 'Lista de compras não encontrada.', status: 404 };
        await tx.run('DELETE FROM listas_compras_itens WHERE lista_id = ?', [id]);
        await tx.run('DELETE FROM listas_compras WHERE id = ?', [id]);
        return { sucesso: true };
      });

      if (result.erro) {
        return res.status(result.status).json({ erro: result.erro });
      }
      return res.json({ sucesso: true });
    } catch (err) {
      return next(err);
    }
  });

  // Adiciona produto existente ou cadastra novo produto e adiciona à lista
  router.post('/:id/itens', async (req, res, next) => {
    try {
      const db = await getDb();
      const listaId = Number(req.params.id);
      if (!Number.isInteger(listaId)) {
        return res.status(400).json({ erro: 'ID de lista inválido.' });
      }

      const lista = await db.get('SELECT id FROM listas_compras WHERE id = ?', [listaId]);
      if (!lista) {
        return res.status(404).json({ erro: 'Lista de compras não encontrada.' });
      }

      const quantidadeDesejada = req.body?.quantidadeDesejada
        ? String(req.body.quantidadeDesejada).trim()
        : null;

      let produtoId = req.body?.produtoId ? Number(req.body.produtoId) : null;
      let descricaoManual = null;
      let secaoManual = null;
      let produtoCriado = null;

      if (produtoId) {
        const existe = await db.get('SELECT id FROM produtos WHERE id = ?', [produtoId]);
        if (!existe) {
          return res.status(404).json({ erro: 'Produto selecionado não encontrado.' });
        }
      } else if (req.body?.itemManual || req.body?.descricaoManual) {
        const im = req.body.itemManual || {};
        descricaoManual = String(im.nome ?? req.body.descricaoManual ?? '').trim().toUpperCase();
        secaoManual = String(im.secao ?? req.body.secaoManual ?? '').trim().toUpperCase() || null;
        if (!descricaoManual) {
          return res.status(400).json({ erro: 'Informe o nome do item manual.' });
        }
      } else if (req.body?.novoProduto) {
        const np = req.body.novoProduto;
        const nomePadronizado = String(np.nomePadronizado || '').trim().toUpperCase();
        const marca = np.marca ? String(np.marca).trim().toUpperCase() : null;
        const pesoVolume = np.pesoVolume ? String(np.pesoVolume).trim().toUpperCase() : null;
        const unidadeReferencia = String(np.unidadeReferencia || 'UN').trim().toUpperCase();

        if (!nomePadronizado) {
          return res.status(400).json({ erro: 'Informe o nome do produto para cadastrar.' });
        }

        // Evita duplicidade exata se já existir no cadastro
        const normNome = normalizeProductText(nomePadronizado);
        const existentes = await db.all('SELECT id, nome_padronizado, marca, peso_volume, unidade_referencia FROM produtos WHERE ativo = 1');
        const jaExiste = existentes.find((p) => {
          const sameName = normalizeProductText(p.nome_padronizado) === normNome;
          const sameBrand = normalizeProductText(p.marca || '') === normalizeProductText(marca || '');
          const sameWeight = normalizeProductText(p.peso_volume || '') === normalizeProductText(pesoVolume || '');
          return sameName && sameBrand && sameWeight;
        });

        if (jaExiste) {
          produtoId = jaExiste.id;
        } else {
          const infoProd = await db.run(
            `INSERT INTO produtos (nome_padronizado, marca, peso_volume, unidade_referencia, ativo)
             VALUES (?, ?, ?, ?, 1)`,
            [nomePadronizado, marca, pesoVolume, unidadeReferencia]
          );
          produtoId = infoProd.lastInsertRowid;
          produtoCriado = await db.get('SELECT * FROM produtos WHERE id = ?', [produtoId]);
        }
      } else {
        return res.status(400).json({ erro: 'Selecione um produto cadastrado ou informe os dados do novo produto.' });
      }

      const adicionadoPorNome = req.usuario?.nome || null;
      const infoItem = await db.run(
        `INSERT INTO listas_compras_itens (
          lista_id, produto_id, descricao_manual, secao_manual,
          quantidade_desejada, pegou, adicionado_por_nome
        ) VALUES (?, ?, ?, ?, ?, 0, ?)`,
        [listaId, produtoId, descricaoManual, secaoManual, quantidadeDesejada, adicionadoPorNome]
      );
      await db.run('UPDATE listas_compras SET atualizado_em = datetime(\'now\') WHERE id = ?', [listaId]);

      const item = await db.get(
        `SELECT
          lci.id, lci.lista_id, lci.produto_id, lci.descricao_manual, lci.secao_manual,
          lci.quantidade_desejada, lci.pegou,
          COALESCE(lci.levar, 1) AS levar, lci.preco_atual_centavos, lci.adicionado_por_nome,
          COALESCE(p.nome_padronizado, lci.descricao_manual) AS nome_padronizado,
          p.marca, p.peso_volume, p.unidade_referencia,
          COALESCE(p.secao, lci.secao_manual) AS secao,
          CASE WHEN lci.produto_id IS NULL THEN 1 ELSE 0 END AS item_manual
         FROM listas_compras_itens lci
         LEFT JOIN produtos p ON p.id = lci.produto_id
         WHERE lci.id = ?`,
        [infoItem.lastInsertRowid]
      );
      const ultimosPrecos = produtoId ? await buscarUltimosPrecosProduto(db, produtoId) : [];

      return res.status(201).json({
        item: { ...item, ultimosPrecos },
        produtoCriado,
      });
    } catch (err) {
      return next(err);
    }
  });

  // Inclui vários produtos de uma vez na lista de compras
  router.post('/:id/itens-em-massa', async (req, res, next) => {
    try {
      const db = await getDb();
      const listaId = Number(req.params.id);
      if (!Number.isInteger(listaId)) {
        return res.status(400).json({ erro: 'ID de lista inválido.' });
      }

      const itensReq = Array.isArray(req.body?.itens) ? req.body.itens : [];
      if (itensReq.length === 0) {
        return res.status(400).json({ erro: 'Selecione pelo menos um produto para incluir.' });
      }

      const adicionadoPorNome = req.usuario?.nome || null;

      const result = await db.transaction(async (tx) => {
        const lista = await tx.get('SELECT id FROM listas_compras WHERE id = ?', [listaId]);
        if (!lista) return { erro: 'Lista de compras não encontrada.', status: 404 };

        const produtosAtivos = await tx.all('SELECT id FROM produtos WHERE ativo = 1');
        const setAtivos = new Set(produtosAtivos.map((p) => Number(p.id)));

        let inseridos = 0;
        for (const it of itensReq) {
          const produtoId = Number(it.produtoId);
          if (!Number.isInteger(produtoId) || !setAtivos.has(produtoId)) {
            return { erro: `Produto ID ${it.produtoId} inválido ou inativo.`, status: 400 };
          }
          const qtd = it.quantidadeDesejada ? String(it.quantidadeDesejada).trim() : null;
          await tx.run(
            'INSERT INTO listas_compras_itens (lista_id, produto_id, quantidade_desejada, pegou, adicionado_por_nome) VALUES (?, ?, ?, 0, ?)',
            [listaId, produtoId, qtd, adicionadoPorNome]
          );
          inseridos += 1;
        }

        await tx.run('UPDATE listas_compras SET atualizado_em = datetime(\'now\') WHERE id = ?', [listaId]);
        return { sucesso: true, inseridos };
      });

      if (result.erro) {
        return res.status(result.status).json({ erro: result.erro });
      }
      return res.status(201).json(result);
    } catch (err) {
      return next(err);
    }
  });

  // Marca/desmarca a flag "pegou" de um item da lista
  router.patch('/:id/itens/:itemId/flag', async (req, res, next) => {
    try {
      const db = await getDb();
      const listaId = Number(req.params.id);
      const itemId = Number(req.params.itemId);
      const pegou = req.body?.pegou ? 1 : 0;

      if (!Number.isInteger(listaId) || !Number.isInteger(itemId)) {
        return res.status(400).json({ erro: 'IDs inválidos.' });
      }

      const info = await db.run(
        'UPDATE listas_compras_itens SET pegou = ? WHERE id = ? AND lista_id = ?',
        [pegou, itemId, listaId]
      );
      if (info.changes === 0) {
        return res.status(404).json({ erro: 'Item da lista não encontrado.' });
      }

      await db.run('UPDATE listas_compras SET atualizado_em = datetime(\'now\') WHERE id = ?', [listaId]);
      return res.json({ sucesso: true, pegou });
    } catch (err) {
      return next(err);
    }
  });

  // Atualiza a quantidade desejada de um item da lista
  router.patch('/:id/itens/:itemId/quantidade', async (req, res, next) => {
    try {
      const db = await getDb();
      const listaId = Number(req.params.id);
      const itemId = Number(req.params.itemId);
      const quantidadeDesejada = req.body?.quantidadeDesejada
        ? String(req.body.quantidadeDesejada).trim()
        : null;

      if (!Number.isInteger(listaId) || !Number.isInteger(itemId)) {
        return res.status(400).json({ erro: 'IDs inválidos.' });
      }

      const info = await db.run(
        'UPDATE listas_compras_itens SET quantidade_desejada = ? WHERE id = ? AND lista_id = ?',
        [quantidadeDesejada, itemId, listaId]
      );
      if (info.changes === 0) {
        return res.status(404).json({ erro: 'Item da lista não encontrado.' });
      }

      await db.run('UPDATE listas_compras SET atualizado_em = datetime(\'now\') WHERE id = ?', [listaId]);
      return res.json({ sucesso: true, quantidadeDesejada });
    } catch (err) {
      return next(err);
    }
  });

  // Define se o item será levado ou não (levar = 1 Sim, 0 Não)
  router.patch('/:id/itens/:itemId/levar', async (req, res, next) => {
    try {
      const db = await getDb();
      const listaId = Number(req.params.id);
      const itemId = Number(req.params.itemId);
      const levar = req.body?.levar ? 1 : 0;

      if (!Number.isInteger(listaId) || !Number.isInteger(itemId)) {
        return res.status(400).json({ erro: 'IDs inválidos.' });
      }

      const info = await db.run(
        `UPDATE listas_compras_itens
         SET levar = ?, pegou = CASE WHEN ? = 0 THEN 0 ELSE pegou END
         WHERE id = ? AND lista_id = ?`,
        [levar, levar, itemId, listaId]
      );
      if (info.changes === 0) {
        return res.status(404).json({ erro: 'Item da lista não encontrado.' });
      }

      await db.run('UPDATE listas_compras SET atualizado_em = datetime(\'now\') WHERE id = ?', [listaId]);
      return res.json({ sucesso: true, levar });
    } catch (err) {
      return next(err);
    }
  });

  // Atualiza o preço atual observado na prateleira para comparação e total real do carrinho
  router.patch('/:id/itens/:itemId/preco-atual', async (req, res, next) => {
    try {
      const db = await getDb();
      const listaId = Number(req.params.id);
      const itemId = Number(req.params.itemId);
      if (!Number.isInteger(listaId) || !Number.isInteger(itemId)) {
        return res.status(400).json({ erro: 'IDs inválidos.' });
      }

      const raw = req.body?.precoAtual;
      const limpar = raw === null || raw === undefined || String(raw).trim() === '';
      let precoAtualCentavos = limpar ? null : parseMoneyToCents(raw);
      if (!limpar && (precoAtualCentavos === null || precoAtualCentavos < 0)) {
        return res.status(400).json({ erro: 'Preço atual inválido.' });
      }
      if (precoAtualCentavos === 0) {
        precoAtualCentavos = null;
      }

      const info = await db.run(
        'UPDATE listas_compras_itens SET preco_atual_centavos = ? WHERE id = ? AND lista_id = ?',
        [precoAtualCentavos, itemId, listaId]
      );
      if (info.changes === 0) {
        return res.status(404).json({ erro: 'Item da lista não encontrado.' });
      }

      await db.run('UPDATE listas_compras SET atualizado_em = datetime(\'now\') WHERE id = ?', [listaId]);
      return res.json({ sucesso: true, precoAtualCentavos });
    } catch (err) {
      return next(err);
    }
  });

  // Desmarca todas as flags da lista para reutilização
  router.post('/:id/desmarcar-todas', async (req, res, next) => {
    try {
      const db = await getDb();
      const listaId = Number(req.params.id);
      if (!Number.isInteger(listaId)) {
        return res.status(400).json({ erro: 'ID de lista inválido.' });
      }
      await db.run('UPDATE listas_compras_itens SET pegou = 0, preco_atual_centavos = NULL WHERE lista_id = ?', [listaId]);
      await db.run('UPDATE listas_compras SET atualizado_em = datetime(\'now\') WHERE id = ?', [listaId]);
      return res.json({ sucesso: true });
    } catch (err) {
      return next(err);
    }
  });

  // Remove um item da lista
  router.delete('/:id/itens/:itemId', async (req, res, next) => {
    try {
      const db = await getDb();
      const listaId = Number(req.params.id);
      const itemId = Number(req.params.itemId);
      if (!Number.isInteger(listaId) || !Number.isInteger(itemId)) {
        return res.status(400).json({ erro: 'IDs inválidos.' });
      }
      const info = await db.run(
        'DELETE FROM listas_compras_itens WHERE id = ? AND lista_id = ?',
        [itemId, listaId]
      );
      if (info.changes === 0) {
        return res.status(404).json({ erro: 'Item não encontrado na lista.' });
      }
      return res.json({ sucesso: true });
    } catch (err) {
      return next(err);
    }
  });

  // Copia uma lista existente com todas as flags desmarcadas (para reutilizar no mês seguinte)
  router.post('/:id/copiar', async (req, res, next) => {
    try {
      const db = await getDb();
      const origemId = Number(req.params.id);
      if (!Number.isInteger(origemId)) {
        return res.status(400).json({ erro: 'ID de lista inválido.' });
      }

      const criadoPorNome = req.usuario?.nome || null;
      const nomeCustom = String(req.body?.nome || '').trim();

      const result = await db.transaction(async (tx) => {
        const origem = await tx.get('SELECT * FROM listas_compras WHERE id = ?', [origemId]);
        if (!origem) return { erro: 'Lista original não encontrada.', status: 404 };

        const novoNome = nomeCustom || `${origem.nome} (Cópia)`;
        const infoLista = await tx.run(
          'INSERT INTO listas_compras (nome, finalizada, criado_por_nome) VALUES (?, 0, ?)',
          [novoNome, criadoPorNome]
        );
        const novaListaId = infoLista.lastInsertRowid;

        const itensOrigem = await tx.all(
          'SELECT produto_id, descricao_manual, secao_manual, quantidade_desejada FROM listas_compras_itens WHERE lista_id = ? ORDER BY id ASC',
          [origemId]
        );

        for (const it of itensOrigem) {
          await tx.run(
            `INSERT INTO listas_compras_itens (
              lista_id, produto_id, descricao_manual, secao_manual,
              quantidade_desejada, pegou, adicionado_por_nome
            ) VALUES (?, ?, ?, ?, ?, 0, ?)`,
            [novaListaId, it.produto_id, it.descricao_manual, it.secao_manual, it.quantidade_desejada, criadoPorNome]
          );
        }

        const novaLista = await tx.get('SELECT * FROM listas_compras WHERE id = ?', [novaListaId]);
        return {
          lista: { ...novaLista, total_itens: itensOrigem.length, total_pegos: 0 },
        };
      });

      if (result.erro) {
        return res.status(result.status).json({ erro: result.erro });
      }
      return res.status(201).json(result);
    } catch (err) {
      return next(err);
    }
  });

  // Finaliza ou reabre uma lista de compras
  router.patch('/:id/status', async (req, res, next) => {
    try {
      const db = await getDb();
      const id = Number(req.params.id);
      if (!Number.isInteger(id)) {
        return res.status(400).json({ erro: 'ID de lista inválido.' });
      }

      const finalizada = req.body?.finalizada ? 1 : 0;
      const info = await db.run(
        `UPDATE listas_compras SET finalizada = ?, atualizado_em = datetime('now') WHERE id = ?`,
        [finalizada, id]
      );
      if (info.changes === 0) {
        return res.status(404).json({ erro: 'Lista de compras não encontrada.' });
      }

      const lista = await db.get('SELECT * FROM listas_compras WHERE id = ?', [id]);
      return res.json({ lista });
    } catch (err) {
      return next(err);
    }
  });

  return router;
}
