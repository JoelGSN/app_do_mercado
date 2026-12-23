import { Router } from 'express';
import multer from 'multer';
import { config } from '../config/env.js';
import { extractAndParsePdfBuffer } from '../services/pdfImporter.js';
import { matchProductForItem } from '../services/productMatcher.js';
import {
  confirmarImportacaoNota,
  ImportValidationError,
  listarProdutosParaMatch,
} from '../services/importConfirmService.js';

export function createImportRouter(getDb) {
  const router = Router();

  const upload = multer({
    storage: multer.memoryStorage(),
    limits: {
      fileSize: config.maxPdfSizeBytes,
      files: 1,
    },
    fileFilter: (_req, file, cb) => {
      const isPdfMime = file.mimetype === 'application/pdf' || file.mimetype === 'application/x-pdf';
      const isPdfExt = /\.pdf$/i.test(file.originalname || '');
      if (!isPdfMime && !isPdfExt) {
        return cb(new ImportValidationError('Apenas arquivos PDF são permitidos.'));
      }
      return cb(null, true);
    },
  });

  router.post('/processar', (req, res, next) => {
    upload.single('arquivo')(req, res, async (uploadErr) => {
      if (uploadErr) {
        if (uploadErr.code === 'LIMIT_FILE_SIZE') {
          return res.status(400).json({
            erro: `O arquivo excede o tamanho máximo permitido de ${Math.round(config.maxPdfSizeBytes / (1024 * 1024))} MB.`,
          });
        }
        return res.status(uploadErr.status || 400).json({
          erro: uploadErr.message || 'Erro ao receber o arquivo PDF.',
        });
      }

      if (!req.file || !req.file.buffer) {
        return res.status(400).json({ erro: 'Nenhum arquivo PDF foi enviado.' });
      }

      try {
        const parsed = await extractAndParsePdfBuffer(req.file.buffer);
        if (!parsed.sucesso) {
          return res.status(422).json({
            erro: 'Não foi possível extrair todos os dados obrigatórios da nota fiscal.',
            detalhes: parsed.erros,
            requerOcr: Boolean(parsed.requerOcr),
          });
        }

        const db = await getDb();

        // Verifica duplicidade antecipadamente para alertar na conferência
        const notaExistente = await db.get(
          'SELECT id, numero, data_emissao_br FROM notas_fiscais WHERE chave_acesso = ?',
          [parsed.nota.chaveAcesso]
        );

        // Verifica se supermercado já existe pelo CNPJ
        const supermercadoExistente = await db.get(
          'SELECT id, cnpj, razao_social, nome_exibicao FROM supermercados WHERE cnpj = ?',
          [parsed.emitente.cnpj]
        );

        const produtosCadastrados = await listarProdutosParaMatch(db);

        const itensComSugestao = parsed.itens.map((item) => {
          const match = matchProductForItem(item, produtosCadastrados);
          return {
            ...item,
            match,
          };
        });

        return res.json({
          sucesso: true,
          formato: parsed.formato,
          duplicada: Boolean(notaExistente),
          notaExistente: notaExistente || null,
          nota: parsed.nota,
          emitente: {
            ...parsed.emitente,
            supermercadoId: supermercadoExistente?.id || null,
            nomeExibicao: supermercadoExistente?.nome_exibicao || parsed.emitente.razaoSocial,
          },
          itens: itensComSugestao,
        });
      } catch (err) {
        return next(err);
      }
    });
  });

  router.post('/confirmar', async (req, res, next) => {
    try {
      const db = await getDb();
      const resultado = await confirmarImportacaoNota(db, req.body);
      return res.status(201).json({
        sucesso: true,
        mensagem: 'Nota fiscal importada e histórico de preços atualizado com sucesso.',
        ...resultado,
      });
    } catch (err) {
      if (err instanceof ImportValidationError) {
        return res.status(err.status).json({ erro: err.message });
      }
      return next(err);
    }
  });

  return router;
}
