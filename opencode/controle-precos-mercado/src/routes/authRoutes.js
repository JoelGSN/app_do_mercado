import { Router } from 'express';
import {
  clearSessionCookie,
  createSession,
  getAuthenticatedUser,
  hashPassword,
  parseCookies,
  SESSION_COOKIE_NAME,
  setSessionCookie,
  verifyPassword,
} from '../services/authService.js';

export function createAuthRouter(getDb) {
  const router = Router();

  router.get('/status', async (req, res, next) => {
    try {
      const db = await getDb();
      const countRow = await db.get('SELECT COUNT(*) AS total FROM usuarios');
      const totalUsuarios = Number(countRow?.total || 0);

      if (totalUsuarios === 0) {
        return res.json({
          precisaCadastroInicial: true,
          autenticado: false,
          usuario: null,
        });
      }

      const usuario = await getAuthenticatedUser(db, req);
      return res.json({
        precisaCadastroInicial: false,
        autenticado: Boolean(usuario),
        usuario: usuario ? { id: usuario.id, nome: usuario.nome, login: usuario.login } : null,
      });
    } catch (err) {
      return next(err);
    }
  });

  router.post('/cadastro-inicial', async (req, res, next) => {
    try {
      const db = await getDb();
      const countRow = await db.get('SELECT COUNT(*) AS total FROM usuarios');
      if (Number(countRow?.total || 0) > 0) {
        return res.status(403).json({
          erro: 'O usuário inicial já foi cadastrado. Faça login para adicionar novos usuários.',
        });
      }

      const nome = String(req.body?.nome || '').trim();
      const login = String(req.body?.login || '').trim().toLowerCase();
      const senha = String(req.body?.senha || '');

      if (!nome) return res.status(400).json({ erro: 'Informe o nome do usuário.' });
      if (!login || login.length < 3) return res.status(400).json({ erro: 'Informe um usuário/e-mail com pelo menos 3 caracteres.' });
      if (senha.length < 4) return res.status(400).json({ erro: 'A senha deve ter pelo menos 4 caracteres.' });

      const senhaHash = hashPassword(senha);
      const info = await db.run(
        'INSERT INTO usuarios (nome, login, senha_hash, ativo) VALUES (?, ?, ?, 1)',
        [nome, login, senhaHash]
      );

      const { token } = await createSession(db, info.lastInsertRowid);
      setSessionCookie(res, token);

      return res.status(201).json({
        sucesso: true,
        usuario: { id: info.lastInsertRowid, nome, login },
      });
    } catch (err) {
      return next(err);
    }
  });

  router.post('/login', async (req, res, next) => {
    try {
      const db = await getDb();
      const login = String(req.body?.login || '').trim().toLowerCase();
      const senha = String(req.body?.senha || '');

      if (!login || !senha) {
        return res.status(400).json({ erro: 'Informe usuário e senha.' });
      }

      const usuario = await db.get(
        'SELECT id, nome, login, senha_hash, ativo FROM usuarios WHERE LOWER(login) = ?',
        [login]
      );

      if (!usuario || !verifyPassword(senha, usuario.senha_hash)) {
        return res.status(401).json({ erro: 'Usuário ou senha inválidos.' });
      }

      if (usuario.ativo === 0) {
        return res.status(403).json({ erro: 'Este usuário está inativo.' });
      }

      const { token } = await createSession(db, usuario.id);
      setSessionCookie(res, token);

      return res.json({
        sucesso: true,
        usuario: { id: usuario.id, nome: usuario.nome, login: usuario.login },
      });
    } catch (err) {
      return next(err);
    }
  });

  router.post('/logout', async (req, res, next) => {
    try {
      const db = await getDb();
      const cookies = parseCookies(req.headers?.cookie);
      const token = cookies[SESSION_COOKIE_NAME];
      if (token) {
        await db.run('DELETE FROM sessoes WHERE token = ?', [token]);
      }
      clearSessionCookie(res);
      return res.json({ sucesso: true });
    } catch (err) {
      return next(err);
    }
  });

  return router;
}
