import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import express from 'express';
import { config } from '../config/env.js';
import { getDb } from '../database/db.js';
import { createDashboardRouter } from '../routes/dashboardRoutes.js';
import { createImportRouter } from '../routes/importRoutes.js';
import { createProdutosRouter } from '../routes/produtosRoutes.js';
import { createHistoricoRouter } from '../routes/historicoRoutes.js';
import { createSupermercadosRouter } from '../routes/supermercadosRoutes.js';
import { createNotasRouter } from '../routes/notasRoutes.js';
import { createAuthRouter } from '../routes/authRoutes.js';
import { createUsuariosRouter } from '../routes/usuariosRoutes.js';
import { createListasRouter } from '../routes/listasRoutes.js';
import { getAuthenticatedUser } from '../services/authService.js';

export function createApp(dbProvider = getDb) {
  const app = express();

  app.disable('x-powered-by');

  // Cabeçalhos de segurança básicos (inclui proteção contra MIME sniffing e XSS refletido)
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });

  app.use(express.json({ limit: '2mb' }));

  app.use('/api', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  // Rotas de API
  app.get('/api/health', async (_req, res) => {
    try {
      const db = await dbProvider();
      const ok = await db.checkIntegrity();
      res.json({ status: ok ? 'ok' : 'erro', driver: db.driver });
    } catch (err) {
      res.status(500).json({ status: 'erro', detalhe: err.message });
    }
  });

  app.use('/api/auth', createAuthRouter(dbProvider));

  const requireAuth = async (req, res, next) => {
    try {
      const db = await dbProvider();
      const usuario = await getAuthenticatedUser(db, req);
      if (!usuario) {
        return res.status(401).json({ erro: 'Sessão expirada ou não autenticada. Faça login para continuar.' });
      }
      req.usuario = usuario;
      return next();
    } catch (err) {
      return next(err);
    }
  };

  app.use('/api/dashboard', requireAuth, createDashboardRouter(dbProvider));
  app.use('/api/importacao', requireAuth, createImportRouter(dbProvider));
  app.use('/api/produtos', requireAuth, createProdutosRouter(dbProvider));
  app.use('/api/historico', requireAuth, createHistoricoRouter(dbProvider));
  app.use('/api/supermercados', requireAuth, createSupermercadosRouter(dbProvider));
  app.use('/api/notas', requireAuth, createNotasRouter(dbProvider));
  app.use('/api/usuarios', requireAuth, createUsuariosRouter(dbProvider));
  app.use('/api/listas', requireAuth, createListasRouter(dbProvider));

  // Arquivos estáticos do frontend (compatível com ambiente local e serverless Vercel)
  app.use(express.static(config.frontendDir));

  app.get('*', async (req, res, next) => {
    if (req.path.startsWith('/api/')) {
      return res.status(404).json({ erro: 'Rota da API não encontrada.' });
    }
    try {
      const html = await fs.readFile(path.join(config.frontendDir, 'index.html'), 'utf8');
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      return res.status(200).send(html);
    } catch (err) {
      return next(err);
    }
  });

  // Tratamento global de erros
  app.use((err, _req, res, _next) => {
    console.error('Erro interno:', err);
    res.status(err.status || 500).json({
      erro: err.message || 'Erro interno no servidor.',
    });
  });

  return app;
}

let appInstance = null;

export async function getApp() {
  if (!appInstance) {
    // Garante inicialização do banco antes de servir requisições
    await getDb();
    appInstance = createApp(getDb);
  }
  return appInstance;
}

const defaultApp = createApp(getDb);
export default defaultApp;

const isDirectExecution =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectExecution && !config.isVercel) {
  getApp()
    .then((app) => {
      app.listen(config.port, () => {
        console.log(`Servidor Controle de Preços de Mercado ativo em http://localhost:${config.port}`);
      });
    })
    .catch((err) => {
      console.error('Falha ao iniciar servidor:', err);
      process.exit(1);
    });
}
