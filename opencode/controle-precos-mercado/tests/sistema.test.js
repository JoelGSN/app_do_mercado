import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createDatabase } from '../src/database/db.js';
import { extractAndParsePdfBuffer, parseNfceText } from '../src/services/pdfImporter.js';
import { matchProductForItem } from '../src/services/productMatcher.js';
import { confirmarImportacaoNota, ImportValidationError } from '../src/services/importConfirmService.js';
import { createApp } from '../src/core/server.js';

const TEXTO_NFCE_REFERENCIA = `
Consultar NFC-e
Consultar Inutilização

Consulta Resumida - Ambiente de Produção
Chave de acesso
31-26/12-04.641.376/0242-30-65-003-000.499.751-166.697.6950

NFC-e
NFC-e
Modelo	Série	Número	Data Emissão
65	3	499751	19/12/2026 13:05:31

Valores
Valor total do serviço	Base de Cálculo ICMS	Valor ICMS
R$ 188,51	R$ 7,48	R$ 1,35

Emitente
CNPJ	Nome / Razão Social	Inscrição Estadual	UF
04641376024230	SUPERMERCADOS BH COMERCIOS DE ALIMENTOS S.A	0032546124080	MG

Destinatário
Nome / Razão Social	UF

Produtos e Serviços
Número	Descrição	Quantidade	Unidade Comercial	Valor Unitário	Valor(R$)
1	CERV AMSTEL 473ML	3.000	LT	R$ 4,78		R$ 14,34
2	PERNIL SUINO RESFRIA	1.672	kg	R$ 16,80	R$ 28,09
3	REALC S A N MOTO 100	1.000	PT	R$ 7,48		R$ 7,48
4	TOUCINHO RESFRIADO T	1.128	kg	R$ 15,98	R$ 18,03
5	ACEM BOV MOIDO RESF	1.354	kg	R$ 39,98	R$ 54,13
6	ACEM BOVINO RESF	1.190	kg	R$ 39,98	R$ 47,58
7	COXIN A FGO RESF	1.574	kg	R$ 11,98	R$ 18,86

Situação atual: AUTORIZADA
`;

/**
 * Gera um PDF 1.4 válido em memória contendo as linhas de texto informadas,
 * para testar extração real via pdf-parse.
 */
function buildMinimalPdfBuffer(lines) {
  const escapedLines = lines
    .map((l) => l.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)'))
    .map((l, idx) => `BT /F1 10 Tf 40 ${780 - idx * 14} Td (${l}) Tj ET`)
    .join('\n');

  const objects = [
    '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n',
    '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n',
    '3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 820] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj\n',
    `4 0 obj << /Length ${Buffer.byteLength(escapedLines, 'utf8')} >> stream\n${escapedLines}\nendstream endobj\n`,
    '5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj\n',
  ];

  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, 'utf8'));
    pdf += obj;
  }

  const xrefPos = Buffer.byteLength(pdf, 'utf8');
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer << /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return Buffer.from(pdf, 'utf8');
}

function createTempDbPath() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cpm-test-'));
  return {
    dir,
    dbPath: path.join(dir, 'test.sqlite'),
  };
}

