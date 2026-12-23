const ABREVIACOES = {
  CERV: 'CERVEJA',
  RESF: 'RESFRIADO',
  RESFRIA: 'RESFRIADO',
  BOV: 'BOVINO',
  FGO: 'FRANGO',
  COXIN: 'COXINHA',
  T1: 'TIPO 1',
  T2: 'TIPO 2',
  PCT: 'PACOTE',
  INT: 'INTEGRAL',
  DESN: 'DESNATADO',
  SEMI: 'SEMIDESNATADO',
  PARB: 'PARBOILIZADO',
  ACUC: 'ACUCAR',
  REFRIG: 'REFRIGERANTE',
  MORT: 'MORTADELA',
  PRES: 'PRESUNTO',
  MUSS: 'MUSSARELA',
  QUEIJ: 'QUEIJO',
  REALC: 'REALCADOR',
};

const STOPWORDS = new Set(['DE', 'DA', 'DO', 'DAS', 'DOS', 'COM', 'PARA', 'A', 'E', 'O']);

const GRUPOS_CONFLITANTES = [
  ['INTEGRAL', 'DESNATADO', 'SEMIDESNATADO'],
  ['BOVINO', 'SUINO', 'FRANGO', 'PEIXE', 'PERU'],
  ['BRANCO', 'PARBOILIZADO'],
  ['TIPO 1', 'TIPO 2'],
  ['ZERO', 'DIET', 'LIGHT'],
  ['MOIDO', 'INTEIRO'],
];

/**
 * Normaliza texto removendo acentos, caracteres especiais e expandindo abreviações comuns.
 */
