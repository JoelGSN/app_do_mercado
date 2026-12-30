/**
 * Gerador leve de PDF 1.4 em JavaScript puro para compartilhar Lista de Compras
 * (compatível com Web Share API no celular/WhatsApp e download no desktop).
 */

function toWinAnsiBytes(str) {
  const clean = String(str ?? '')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/\u2026/g, '...');
  const out = [];
  for (let i = 0; i < clean.length; i++) {
    const code = clean.charCodeAt(i);
    if (code === 0x20AC) {
      out.push(0x80); // €
    } else if (code >= 32 && code <= 255) {
      out.push(code);
    } else {
      out.push(0x3F); // '?'
    }
  }
  return out;
}

function escapePdfLiteralBytes(str) {
  const bytes = toWinAnsiBytes(str);
  const out = [];
  for (const b of bytes) {
    if (b === 0x5C || b === 0x28 || b === 0x29) {
      out.push(0x5C); // '\'
    }
    out.push(b);
  }
  return new Uint8Array(out);
}

function concatBytes(chunks) {
  const total = chunks.reduce((acc, c) => acc + c.length, 0);
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.length;
  }
  return merged;
}

function asciiBytes(str) {
  const arr = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i++) {
    arr[i] = str.charCodeAt(i) & 0x7F;
  }
  return arr;
}

function wrapText(text, maxChars) {
  const words = String(text ?? '').trim().split(/\s+/).filter(Boolean);
  if (!words.length) return [''];
  const lines = [];
  let current = '';
  for (const w of words) {
    if (!current) {
      current = w;
    } else if (current.length + 1 + w.length <= maxChars) {
      current += ` ${w}`;
    } else {
      lines.push(current);
      current = w;
    }
  }
  if (current) lines.push(current);
  return lines;
}

function formatBRLSimple(centavos) {
  return (Number(centavos || 0) / 100).toLocaleString('pt-BR', {
    style: 'currency',
    currency: 'BRL',
  });
}

function parseQtdNum(raw) {
  const txt = String(raw || '').trim().replace(',', '.');
  const m = txt.match(/^(\d+(?:\.\d+)?)/);
  if (!m) return 1;
  const num = Number(m[1]);
  return Number.isFinite(num) && num > 0 ? num : 1;
}

