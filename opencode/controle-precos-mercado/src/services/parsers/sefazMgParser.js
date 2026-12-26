import {
  onlyDigits,
  parseBrDateTime,
  parseMoneyToCents,
  parseQuantityToMilli,
} from '../../utils/formatters.js';

/**
 * Remove cabeçalhos/rodapés de impressão de navegador (data/hora no topo, URL no rodapé, paginação 1/2).
 */
function preprocessText(rawText) {
  return String(rawText ?? '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => {
      if (!line) return false;
      if (/^https?:\/\/portalsped\.fazenda\.mg\.gov\.br/i.test(line)) return false;
      if (/^\d{2}\/\d{2}\/\d{4},\s*\d{2}:\d{2}\s+Secretaria de Estado de Fazenda/i.test(line)) return false;
      if (/^Secretaria de Estado de Fazenda de Minas Gerais/i.test(line)) return false;
      if (/^Vers[ãa]o\s*\d+\.\d+/i.test(line)) return false;
      if (/^\d+\/\d+$/.test(line)) return false;
      return true;
    })
    .join('\n');
}

/**
 * Verifica se o texto pertence ao modelo de Consulta Resumida NFC-e SEFAZ/MG.
 */
export function canParseSefazMg(text) {
  const normalized = String(text ?? '');
  return (
    /Chave de acesso/i.test(normalized) &&
    /Produtos e Servi[çc]os/i.test(normalized) &&
    (/SEF\/MG/i.test(normalized) ||
      /fazenda\.mg\.gov\.br/i.test(normalized) ||
      /Consulta Resumida/i.test(normalized) ||
      /NFC-e/i.test(normalized))
  );
}

/**
 * Faz o parse de texto extraído de NFC-e (Consulta Resumida SEFAZ/MG, modelo 65).
 */
