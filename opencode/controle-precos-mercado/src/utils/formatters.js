/**
 * Utilitários para parsing e formatação de números no padrão brasileiro,
 * datas e strings de documentos fiscais.
 */

export function onlyDigits(value) {
  return String(value ?? '').replace(/\D/g, '');
}

/**
 * Converte string monetária brasileira (ex: "R$ 14,34", "1.234,56") para centavos inteiros.
 */
export function parseMoneyToCents(raw) {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return Math.round(raw * 100);
  }
  const cleaned = String(raw ?? '')
    .replace(/R\$/gi, '')
    .replace(/\s+/g, '')
    .trim();

  if (!cleaned) return null;

  let normalized = cleaned;
  if (cleaned.includes(',') && cleaned.includes('.')) {
    // Formato 1.234,56
    normalized = cleaned.replace(/\./g, '').replace(',', '.');
  } else if (cleaned.includes(',')) {
    // Formato 14,34
    normalized = cleaned.replace(',', '.');
  }

  const num = Number(normalized);
  if (!Number.isFinite(num)) return null;
  return Math.round(num * 100);
}

/**
 * Converte quantidade de NFC-e (ex: "1,672" ou "1.672" ou "3.000") para milésimos inteiros (1672, 3000)
 * preservando precisão de 3 casas decimais sem confundir separador decimal com milhar.
 */
export function parseQuantityToMilli(raw) {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return {
      milli: Math.round(raw * 1000),
      texto: raw.toFixed(3).replace('.', ','),
    };
  }

  const cleaned = String(raw ?? '').replace(/\s+/g, '').trim();
  if (!cleaned) return null;

  let normalized = cleaned;
  if (cleaned.includes(',') && cleaned.includes('.')) {
    // Ex: 1.234,500 -> ponto é milhar, vírgula é decimal
    normalized = cleaned.replace(/\./g, '').replace(',', '.');
  } else if (cleaned.includes(',')) {
    // Ex: 1,672 -> vírgula é decimal
    normalized = cleaned.replace(',', '.');
  } else if (cleaned.includes('.')) {
    // Em NFC-e brasileira (SEFAZ/MG), quantidades usam 3 casas decimais com ponto ou vírgula: "1.672", "3.000"
    normalized = cleaned;
  }

  const num = Number(normalized);
  if (!Number.isFinite(num) || num <= 0) return null;

  const milli = Math.round(num * 1000);
  const texto = cleaned.replace('.', ',');
  return { milli, texto };
}

export function formatCentsToBRL(cents) {
  const value = (Number(cents || 0) / 100);
  return value.toLocaleString('pt-BR', {
    style: 'currency',
    currency: 'BRL',
  });
}

export function formatMilliToBr(milli) {
  const value = Number(milli || 0) / 1000;
  return value.toLocaleString('pt-BR', {
    minimumFractionDigits: 3,
    maximumFractionDigits: 3,
  });
}

/**
 * Converte data/hora BR "19/12/2026 13:05:31" para ISO "2026-12-19 13:05:31" e data BR "19/12/2026".
 */
export function parseBrDateTime(raw) {
  const match = String(raw ?? '').trim().match(/^(\d{2})\/(\d{2})\/(\d{4})(?:\s+(\d{2}):(\d{2})(?::(\d{2}))?)?$/);
  if (!match) return null;

  const [, dd, mm, yyyy, hh = '00', min = '00', ss = '00'] = match;
  const day = Number(dd);
  const month = Number(mm);
  const year = Number(yyyy);

  if (month < 1 || month > 12 || day < 1 || day > 31) return null;

  return {
    iso: `${yyyy}-${mm}-${dd} ${hh}:${min}:${ss}`,
    dataBr: `${dd}/${mm}/${yyyy}`,
    dataHoraBr: `${dd}/${mm}/${yyyy} ${hh}:${min}:${ss}`,
  };
}

export function formatCnpj(cnpjDigits) {
  const d = onlyDigits(cnpjDigits);
  if (d.length !== 14) return cnpjDigits;
  return d.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5');
}
