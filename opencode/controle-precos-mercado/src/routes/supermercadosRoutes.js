import { Router } from 'express';
import { onlyDigits } from '../utils/formatters.js';

export function createSupermercadosRouter(getDb) {
  const router = Router();

  router.get('/', async (_req, res, next) => {
    try {
      const db = await getDb();
      const supermercados = await db.all(
        `SELECT
          s.*,
          (SELECT COUNT(*) FROM notas_fiscais nf WHERE nf.supermercado_id = s.id) AS total_notas
         FROM supermercados s
         ORDER BY COALESCE(s.nome_exibicao, s.razao_social) ASC`
      );
      res.json({ supermercados });
    } catch (err) {
      next(err);
    }
  });

  router.post('/', async (req, res, next) => {
    try {
      const db = await getDb();
      const cnpj = onlyDigits(req.body?.cnpj);
      const razaoSocial = String(req.body?.razaoSocial || '').trim().toUpperCase();
      const nomeExibicao = req.body?.nomeExibicao ? String(req.body.nomeExibicao).trim() : razaoSocial;

      if (cnpj.length !== 14) {
        return res.status(400).json({ erro: 'CNPJ inválido (deve conter 14 dígitos).' });
      }
      if (!razaoSocial) {
        return res.status(400).json({ erro: 'A razão social é obrigatória.' });
      }

      const existente = await db.get('SELECT * FROM supermercados WHERE cnpj = ?', [cnpj]);
      if (existente) {
        return res.status(409).json({
          erro: `Já existe um supermercado cadastrado com este CNPJ (${existente.nome_exibicao || existente.razao_social}).`,
        });
      }

      const info = await db.run(
        'INSERT INTO supermercados (cnpj, razao_social, nome_exibicao) VALUES (?, ?, ?)',
        [cnpj, razaoSocial, nomeExibicao]
      );
      const criado = await db.get('SELECT * FROM supermercados WHERE id = ?', [info.lastInsertRowid]);
      return res.status(201).json({ supermercado: criado });
    } catch (err) {
      return next(err);
    }
  });

  router.put('/:id', async (req, res, next) => {
    try {
      const db = await getDb();
      const id = Number(req.params.id);
      if (!Number.isInteger(id)) {
        return res.status(400).json({ erro: 'ID de supermercado inválido.' });
      }

      const atual = await db.get('SELECT * FROM supermercados WHERE id = ?', [id]);
      if (!atual) {
        return res.status(404).json({ erro: 'Supermercado não encontrado.' });
      }

      const nomeExibicao = req.body?.nomeExibicao !== undefined
        ? String(req.body.nomeExibicao).trim() || atual.razao_social
        : atual.nome_exibicao;
      const razaoSocial = req.body?.razaoSocial !== undefined
        ? String(req.body.razaoSocial).trim().toUpperCase() || atual.razao_social
        : atual.razao_social;

      await db.run(
        `UPDATE supermercados
         SET nome_exibicao = ?, razao_social = ?, atualizado_em = datetime('now')
         WHERE id = ?`,
        [nomeExibicao, razaoSocial, id]
      );

      const atualizado = await db.get('SELECT * FROM supermercados WHERE id = ?', [id]);
      return res.json({ supermercado: atualizado });
    } catch (err) {
      return next(err);
    }
  });

  return router;
}
