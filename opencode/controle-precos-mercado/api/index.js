export default async function handler(req, res) {
  try {
    const { getApp } = await import('../src/core/server.js');
    const app = await getApp();

    await new Promise((resolve) => {
      res.once('finish', resolve);
      res.once('close', resolve);
      app(req, res);
    });
  } catch (err) {
    console.error('Erro ao inicializar aplicação serverless:', err);
    if (!res.headersSent) {
      res.statusCode = 500;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify({
        erro: 'Falha ao inicializar o servidor.',
        detalhe: err?.message || 'Erro desconhecido',
      }));
    }
  }
}