export function normalizeProductText(text) {
  let clean = String(text ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9.,/\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // Separa número + unidade colados (ex: 473ML -> 473 ML, 5KG -> 5 KG)
  clean = clean.replace(/(\d)(ML|L|LT|KG|G|GR|UN|PCT|PT)\b/g, '$1 $2');

  const tokens = clean.split(' ').filter(Boolean);
  const expanded = [];
  for (const tk of tokens) {
    if (ABREVIACOES[tk]) {
      expanded.push(...ABREVIACOES[tk].split(' '));
    } else {
      expanded.push(tk);
    }
  }

  return expanded.join(' ').trim();
}

/**
 * Extrai medida normalizada (ex: 5 KG -> { tipo: 'MASSA', valorBase: 5000, label: '5KG' })
 */
export function extractMeasure(normalizedText) {
  const m = normalizedText.match(/\b(\d+(?:[.,]\d+)?)\s*(KG|G|GR|ML|L|LT)\b/);
  if (!m) return null;

  const num = Number(m[1].replace(',', '.'));
  if (!Number.isFinite(num) || num <= 0) return null;

  const unit = m[2];
  if (unit === 'KG') return { tipo: 'MASSA', valorBase: Math.round(num * 1000), label: `${num}KG` };
  if (unit === 'G' || unit === 'GR') return { tipo: 'MASSA', valorBase: Math.round(num), label: `${num}G` };
  if (unit === 'L' || unit === 'LT') return { tipo: 'VOLUME', valorBase: Math.round(num * 1000), label: `${num}L` };
  if (unit === 'ML') return { tipo: 'VOLUME', valorBase: Math.round(num), label: `${num}ML` };
  return null;
}

function tokenizeSignificant(normalizedText) {
  return normalizedText
    .split(' ')
    .filter((t) => t && !STOPWORDS.has(t) && !/^(KG|G|GR|ML|L|LT)$/.test(t));
}

function tokenSimilarity(a, b) {
  if (a === b) return 1;
  if (a.length >= 3 && b.length >= 3) {
    // Trata truncamentos comuns de cupom fiscal (ex: RESFRIA vs RESFRIADO, COXIN vs COXINHA)
    if (a.startsWith(b) || b.startsWith(a)) {
      const minLen = Math.min(a.length, b.length);
      const maxLen = Math.max(a.length, b.length);
      return 0.75 + 0.25 * (minLen / maxLen);
    }
  }

  // Distância de Levenshtein normalizada
  const lenA = a.length;
  const lenB = b.length;
  if (Math.abs(lenA - lenB) > Math.max(lenA, lenB) * 0.5) return 0;

  const dp = Array.from({ length: lenA + 1 }, () => new Array(lenB + 1).fill(0));
  for (let i = 0; i <= lenA; i++) dp[i][0] = i;
  for (let j = 0; j <= lenB; j++) dp[0][j] = j;

  for (let i = 1; i <= lenA; i++) {
    for (let j = 1; j <= lenB; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(
        dp[i - 1][j] + 1,
        dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + cost
      );
    }
  }

  const dist = dp[lenA][lenB];
  const maxLen = Math.max(lenA, lenB);
  const sim = 1 - dist / maxLen;
  return sim >= 0.7 ? sim : 0;
}

function detectConflicts(normA, normB, measureA, measureB) {
  const conflitos = [];

  if (measureA && measureB) {
    if (measureA.tipo !== measureB.tipo || Math.abs(measureA.valorBase - measureB.valorBase) > 1) {
      conflitos.push(`Embalagem/peso diferente (${measureA.label} vs ${measureB.label})`);
    }
  }

  for (const grupo of GRUPOS_CONFLITANTES) {
    const foundA = grupo.filter((term) => normA.includes(term));
    const foundB = grupo.filter((term) => normB.includes(term));
    if (foundA.length > 0 && foundB.length > 0) {
      const hasIntersection = foundA.some((t) => foundB.includes(t));
      if (!hasIntersection) {
        conflitos.push(`Característica incompatível (${foundA.join('/')} vs ${foundB.join('/')})`);
      }
    }
  }

  return conflitos;
}

function computeTokenScore(tokensImport, tokensProd) {
  if (tokensImport.length === 0 || tokensProd.length === 0) return 0;

  let sumImport = 0;
  for (const ti of tokensImport) {
    let best = 0;
    for (const tp of tokensProd) {
      const s = tokenSimilarity(ti, tp);
      if (s > best) best = s;
    }
    sumImport += best;
  }

  let sumProd = 0;
  for (const tp of tokensProd) {
    let best = 0;
    for (const ti of tokensImport) {
      const s = tokenSimilarity(tp, ti);
      if (s > best) best = s;
    }
    sumProd += best;
  }

  const covImport = sumImport / tokensImport.length;
  const covProd = sumProd / tokensProd.length;
  return (covImport * 0.55) + (covProd * 0.45);
}

/**
 * Ranqueia produtos cadastrados para uma descrição importada da NFC-e.
 * @param {object} item - { descricaoOriginal, unidadeComercial }
 * @param {Array} produtos - Lista de produtos do banco com { id, nome_padronizado, marca, peso_volume, unidade_referencia, ativo, descricoes_alternativas }
 */
export function matchProductForItem(item, produtos) {
  const normImport = normalizeProductText(item.descricaoOriginal);
  const measureImport = extractMeasure(normImport);
  const tokensImport = tokenizeSignificant(normImport);
  const unidadeImport = String(item.unidadeComercial || '').toUpperCase();

  const candidatos = [];

  for (const prod of produtos) {
    if (prod.ativo === 0) continue;

    // 1. Verifica correspondência exata em descrições alternativas aprendidas
    const altMatch = (prod.descricoes_alternativas || []).some(
      (alt) => alt.descricao_normalizada === normImport
    );

    const textoProdCompleto = [prod.nome_padronizado, prod.marca, prod.peso_volume]
      .filter(Boolean)
      .join(' ');
    const normProd = normalizeProductText(textoProdCompleto);
    const measureProd = extractMeasure(normProd);
    const tokensProd = tokenizeSignificant(normProd);

    const conflitos = detectConflicts(normImport, normProd, measureImport, measureProd);

    if (altMatch && conflitos.length === 0) {
      candidatos.push({
        produtoId: prod.id,
        nomePadronizado: prod.nome_padronizado,
        marca: prod.marca || null,
        pesoVolume: prod.peso_volume || null,
        unidadeReferencia: prod.unidade_referencia,
        score: 1.0,
        confiancaPercent: 100,
        motivos: ['Descrição já associada anteriormente'],
        conflitos: [],
      });
      continue;
    }

    let score = computeTokenScore(tokensImport, tokensProd);
    const motivos = [];

    if (score >= 0.7) {
      motivos.push('Alta similaridade nominal');
    } else if (score >= 0.45) {
      motivos.push('Similaridade parcial');
    }

    // Bônus de medida compatível
    if (measureImport && measureProd && measureImport.tipo === measureProd.tipo && measureImport.valorBase === measureProd.valorBase) {
      score = Math.min(1, score + 0.12);
      motivos.push(`Mesma medida (${measureProd.label})`);
    }

    // Bônus de marca encontrada
    if (prod.marca) {
      const normMarca = normalizeProductText(prod.marca);
      if (normMarca && normImport.includes(normMarca)) {
        score = Math.min(1, score + 0.08);
        motivos.push(`Marca compatível (${prod.marca})`);
      }
    }

    // Bônus de unidade comercial compatível
    if (unidadeImport && prod.unidade_referencia && unidadeImport === String(prod.unidade_referencia).toUpperCase()) {
      score = Math.min(1, score + 0.05);
      motivos.push(`Unidade ${unidadeImport}`);
    }

    // Penalidade severa para conflitos de característica ou embalagem
    if (conflitos.length > 0) {
      score = Math.max(0, score * 0.25);
    }

    const confiancaPercent = Math.round(score * 100);
    if (confiancaPercent >= 25) {
      candidatos.push({
        produtoId: prod.id,
        nomePadronizado: prod.nome_padronizado,
        marca: prod.marca || null,
        pesoVolume: prod.peso_volume || null,
        unidadeReferencia: prod.unidade_referencia,
        score,
        confiancaPercent,
        motivos,
        conflitos,
      });
    }
  }

  candidatos.sort((a, b) => b.score - a.score);
  const topCandidatos = candidatos.slice(0, 5);
  const melhor = topCandidatos[0] || null;

  const associacaoAutomatica = Boolean(
    melhor && melhor.confiancaPercent >= 78 && melhor.conflitos.length === 0
  );

  let statusSugestao = 'SEM_CORRESPONDENCIA';
  if (associacaoAutomatica) {
    statusSugestao = 'SEGURO';
  } else if (melhor && melhor.confiancaPercent >= 45 && melhor.conflitos.length === 0) {
    statusSugestao = 'DUVIDA';
  }

  return {
    descricaoNormalizada: normImport,
    statusSugestao,
    associacaoAutomatica,
    sugestaoPrincipal: melhor && melhor.confiancaPercent >= 45 ? melhor : null,
    candidatos: topCandidatos,
  };
}
