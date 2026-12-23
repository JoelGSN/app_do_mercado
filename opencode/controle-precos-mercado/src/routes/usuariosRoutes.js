import { Router } from 'express';
import { hashPassword } from '../services/authService.js';

export function createUsuariosRouter(getDb) {
  const router = Router();

  router.get('/', async (_req, res, next) => {
    try {
      const db = await getDb();
      const usuarios = await db.all(
        `SELECT id, nome, login, ativo, criado_em, atualizado_em
         FROM usuarios
         ORDER BY id ASC`
      );
      res.json({ usuarios });
    } catch (err) {
      next(err);
    }
  });

  router.post('/', async (req, res, next) => {
    try {
      const db = await getDb();
      const nome = String(req.body?.nome || '').trim();
      const login = String(req.body?.login || '').trim().toLowerCase();
      const senha = String(req.body?.senha || '');

      if (!nome) return res.status(400).json({ erro: 'O nome do usuário é obrigatório.' });
      if (!login || login.length < 3) return res.status(400).json({ erro: 'O usuário/e-mail deve ter pelo menos 3 caracteres.' });
      if (senha.length < 4) return res.status(400).json({ erro: 'A senha deve ter pelo menos 4 caracteres.' });

      const existente = await db.get('SELECT id FROM usuarios WHERE LOWER(login) = ?', [login]);
      if (existente) {
        return res.status(409).json({ erro: 'Já existe um usuário cadastrado com este login.' });
      }

      const senhaHash = hashPassword(senha);
      const info = await db.run(
        'INSERT INTO usuarios (nome, login, senha_hash, ativo) VALUES (?, ?, ?, 1)',
        [nome, login, senhaHash]
      );

      const criado = await db.get(
        'SELECT id, nome, login, ativo, criado_em, atualizado_em FROM usuarios WHERE id = ?',
        [info.lastInsertRowid]
      );
      return res.status(201).json({ usuario: criado });
    } catch (err) {
      return next(err);
    }
  });

  router.put('/:id', async (req, res, next) => {
    try {
      const db = await getDb();
      const id = Number(req.params.id);
      if (!Number.isInteger(id)) {
        return res.status(400).json({ erro: 'ID de usuário inválido.' });
      }

      const atual = await db.get('SELECT * FROM usuarios WHERE id = ?', [id]);
      if (!atual) {
        return res.status(404).json({ erro: 'Usuário não encontrado.' });
      }

      const nome = req.body?.nome !== undefined ? String(req.body.nome).trim() : atual.nome;
      const login = req.body?.login !== undefined ? String(req.body.login).trim().toLowerCase() : atual.login;
      const novaSenha = req.body?.senha !== undefined ? String(req.body.senha) : '';
      const ativo = req.body?.ativo !== undefined ? (req.body.ativo ? 1 : 0) : atual.ativo;

      if (!nome) return res.status(400).json({ erro: 'O nome do usuário é obrigatório.' });
      if (!login || login.length < 3) return res.status(400).json({ erro: 'O usuário/e-mail deve ter pelo menos 3 caracteres.' });
      if (novaSenha && novaSenha.length < 4) {
        return res.status(400).json({ erro: 'A nova senha deve ter pelo menos 4 caracteres.' });
      }

      if (req.usuario && Number(req.usuario.id) === id && ativo === 0) {
        return res.status(400).json({ erro: 'Você não pode inativar o próprio usuário enquanto está logado.' });
      }

      const conflito = await db.get(
        'SELECT id FROM usuarios WHERE LOWER(login) = ? AND id != ?',
        [login, id]
      );
      if (conflito) {
        return res.status(409).json({ erro: 'Já existe outro usuário com este login.' });
      }

      const senhaHash = novaSenha ? hashPassword(novaSenha) : atual.senha_hash;

      await db.run(
        `UPDATE usuarios
         SET nome = ?, login = ?, senha_hash = ?, ativo = ?, atualizado_em = datetime('now')
         WHERE id = ?`,
        [nome, login, senhaHash, ativo, id]
      );

      if (ativo === 0) {
        await db.run('DELETE FROM sessoes WHERE usuario_id = ?', [id]);
      }

      const atualizado = await db.get(
        'SELECT id, nome, login, ativo, criado_em, atualizado_em FROM usuarios WHERE id = ?',
        [id]
      );
      return res.json({ usuario: atualizado });
    } catch (err) {
      return next(err);
    }
  });

  return router;
}
