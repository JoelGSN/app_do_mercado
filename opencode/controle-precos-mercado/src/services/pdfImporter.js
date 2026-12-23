import { createRequire } from 'node:module';
import pdfParse from 'pdf-parse/lib/pdf-parse.js';
import { canParseSefazMg, parseSefazMgNfce } from './parsers/sefazMgParser.js';

// Referência estática para garantir que o bundler serverless (Vercel @vercel/nft) inclua o pdf.js interno
const require = createRequire(import.meta.url);
try {
  require.resolve('pdf-parse/lib/pdf.js/v1.10.100/build/pdf.js');
  require.resolve('pdf-parse/lib/pdf.js/v1.10.100/build/pdf.worker.js');
} catch {
  // ignora caso a versão interna do pdf-parse seja outra
}

const PARSERS = [
  {
    id: 'SEFAZ_MG_RESUMIDA_65',
    nome: 'Consulta Resumida NFC-e SEFAZ/MG (Modelo 65)',
    canParse: canParseSefazMg,
    parse: parseSefazMgNfce,
  },
];

/**
 * Renderizador de página para pdf-parse que preserva separação de colunas e linhas
 * usando coordenadas X/Y dos TextItems (evita colar células de tabelas HTML impressas em PDF).
 */
async function renderPageWithLayout(pageData) {
  const textContent = await pageData.getTextContent({
    normalizeWhitespace: true,
    disableCombineTextItems: false,
  });

  const items = (textContent.items || [])
    .filter((it) => it && typeof it.str === 'string' && it.str.trim() !== '')
    .map((it) => ({
      str: it.str.trim(),
      x: Number(it.transform?.[4] ?? 0),
      y: Number(it.transform?.[5] ?? 0),
    }));

  if (items.length === 0) return '';

  // Agrupa por linha (tolerância vertical de 3pt)
  items.sort((a, b) => {
    if (Math.abs(a.y - b.y) > 3) return b.y - a.y;
    return a.x - b.x;
  });

  const lines = [];
  let currentLine = [items[0]];

  for (let i = 1; i < items.length; i++) {
    const prev = currentLine[0];
    const curr = items[i];
    if (Math.abs(curr.y - prev.y) <= 3) {
      currentLine.push(curr);
    } else {
      lines.push(currentLine);
      currentLine = [curr];
    }
  }
  lines.push(currentLine);

  return lines
    .map((lineItems) => {
      lineItems.sort((a, b) => a.x - b.x);
      return lineItems.map((it) => it.str).join(' ');
    })
    .join('\n');
}

/**
 * Extrai texto de um buffer PDF e executa o parser compatível.
 * Arquitetura extensível via lista PARSERS.
 */
export async function extractAndParsePdfBuffer(pdfBuffer) {
  if (!Buffer.isBuffer(pdfBuffer) || pdfBuffer.length === 0) {
    return {
      sucesso: false,
      erros: ['Arquivo PDF vazio ou inválido.'],
    };
  }

  // Validação simples de assinatura mágica %PDF-
  const header = pdfBuffer.subarray(0, 5).toString('ascii');
  if (!header.startsWith('%PDF-')) {
    return {
      sucesso: false,
      erros: ['O arquivo enviado não possui cabeçalho PDF válido.'],
    };
  }

  let pdfData;
  try {
    // Passa Uint8Array puro para compatibilidade com pdf.js no Node 22/24 e usa pagerender com layout
    pdfData = await pdfParse(Uint8Array.from(pdfBuffer), {
      pagerender: renderPageWithLayout,
    });
  } catch (err) {
    return {
      sucesso: false,
      erros: [`Falha ao ler o conteúdo do PDF: ${err.message}`],
    };
  }

  const rawText = String(pdfData?.text || '').trim();
  if (!rawText || rawText.length < 30) {
    return {
      sucesso: false,
      requerOcr: true,
      erros: [
        'O PDF não possui texto extraível suficiente (pode ser um PDF escaneado/imagem). ' +
        'Envie o PDF original gerado pela consulta da SEFAZ/MG.',
      ],
    };
  }

  return parseNfceText(rawText);
}

/**
 * Seleciona o parser adequado para o texto extraído e retorna os dados estruturados.
 */
export function parseNfceText(rawText) {
  const parser = PARSERS.find((p) => p.canParse(rawText));
  if (!parser) {
    return {
      sucesso: false,
      erros: [
        'Formato de documento não reconhecido. Esta versão aceita o modelo de Consulta Resumida de NFC-e da SEFAZ/MG.',
      ],
    };
  }

  return parser.parse(rawText);
}