export function buildListaComprasPdfBlob(lista, itens) {
  const itensParaLevar = (itens || []).filter((i) => Number(i.levar ?? 1) !== 0);
  const pegosCount = itensParaLevar.filter((i) => i.pegou).length;
  const naoLevarCount = (itens || []).length - itensParaLevar.length;

  let totalAproxCentavos = 0;
  for (const it of itensParaLevar) {
    const qtd = parseQtdNum(it.quantidade_desejada);
    const precoHoje = it.preco_atual_centavos && Number(it.preco_atual_centavos) > 0
      ? Number(it.preco_atual_centavos)
      : null;
    const ultimo = it.ultimosPrecos && it.ultimosPrecos.length ? Number(it.ultimosPrecos[0].preco_unitario_centavos || 0) : null;
    const unit = precoHoje !== null ? precoHoje : ultimo;
    if (unit !== null) totalAproxCentavos += Math.round(qtd * unit);
  }

  // Agrupa por seção mantendo ordem alfabética (Sem seção por último)
  const gruposMap = new Map();
  for (const it of itensParaLevar) {
    const sec = (it.secao && String(it.secao).trim()) ? String(it.secao).trim().toUpperCase() : 'SEM SEÇÃO';
    if (!gruposMap.has(sec)) gruposMap.set(sec, []);
    gruposMap.get(sec).push(it);
  }
  const grupos = Array.from(gruposMap.entries()).sort((a, b) => {
    if (a[0] === 'SEM SEÇÃO') return 1;
    if (b[0] === 'SEM SEÇÃO') return -1;
    return a[0].localeCompare(b[0], 'pt-BR');
  });

  // Monta linhas de desenho: { font: 'F1'|'F2', size: number, x: number, text: string, gapAfter: number }
  const drawLines = [];
  const dataHoje = new Date().toLocaleDateString('pt-BR');

  drawLines.push({ font: 'F2', size: 15, x: 42, text: `Lista de Compras: ${lista?.nome || 'Lista'}`, gapAfter: 18 });
  drawLines.push({
    font: 'F1',
    size: 10,
    x: 42,
    text: `Data: ${dataHoje}  |  Criada por: ${lista?.criado_por_nome || 'Não informado'}`,
    gapAfter: 14,
  });
  drawLines.push({
    font: 'F2',
    size: 10,
    x: 42,
    text: `Progresso: ${pegosCount}/${itensParaLevar.length} pego(s)  |  Total aprox.: ${formatBRLSimple(totalAproxCentavos)}` +
      (naoLevarCount > 0 ? `  |  Não levar: ${naoLevarCount}` : ''),
    gapAfter: 20,
  });

  if (!grupos.length) {
    drawLines.push({ font: 'F1', size: 11, x: 42, text: 'Nenhum item marcado para levar nesta lista.', gapAfter: 16 });
  } else {
    for (const [secao, secItens] of grupos) {
      const secPegos = secItens.filter((i) => i.pegou).length;
      drawLines.push({
        font: 'F2',
        size: 11,
        x: 42,
        text: `${secao} (${secPegos}/${secItens.length})`,
        gapAfter: 15,
      });

      for (const it of secItens) {
        const flag = it.pegou ? '[X]' : '[ ]';
        const qtd = it.quantidade_desejada ? String(it.quantidade_desejada).trim() : '1';
        const qtdNum = parseQtdNum(qtd);
        const precoHoje = it.preco_atual_centavos && Number(it.preco_atual_centavos) > 0
          ? Number(it.preco_atual_centavos)
          : null;
        const ultimo = it.ultimosPrecos && it.ultimosPrecos.length ? Number(it.ultimosPrecos[0].preco_unitario_centavos || 0) : null;
        const unit = precoHoje !== null ? precoHoje : ultimo;
        const subStr = unit !== null ? ` - ${formatBRLSimple(Math.round(qtdNum * unit))}` : '';
        const manualTag = Number(it.item_manual) === 1 ? ' (avulso)' : '';
        const fullLine = `${flag} ${it.nome_padronizado}${manualTag}  (Qtd: ${qtd}${subStr})`;
        const wrapped = wrapText(fullLine, 82);
        wrapped.forEach((wl, idx) => {
          drawLines.push({
            font: 'F1',
            size: 10,
            x: idx === 0 ? 52 : 70,
            text: wl,
            gapAfter: idx === wrapped.length - 1 ? 14 : 12,
          });
        });
      }
      drawLines.push({ font: 'F1', size: 6, x: 42, text: '', gapAfter: 6 });
    }
  }

  // Pagina em páginas A4 (595 x 842 pt)
  const pagesOps = [];
  let currentOps = [];
  let y = 795;

  for (const dl of drawLines) {
    if (y < 52) {
      pagesOps.push(currentOps);
      currentOps = [];
      y = 795;
    }
    if (dl.text) {
      currentOps.push({ ...dl, y });
    }
    y -= dl.gapAfter;
  }
  if (currentOps.length > 0 || pagesOps.length === 0) {
    pagesOps.push(currentOps);
  }

  // Constrói objetos PDF
  // 1: Catalog, 2: Pages, 3: Font F1 (Helvetica), 4: Font F2 (Helvetica-Bold)
  // Para cada página p: Page obj (5 + p*2), Content obj (6 + p*2)
  const objects = [];
  const pageObjNums = [];
  const numPages = pagesOps.length;
  for (let p = 0; p < numPages; p++) {
    pageObjNums.push(5 + p * 2);
  }

  objects.push(asciiBytes('1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n'));
  objects.push(asciiBytes(`2 0 obj << /Type /Pages /Kids [${pageObjNums.map((n) => `${n} 0 R`).join(' ')}] /Count ${numPages} >> endobj\n`));
  objects.push(asciiBytes('3 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >> endobj\n'));
  objects.push(asciiBytes('4 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >> endobj\n'));

  for (let p = 0; p < numPages; p++) {
    const pageObjNum = 5 + p * 2;
    const contentObjNum = 6 + p * 2;

    const streamParts = [];
    for (const op of pagesOps[p]) {
      streamParts.push(asciiBytes(`BT /${op.font} ${op.size} Tf ${op.x} ${op.y} Td (`));
      streamParts.push(escapePdfLiteralBytes(op.text));
      streamParts.push(asciiBytes(') Tj ET\n'));
    }
    // Rodapé com numeração da página
    streamParts.push(asciiBytes(`BT /F1 8 Tf 42 28 Td (Controle de Precos - Pagina ${p + 1}/${numPages}) Tj ET\n`));

    const streamBytes = concatBytes(streamParts);

    objects.push(
      asciiBytes(
        `${pageObjNum} 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents ${contentObjNum} 0 R /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> >> endobj\n`
      )
    );
    objects.push(
      concatBytes([
        asciiBytes(`${contentObjNum} 0 obj << /Length ${streamBytes.length} >> stream\n`),
        streamBytes,
        asciiBytes('endstream endobj\n'),
      ])
    );
  }

  const header = asciiBytes('%PDF-1.4\n');
  const offsets = [0];
  let cursor = header.length;
  const bodyChunks = [header];

  for (const objBytes of objects) {
    offsets.push(cursor);
    bodyChunks.push(objBytes);
    cursor += objBytes.length;
  }

  const xrefOffset = cursor;
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i++) {
    xref += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  xref += `trailer << /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  bodyChunks.push(asciiBytes(xref));

  return new Blob([concatBytes(bodyChunks)], { type: 'application/pdf' });
}