async function startTestServer(db) {
  const app = createApp(async () => db);
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

test('1. Importação: parse da NFC-e de referência e leitura de PDF via pdf-parse', async () => {
  const parsedTxt = parseNfceText(TEXTO_NFCE_REFERENCIA);
  assert.equal(parsedTxt.sucesso, true);
  assert.equal(parsedTxt.nota.chaveAcesso, '31261204641376024230650030004997511666976950');
  assert.equal(parsedTxt.nota.modelo, '65');
  assert.equal(parsedTxt.nota.serie, '3');
  assert.equal(parsedTxt.nota.numero, '499751');
  assert.equal(parsedTxt.nota.dataEmissaoBr, '19/12/2026');
  assert.equal(parsedTxt.nota.dataHoraEmissaoBr, '19/12/2026 13:05:31');
  assert.equal(parsedTxt.nota.valorTotalCentavos, 18851);

  assert.equal(parsedTxt.emitente.cnpj, '04641376024230');
  assert.equal(parsedTxt.emitente.razaoSocial, 'SUPERMERCADOS BH COMERCIOS DE ALIMENTOS S.A');

  assert.equal(parsedTxt.itens.length, 7);
  assert.deepEqual(
    parsedTxt.itens.map((i) => ({
      desc: i.descricaoOriginal,
      qtdMilli: i.quantidadeMilli,
      un: i.unidadeComercial,
      unit: i.valorUnitarioCentavos,
      total: i.valorTotalCentavos,
    })),
    [
      { desc: 'CERV AMSTEL 473ML', qtdMilli: 3000, un: 'LT', unit: 478, total: 1434 },
      { desc: 'PERNIL SUINO RESFRIA', qtdMilli: 1672, un: 'KG', unit: 1680, total: 2809 },
      { desc: 'REALC S A N MOTO 100', qtdMilli: 1000, un: 'PT', unit: 748, total: 748 },
      { desc: 'TOUCINHO RESFRIADO T', qtdMilli: 1128, un: 'KG', unit: 1598, total: 1803 },
      { desc: 'ACEM BOV MOIDO RESF', qtdMilli: 1354, un: 'KG', unit: 3998, total: 5413 },
      { desc: 'ACEM BOVINO RESF', qtdMilli: 1190, un: 'KG', unit: 3998, total: 4758 },
      { desc: 'COXIN A FGO RESF', qtdMilli: 1574, un: 'KG', unit: 1198, total: 1886 },
    ]
  );

  // Testa também extração direta de buffer PDF com pdf-parse (incluindo quebras de linha como no PDF real)
  const pdfBuffer = buildMinimalPdfBuffer([
    'Secretaria de Estado de Fazenda de Minas Gerais - SEF/MG',
    'Consulta Resumida - Ambiente de Producao',
    'Chave de acesso',
    '31-26/12-04.641.376/0242-30-65-003-000.499.751-166.697.6950',
    'Modelo Serie Numero Data Emissao',
    '65 3 499751 19/12/2026 13:05:31',
    'Valor total do servico Base de Calculo ICMS Valor ICMS',
    'R$ 188,51 R$ 7,48 R$ 1,35',
    'Emitente',
    'CNPJ Nome / Razao Social Inscricao Estadual UF',
    '04641376024230 SUPERMERCADOS BH COMERCIOS DE ALIMENTOS S.A 0032546124080 MG',
    'Produtos e Servicos',
    'Numero Descricao Quantidade Unidade Comercial Valor Unitario Valor(R$)',
    '1 CERV AMSTEL 473ML 3.000 LT R$ 4,78 R$ 14,34',
    '2 PERNIL SUINO RESFRIA 1.672 kg R$ 16,80 R$ 28,09',
    '3 REALC S A N MOTO',
    '100 1.000 PT R$ 7,48 R$ 7,48',
    '4 TOUCINHO RESFRIADO',
    'T 1.128 kg R$ 15,98 R$ 18,03',
    '5 ACEM BOV MOIDO',
    'RESF 1.354 kg R$ 39,98 R$ 54,13',
    '6 ACEM BOVINO RESF 1.190 kg R$ 39,98 R$ 47,58',
    '7 COXIN A FGO RESF 1.574 kg R$ 11,98 R$ 18,86',
    'Situacao atual: AUTORIZADA',
  ]);

  const parsedPdf = await extractAndParsePdfBuffer(pdfBuffer);
  assert.equal(parsedPdf.sucesso, true, JSON.stringify(parsedPdf.erros));
  assert.equal(parsedPdf.itens.length, 7);
  assert.equal(parsedPdf.itens[1].quantidadeMilli, 1672);

  // Arquivo não-PDF deve falhar
  const invalidRes = await extractAndParsePdfBuffer(Buffer.from('nao e pdf'));
  assert.equal(invalidRes.sucesso, false);

  // Testa layout real do Chrome onde descrições de 2 linhas envolvem a linha centralizada do item
  const textoChromeLayout = TEXTO_NFCE_REFERENCIA.replace(
    '3\tREALC S A N MOTO 100\t1.000\tPT\tR$ 7,48\t\tR$ 7,48',
    'REALC S A N MOTO\n3 1.000 PT R$ 7,48 R$ 7,48\n100'
  ).replace(
    '4\tTOUCINHO RESFRIADO T\t1.128\tkg\tR$ 15,98\tR$ 18,03',
    'TOUCINHO RESFRIADO\n4 1.128 kg R$ 15,98 R$ 18,03\nT'
  ).replace(
    '5\tACEM BOV MOIDO RESF\t1.354\tkg\tR$ 39,98\tR$ 54,13',
    'ACEM BOV MOIDO\n5 1.354 kg R$ 39,98 R$ 54,13\nRESF'
  );
  const parsedChrome = parseNfceText(textoChromeLayout);
  assert.equal(parsedChrome.sucesso, true, JSON.stringify(parsedChrome.erros));
  assert.equal(parsedChrome.itens.length, 7);
  assert.equal(parsedChrome.itens[2].descricaoOriginal, 'REALC S A N MOTO 100');
  assert.equal(parsedChrome.itens[3].descricaoOriginal, 'TOUCINHO RESFRIADO T');
  assert.equal(parsedChrome.itens[4].descricaoOriginal, 'ACEM BOV MOIDO RESF');
});

test('2. Identificação de produtos: similaridade, bloqueio de variantes e embalagens', () => {
  const catalogo = [
    {
      id: 1,
      nome_padronizado: 'ARROZ BRANCO TIPO 1 5KG',
      marca: null,
      peso_volume: '5KG',
      unidade_referencia: 'PT',
      ativo: 1,
      descricoes_alternativas: [],
    },
    {
      id: 2,
      nome_padronizado: 'ARROZ BRANCO TIPO 1 1KG',
      marca: null,
      peso_volume: '1KG',
      unidade_referencia: 'PT',
      ativo: 1,
      descricoes_alternativas: [],
    },
    {
      id: 3,
      nome_padronizado: 'LEITE INTEGRAL 1L',
      marca: null,
      peso_volume: '1L',
      unidade_referencia: 'UN',
      ativo: 1,
      descricoes_alternativas: [],
    },
    {
      id: 4,
      nome_padronizado: 'LEITE DESNATADO 1L',
      marca: null,
      peso_volume: '1L',
      unidade_referencia: 'UN',
      ativo: 1,
      descricoes_alternativas: [],
    },
  ];

  // Descrições semelhantes devem sugerir ARROZ BRANCO TIPO 1 5KG
  for (const desc of ['ARROZ TIPO 1 5KG', 'ARROZ BRANCO 5 KG', 'ARROZ T1 PACOTE 5KG']) {
    const res = matchProductForItem({ descricaoOriginal: desc, unidadeComercial: 'PT' }, catalogo);
    assert.equal(res.sugestaoPrincipal?.produtoId, 1, `Falhou para ${desc}`);
    assert.equal(res.associacaoAutomatica, true, `Deveria associar automaticamente ${desc}`);
  }

  // Leite integral NÃO pode associar automaticamente com leite desnatado
  const matchLeiteDesn = matchProductForItem(
    { descricaoOriginal: 'LEITE DESNATADO 1L', unidadeComercial: 'UN' },
    [catalogo[2]] // apenas LEITE INTEGRAL 1L no catálogo
  );
  assert.equal(matchLeiteDesn.associacaoAutomatica, false);
  assert.equal(matchLeiteDesn.sugestaoPrincipal, null);

  // Embalagem 1KG não pode associar automaticamente com 5KG
  const matchArroz1kg = matchProductForItem(
    { descricaoOriginal: 'ARROZ BRANCO TIPO 1 1KG', unidadeComercial: 'PT' },
    [catalogo[0]] // apenas 5KG no catálogo
  );
  assert.equal(matchArroz1kg.associacaoAutomatica, false);
  assert.equal(matchArroz1kg.sugestaoPrincipal, null);
});

test('3. Histórico, correção manual, duplicidade, rollback e persistência pós-reinício', async () => {
  const { dir, dbPath } = createTempDbPath();
  let db = await createDatabase({ dbPath });
  let srv = await startTestServer(db);

  try {
    // Sem autenticação deve retornar 401
    const resSemAuth = await fetch(`${srv.baseUrl}/api/dashboard`);
    assert.equal(resSemAuth.status, 401);

    // Status inicial deve indicar necessidade de cadastro inicial
    const resStatusInit = await fetch(`${srv.baseUrl}/api/auth/status`);
    const statusInit = await resStatusInit.json();
    assert.equal(statusInit.precisaCadastroInicial, true);

    // Cadastra usuário inicial e obtém cookie de sessão
    const resSetup = await fetch(`${srv.baseUrl}/api/auth/cadastro-inicial`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nome: 'Admin Inicial', login: 'admin', senha: '1234' }),
    });
    assert.equal(resSetup.status, 201);
    const setCookie = resSetup.headers.get('set-cookie') || '';
    const sessionCookie = setCookie.split(';')[0];
    assert.ok(sessionCookie.startsWith('cpm_session='));

    // Segundo cadastro inicial deve ser bloqueado com 403
    const resSetup2 = await fetch(`${srv.baseUrl}/api/auth/cadastro-inicial`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nome: 'Outro', login: 'outro', senha: '1234' }),
    });
    assert.equal(resSetup2.status, 403);

    const authFetch = (url, opts = {}) => fetch(url, {
      ...opts,
      headers: {
        ...(opts.headers || {}),
        Cookie: sessionCookie,
      },
    });

    // Adiciona segundo usuário e edita
    const resNovoUsr = await authFetch(`${srv.baseUrl}/api/usuarios`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nome: 'Segundo Usuario', login: 'usuario2', senha: '5678' }),
    });
    assert.equal(resNovoUsr.status, 201);
    const { usuario: usr2 } = await resNovoUsr.json();

    const resEditUsr = await authFetch(`${srv.baseUrl}/api/usuarios/${usr2.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nome: 'Segundo Usuario Editado', senha: '9999' }),
    });
    assert.equal(resEditUsr.status, 200);

    // Login com segundo usuário e nova senha
    const resLogin2 = await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ login: 'usuario2', senha: '9999' }),
    });
    assert.equal(resLogin2.status, 200);

    // Cadastra produto ARROZ BRANCO TIPO 1 5KG com seção
    const respProd = await authFetch(`${srv.baseUrl}/api/produtos`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        nomePadronizado: 'ARROZ BRANCO TIPO 1 5KG',
        pesoVolume: '5KG',
        unidadeReferencia: 'PT',
        secao: 'MERCEARIA',
      }),
    });
    assert.equal(respProd.status, 201);
    const { produto: arroz } = await respProd.json();
    assert.equal(arroz.secao, 'MERCEARIA');

    // Cadastra outro produto para testar correção manual
    const respProd2 = await authFetch(`${srv.baseUrl}/api/produtos`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        nomePadronizado: 'CERVEJA AMSTEL LATA 473ML',
        marca: 'AMSTEL',
        pesoVolume: '473ML',
        unidadeReferencia: 'LT',
      }),
    });
    const { produto: amstel } = await respProd2.json();

    // Importa 4 compras em datas distintas para testar os 3 últimos preços
    const compras = [
      { chave: '31261204641376024230650030000000011000000001', cnpj: '04641376024230', mercado: 'Supermercado A', dataIso: '2026-12-01 10:00:00', dataBr: '01/12/2026', preco: 2590 },
      { chave: '31261204641376024230650030000000021000000002', cnpj: '04641376024230', mercado: 'Supermercado A', dataIso: '2026-12-05 10:00:00', dataBr: '05/12/2026', preco: 2350 },
      { chave: '31261211111111111111650030000000031000000003', cnpj: '11111111111111', mercado: 'Supermercado B', dataIso: '2026-12-12 10:00:00', dataBr: '12/12/2026', preco: 2290 },
      { chave: '31261204641376024230650030000000041000000004', cnpj: '04641376024230', mercado: 'Supermercado A', dataIso: '2026-12-19 10:00:00', dataBr: '19/12/2026', preco: 2490 },
    ];

    for (let i = 0; i < compras.length; i++) {
      const c = compras[i];
      const resConf = await authFetch(`${srv.baseUrl}/api/importacao/confirmar`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          nota: {
            chaveAcesso: c.chave,
            chaveAcessoFormatada: c.chave,
            modelo: '65',
            serie: '3',
            numero: String(i + 1),
            dataEmissaoIso: c.dataIso,
            dataEmissaoBr: c.dataBr,
            valorTotalCentavos: c.preco,
          },
          emitente: {
            cnpj: c.cnpj,
            razaoSocial: c.mercado,
            nomeExibicao: c.cnpj === '04641376024230' ? 'Mercado BH' : c.mercado,
          },
          itens: [
            {
              numeroItem: 1,
              descricaoOriginal: 'ARROZ TIPO 1 5KG',
              produtoId: arroz.id,
              quantidadeMilli: 1000,
              quantidadeTexto: '1,000',
              unidadeComercial: 'PT',
              valorUnitarioCentavos: c.preco,
              valorTotalCentavos: c.preco,
            },
            ...(i === 3 ? [{
              numeroItem: 2,
              descricaoOriginal: 'ARROZ TIPO 1 5KG',
              produtoId: arroz.id,
              quantidadeMilli: 1000,
              quantidadeTexto: '1,000',
              unidadeComercial: 'PT',
              valorUnitarioCentavos: c.preco,
              valorTotalCentavos: c.preco,
            }] : []),
          ],
        }),
      });
      assert.equal(resConf.status, 201);
    }

    // Duplicidade deve retornar 409 e não duplicar
    const resDup = await authFetch(`${srv.baseUrl}/api/importacao/confirmar`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        nota: {
          chaveAcesso: compras[0].chave,
          modelo: '65',
          serie: '3',
          numero: '1',
          dataEmissaoIso: compras[0].dataIso,
          dataEmissaoBr: compras[0].dataBr,
          valorTotalCentavos: compras[0].preco,
        },
        emitente: { cnpj: compras[0].cnpj, razaoSocial: compras[0].mercado },
        itens: [{
          numeroItem: 1,
          descricaoOriginal: 'ARROZ TIPO 1 5KG',
          produtoId: arroz.id,
          quantidadeMilli: 1000,
          quantidadeTexto: '1,000',
          unidadeComercial: 'PT',
          valorUnitarioCentavos: compras[0].preco,
          valorTotalCentavos: compras[0].preco,
        }],
      }),
    });
    assert.equal(resDup.status, 409);

    // Consulta histórico do arroz: 3 últimos preços em ordem decrescente e 4 no completo
    const resHist = await authFetch(`${srv.baseUrl}/api/historico/produtos/${arroz.id}`);
    const histData = await resHist.json();
    assert.equal(histData.ultimosTresPrecos.length, 3);
    assert.deepEqual(
      histData.ultimosTresPrecos.map((u) => [u.data_compra_br, u.supermercado_nome, u.preco_unitario_centavos]),
      [
        ['19/12/2026', 'Mercado BH', 2490],
        ['12/12/2026', 'Supermercado B', 2290],
        ['05/12/2026', 'Mercado BH', 2350],
      ]
    );
    assert.equal(histData.historicoCompleto.length, 5);

    // Testa rollback transacional: 1º item válido, 2º item com produtoId inexistente -> nada deve ser salvo
    const notasAntes = await db.get('SELECT COUNT(*) AS total FROM notas_fiscais');
    await assert.rejects(
      () => confirmarImportacaoNota(db, {
        nota: {
          chaveAcesso: '31261204641376024230650030000000991000000099',
          modelo: '65',
          serie: '3',
          numero: '99',
          dataEmissaoIso: '2026-12-20 10:00:00',
          dataEmissaoBr: '20/12/2026',
          valorTotalCentavos: 2000,
        },
        emitente: { cnpj: '04641376024230', razaoSocial: 'Supermercado A' },
        itens: [
          {
            numeroItem: 1,
            descricaoOriginal: 'CERV AMSTEL 473ML',
            produtoId: amstel.id,
            quantidadeMilli: 1000,
            quantidadeTexto: '1,000',
            unidadeComercial: 'LT',
            valorUnitarioCentavos: 1000,
            valorTotalCentavos: 1000,
          },
          {
            numeroItem: 2,
            descricaoOriginal: 'PRODUTO INEXISTENTE',
            produtoId: 999999,
            quantidadeMilli: 1000,
            quantidadeTexto: '1,000',
            unidadeComercial: 'UN',
            valorUnitarioCentavos: 1000,
            valorTotalCentavos: 1000,
          },
        ],
      }),
      ImportValidationError
    );
    const notasDepois = await db.get('SELECT COUNT(*) AS total FROM notas_fiscais');
    assert.equal(notasDepois.total, notasAntes.total);

    // Testa correção manual de associação de um item já importado
    const itemId = histData.historicoCompleto[0].item_nota_id;
    const resCorrigir = await authFetch(`${srv.baseUrl}/api/produtos/itens/${itemId}/associacao`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ produtoId: amstel.id }),
    });
    assert.equal(resCorrigir.status, 200);

    // Impede exclusão de produto com histórico
    const resDel = await authFetch(`${srv.baseUrl}/api/produtos/${arroz.id}`, { method: 'DELETE' });
    assert.equal(resDel.status, 409);

    // Simula reinício do sistema: fecha servidor e banco, reabre arquivo SQLite e verifica integridade e persistência
    await srv.close();
    await db.close();

    db = await createDatabase({ dbPath });
    const integrityOk = await db.checkIntegrity();
    assert.equal(integrityOk, true);

    const notasPersistidas = await db.get('SELECT COUNT(*) AS total FROM notas_fiscais');
    assert.equal(notasPersistidas.total, 4);

    // Testa listagem, edição e exclusão de nota inteira via /api/notas
    await srv.close();
    srv = await startTestServer(db);

    const resListaNotas = await authFetch(`${srv.baseUrl}/api/notas`);
    assert.equal(resListaNotas.status, 200);
    const { notas: listaNotas } = await resListaNotas.json();
    assert.equal(listaNotas.length, 4);

    const primeiraNotaId = listaNotas[0].id;
    const resDetalheNota = await authFetch(`${srv.baseUrl}/api/notas/${primeiraNotaId}`);
    assert.equal(resDetalheNota.status, 200);
    const detalheNota = await resDetalheNota.json();
    assert.equal(detalheNota.itens.length, 2);

    const resEditNota = await authFetch(`${srv.baseUrl}/api/notas/${primeiraNotaId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        nomeMercadoPadronizado: 'Mercado BH Oficial',
        itens: [{
          itemId: detalheNota.itens[0].id,
          produtoId: amstel.id,
          quantidade: '6,000',
          valorUnitario: '2,42',
          valorTotal: '14,52',
        }],
      }),
    });
    assert.equal(resEditNota.status, 200);

    const resDetalheAposEdit = await authFetch(`${srv.baseUrl}/api/notas/${primeiraNotaId}`);
    const detalheAposEdit = await resDetalheAposEdit.json();
    assert.equal(detalheAposEdit.itens[0].quantidade_milli, 6000);
    assert.equal(detalheAposEdit.itens[0].valor_unitario_centavos, 242);
    assert.equal(detalheAposEdit.itens[0].valor_total_centavos, 1452);

    const resDelNota = await authFetch(`${srv.baseUrl}/api/notas/${primeiraNotaId}`, {
      method: 'DELETE',
    });
    assert.equal(resDelNota.status, 200);

    const notasAposExclusao = await db.get('SELECT COUNT(*) AS total FROM notas_fiscais');
    assert.equal(notasAposExclusao.total, 3);
    // Testa filtros do Dashboard (data, nota, mercado e produto)
    const resDashAll = await authFetch(`${srv.baseUrl}/api/dashboard`);
    assert.equal(resDashAll.status, 200);
    const dashAll = await resDashAll.json();
    assert.equal(dashAll.ultimasCompras.length, 3);

    const resDashFiltro = await authFetch(
      `${srv.baseUrl}/api/dashboard?dataInicio=2026-12-10&dataFim=2026-12-15&nota=3&mercado=Supermercado%20B&produto=ARROZ`
    );
    assert.equal(resDashFiltro.status, 200);
    const dashFiltro = await resDashFiltro.json();
    assert.equal(dashFiltro.ultimasCompras.length, 1);
    assert.equal(dashFiltro.ultimasCompras[0].nota_numero, '3');

    // Testa Gastos por Dia
    const resGastos = await authFetch(`${srv.baseUrl}/api/notas/gastos-por-dia`);
    assert.equal(resGastos.status, 200);
    const gastosData = await resGastos.json();
    assert.equal(gastosData.dias.length, 3);
    assert.equal(gastosData.resumo.totalNotas, 3);

    // Testa Lista de Compras: criar lista, adicionar item existente com histórico, cadastrar novo produto e usar flags
    const resNovaLista = await authFetch(`${srv.baseUrl}/api/listas`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nome: 'Compras do Mês' }),
    });
    assert.equal(resNovaLista.status, 201);
    const { lista: listaCompras } = await resNovaLista.json();

    const resItemExistente = await authFetch(`${srv.baseUrl}/api/listas/${listaCompras.id}/itens`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ produtoId: arroz.id, quantidadeDesejada: '6' }),
    });
    assert.equal(resItemExistente.status, 201);
    const itemExistenteData = await resItemExistente.json();
    assert.ok(itemExistenteData.item.ultimosPrecos.length >= 1);

    const resItemNovoProd = await authFetch(`${srv.baseUrl}/api/listas/${listaCompras.id}/itens`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        novoProduto: { nomePadronizado: 'SABAO EM PO 2KG', unidadeReferencia: 'CX' },
        quantidadeDesejada: '1',
      }),
    });
    assert.equal(resItemNovoProd.status, 201);
    const itemNovoData = await resItemNovoProd.json();
    assert.equal(itemNovoData.produtoCriado.nome_padronizado, 'SABAO EM PO 2KG');

    // Verifica que o produto novo ficou disponível no cadastro de produtos para futuras notas
    const prodNoCadastro = await db.get(
      'SELECT id FROM produtos WHERE nome_padronizado = ?',
      ['SABAO EM PO 2KG']
    );
    assert.ok(prodNoCadastro);

    // Marca flag "pegou" no item e verifica progresso
    const resFlag = await authFetch(
      `${srv.baseUrl}/api/listas/${listaCompras.id}/itens/${itemExistenteData.item.id}/flag`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pegou: true }),
      }
    );
    assert.equal(resFlag.status, 200);

    // Atualiza quantidade desejada do item na lista
    const resQtdLista = await authFetch(
      `${srv.baseUrl}/api/listas/${listaCompras.id}/itens/${itemExistenteData.item.id}/quantidade`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ quantidadeDesejada: '4' }),
      }
    );
    assert.equal(resQtdLista.status, 200);

    // Marca flag "levar = false" (Não levar) e verifica que é aceito
    const resLevarNao = await authFetch(
      `${srv.baseUrl}/api/listas/${listaCompras.id}/itens/${itemExistenteData.item.id}/levar`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ levar: false }),
      }
    );
    assert.equal(resLevarNao.status, 200);
    const levarData = await resLevarNao.json();
    assert.equal(levarData.levar, 0);

    // Atualiza preço atual observado no mercado
    const resPrecoAtual = await authFetch(
      `${srv.baseUrl}/api/listas/${listaCompras.id}/itens/${itemExistenteData.item.id}/preco-atual`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ precoAtual: '21,50' }),
      }
    );
    assert.equal(resPrecoAtual.status, 200);
    const precoAtualData = await resPrecoAtual.json();
    assert.equal(precoAtualData.precoAtualCentavos, 2150);

    // Inclusão em massa por flag na lista
    const resMassa = await authFetch(`${srv.baseUrl}/api/listas/${listaCompras.id}/itens-em-massa`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        itens: [
          { produtoId: amstel.id, quantidadeDesejada: '12' },
          { produtoId: prodNoCadastro.id, quantidadeDesejada: '2' },
        ],
      }),
    });
    assert.equal(resMassa.status, 201);
    const massaData = await resMassa.json();
    assert.equal(massaData.inseridos, 2);

    const resListas = await authFetch(`${srv.baseUrl}/api/listas`);
    const { listas: todasListas } = await resListas.json();
    // 4 itens na lista, 1 marcado como Não levar -> 3 itens a pegar
    assert.equal(todasListas[0].total_itens, 3);
    assert.equal(todasListas[0].total_pegos, 0);
    assert.equal(todasListas[0].criado_por_nome, 'Admin Inicial');
    assert.equal(itemExistenteData.item.adicionado_por_nome, 'Admin Inicial');

    // Inclusão de item manual (avulso, só nesta lista, sem ir para o cadastro de produtos)
    const qtdProdutosAntes = (await (await authFetch(`${srv.baseUrl}/api/produtos`)).json()).produtos.length;
    const resManual = await authFetch(`${srv.baseUrl}/api/listas/${listaCompras.id}/itens`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        itemManual: { nome: 'Gelo em Cubos', secao: 'BEBIDAS' },
        quantidadeDesejada: '2 PCT',
      }),
    });
    assert.equal(resManual.status, 201);
    const manualData = await resManual.json();
    assert.equal(manualData.item.nome_padronizado, 'GELO EM CUBOS');
    assert.equal(manualData.item.secao, 'BEBIDAS');
    assert.equal(manualData.item.item_manual, 1);
    assert.equal(manualData.item.produto_id, null);
    const qtdProdutosDepois = (await (await authFetch(`${srv.baseUrl}/api/produtos`)).json()).produtos.length;
    assert.equal(qtdProdutosDepois, qtdProdutosAntes);

    // Finaliza a lista original
    const resFinLista = await authFetch(`${srv.baseUrl}/api/listas/${listaCompras.id}/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ finalizada: true }),
    });
    assert.equal(resFinLista.status, 200);
    const finData = await resFinLista.json();
    assert.equal(finData.lista.finalizada, 1);

    // Copia a lista para o mês seguinte (deve vir em aberto e com todas as flags desmarcadas)
    const resCopiaLista = await authFetch(`${srv.baseUrl}/api/listas/${listaCompras.id}/copiar`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nome: 'Compras Fevereiro' }),
    });
    assert.equal(resCopiaLista.status, 201);
    const copiaData = await resCopiaLista.json();
    assert.equal(copiaData.lista.nome, 'Compras Fevereiro');
    assert.equal(copiaData.lista.finalizada, 0);
    assert.equal(copiaData.lista.total_itens, 5);
    assert.equal(copiaData.lista.total_pegos, 0);
    assert.equal(copiaData.lista.criado_por_nome, 'Admin Inicial');

    // Desmarca todas e exclui as listas
    const resDesmarcar = await authFetch(`${srv.baseUrl}/api/listas/${listaCompras.id}/desmarcar-todas`, {
      method: 'POST',
    });
    assert.equal(resDesmarcar.status, 200);

    const resDelLista = await authFetch(`${srv.baseUrl}/api/listas/${listaCompras.id}`, {
      method: 'DELETE',
    });
    assert.equal(resDelLista.status, 200);

    const resDelCopia = await authFetch(`${srv.baseUrl}/api/listas/${copiaData.lista.id}`, {
      method: 'DELETE',
    });
    assert.equal(resDelCopia.status, 200);

    // Testa busca case-insensitive e exclusão de inativos no histórico
    const resHistMinusculo = await authFetch(`${srv.baseUrl}/api/historico/produtos?q=arroz`);
    const histMinusculo = await resHistMinusculo.json();
    assert.ok(histMinusculo.produtos.some((p) => p.id === arroz.id));

    await authFetch(`${srv.baseUrl}/api/produtos/${arroz.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ativo: false }),
    });
    const resHistInativo = await authFetch(`${srv.baseUrl}/api/historico/produtos?q=arroz`);
    const histInativo = await resHistInativo.json();
    assert.equal(histInativo.produtos.some((p) => p.id === arroz.id), false);
  } finally {
    await srv.close().catch(() => {});
    await db.close().catch(() => {});
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