export function parseSefazMgNfce(rawText) {
  const text = preprocessText(rawText);
  const erros = [];

  // 1. Chave de acesso (44 dígitos, pode conter pontos, barras e hífens)
  const chaveMatch = text.match(/Chave de acesso\s*\n\s*([0-9.\-\/\s]{44,70})/i);
  const chaveFormatada = chaveMatch ? chaveMatch[1].trim().split('\n')[0].trim() : '';
  const chaveLimpa = onlyDigits(chaveFormatada);
  if (chaveLimpa.length !== 44) {
    erros.push('Chave de acesso da NFC-e não encontrada ou inválida (esperados 44 dígitos).');
  }

  // 2. Modelo, Série, Número, Data Emissão
  const nfceBlockMatch =
    text.match(
      /Modelo[\s\S]{0,40}?S[ée]rie[\s\S]{0,40}?N[úu]mero[\s\S]{0,40}?Data\s+Emiss[ãa]o[\s\S]{0,120}?(\d{2})\s+(\d+)\s+(\d+)\s+(\d{2}\/\d{2}\/\d{4}\s+\d{2}:\d{2}(?::\d{2})?)/i
    ) ||
    text.match(
      /\b(65)\s+(\d{1,3})\s+(\d{1,9})\s+(\d{2}\/\d{2}\/\d{4}\s+\d{2}:\d{2}(?::\d{2})?)/
    ) ||
    text.match(
      /\b(65)\s*(\d{1})\s*(\d{6})\s*(\d{2}\/\d{2}\/\d{4}\s+\d{2}:\d{2}(?::\d{2})?)/
    );

  let modelo = '';
  let serie = '';
  let numero = '';
  let dataEmissaoObj = null;

  if (nfceBlockMatch) {
    modelo = nfceBlockMatch[1];
    serie = nfceBlockMatch[2];
    numero = nfceBlockMatch[3];
    dataEmissaoObj = parseBrDateTime(nfceBlockMatch[4]);
  } else {
    // Fallback para PDFs em que Modelo, Série, Número e Data vêm colados sem espaços (ex: 653246666714/11/2026 13:56:09)
    const nfceHeaderDateMatch = text.match(
      /Modelo[\s\S]{0,40}?S[ée]rie[\s\S]{0,40}?N[úu]mero[\s\S]{0,40}?Data\s+Emiss[ãa]o[\s\S]{0,120}?(\d{2}\/\d{2}\/\d{4}\s+\d{2}:\d{2}(?::\d{2})?)/i
    );
    if (nfceHeaderDateMatch && chaveLimpa.length === 44) {
      modelo = chaveLimpa.slice(20, 22);
      serie = String(Number(chaveLimpa.slice(22, 25)));
      numero = String(Number(chaveLimpa.slice(25, 34)));
      dataEmissaoObj = parseBrDateTime(nfceHeaderDateMatch[1]);
    } else {
      erros.push('Dados da NFC-e (Modelo, Série, Número ou Data de Emissão) não encontrados.');
    }
  }

  if (!dataEmissaoObj) {
    erros.push('Data e horário de emissão inválidos ou ausentes.');
  }

  // 3. Valor total da nota
  let valorTotalNotaCentavos = null;
  const valorTotalMatch = text.match(
    /Valor total do servi[çc]o.*?\n\s*(R\$\s*[\d.,]+)/i
  );
  if (valorTotalMatch) {
    valorTotalNotaCentavos = parseMoneyToCents(valorTotalMatch[1]);
  }

  // 4. Emitente (CNPJ e Razão Social)
  let cnpj = '';
  let razaoSocial = '';
  const emitenteBlockMatch = text.match(
    /Emitente([\s\S]*?)(?:Destinat[áa]rio|Emiss[ãa]o|Produtos e Servi[çc]os)/i
  );
  if (emitenteBlockMatch) {
    const emitenteBody = emitenteBlockMatch[1]
      .replace(/CNPJ|Nome\s*\/\s*Raz[ãa]o\s*Social|Inscri[çc][ãa]o\s*Estadual(?:\s*UF)?|Inscri[çc][ãa]o|Estadual|\bUF\b/gi, ' ')
      .replace(/\n+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const cnpjMatch = emitenteBody.match(/(\d{14}|\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2})/);
    if (cnpjMatch) {
      cnpj = onlyDigits(cnpjMatch[1]);
      // Remove o próprio CNPJ e a Inscrição Estadual + UF (com ou sem espaços) de qualquer posição do bloco Emitente
      razaoSocial = emitenteBody
        .replace(cnpjMatch[0], ' ')
        .replace(/\d{9,15}\s*[A-Z]{2}\b/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    }
  }

  if (cnpj.length !== 14) {
    erros.push('CNPJ do estabelecimento emitente não encontrado ou inválido.');
  }
  if (!razaoSocial) {
    erros.push('Nome / Razão Social do estabelecimento não encontrado.');
  }

  // 5. Produtos e Serviços
  const produtosSectionMatch = text.match(
    /Produtos e Servi[çc]os[\s\S]*?Valor\(R\$\)\s*\n([\s\S]*?)(?:\nSitua[çc][ãa]o atual:|\nImprimir|\nVers[ãa]o|$)/i
  );

  const itens = [];
  if (!produtosSectionMatch) {
    erros.push('Tabela de "Produtos e Serviços" não encontrada no documento.');
  } else {
    // Une "R$" isolado no fim da linha ou valor total quebrado na linha seguinte
    const sectionText = produtosSectionMatch[1]
      .trim()
      .replace(/(R\$\s*[\d.,]+)\s*\n\s*R\$\s*\n?\s*(\d{1,3}(?:\.\d{3})*,\d{2})/g, '$1 R$ $2')
      .replace(/R\$\s*\n\s*(\d{1,3}(?:\.\d{3})*,\d{2})\s*$/gm, 'R$ $1');
    const rawLines = sectionText
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => {
        if (!l) return false;
        if (/^N[úu]mero\s+Descri[çc][ãa]o\s+Quantidade/i.test(l)) return false;
        if (/^(?:(?:N[úu]mero|Descri[çc][ãa]o|Quantidade|Unidade|Comercial|Valor|Unit[áa]rio|Valor\s*\(\s*R\$\s*\)|NFC-e)\s*)+$/i.test(l)) return false;
        return true;
      });

    // Normaliza casos em que "R$" e o valor total (ex: "125,80" ou "159,30") quebraram na linha acima/abaixo
    for (let i = 0; i < rawLines.length - 2; i++) {
      const l0 = rawLines[i];
      const l1 = rawLines[i + 1];
      const l2 = rawLines[i + 2];
      if (
        /(?:^|\s)R\$$/.test(l0) &&
        /^\d+\s+.*\d+(?:[.,]\d+)?\s*[A-Za-z]{1,6}\s*R\$\s*[\d.,]+$/.test(l1) &&
        /(?:^|\s)(\d{1,3}(?:\.\d{3})*,\d{2})$/.test(l2)
      ) {
        const totalMatch = l2.match(/(?:^|\s)(\d{1,3}(?:\.\d{3})*,\d{2})$/);
        rawLines[i] = l0.replace(/(?:^|\s)R\$$/, '').trim();
        rawLines[i + 1] = `${l1} R$ ${totalMatch[1]}`;
        rawLines[i + 2] = l2.slice(0, l2.length - totalMatch[0].length).trim();
      }
    }
    const cleanRawLines = rawLines.filter(Boolean);

    const fullTailRegex = /^(?:(.+?)\s+)?(\d+(?:[.,]\d+)?)\s*([A-Za-z]{1,6})\s*R\$\s*([\d.,]+)\s*R\$\s*([\d.,]+)$/;
    const firstItemOrDescIdx = cleanRawLines.findIndex(
      (l) => fullTailRegex.test(l) || (!/^(Comercial|Unit[áa]rio|Unidade|Valor|Descri[çc][ãa]o|Quantidade|N[úu]mero)$/i.test(l) && !/^(Comercial\s+Unit[áa]rio|Unidade\s+Comercial)$/i.test(l))
    );
    const lines = firstItemOrDescIdx >= 0 ? cleanRawLines.slice(firstItemOrDescIdx) : [];

    const parsedItems = [];
    let pendingBefore = [];

    for (const line of lines) {
      const m = line.match(fullTailRegex);
      if (m) {
        const beforeTail = (m[1] || '').trim();
        const qtdObj = parseQuantityToMilli(m[2]);
        const unidadeComercial = m[3].trim().toUpperCase();
        const valorUnitarioCentavos = parseMoneyToCents(m[4]);
        const valorTotalCentavos = parseMoneyToCents(m[5]);

        let numeroItem = parsedItems.length + 1;
        let descInline = beforeTail;
        let needSuffix = false;

        // Caso B: número do item veio na linha anterior em pendingBefore (ex: "1" isolado ou "3 REALC S A N MOTO" + "100 1.000 PT R$ ...")
        if (pendingBefore.length > 0 && /^\d+$/.test(pendingBefore[0])) {
          numeroItem = Number(pendingBefore.shift());
        } else if (pendingBefore.length > 0 && /^\d+\s+/.test(pendingBefore[0])) {
          const firstMatch = pendingBefore[0].match(/^(\d+)\s+(.*)$/);
          numeroItem = Number(firstMatch[1]);
          pendingBefore[0] = firstMatch[2].trim();
        } else {
          // Caso A ou linha única: número do item está no início da linha atual
          const inlineNumMatch = beforeTail.match(/^(\d+)(?:\s+(.*))?$/);
          if (inlineNumMatch) {
            numeroItem = Number(inlineNumMatch[1]);
            descInline = (inlineNumMatch[2] || '').trim();
            needSuffix = !descInline;
          }
        }

        const descParts = [];
        if (pendingBefore.length > 0) {
          descParts.push(...pendingBefore.filter(Boolean));
          pendingBefore = [];
        }
        if (descInline) {
          descParts.push(descInline);
        }

        parsedItems.push({
          numeroItem,
          descParts,
          needSuffix,
          qtdObj,
          qtdRaw: m[2],
          unidadeComercial,
          valorUnitarioCentavos,
          valorUnitarioRaw: m[4],
          valorTotalCentavos,
          valorTotalRaw: m[5],
        });
      } else {
        const lastItem = parsedItems[parsedItems.length - 1];
        if (lastItem && lastItem.needSuffix) {
          lastItem.descParts.push(line);
          lastItem.needSuffix = false;
        } else {
          pendingBefore.push(line);
        }
      }
    }

    for (const it of parsedItems) {
      const descricaoOriginal = it.descParts.join(' ').replace(/\s+/g, ' ').trim();
      if (!descricaoOriginal || !it.qtdObj || it.valorUnitarioCentavos === null || it.valorTotalCentavos === null) {
        erros.push(`Valores numéricos ou descrição inválidos no item ${it.numeroItem} (${descricaoOriginal}).`);
        continue;
      }

      const esperado = Math.round((it.qtdObj.milli / 1000) * it.valorUnitarioCentavos);
      if (Math.abs(esperado - it.valorTotalCentavos) > 5) {
        erros.push(
          `Inconsistência de valor no item ${it.numeroItem} (${descricaoOriginal}): ${it.qtdObj.texto} x ${it.valorUnitarioRaw} != ${it.valorTotalRaw}.`
        );
        continue;
      }

      itens.push({
        numeroItem: it.numeroItem,
        descricaoOriginal,
        quantidadeMilli: it.qtdObj.milli,
        quantidadeTexto: it.qtdObj.texto,
        unidadeComercial: it.unidadeComercial,
        valorUnitarioCentavos: it.valorUnitarioCentavos,
        valorTotalCentavos: it.valorTotalCentavos,
      });
    }
  }

  if (itens.length === 0 && erros.length === 0) {
    erros.push('Nenhum item de produto foi identificado na nota fiscal.');
  }

  // Se valorTotalNotaCentavos não foi encontrado, calcula pela soma dos itens
  // Se somaItens < valorTotalNota - 10 centavos, indica possível item faltante na extração.
  // Se somaItens > valorTotalNota, indica desconto concedido na nota fiscal (comum em atacarejos).
  const somaItensCentavos = itens.reduce((acc, it) => acc + it.valorTotalCentavos, 0);
  if (valorTotalNotaCentavos === null && itens.length > 0) {
    valorTotalNotaCentavos = somaItensCentavos;
  } else if (
    valorTotalNotaCentavos !== null &&
    itens.length > 0 &&
    somaItensCentavos < valorTotalNotaCentavos - 10
  ) {
    erros.push(
      `Soma dos itens (${(somaItensCentavos / 100).toFixed(2)}) é menor que o valor total da nota (${(valorTotalNotaCentavos / 100).toFixed(2)}).`
    );
  }

  if (erros.length > 0) {
    return {
      sucesso: false,
      formato: 'SEFAZ_MG_RESUMIDA_65',
      erros,
    };
  }

  return {
    sucesso: true,
    formato: 'SEFAZ_MG_RESUMIDA_65',
    nota: {
      chaveAcesso: chaveLimpa,
      chaveAcessoFormatada: chaveFormatada,
      modelo,
      serie,
      numero,
      dataEmissaoIso: dataEmissaoObj.iso,
      dataEmissaoBr: dataEmissaoObj.dataBr,
      dataHoraEmissaoBr: dataEmissaoObj.dataHoraBr,
      valorTotalCentavos: valorTotalNotaCentavos,
    },
    emitente: {
      cnpj,
      razaoSocial,
    },
    itens,
  };
}
