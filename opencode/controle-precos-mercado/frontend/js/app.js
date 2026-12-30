import { buildListaComprasPdfBlob } from './pdfLista.js';
import {
  applyLocalListaMutation,
  enqueueOfflineMutation,
  flushOfflineQueue,
  getCachedListaDetalhe,
  getCachedListasSummary,
  getCachedProdutos,
  getCachedUser,
  getOfflineStatusInfo,
  isNetworkError,
  saveCachedListaDetalhe,
  saveCachedListasSummary,
  saveCachedProdutos,
  saveCachedUser,
  syncAllOpenListsToOffline,
} from './offlineListas.js';

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {
      // ignora caso o navegador não suporte SW neste contexto
    });
  });
}

const state = {
  usuarioLogado: null,
  produtos: [],
  supermercados: [],
  usuarios: [],
  importacaoAtual: null,
  callbackNovoProdutoModal: null,
};

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatBRL(centavos) {
  return (Number(centavos || 0) / 100).toLocaleString('pt-BR', {
    style: 'currency',
    currency: 'BRL',
  });
}

function formatCnpj(cnpj) {
  const d = String(cnpj || '').replace(/\D/g, '');
  if (d.length !== 14) return cnpj;
  return d.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5');
}

function groupBySecao(produtos) {
  const map = new Map();
  for (const p of produtos) {
    const key = (p.secao && String(p.secao).trim()) ? String(p.secao).trim().toUpperCase() : 'SEM SEÇÃO';
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(p);
  }
  const entries = Array.from(map.entries()).sort(([a], [b]) => {
    if (a === 'SEM SEÇÃO') return 1;
    if (b === 'SEM SEÇÃO') return -1;
    return a.localeCompare(b, 'pt-BR');
  });
  return entries;
}

function buildGroupedProdutoOptions(produtos, selectedId, excludeIds = null) {
  const filtrados = excludeIds
    ? produtos.filter((p) => !excludeIds.has(p.id))
    : produtos;

  return groupBySecao(filtrados).map(([secao, lista]) => {
    const opts = lista.map((p) => {
      const sel = Number(selectedId) === Number(p.id) ? 'selected' : '';
      return `<option value="${p.id}" ${sel}>${escapeHtml(p.nome_padronizado)}</option>`;
    }).join('');
    return `<optgroup label="${escapeHtml(secao)}">${opts}</optgroup>`;
  }).join('');
}

function atualizarDatalistSecoes(produtos) {
  const dl = document.getElementById('datalist-secoes');
  if (!dl) return;
  const padrao = ['LIMPEZA', 'AÇOUGUE', 'BEBIDAS', 'HORTIFRUTI', 'FRIOS E LATICÍNIOS', 'MERCEARIA', 'PADARIA', 'HIGIENE'];
  const todas = new Set(padrao);
  for (const p of produtos) {
    if (p.secao && String(p.secao).trim()) {
      todas.add(String(p.secao).trim().toUpperCase());
    }
  }
  dl.innerHTML = Array.from(todas)
    .sort((a, b) => a.localeCompare(b, 'pt-BR'))
    .map((s) => `<option value="${escapeHtml(s)}"></option>`)
    .join('');
}

function showAlert(msg, type = 'success') {
  const el = document.getElementById('global-alert');
  el.textContent = msg;
  el.className = `alert alert-${type}`;
  el.classList.remove('hidden');
  window.scrollTo({ top: 0, behavior: 'smooth' });
  setTimeout(() => el.classList.add('hidden'), 6000);
}

async function apiFetch(url, options = {}) {
  const res = await fetch(url, { cache: 'no-store', ...options });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && !url.startsWith('/api/auth/')) {
      saveCachedUser(null);
      mostrarTelaAuth({ precisaCadastroInicial: false });
    }
    const err = new Error(data.erro || 'Erro na requisição.');
    err.detalhes = data.detalhes || null;
    err.status = res.status;
    throw err;
  }
  return data;
}

// ==================== AUTENTICAÇÃO E USUÁRIOS ====================
function showAuthAlert(msg, type = 'error') {
  const el = document.getElementById('auth-alert');
  el.textContent = msg;
  el.className = `alert alert-${type}`;
  el.classList.remove('hidden');
}

function clearAuthAlert() {
  document.getElementById('auth-alert').classList.add('hidden');
}

function mostrarTelaAuth({ precisaCadastroInicial }) {
  state.usuarioLogado = null;
  document.getElementById('app-topbar').classList.add('hidden');
  document.getElementById('app-main').classList.add('hidden');
  document.getElementById('auth-container').classList.remove('hidden');

  document.getElementById('form-cadastro-inicial').classList.toggle('hidden', !precisaCadastroInicial);
  document.getElementById('form-login').classList.toggle('hidden', precisaCadastroInicial);
  clearAuthAlert();
}

function mostrarSistemaAutenticado(usuario, options = {}) {
  state.usuarioLogado = usuario;
  saveCachedUser(usuario);
  document.getElementById('usuario-logado-label').textContent = `Olá, ${usuario.nome}`;
  document.getElementById('auth-container').classList.add('hidden');
  document.getElementById('app-topbar').classList.remove('hidden');
  document.getElementById('app-main').classList.remove('hidden');

  if (options.offlineBoot) {
    switchView('listas');
    return;
  }

  switchView('dashboard');

  // Pré-carrega automaticamente as listas em aberto para uso offline no mercado
  flushOfflineQueue(apiFetch)
    .then(() => apiFetch('/api/listas'))
    .then((d) => syncAllOpenListsToOffline(apiFetch, d.listas || []))
    .then(() => atualizarBannerOffline())
    .catch(() => {
      // ignora falha silenciosa de pré-cache
    });
}

async function verificarSessaoInicial() {
  try {
    const status = await apiFetch('/api/auth/status');
    if (status.precisaCadastroInicial) {
      saveCachedUser(null);
      mostrarTelaAuth({ precisaCadastroInicial: true });
    } else if (status.autenticado && status.usuario) {
      mostrarSistemaAutenticado(status.usuario);
    } else {
      saveCachedUser(null);
      mostrarTelaAuth({ precisaCadastroInicial: false });
    }
  } catch (err) {
    const cachedUser = getCachedUser();
    if (isNetworkError(err) && cachedUser) {
      mostrarSistemaAutenticado(cachedUser, { offlineBoot: true });
      showAlert('Sem internet: abrindo Lista de Compras no modo offline.', 'info');
      return;
    }
    mostrarTelaAuth({ precisaCadastroInicial: false });
    showAuthAlert(err.message || 'Erro ao verificar sessão.');
  }
}

document.getElementById('form-cadastro-inicial').addEventListener('submit', async (e) => {
  e.preventDefault();
  clearAuthAlert();
  const nome = document.getElementById('setup-nome').value.trim();
  const login = document.getElementById('setup-login').value.trim();
  const senha = document.getElementById('setup-senha').value;
  const conf = document.getElementById('setup-senha-conf').value;

  if (senha !== conf) {
    showAuthAlert('As senhas não conferem.');
    return;
  }

  try {
    const data = await apiFetch('/api/auth/cadastro-inicial', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nome, login, senha }),
    });
    e.target.reset();
    mostrarSistemaAutenticado(data.usuario);
  } catch (err) {
    showAuthAlert(err.message);
  }
});

document.getElementById('form-login').addEventListener('submit', async (e) => {
  e.preventDefault();
  clearAuthAlert();
  const login = document.getElementById('login-usuario').value.trim();
  const senha = document.getElementById('login-senha').value;

  try {
    const data = await apiFetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ login, senha }),
    });
    e.target.reset();
    mostrarSistemaAutenticado(data.usuario);
  } catch (err) {
    showAuthAlert(err.message);
  }
});

document.getElementById('btn-logout').addEventListener('click', async () => {
  try {
    await apiFetch('/api/auth/logout', { method: 'POST' });
  } catch {
    // ignora
  }
  saveCachedUser(null);
  mostrarTelaAuth({ precisaCadastroInicial: false });
});

// ==================== NAVEGAÇÃO ====================
function resetAllFilters() {
  const ids = [
    'filtro-dash-data-ini',
    'filtro-dash-data-fim',
    'filtro-dash-nota',
    'filtro-dash-mercado',
    'filtro-dash-produto',
    'filtro-gastos-data-ini',
    'filtro-gastos-data-fim',
    'filtro-gastos-mercado',
    'filtro-notas-data-ini',
    'filtro-notas-data-fim',
    'filtro-notas-nota',
    'filtro-notas-mercado',
    'input-busca-historico',
    'input-busca-produtos',
    'input-filtro-prod-lista',
  ];
  for (const id of ids) {
    const el = document.getElementById(id);
    if (el) el.value = '';
  }
}

function switchView(viewName) {
  resetAllFilters();
  document.querySelectorAll('.view').forEach((v) => v.classList.remove('active'));
  document.querySelectorAll('.nav-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.view === viewName);
  });
  document.getElementById(`view-${viewName}`).classList.add('active');
  document.getElementById('main-nav').classList.remove('open');

  if (viewName === 'dashboard') loadDashboard();
  if (viewName === 'gastos') loadGastosPorDia();
  if (viewName === 'listas') loadListasCompras();
  if (viewName === 'notas') loadNotasImportadas();
  if (viewName === 'historico') loadHistoricoLista();
  if (viewName === 'produtos') loadProdutos();
  if (viewName === 'supermercados') loadSupermercados();
  if (viewName === 'usuarios') loadUsuarios();
}

document.querySelectorAll('.nav-btn').forEach((btn) => {
  btn.addEventListener('click', () => switchView(btn.dataset.view));
});

document.getElementById('btn-menu-toggle').addEventListener('click', () => {
  const nav = document.getElementById('main-nav');
  nav.classList.toggle('open');
});

document.getElementById('btn-atalho-importar').addEventListener('click', () => {
  switchView('importar');
});

// ==================== DASHBOARD ====================
document.getElementById('form-filtro-dashboard').addEventListener('submit', (e) => {
  e.preventDefault();
  loadDashboard();
});

document.getElementById('filtro-dash-mercado').addEventListener('change', () => {
  loadDashboard();
});

document.getElementById('btn-limpar-filtro-dashboard').addEventListener('click', () => {
  document.getElementById('filtro-dash-data-ini').value = '';
  document.getElementById('filtro-dash-data-fim').value = '';
  document.getElementById('filtro-dash-nota').value = '';
  document.getElementById('filtro-dash-mercado').value = '';
  document.getElementById('filtro-dash-produto').value = '';
  loadDashboard();
});

async function loadDashboard() {
  try {
    const params = new URLSearchParams();
    const dataInicio = document.getElementById('filtro-dash-data-ini').value;
    const dataFim = document.getElementById('filtro-dash-data-fim').value;
    const nota = document.getElementById('filtro-dash-nota').value.trim();
    const mercado = document.getElementById('filtro-dash-mercado').value;
    const produto = document.getElementById('filtro-dash-produto').value.trim();

    if (dataInicio) params.set('dataInicio', dataInicio);
    if (dataFim) params.set('dataFim', dataFim);
    if (nota) params.set('nota', nota);
    if (mercado) params.set('mercado', mercado);
    if (produto) params.set('produto', produto);

    const qs = params.toString();
    const data = await apiFetch(`/api/dashboard${qs ? `?${qs}` : ''}`);
    document.getElementById('stat-notas').textContent = data.totais.notasImportadas;
    document.getElementById('stat-produtos').textContent = data.totais.produtosCadastrados;
    document.getElementById('stat-supermercados').textContent = data.totais.supermercadosCadastrados;

    // Atualiza opções de estabelecimentos preservando a seleção atual
    const selMercado = document.getElementById('filtro-dash-mercado');
    const mercadoSelecionado = selMercado.value;
    selMercado.innerHTML = '<option value="">Todos os estabelecimentos</option>' +
      (data.supermercados || []).map((s) =>
        `<option value="${s.id}" ${String(s.id) === String(mercadoSelecionado) ? 'selected' : ''}>${escapeHtml(s.nome)}</option>`
      ).join('');

    const totalInfo = document.getElementById('dashboard-total-filtrado');
    totalInfo.textContent = `(${data.ultimasCompras.length} registro${data.ultimasCompras.length === 1 ? '' : 's'})`;

    const tbody = document.getElementById('dashboard-ultimas-compras');
    if (!data.ultimasCompras.length) {
      tbody.innerHTML = '<tr><td colspan="7" class="empty">Nenhuma compra encontrada para os filtros informados.</td></tr>';
      return;
    }

    tbody.innerHTML = data.ultimasCompras.map((c) => `
      <tr>
        <td class="nowrap">${escapeHtml(c.data_compra_br)}</td>
        <td class="nowrap">Nº ${escapeHtml(c.nota_numero)}</td>
        <td>${escapeHtml(c.supermercado_nome)}</td>
        <td>${escapeHtml(c.produto_nome)}</td>
        <td class="nowrap">${escapeHtml(c.quantidade_texto)} ${escapeHtml(c.unidade_comercial)}</td>
        <td class="nowrap">${escapeHtml(formatBRL(c.preco_unitario_centavos))}</td>
        <td class="nowrap">${escapeHtml(formatBRL(c.preco_total_centavos))}</td>
      </tr>
    `).join('');
  } catch (err) {
    showAlert(err.message, 'error');
  }
}

// ==================== GASTOS POR DIA ====================
document.getElementById('form-filtro-gastos').addEventListener('submit', (e) => {
  e.preventDefault();
  loadGastosPorDia();
});

document.getElementById('filtro-gastos-mercado').addEventListener('change', () => {
  loadGastosPorDia();
});

document.getElementById('btn-limpar-filtro-gastos').addEventListener('click', () => {
  document.getElementById('filtro-gastos-data-ini').value = '';
  document.getElementById('filtro-gastos-data-fim').value = '';
  document.getElementById('filtro-gastos-mercado').value = '';
  loadGastosPorDia();
});

async function loadGastosPorDia() {
  try {
    const params = new URLSearchParams();
    const ini = document.getElementById('filtro-gastos-data-ini').value;
    const fim = document.getElementById('filtro-gastos-data-fim').value;
    const mercado = document.getElementById('filtro-gastos-mercado').value;
    if (ini) params.set('dataInicio', ini);
    if (fim) params.set('dataFim', fim);
    if (mercado) params.set('mercado', mercado);

    const qs = params.toString();
    const data = await apiFetch(`/api/notas/gastos-por-dia${qs ? `?${qs}` : ''}`);

    document.getElementById('gastos-total-periodo').textContent = formatBRL(data.resumo.totalPeriodoCentavos);
    document.getElementById('gastos-total-dias').textContent = data.resumo.totalDias;
    document.getElementById('gastos-total-notas').textContent = data.resumo.totalNotas;

    const selMercado = document.getElementById('filtro-gastos-mercado');
    const mercadoSel = selMercado.value;
    selMercado.innerHTML = '<option value="">Todos os estabelecimentos</option>' +
      (data.estabelecimentos || []).map((s) =>
        `<option value="${s.id}" ${String(s.id) === String(mercadoSel) ? 'selected' : ''}>${escapeHtml(s.nome)}</option>`
      ).join('');

    const tbody = document.getElementById('tbody-gastos-dia');
    if (!data.dias.length) {
      tbody.innerHTML = '<tr><td colspan="4" class="empty">Nenhum gasto encontrado para o período informado.</td></tr>';
      return;
    }

    tbody.innerHTML = data.dias.map((d) => `
      <tr>
        <td class="nowrap"><strong>${escapeHtml(d.data_br)}</strong></td>
        <td>${escapeHtml(d.estabelecimento_nome || '-')}</td>
        <td class="nowrap">${Number(d.quantidade_notas || 0)}</td>
        <td class="nowrap"><strong>${escapeHtml(formatBRL(d.total_dia_centavos))}</strong></td>
      </tr>
    `).join('');
  } catch (err) {
    showAlert(err.message, 'error');
  }
}

// ==================== LISTA DE COMPRAS ====================
let listaAbertaId = null;
let listaAbertaObj = null;
let listaAbertaItensAtuais = [];
let filtroListaModo = 'TODOS';
let filtroListaTexto = '';
let modoAdicaoLista = 'CADASTRADO'; // 'CADASTRADO' | 'MANUAL'
const secoesRecolhidasSet = new Set();
const secoesExpandidasManualmenteSet = new Set();
const precosExpandidosSet = new Set();
const selecaoMassaMap = new Map(); // produtoId -> quantidadeDesejada

function renderListaCards(listas, containerId, emptyMsg) {
  const box = document.getElementById(containerId);
  if (!listas.length) {
    box.innerHTML = `<p class="help-text">${escapeHtml(emptyMsg)}</p>`;
    return;
  }

  box.innerHTML = listas.map((l) => `
    <article class="hist-card">
      <div>
        <h4>
          ${escapeHtml(l.nome)}
          <span class="badge ${l.finalizada ? 'badge-success' : 'badge-warning'}">
            ${l.finalizada ? 'Finalizada' : 'Em aberto'}
          </span>
        </h4>
        <p class="help-text" style="margin-bottom: 0.2rem;">
          Criada por: <strong>${escapeHtml(l.criado_por_nome || 'Não informado')}</strong>
        </p>
        <p class="help-text">${Number(l.total_pegos || 0)} de ${Number(l.total_itens || 0)} item(ns) pego(s)</p>
      </div>
      <div class="lista-card-actions">
        <button class="btn btn-primary btn-sm btn-abrir-lista" data-id="${l.id}" type="button">Abrir</button>
        <button class="btn btn-secondary btn-sm btn-copiar-lista" data-id="${l.id}" data-nome="${escapeHtml(l.nome)}" type="button">Copiar</button>
        <button class="btn ${l.finalizada ? 'btn-secondary' : 'btn-success'} btn-sm btn-status-lista" data-id="${l.id}" data-fin="${l.finalizada ? 0 : 1}" type="button">
          ${l.finalizada ? 'Reabrir' : 'Finalizar'}
        </button>
        <button class="btn btn-danger btn-sm btn-excluir-lista" data-id="${l.id}" data-nome="${escapeHtml(l.nome)}" type="button">Excluir</button>
      </div>
    </article>
  `).join('');

  box.querySelectorAll('.btn-abrir-lista').forEach((btn) => {
    btn.addEventListener('click', () => abrirListaCompras(Number(btn.dataset.id)));
  });
  box.querySelectorAll('.btn-copiar-lista').forEach((btn) => {
    btn.addEventListener('click', () => copiarListaPorId(Number(btn.dataset.id), btn.dataset.nome));
  });
  box.querySelectorAll('.btn-status-lista').forEach((btn) => {
    btn.addEventListener('click', () => alterarStatusLista(Number(btn.dataset.id), btn.dataset.fin === '1', false));
  });
  box.querySelectorAll('.btn-excluir-lista').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!window.confirm(`Deseja excluir a lista "${btn.dataset.nome}"?`)) return;
      try {
        await apiFetch(`/api/listas/${btn.dataset.id}`, { method: 'DELETE' });
        showAlert('Lista excluída com sucesso!', 'success');
        loadListasCompras();
      } catch (err) {
        showAlert(err.message, 'error');
      }
    });
  });
}

async function copiarListaPorId(listaId, nomeAtual) {
  const sugestao = `${nomeAtual} (Cópia)`;
  const novoNome = window.prompt('Nome da nova lista copiada:', sugestao);
  if (novoNome === null) return;
  try {
    const res = await apiFetch(`/api/listas/${listaId}/copiar`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nome: novoNome.trim() || sugestao }),
    });
    showAlert('Lista copiada com todas as flags desmarcadas!', 'success');
    abrirListaCompras(res.lista.id);
  } catch (err) {
    showAlert(err.message, 'error');
  }
}

async function alterarStatusLista(listaId, finalizada, manterAberta = true) {
  try {
    await apiFetch(`/api/listas/${listaId}/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ finalizada }),
    });
    showAlert(finalizada ? 'Lista marcada como finalizada!' : 'Lista reaberta!', 'success');
    if (manterAberta && listaAbertaId === listaId) {
      abrirListaCompras(listaId);
    } else {
      loadListasCompras();
    }
  } catch (err) {
    showAlert(err.message, 'error');
  }
}

function atualizarBannerOffline(forcedOffline = false) {
  const banner = document.getElementById('lista-offline-banner');
  if (!banner) return;
  const info = getOfflineStatusInfo();
  const isOffline = forcedOffline || !info.online;
  banner.classList.remove('hidden', 'is-online', 'is-offline');

  const horaStr = info.syncedAt
    ? new Date(info.syncedAt).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
    : null;
  const pendStr = info.pendingCount > 0 ? ` • ${info.pendingCount} alteração(ões) pendente(s)` : '';

  if (isOffline) {
    banner.classList.add('is-offline');
    banner.textContent = `Modo offline — listas salvas no celular${horaStr ? ` (${horaStr})` : ''}${pendStr}`;
  } else {
    banner.classList.add('is-online');
    banner.textContent = horaStr
      ? `Offline pronto — salvo às ${horaStr}${pendStr}`
      : `Online${pendStr}`;
  }
}

window.addEventListener('online', async () => {
  atualizarBannerOffline(false);
  if (!state.usuarioLogado) return;
  try {
    const { flushed } = await flushOfflineQueue(apiFetch);
    if (flushed > 0) {
      showAlert(`${flushed} alteração(ões) offline sincronizada(s) com sucesso!`, 'success');
    }
    if (listaAbertaId) {
      abrirListaCompras(listaAbertaId);
    } else if (!document.getElementById('view-listas').classList.contains('hidden')) {
      loadListasCompras();
    }
  } catch {
    // ignora
  }
});

window.addEventListener('offline', () => {
  atualizarBannerOffline(true);
});

async function loadListasCompras() {
  document.getElementById('listas-overview').classList.remove('hidden');
  document.getElementById('lista-detalhe-card').classList.add('hidden');
  listaAbertaId = null;
  listaAbertaObj = null;

  try {
    await flushOfflineQueue(apiFetch);
    const data = await apiFetch('/api/listas');
    const listas = data.listas || [];
    const abertas = listas.filter((l) => !l.finalizada);
    const finalizadas = listas.filter((l) => l.finalizada);

    renderListaCards(abertas, 'listas-abertas-cards', 'Nenhuma lista em aberto. Crie uma nova lista acima!');
    renderListaCards(finalizadas, 'listas-finalizadas-cards', 'Nenhuma lista finalizada ainda.');

    await syncAllOpenListsToOffline(apiFetch, listas);
    atualizarBannerOffline(false);
  } catch (err) {
    if (isNetworkError(err)) {
      const cached = getCachedListasSummary();
      const listas = cached?.listas || [];
      const abertas = listas.filter((l) => !l.finalizada);
      const finalizadas = listas.filter((l) => l.finalizada);
      renderListaCards(abertas, 'listas-abertas-cards', 'Nenhuma lista salva offline no celular.');
      renderListaCards(finalizadas, 'listas-finalizadas-cards', 'Nenhuma lista finalizada salva offline.');
      atualizarBannerOffline(true);
      return;
    }
    showAlert(err.message, 'error');
  }
}

document.getElementById('form-nova-lista').addEventListener('submit', async (e) => {
  e.preventDefault();
  const input = document.getElementById('input-nome-nova-lista');
  const nome = input.value.trim();
  if (!nome) return;

  try {
    const data = await apiFetch('/api/listas', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nome }),
    });
    input.value = '';
    abrirListaCompras(data.lista.id);
  } catch (err) {
    showAlert(err.message, 'error');
  }
});

function renderSelectProdutosLista(filtro = '', selectedId = '') {
  const sel = document.getElementById('select-prod-lista');
  const termo = filtro.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().trim();
  const filtrados = state.produtos.filter((p) => {
    if (!termo) return true;
    const nome = String(p.nome_padronizado || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase();
    const sec = String(p.secao || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase();
    return nome.includes(termo) || sec.includes(termo);
  });
  sel.innerHTML = '<option value="">-- Selecione um produto cadastrado --</option>' +
    buildGroupedProdutoOptions(filtrados, selectedId);
}

document.getElementById('input-filtro-prod-lista').addEventListener('input', (e) => {
  renderSelectProdutosLista(e.target.value);
});

async function abrirListaCompras(listaId) {
  const renderizarListaNaTela = (listaResp, produtosList, isOffline) => {
    state.produtos = produtosList || [];
    const trocouLista = listaAbertaId !== listaId;
    listaAbertaId = listaId;
    listaAbertaObj = listaResp.lista;
    listaAbertaItensAtuais = listaResp.itens || [];
    if (trocouLista) {
      filtroListaModo = 'TODOS';
      filtroListaTexto = '';
      secoesRecolhidasSet.clear();
      secoesExpandidasManualmenteSet.clear();
      precosExpandidosSet.clear();
      document.getElementById('input-busca-na-lista').value = '';
      document.querySelectorAll('.btn-filtro-lista').forEach((b) => {
        b.classList.toggle('active', b.dataset.filtro === 'TODOS');
      });
    }

    document.getElementById('listas-overview').classList.add('hidden');
    document.getElementById('lista-detalhe-card').classList.remove('hidden');
    document.getElementById('lista-detalhe-nome').textContent = listaResp.lista.nome;
    document.getElementById('lista-detalhe-meta').textContent =
      `Criada por: ${listaResp.lista.criado_por_nome || 'Não informado'} — Situação: ${listaResp.lista.finalizada ? 'Finalizada' : 'Em aberto'}`;

    const btnFin = document.getElementById('btn-toggle-finalizar-lista');
    btnFin.textContent = listaResp.lista.finalizada ? 'Reabrir lista' : 'Finalizar lista';
    btnFin.className = `btn ${listaResp.lista.finalizada ? 'btn-secondary' : 'btn-success'} btn-sm`;

    document.getElementById('input-filtro-prod-lista').value = '';
    renderSelectProdutosLista('');
    renderChecklistItens(listaResp.itens || []);
    atualizarBannerOffline(isOffline);
  };

  try {
    await flushOfflineQueue(apiFetch);
    const [listaResp, prodResp] = await Promise.all([
      apiFetch(`/api/listas/${listaId}`),
      apiFetch('/api/produtos'),
    ]);
    saveCachedListaDetalhe(listaId, listaResp);
    saveCachedProdutos(prodResp.produtos);
    renderizarListaNaTela(listaResp, prodResp.produtos, false);
  } catch (err) {
    if (isNetworkError(err)) {
      const cachedLista = getCachedListaDetalhe(listaId);
      const cachedProds = getCachedProdutos();
      if (cachedLista?.lista) {
        renderizarListaNaTela(cachedLista, cachedProds.produtos, true);
        return;
      }
      showAlert('Esta lista ainda não foi salva no celular para uso offline.', 'error');
      return;
    }
    showAlert(err.message, 'error');
  }
}

function parseQtdListaNumero(raw) {
  const txt = String(raw || '').trim().replace(',', '.');
  const m = txt.match(/^(\d+(?:\.\d+)?)/);
  if (!m) return 1;
  const num = Number(m[1]);
  return Number.isFinite(num) && num > 0 ? num : 1;
}

function renderChecklistItens(itens) {
  const itensParaLevar = itens.filter((i) => Number(i.levar ?? 1) !== 0);
  const total = itensParaLevar.length;
  const pegos = itensParaLevar.filter((i) => i.pegou).length;
  const naoLevarCount = itens.length - total;

  const badgeContador = document.getElementById('lista-detalhe-contador-badge');
  badgeContador.textContent = `${pegos}/${total}`;
  badgeContador.className = `badge ${total > 0 && pegos === total ? 'badge-success' : 'badge-warning'}`;

  document.getElementById('lista-detalhe-progresso').textContent =
    `${pegos} de ${total} item(ns) marcado(s) como pego(s)` +
    (naoLevarCount > 0 ? ` (${naoLevarCount} marcado(s) como Não levar — abatido do total)` : '');

  const resumoBox = document.getElementById('lista-resumo-estimado');
  const controlesBox = document.getElementById('lista-controles-visuais');
  const box = document.getElementById('lista-itens-checklist');
  if (!itens.length) {
    resumoBox.classList.add('hidden');
    controlesBox.classList.add('hidden');
    box.innerHTML = '<p class="help-text">Lista vazia. Adicione produtos cadastrados ou cadastre um novo produto acima.</p>';
    return;
  }
  controlesBox.classList.remove('hidden');

  let totalAproximadoCentavos = 0;
  let totalPegosEstimadoCentavos = 0;
  let totalCarrinhoRealCentavos = 0;
  let itensSemPreco = 0;

  // Calcula totais gerais sobre todos os itens da lista (independente do filtro visual)
  for (const it of itens) {
    const vaiLevar = Number(it.levar ?? 1) !== 0;
    if (!vaiLevar) continue;
    const qtdNum = parseQtdListaNumero(it.quantidade_desejada);
    const ultimoPreco = it.ultimosPrecos && it.ultimosPrecos.length ? it.ultimosPrecos[0] : null;
    const precoBase = ultimoPreco ? Number(ultimoPreco.preco_unitario_centavos || 0) : null;
    const precoHoje = it.preco_atual_centavos !== null && it.preco_atual_centavos !== undefined && Number(it.preco_atual_centavos) > 0
      ? Number(it.preco_atual_centavos)
      : null;

    if (precoBase !== null) {
      const subEst = Math.round(qtdNum * precoBase);
      totalAproximadoCentavos += subEst;
      if (it.pegou) totalPegosEstimadoCentavos += subEst;
    } else if (precoHoje === null) {
      itensSemPreco += 1;
    }

    if (it.pegou) {
      const unitUsado = precoHoje !== null ? precoHoje : (precoBase || 0);
      totalCarrinhoRealCentavos += Math.round(qtdNum * unitUsado);
    }
  }

  // Aplica filtro visual (Todos / Só o que falta / Pegos / Não levar + busca texto)
  const termoNorm = filtroListaTexto.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
  const itensFiltrados = itens.filter((it) => {
    const vaiLevar = Number(it.levar ?? 1) !== 0;
    if (filtroListaModo === 'PENDENTES' && (!vaiLevar || it.pegou)) return false;
    if (filtroListaModo === 'PEGOS' && (!vaiLevar || !it.pegou)) return false;
    if (filtroListaModo === 'NAO_LEVAR' && vaiLevar) return false;
    if (termoNorm) {
      const nomeNorm = String(it.nome_padronizado || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
      if (!nomeNorm.includes(termoNorm)) return false;
    }
    return true;
  });

  const renderItemChecklist = (it) => {
    const vaiLevar = Number(it.levar ?? 1) !== 0;
    const qtdNum = parseQtdListaNumero(it.quantidade_desejada);
    const ultimos = it.ultimosPrecos || [];
    const ultimoPreco = ultimos.length ? ultimos[0] : null;
    const precoHoje = it.preco_atual_centavos !== null && it.preco_atual_centavos !== undefined && Number(it.preco_atual_centavos) > 0
      ? Number(it.preco_atual_centavos)
      : null;

    let estimadoHtml = '<span class="badge badge-neutral">Sem preço base</span>';
    let comparacaoHtml = '';

    if (!vaiLevar) {
      estimadoHtml = '<span class="badge badge-danger">Não levar (fora do total)</span>';
    } else if (precoHoje !== null && precoHoje > 0) {
      const subReal = Math.round(qtdNum * precoHoje);
      const qtdFormatada = String(qtdNum).replace('.', ',');
      estimadoHtml = `<span class="badge badge-success">Hoje: ${escapeHtml(formatBRL(subReal))} (${escapeHtml(qtdFormatada)} × ${escapeHtml(formatBRL(precoHoje))})</span>`;

      if (ultimoPreco) {
        const diffUnit = precoHoje - Number(ultimoPreco.preco_unitario_centavos || 0);
        if (diffUnit < 0) {
          comparacaoHtml = `<span class="badge badge-success">${escapeHtml(formatBRL(diffUnit))} mais barato</span>`;
        } else if (diffUnit > 0) {
          comparacaoHtml = `<span class="badge badge-danger">+${escapeHtml(formatBRL(diffUnit))} mais caro</span>`;
        } else {
          comparacaoHtml = '<span class="badge badge-neutral">Mesmo preço</span>';
        }
      }
    } else if (ultimoPreco) {
      const subtotalCentavos = Math.round(qtdNum * Number(ultimoPreco.preco_unitario_centavos || 0));
      const qtdFormatada = String(qtdNum).replace('.', ',');
      estimadoHtml = `<span class="badge badge-success">Aprox.: ${escapeHtml(formatBRL(subtotalCentavos))} (${escapeHtml(qtdFormatada)} × ${escapeHtml(formatBRL(ultimoPreco.preco_unitario_centavos))})</span>`;
    }

    const expandido = precosExpandidosSet.has(it.id);
    const precosVisiveis = expandido ? ultimos : ultimos.slice(0, 1);

    const precosHtml = ultimos.length
      ? `<div class="checklist-precos">
          <ul>
            ${precosVisiveis.map((u) => `
              <li>
                <span>${escapeHtml(u.data_compra_br)} — ${escapeHtml(u.supermercado_nome)} (NF Nº ${escapeHtml(u.nota_numero || '-')}: ${escapeHtml(u.descricao_original_nota || '')})</span>
                <strong>${escapeHtml(formatBRL(u.preco_unitario_centavos))}</strong>
              </li>
            `).join('')}
          </ul>
          ${ultimos.length > 1 ? `<button type="button" class="btn-expandir-precos" data-item-id="${it.id}">${expandido ? 'Ocultar anteriores' : `Ver ${ultimos.length} últimos preços`}</button>` : ''}
        </div>`
      : '<div class="checklist-precos"><small class="help-text">Sem histórico de preço ainda.</small></div>';

    const stateClass = !vaiLevar ? 'nao-levar' : (it.pegou ? 'pego' : '');
    const precoHojeStr = precoHoje !== null ? (precoHoje / 100).toFixed(2).replace('.', ',') : '';
    const manualBadgeHtml = Number(it.item_manual) === 1
      ? '<span class="badge badge-neutral">Avulso</span>'
      : '';

    return `
      <div class="checklist-item ${stateClass}">
        <input
          type="checkbox"
          class="checklist-flag"
          data-item-id="${it.id}"
          data-secao="${escapeHtml(it.secao && String(it.secao).trim() ? String(it.secao).trim().toUpperCase() : 'SEM SEÇÃO')}"
          ${it.pegou && vaiLevar ? 'checked' : ''}
          ${!vaiLevar ? 'disabled' : ''}
          aria-label="Marcar ${escapeHtml(it.nome_padronizado)} como pego"
        />
        <div class="checklist-body">
          <div class="checklist-title">
            <span class="checklist-title-text">${escapeHtml(it.nome_padronizado)}</span>
            ${manualBadgeHtml}
            <label class="help-text" style="display:inline-flex;align-items:center;gap:0.25rem;margin:0;">
              Qtd:
              <input
                type="text"
                class="input-qtd-inline"
                data-item-id="${it.id}"
                value="${escapeHtml(it.quantidade_desejada || '1')}"
                aria-label="Quantidade de ${escapeHtml(it.nome_padronizado)}"
              />
            </label>
            <label class="help-text" style="display:inline-flex;align-items:center;gap:0.25rem;margin:0;">
              Hoje R$:
              <input
                type="text"
                class="input-qtd-inline input-preco-hoje"
                data-item-id="${it.id}"
                value="${escapeHtml(precoHojeStr)}"
                placeholder="0,00"
                aria-label="Preço hoje de ${escapeHtml(it.nome_padronizado)}"
              />
            </label>
            <span class="levar-toggle-group" role="group" aria-label="Vai levar?">
              <small class="help-text" style="margin:0;">Levar:</small>
              <button type="button" class="btn-levar-opt ${vaiLevar ? 'active-sim' : ''}" data-item-id="${it.id}" data-secao="${escapeHtml(it.secao && String(it.secao).trim() ? String(it.secao).trim().toUpperCase() : 'SEM SEÇÃO')}" data-levar="1">Sim</button>
              <button type="button" class="btn-levar-opt ${!vaiLevar ? 'active-nao' : ''}" data-item-id="${it.id}" data-secao="${escapeHtml(it.secao && String(it.secao).trim() ? String(it.secao).trim().toUpperCase() : 'SEM SEÇÃO')}" data-levar="0">Não</button>
            </span>
            ${estimadoHtml}
            ${comparacaoHtml}
            <small class="help-text">Adicionado por: <strong>${escapeHtml(it.adicionado_por_nome || 'Não informado')}</strong></small>
          </div>
          ${precosHtml}
        </div>
        <button class="btn btn-secondary btn-sm btn-rem-item-lista" data-item-id="${it.id}" type="button" title="Remover da lista">✕</button>
      </div>
    `;
  };

  const grupos = groupBySecao(itensFiltrados);
  document.getElementById('lista-secoes-atalhos').innerHTML = grupos.map(([secao]) =>
    `<button type="button" class="btn-atalho-secao" data-secao="${escapeHtml(secao)}">${escapeHtml(secao)}</button>`
  ).join('');

  box.innerHTML = grupos.length
    ? grupos.map(([secao, listaSecao]) => {
        const ativosSecao = listaSecao.filter((i) => Number(i.levar ?? 1) !== 0);
        const pegosSecao = ativosSecao.filter((i) => i.pegou).length;
        const secaoConcluida = listaSecao.length > 0 && pegosSecao === ativosSecao.length;
        const podeAutoRecolher = secaoConcluida && (filtroListaModo === 'TODOS' || filtroListaModo === 'PENDENTES');
        if (podeAutoRecolher && !secoesExpandidasManualmenteSet.has(secao)) {
          secoesRecolhidasSet.add(secao);
        } else if (!secaoConcluida) {
          secoesRecolhidasSet.delete(secao);
        }
        const recolhida = secoesRecolhidasSet.has(secao);
        const header = `
          <div class="checklist-secao-header" data-secao="${escapeHtml(secao)}" id="sec-lista-${escapeHtml(secao.replace(/\s+/g, '-'))}">
            <span>${recolhida ? '▸' : '▾'} ${escapeHtml(secao)}</span>
            <span>${pegosSecao}/${ativosSecao.length} pego(s)${secaoConcluida ? ' ✓' : ''}</span>
          </div>
        `;
        return header + (recolhida ? '' : listaSecao.map(renderItemChecklist).join(''));
      }).join('')
    : '<p class="help-text">Nenhum item corresponde ao filtro selecionado.</p>';

  resumoBox.classList.remove('hidden');
  resumoBox.innerHTML = `
    <div class="lista-resumo-valores">
      <div>
        <span class="help-text">Valor aproximado da lista:</span><br>
        <strong class="lista-resumo-total">${escapeHtml(formatBRL(totalAproximadoCentavos))}</strong>
      </div>
      <div>
        <span class="help-text">No carrinho (real/est.):</span><br>
        <strong class="text-success">${escapeHtml(formatBRL(totalCarrinhoRealCentavos))}</strong>
      </div>
    </div>
    ${itensSemPreco > 0 ? `<small class="help-text">${itensSemPreco} item(ns) ainda sem histórico de preço.</small>` : '<small class="help-text">Todos os itens possuem preço base.</small>'}
  `;

  document.querySelectorAll('.btn-atalho-secao').forEach((btn) => {
    btn.addEventListener('click', () => {
      const sec = btn.dataset.secao;
      secoesRecolhidasSet.delete(sec);
      renderChecklistItens(listaAbertaItensAtuais);
      const target = document.getElementById(`sec-lista-${sec.replace(/\s+/g, '-')}`);
      if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  });

  box.querySelectorAll('.checklist-secao-header').forEach((hdr) => {
    hdr.addEventListener('click', () => {
      const sec = hdr.dataset.secao;
      if (secoesRecolhidasSet.has(sec)) {
        secoesRecolhidasSet.delete(sec);
        secoesExpandidasManualmenteSet.add(sec);
      } else {
        secoesRecolhidasSet.add(sec);
        secoesExpandidasManualmenteSet.delete(sec);
      }
      renderChecklistItens(listaAbertaItensAtuais);
    });
  });

  box.querySelectorAll('.btn-expandir-precos').forEach((btn) => {
    btn.addEventListener('click', () => {
      const itemId = Number(btn.dataset.itemId);
      if (precosExpandidosSet.has(itemId)) precosExpandidosSet.delete(itemId);
      else precosExpandidosSet.add(itemId);
      renderChecklistItens(listaAbertaItensAtuais);
    });
  });

  box.querySelectorAll('.input-preco-hoje').forEach((inp) => {
    inp.addEventListener('change', async (e) => {
      const itemId = Number(e.target.dataset.itemId);
      const precoAtual = e.target.value.trim();
      const url = `/api/listas/${listaAbertaId}/itens/${itemId}/preco-atual`;
      const body = { precoAtual };
      try {
        await apiFetch(url, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });
        abrirListaCompras(listaAbertaId);
      } catch (err) {
        if (isNetworkError(err)) {
          const digits = precoAtual.replace(/[^\d,.-]/g, '').replace(',', '.');
          const num = Number(digits);
          const centavos = precoAtual && Number.isFinite(num) && num > 0 ? Math.round(num * 100) : null;
          const updated = applyLocalListaMutation(listaAbertaId, (arr) =>
            arr.map((i) => (Number(i.id) === itemId ? { ...i, preco_atual_centavos: centavos } : i))
          );
          enqueueOfflineMutation({ url, method: 'PATCH', body, localTempId: itemId });
          if (updated) {
            listaAbertaItensAtuais = updated.itens;
            renderChecklistItens(updated.itens);
          }
          atualizarBannerOffline(true);
          return;
        }
        showAlert(err.message, 'error');
      }
    });
  });

  box.querySelectorAll('.btn-levar-opt').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const itemId = Number(btn.dataset.itemId);
      const sec = btn.dataset.secao;
      const levar = btn.dataset.levar === '1';
      const url = `/api/listas/${listaAbertaId}/itens/${itemId}/levar`;
      const body = { levar };
      try {
        await apiFetch(url, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });
        if (sec) secoesExpandidasManualmenteSet.delete(sec);
        abrirListaCompras(listaAbertaId);
      } catch (err) {
        if (isNetworkError(err)) {
          if (sec) secoesExpandidasManualmenteSet.delete(sec);
          const updated = applyLocalListaMutation(listaAbertaId, (arr) =>
            arr.map((i) => (Number(i.id) === itemId ? { ...i, levar: levar ? 1 : 0, pegou: levar ? i.pegou : 0 } : i))
          );
          enqueueOfflineMutation({ url, method: 'PATCH', body, localTempId: itemId });
          if (updated) {
            listaAbertaItensAtuais = updated.itens;
            renderChecklistItens(updated.itens);
          }
          atualizarBannerOffline(true);
          return;
        }
        showAlert(err.message, 'error');
      }
    });
  });

  box.querySelectorAll('.input-qtd-inline:not(.input-preco-hoje)').forEach((inp) => {
    inp.addEventListener('change', async (e) => {
      const itemId = Number(e.target.dataset.itemId);
      const quantidadeDesejada = e.target.value.trim();
      const url = `/api/listas/${listaAbertaId}/itens/${itemId}/quantidade`;
      const body = { quantidadeDesejada };
      try {
        await apiFetch(url, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });
        abrirListaCompras(listaAbertaId);
      } catch (err) {
        if (isNetworkError(err)) {
          const updated = applyLocalListaMutation(listaAbertaId, (arr) =>
            arr.map((i) => (Number(i.id) === itemId ? { ...i, quantidade_desejada: quantidadeDesejada || null } : i))
          );
          enqueueOfflineMutation({ url, method: 'PATCH', body, localTempId: itemId });
          if (updated) {
            listaAbertaItensAtuais = updated.itens;
            renderChecklistItens(updated.itens);
          }
          atualizarBannerOffline(true);
          return;
        }
        showAlert(err.message, 'error');
      }
    });
  });

  box.querySelectorAll('.checklist-flag').forEach((chk) => {
    chk.addEventListener('change', async (e) => {
      const itemId = Number(e.target.dataset.itemId);
      const sec = e.target.dataset.secao;
      const pegou = e.target.checked ? 1 : 0;
      const url = `/api/listas/${listaAbertaId}/itens/${itemId}/flag`;
      const body = { pegou };
      try {
        await apiFetch(url, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });
        if (sec) secoesExpandidasManualmenteSet.delete(sec);
        abrirListaCompras(listaAbertaId);
      } catch (err) {
        if (isNetworkError(err)) {
          if (sec) secoesExpandidasManualmenteSet.delete(sec);
          const updated = applyLocalListaMutation(listaAbertaId, (arr) =>
            arr.map((i) => (Number(i.id) === itemId ? { ...i, pegou } : i))
          );
          enqueueOfflineMutation({ url, method: 'PATCH', body, localTempId: itemId });
          if (updated) {
            listaAbertaItensAtuais = updated.itens;
            renderChecklistItens(updated.itens);
          }
          atualizarBannerOffline(true);
          return;
        }
        showAlert(err.message, 'error');
      }
    });
  });

  box.querySelectorAll('.btn-rem-item-lista').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const itemId = Number(btn.dataset.itemId);
      const url = `/api/listas/${listaAbertaId}/itens/${itemId}`;
      try {
        await apiFetch(url, { method: 'DELETE' });
        abrirListaCompras(listaAbertaId);
      } catch (err) {
        if (isNetworkError(err)) {
          const updated = applyLocalListaMutation(listaAbertaId, (arr) =>
            arr.filter((i) => Number(i.id) !== itemId)
          );
          enqueueOfflineMutation({ url, method: 'DELETE', localTempId: itemId });
          if (updated) {
            listaAbertaItensAtuais = updated.itens;
            renderChecklistItens(updated.itens);
          }
          atualizarBannerOffline(true);
          return;
        }
        showAlert(err.message, 'error');
      }
    });
  });
}

function setModoAdicaoLista(modo) {
  modoAdicaoLista = modo;
  const isManual = modo === 'MANUAL';
  document.getElementById('btn-modo-prod-cadastrado').classList.toggle('active', !isManual);
  document.getElementById('btn-modo-item-manual').classList.toggle('active', isManual);
  document.getElementById('wrap-add-cadastrado').classList.toggle('hidden', isManual);
  document.getElementById('wrap-add-manual').classList.toggle('hidden', !isManual);
}

document.getElementById('btn-modo-prod-cadastrado').addEventListener('click', () => setModoAdicaoLista('CADASTRADO'));
document.getElementById('btn-modo-item-manual').addEventListener('click', () => {
  setModoAdicaoLista('MANUAL');
  document.getElementById('input-item-manual-nome').focus();
});

document.getElementById('form-add-item-lista').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!listaAbertaId) return;
  const quantidadeDesejada = document.getElementById('input-qtd-lista').value.trim();

  if (modoAdicaoLista === 'MANUAL') {
    const nome = document.getElementById('input-item-manual-nome').value.trim();
    const secao = document.getElementById('input-item-manual-secao').value.trim();
    if (!nome) {
      showAlert('Digite o nome do item manual para adicionar à lista.', 'error');
      return;
    }
    const url = `/api/listas/${listaAbertaId}/itens`;
    const body = { itemManual: { nome, secao }, quantidadeDesejada };
    try {
      await apiFetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      document.getElementById('input-item-manual-nome').value = '';
      document.getElementById('input-qtd-lista').value = '';
      abrirListaCompras(listaAbertaId);
    } catch (err) {
      if (isNetworkError(err)) {
        const tempId = -Date.now();
        const novoItem = {
          id: tempId,
          lista_id: listaAbertaId,
          produto_id: null,
          nome_padronizado: nome.toUpperCase(),
          secao: secao ? secao.toUpperCase() : null,
          quantidade_desejada: quantidadeDesejada || null,
          pegou: 0,
          levar: 1,
          preco_atual_centavos: null,
          adicionado_por_nome: state.usuarioLogado?.nome || 'Offline',
          item_manual: 1,
          ultimosPrecos: [],
        };
        const updated = applyLocalListaMutation(listaAbertaId, (arr) => [...arr, novoItem]);
        enqueueOfflineMutation({ url, method: 'POST', body });
        document.getElementById('input-item-manual-nome').value = '';
        document.getElementById('input-qtd-lista').value = '';
        if (updated) {
          listaAbertaItensAtuais = updated.itens;
          renderChecklistItens(updated.itens);
        }
        atualizarBannerOffline(true);
        return;
      }
      showAlert(err.message, 'error');
    }
    return;
  }

  const produtoId = Number(document.getElementById('select-prod-lista').value);

  if (!produtoId) {
    showAlert('Selecione um produto cadastrado ou use "Item manual (só nesta lista)".', 'error');
    return;
  }

  try {
    await apiFetch(`/api/listas/${listaAbertaId}/itens`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ produtoId, quantidadeDesejada }),
    });
    document.getElementById('input-qtd-lista').value = '';
    abrirListaCompras(listaAbertaId);
  } catch (err) {
    showAlert(err.message, 'error');
  }
});

document.getElementById('btn-compartilhar-pdf-lista').addEventListener('click', async () => {
  if (!listaAbertaId || !listaAbertaObj) return;
  try {
    const blob = buildListaComprasPdfBlob(listaAbertaObj, listaAbertaItensAtuais);
    const safeName = (listaAbertaObj.nome || 'lista-compras')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-zA-Z0-9_-]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .toLowerCase() || 'lista_compras';
    const fileName = `${safeName}.pdf`;
    const file = new File([blob], fileName, { type: 'application/pdf' });

    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({
        title: `Lista de Compras - ${listaAbertaObj.nome}`,
        text: `Lista de compras: ${listaAbertaObj.nome}`,
        files: [file],
      });
    } else {
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      showAlert('PDF da lista gerado e baixado!', 'success');
    }
  } catch (err) {
    if (err?.name !== 'AbortError') {
      showAlert(`Não foi possível compartilhar o PDF: ${err.message}`, 'error');
    }
  }
});

document.getElementById('btn-cadastrar-prod-lista').addEventListener('click', () => {
  if (!listaAbertaId) return;
  const termo = document.getElementById('input-filtro-prod-lista').value.trim().toUpperCase();
  const qtd = document.getElementById('input-qtd-lista').value.trim();
  abrirModalProduto(null, { nomePadronizado: termo, unidadeReferencia: 'UN' }, async (novoProduto) => {
    try {
      await apiFetch(`/api/listas/${listaAbertaId}/itens`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ produtoId: novoProduto.id, quantidadeDesejada: qtd }),
      });
      document.getElementById('input-qtd-lista').value = '';
      abrirListaCompras(listaAbertaId);
    } catch (err) {
      showAlert(err.message, 'error');
    }
  });
});

document.getElementById('btn-copiar-lista-aberta').addEventListener('click', () => {
  if (listaAbertaId && listaAbertaObj) {
    copiarListaPorId(listaAbertaId, listaAbertaObj.nome);
  }
});

document.getElementById('btn-toggle-finalizar-lista').addEventListener('click', () => {
  if (listaAbertaId && listaAbertaObj) {
    alterarStatusLista(listaAbertaId, !listaAbertaObj.finalizada, true);
  }
});

document.getElementById('btn-desmarcar-lista').addEventListener('click', async () => {
  if (!listaAbertaId) return;
  try {
    await apiFetch(`/api/listas/${listaAbertaId}/desmarcar-todas`, { method: 'POST' });
    abrirListaCompras(listaAbertaId);
  } catch (err) {
    showAlert(err.message, 'error');
  }
});

document.getElementById('btn-voltar-listas').addEventListener('click', () => {
  loadListasCompras();
});

document.querySelectorAll('.btn-filtro-lista').forEach((btn) => {
  btn.addEventListener('click', () => {
    filtroListaModo = btn.dataset.filtro;
    document.querySelectorAll('.btn-filtro-lista').forEach((b) => {
      b.classList.toggle('active', b === btn);
    });
    renderChecklistItens(listaAbertaItensAtuais);
  });
});

document.getElementById('input-busca-na-lista').addEventListener('input', (e) => {
  filtroListaTexto = e.target.value;
  renderChecklistItens(listaAbertaItensAtuais);
});

// Inclusão em massa por flag na Lista de Compras
function atualizarContadorMassa() {
  document.getElementById('massa-selecionados-count').textContent =
    `${selecaoMassaMap.size} produto(s) selecionado(s)`;
}

function renderListaMassa(filtro = '') {
  const box = document.getElementById('massa-produtos-lista');
  const termo = filtro.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
  const somenteMaisComprados = document.getElementById('chk-massa-mais-comprados')?.checked;
  const idsJaNaLista = new Set(listaAbertaItensAtuais.map((i) => Number(i.produto_id)));

  let filtrados = state.produtos.filter((p) => {
    if (!termo) return true;
    const nomeNorm = String(p.nome_padronizado || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    const secNorm = String(p.secao || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    return nomeNorm.includes(termo) || secNorm.includes(termo);
  });

  if (somenteMaisComprados) {
    filtrados = filtrados
      .filter((p) => Number(p.total_compras || 0) > 0)
      .sort((a, b) => Number(b.total_compras || 0) - Number(a.total_compras || 0));
  }

  if (!filtrados.length) {
    box.innerHTML = '<p class="help-text" style="padding: 1rem;">Nenhum produto encontrado.</p>';
    return;
  }

  const renderMassaRow = (p) => {
    const pid = Number(p.id);
    const selecionado = selecaoMassaMap.has(pid);
    const qtdAtual = selecionado ? selecaoMassaMap.get(pid) : '1';
    const jaNaLista = idsJaNaLista.has(pid);
    const qtdCompras = Number(p.total_compras || 0);

    return `
      <div class="massa-item-row ${selecionado ? 'selecionado' : ''}" data-pid="${pid}">
        <label class="massa-item-left">
          <input type="checkbox" class="chk-massa-prod" data-pid="${pid}" ${selecionado ? 'checked' : ''} />
          <span>
            <strong>${escapeHtml(p.nome_padronizado)}</strong>
            ${p.peso_volume ? `<small class="help-text"> (${escapeHtml(p.peso_volume)})</small>` : ''}
            ${qtdCompras > 0 ? `<span class="badge badge-success">${qtdCompras}x comprado</span>` : ''}
            ${jaNaLista ? '<span class="badge badge-neutral">Já na lista</span>' : ''}
          </span>
        </label>
        <input
          type="text"
          class="input-qtd-inline input-massa-qtd"
          data-pid="${pid}"
          value="${escapeHtml(qtdAtual)}"
          placeholder="Qtd"
          aria-label="Quantidade de ${escapeHtml(p.nome_padronizado)}"
        />
      </div>
    `;
  };

  box.innerHTML = somenteMaisComprados
    ? filtrados.map(renderMassaRow).join('')
    : groupBySecao(filtrados).map(([secao, lista]) =>
        `<div class="massa-secao-header">${escapeHtml(secao)} (${lista.length})</div>` + lista.map(renderMassaRow).join('')
      ).join('');

  box.querySelectorAll('.chk-massa-prod').forEach((chk) => {
    chk.addEventListener('change', (e) => {
      const pid = Number(e.target.dataset.pid);
      const row = box.querySelector(`.massa-item-row[data-pid="${pid}"]`);
      const qtdInp = box.querySelector(`.input-massa-qtd[data-pid="${pid}"]`);
      if (e.target.checked) {
        selecaoMassaMap.set(pid, (qtdInp?.value || '1').trim() || '1');
        row?.classList.add('selecionado');
      } else {
        selecaoMassaMap.delete(pid);
        row?.classList.remove('selecionado');
      }
      atualizarContadorMassa();
    });
  });

  box.querySelectorAll('.input-massa-qtd').forEach((inp) => {
    inp.addEventListener('input', (e) => {
      const pid = Number(e.target.dataset.pid);
      const val = e.target.value.trim();
      const chk = box.querySelector(`.chk-massa-prod[data-pid="${pid}"]`);
      if (chk && chk.checked) {
        selecaoMassaMap.set(pid, val || '1');
      }
    });
  });
}

document.getElementById('btn-incluir-massa-lista').addEventListener('click', async () => {
  if (!listaAbertaId) return;
  try {
    const prodResp = await apiFetch('/api/produtos');
    state.produtos = prodResp.produtos;
  } catch {
    // usa cache em state.produtos se falhar
  }
  selecaoMassaMap.clear();
  atualizarContadorMassa();
  document.getElementById('input-busca-massa').value = '';
  renderListaMassa('');
  document.getElementById('modal-massa-lista').classList.remove('hidden');
});

document.getElementById('input-busca-massa').addEventListener('input', (e) => {
  renderListaMassa(e.target.value);
});

document.getElementById('chk-massa-mais-comprados').addEventListener('change', () => {
  renderListaMassa(document.getElementById('input-busca-massa').value);
});

function fecharModalMassa() {
  document.getElementById('modal-massa-lista').classList.add('hidden');
}

document.getElementById('btn-fechar-modal-massa').addEventListener('click', fecharModalMassa);
document.getElementById('btn-cancelar-modal-massa').addEventListener('click', fecharModalMassa);

document.getElementById('btn-salvar-massa-lista').addEventListener('click', async () => {
  if (!listaAbertaId) return;
  if (selecaoMassaMap.size === 0) {
    showAlert('Marque pelo menos um produto para incluir na lista.', 'error');
    return;
  }

  const btn = document.getElementById('btn-salvar-massa-lista');
  const itens = Array.from(selecaoMassaMap.entries()).map(([produtoId, quantidadeDesejada]) => ({
    produtoId,
    quantidadeDesejada,
  }));

  btn.disabled = true;
  btn.textContent = 'Salvando...';
  try {
    const res = await apiFetch(`/api/listas/${listaAbertaId}/itens-em-massa`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ itens }),
    });
    fecharModalMassa();
    showAlert(`${res.inseridos} produto(s) adicionado(s) à lista!`, 'success');
    abrirListaCompras(listaAbertaId);
  } catch (err) {
    showAlert(err.message, 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Salvar na Lista';
  }
});

// ==================== IMPORTAÇÃO DE NOTA FISCAL ====================
document.getElementById('form-upload-pdf').addEventListener('submit', async (e) => {
  e.preventDefault();
  const fileInput = document.getElementById('input-pdf');
  const statusEl = document.getElementById('import-status');

  if (!fileInput.files.length) {
    showAlert('Selecione um arquivo PDF antes de processar.', 'error');
    return;
  }

  const formData = new FormData();
  formData.append('arquivo', fileInput.files[0]);

  statusEl.textContent = 'Processando PDF e analisando produtos...';
  statusEl.classList.remove('hidden');

  try {
    // Atualiza lista de produtos cadastrados para o select de conferência
    const prodResp = await apiFetch('/api/produtos');
    state.produtos = prodResp.produtos;

    const data = await apiFetch('/api/importacao/processar', {
      method: 'POST',
      body: formData,
    });

    statusEl.classList.add('hidden');
    state.importacaoAtual = {
      ...data,
      itens: data.itens.map((it) => ({
        ...it,
        produtoIdSelecionado: it.match.associacaoAutomatica && it.match.sugestaoPrincipal
          ? it.match.sugestaoPrincipal.produtoId
          : (it.match.sugestaoPrincipal ? it.match.sugestaoPrincipal.produtoId : ''),
      })),
    };

    renderConferencia();
  } catch (err) {
    const detalhes = err.detalhes ? ` Detalhes: ${err.detalhes.join(' | ')}` : '';
    const msgCompleta = `${err.message}${detalhes}`;
    statusEl.textContent = msgCompleta;
    showAlert(msgCompleta, 'error');
  }
});

function renderConferencia() {
  const imp = state.importacaoAtual;
  const container = document.getElementById('conferencia-container');
  if (!imp) {
    container.classList.add('hidden');
    return;
  }

  container.classList.remove('hidden');
  document.getElementById('conferencia-resumo-nota').textContent =
    `NFC-e Nº ${imp.nota.numero} (Série ${imp.nota.serie}) — Emitida em ${imp.nota.dataHoraEmissaoBr} — Total: ${formatBRL(imp.nota.valorTotalCentavos)}`;

  const inputMercado = document.getElementById('input-mercado-padronizado');
  inputMercado.value = imp.emitente.nomeExibicao || imp.emitente.razaoSocial;
  inputMercado.oninput = () => {
    const novoNome = inputMercado.value.trim() || imp.emitente.razaoSocial;
    imp.emitente.nomeExibicao = novoNome;
    document.querySelectorAll('.col-nome-mercado').forEach((td) => {
      td.textContent = novoNome;
    });
  };

  const badgeDup = document.getElementById('badge-duplicidade');
  badgeDup.classList.toggle('hidden', !imp.duplicada);
  if (imp.duplicada) {
    showAlert('Atenção: Esta nota fiscal já foi importada anteriormente e não poderá ser duplicada.', 'warning');
  }

  const tbody = document.getElementById('tbody-conferencia');
  tbody.innerHTML = imp.itens.map((item, idx) => {
    const badgeHtml = getBadgeMatch(item.match);
    const optionsHtml = buildProdutoOptions(item, item.produtoIdSelecionado);
    const rowClass = !item.produtoIdSelecionado ? 'row-nao-identificado' : '';

    return `
      <tr class="${rowClass}" data-row-idx="${idx}">
        <td>${escapeHtml(imp.nota.dataEmissaoBr)}</td>
        <td class="col-nome-mercado">${escapeHtml(imp.emitente.nomeExibicao)}</td>
        <td>
          <strong>${escapeHtml(item.descricaoOriginal)}</strong>
          <div><small>${escapeHtml(item.unidadeComercial)}</small></div>
        </td>
        <td>
          <div class="match-cell">
            ${badgeHtml}
            <select data-item-idx="${idx}" class="select-produto-conferencia">
              <option value="">-- Selecione um produto cadastrado --</option>
              ${optionsHtml}
            </select>
            <button type="button" class="btn btn-secondary btn-sm btn-cadastrar-item" data-item-idx="${idx}">
              + Cadastrar novo produto
            </button>
          </div>
        </td>
        <td>${escapeHtml(item.quantidadeTexto)} ${escapeHtml(item.unidadeComercial)}</td>
        <td>${escapeHtml(formatBRL(item.valorUnitarioCentavos))}</td>
        <td>${escapeHtml(formatBRL(item.valorTotalCentavos))}</td>
      </tr>
    `;
  }).join('');

  tbody.querySelectorAll('.select-produto-conferencia').forEach((sel) => {
    sel.addEventListener('change', (e) => {
      const idx = Number(e.target.dataset.itemIdx);
      const val = e.target.value ? Number(e.target.value) : '';
      state.importacaoAtual.itens[idx].produtoIdSelecionado = val;
      const tr = tbody.querySelector(`tr[data-row-idx="${idx}"]`);
      if (tr) {
        tr.classList.toggle('row-nao-identificado', !val);
      }
    });
  });

  tbody.querySelectorAll('.btn-cadastrar-item').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      const idx = Number(e.target.dataset.itemIdx);
      const item = state.importacaoAtual.itens[idx];
      abrirModalProduto(null, {
        nomePadronizado: item.descricaoOriginal,
        unidadeReferencia: item.unidadeComercial,
      }, (novoProduto) => {
        state.produtos.push(novoProduto);
        state.importacaoAtual.itens[idx].produtoIdSelecionado = novoProduto.id;
        renderConferencia();
      });
    });
  });
}

function getBadgeMatch(match) {
  if (match.statusSugestao === 'SEGURO' && match.sugestaoPrincipal) {
    return `<span class="badge badge-success">Sugestão segura (${match.sugestaoPrincipal.confiancaPercent}%)</span>`;
  }
  if (match.statusSugestao === 'DUVIDA' && match.sugestaoPrincipal) {
    return `<span class="badge badge-warning">Conferir sugestão (${match.sugestaoPrincipal.confiancaPercent}%)</span>`;
  }
  return `<span class="badge badge-neutral">Sem correspondência segura</span>`;
}

function buildProdutoOptions(item, selectedId) {
  const sugestoesIds = new Set((item.match.candidatos || []).map((c) => c.produtoId));
  const candidatosHtml = (item.match.candidatos || []).map((c) => {
    const sel = Number(selectedId) === Number(c.produtoId) ? 'selected' : '';
    return `<option value="${c.produtoId}" ${sel}>★ ${escapeHtml(c.nomePadronizado)} (${c.confiancaPercent}%)</option>`;
  }).join('');

  const outrosHtml = buildGroupedProdutoOptions(state.produtos, selectedId, sugestoesIds);
  return `${candidatosHtml}${outrosHtml}`;
}

document.getElementById('btn-cancelar-importacao').addEventListener('click', () => {
  state.importacaoAtual = null;
  document.getElementById('input-pdf').value = '';
  renderConferencia();
});

document.getElementById('btn-confirmar-importacao').addEventListener('click', async () => {
  const imp = state.importacaoAtual;
  if (!imp) return;

  if (imp.duplicada) {
    showAlert('Esta nota fiscal já foi importada anteriormente.', 'error');
    return;
  }

  const pendentes = imp.itens.filter((it) => !it.produtoIdSelecionado);
  if (pendentes.length > 0) {
    showAlert(`Existem ${pendentes.length} item(ns) sem produto associado. Selecione ou cadastre um produto para cada item.`, 'error');
    return;
  }

  try {
    const payload = {
      nota: imp.nota,
      emitente: imp.emitente,
      itens: imp.itens.map((it) => ({
        numeroItem: it.numeroItem,
        descricaoOriginal: it.descricaoOriginal,
        produtoId: Number(it.produtoIdSelecionado),
        quantidadeMilli: it.quantidadeMilli,
        quantidadeTexto: it.quantidadeTexto,
        unidadeComercial: it.unidadeComercial,
        valorUnitarioCentavos: it.valorUnitarioCentavos,
        valorTotalCentavos: it.valorTotalCentavos,
      })),
    };

    const res = await apiFetch('/api/importacao/confirmar', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });

    showAlert(res.mensagem || 'Importação confirmada com sucesso!', 'success');
    state.importacaoAtual = null;
    document.getElementById('input-pdf').value = '';
    renderConferencia();
    switchView('dashboard');
  } catch (err) {
    // Mantém os dados na tela em caso de erro de validação
    showAlert(err.message, 'error');
  }
});

// ==================== NOTAS IMPORTADAS (EDITAR / EXCLUIR) ====================
let notaEmEdicaoId = null;

document.getElementById('form-filtro-notas').addEventListener('submit', (e) => {
  e.preventDefault();
  loadNotasImportadas();
});

document.getElementById('filtro-notas-mercado').addEventListener('change', () => {
  loadNotasImportadas();
});

document.getElementById('btn-limpar-filtro-notas').addEventListener('click', () => {
  document.getElementById('filtro-notas-data-ini').value = '';
  document.getElementById('filtro-notas-data-fim').value = '';
  document.getElementById('filtro-notas-nota').value = '';
  document.getElementById('filtro-notas-mercado').value = '';
  loadNotasImportadas();
});

async function loadNotasImportadas() {
  document.getElementById('nota-edicao-card').classList.add('hidden');
  try {
    const params = new URLSearchParams();
    const ini = document.getElementById('filtro-notas-data-ini').value;
    const fim = document.getElementById('filtro-notas-data-fim').value;
    const nota = document.getElementById('filtro-notas-nota').value.trim();
    const mercado = document.getElementById('filtro-notas-mercado').value;
    if (ini) params.set('dataInicio', ini);
    if (fim) params.set('dataFim', fim);
    if (nota) params.set('nota', nota);
    if (mercado) params.set('mercado', mercado);

    const qs = params.toString();
    const data = await apiFetch(`/api/notas${qs ? `?${qs}` : ''}`);

    const resumo = data.resumo || {};
    document.getElementById('notas-total-periodo').textContent = formatBRL(resumo.totalPeriodoCentavos || 0);
    document.getElementById('notas-total-qtd').textContent = resumo.totalNotas ?? data.notas.length;
    document.getElementById('notas-total-itens').textContent = resumo.totalItens ?? 0;

    const selMercado = document.getElementById('filtro-notas-mercado');
    const mercadoSel = selMercado.value;
    selMercado.innerHTML = '<option value="">Todos os estabelecimentos</option>' +
      (data.estabelecimentos || []).map((s) =>
        `<option value="${s.id}" ${String(s.id) === String(mercadoSel) ? 'selected' : ''}>${escapeHtml(s.nome)}</option>`
      ).join('');

    const tbody = document.getElementById('tbody-notas-importadas');
    if (!data.notas.length) {
      tbody.innerHTML = '<tr><td colspan="6" class="empty">Nenhuma nota fiscal encontrada para os filtros informados.</td></tr>';
      return;
    }

    tbody.innerHTML = data.notas.map((n) => `
      <tr>
        <td>${escapeHtml(n.data_emissao_br)}</td>
        <td><strong>${escapeHtml(n.supermercado_nome)}</strong></td>
        <td>Nº ${escapeHtml(n.numero)} / ${escapeHtml(n.serie)}</td>
        <td>${Number(n.quantidade_itens || 0)}</td>
        <td>${escapeHtml(formatBRL(n.valor_total_centavos))}</td>
        <td>
          <div class="filter-actions">
            <button class="btn btn-primary btn-sm btn-ver-nota" data-id="${n.id}" type="button">Ver NF</button>
            <button class="btn btn-secondary btn-sm btn-editar-nota" data-id="${n.id}" type="button">Editar</button>
            <button class="btn btn-danger btn-sm btn-excluir-nota" data-id="${n.id}" data-num="${escapeHtml(n.numero)}" type="button">Excluir</button>
          </div>
        </td>
      </tr>
    `).join('');

    tbody.querySelectorAll('.btn-ver-nota').forEach((btn) => {
      btn.addEventListener('click', () => abrirVisualizacaoNota(Number(btn.dataset.id)));
    });

    tbody.querySelectorAll('.btn-editar-nota').forEach((btn) => {
      btn.addEventListener('click', () => abrirEdicaoNota(Number(btn.dataset.id)));
    });

    tbody.querySelectorAll('.btn-excluir-nota').forEach((btn) => {
      btn.addEventListener('click', () => excluirNotaPorId(Number(btn.dataset.id), btn.dataset.num));
    });
  } catch (err) {
    showAlert(err.message, 'error');
  }
}

let notaVisualizadaId = null;

function fecharModalVerNota() {
  notaVisualizadaId = null;
  document.getElementById('modal-ver-nota').classList.add('hidden');
}

document.getElementById('btn-fechar-modal-ver-nota').addEventListener('click', fecharModalVerNota);
document.getElementById('btn-cancelar-modal-ver-nota').addEventListener('click', fecharModalVerNota);
document.getElementById('modal-ver-nota').addEventListener('click', (e) => {
  if (e.target.id === 'modal-ver-nota') fecharModalVerNota();
});
document.getElementById('btn-ver-para-editar-nota').addEventListener('click', () => {
  const id = notaVisualizadaId;
  fecharModalVerNota();
  if (id) abrirEdicaoNota(id);
});

async function abrirVisualizacaoNota(notaId) {
  try {
    const { nota, itens } = await apiFetch(`/api/notas/${notaId}`);
    notaVisualizadaId = notaId;

    document.getElementById('modal-ver-nota-titulo').textContent =
      `NFC-e Nº ${nota.numero} (Série ${nota.serie})`;

    document.getElementById('ver-nota-resumo').innerHTML = `
      <div class="nf-view-grid">
        <div class="nf-view-field">
          <span class="nf-view-label">Estabelecimento</span>
          <strong class="nf-view-value">${escapeHtml(nota.supermercado_nome)}</strong>
          <small style="color: var(--muted);">${escapeHtml(nota.razao_social)} • CNPJ: ${escapeHtml(nota.cnpj || '-')}</small>
        </div>
        <div class="nf-view-field">
          <span class="nf-view-label">Data de Emissão</span>
          <strong class="nf-view-value">${escapeHtml(nota.data_emissao_br)}</strong>
          <small style="color: var(--muted);">Modelo ${escapeHtml(nota.modelo || '65')} • Série ${escapeHtml(nota.serie)}</small>
        </div>
        <div class="nf-view-field">
          <span class="nf-view-label">Valor Total da Nota</span>
          <span class="nf-view-total">${escapeHtml(formatBRL(nota.valor_total_centavos))}</span>
          <small style="color: var(--muted);">${itens.length} ${itens.length === 1 ? 'item' : 'itens'}</small>
        </div>
      </div>
      <div class="nf-view-chave">
        <strong>Chave de acesso:</strong> ${escapeHtml(nota.chave_acesso_formatada || nota.chave_acesso || '-')}
      </div>
    `;

    const tbody = document.getElementById('tbody-ver-nota-itens');
    if (!itens.length) {
      tbody.innerHTML = '<tr><td colspan="6" class="empty">Nenhum item registrado nesta nota.</td></tr>';
    } else {
      tbody.innerHTML = itens.map((it) => `
        <tr>
          <td class="nowrap">${Number(it.numero_item)}</td>
          <td>${escapeHtml(it.descricao_original)}</td>
          <td><strong>${escapeHtml(it.produto_nome)}</strong></td>
          <td class="nowrap">${escapeHtml(it.quantidade_texto)} ${escapeHtml(it.unidade_comercial)}</td>
          <td class="nowrap">${escapeHtml(formatBRL(it.valor_unitario_centavos))}</td>
          <td class="nowrap"><strong>${escapeHtml(formatBRL(it.valor_total_centavos))}</strong></td>
        </tr>
      `).join('');
    }

    document.getElementById('ver-nota-rodape-info').textContent =
      `${itens.length} ${itens.length === 1 ? 'item listado' : 'itens listados'} • Total: ${formatBRL(nota.valor_total_centavos)}`;

    document.getElementById('modal-ver-nota').classList.remove('hidden');
  } catch (err) {
    showAlert(err.message, 'error');
  }
}

async function abrirEdicaoNota(notaId) {
  try {
    const [notaResp, prodResp] = await Promise.all([
      apiFetch(`/api/notas/${notaId}`),
      apiFetch('/api/produtos?incluirInativos=1'),
    ]);
    state.produtos = prodResp.produtos;
    notaEmEdicaoId = notaId;

    const { nota, itens } = notaResp;
    document.getElementById('nota-edicao-titulo').textContent = `Editar NFC-e Nº ${nota.numero}`;
    document.getElementById('nota-edicao-subtitulo').textContent =
      `Emitida em ${nota.data_emissao_br} — Razão Social: ${nota.razao_social} — Total: ${formatBRL(nota.valor_total_centavos)}`;
    document.getElementById('edit-nota-mercado').value = nota.supermercado_nome || nota.razao_social;

    const tbody = document.getElementById('tbody-nota-edicao-itens');
    tbody.innerHTML = itens.map((it) => {
      const options = buildGroupedProdutoOptions(state.produtos, it.produto_id);

      return `
        <tr data-edit-item-id="${it.id}">
          <td>${it.numero_item}</td>
          <td>${escapeHtml(it.descricao_original)}</td>
          <td>
            <select class="select-edit-item-nota" data-item-id="${it.id}">
              ${options}
            </select>
          </td>
          <td class="nowrap">
            <input type="text" class="input-inline-num edit-item-qtd" value="${escapeHtml(it.quantidade_texto)}" aria-label="Quantidade" />
            <span>${escapeHtml(it.unidade_comercial)}</span>
          </td>
          <td class="nowrap">
            R$ <input type="text" class="input-inline-num edit-item-unit" value="${escapeHtml((Number(it.valor_unitario_centavos || 0) / 100).toFixed(2).replace('.', ','))}" aria-label="Preço unitário" />
          </td>
          <td class="nowrap">
            R$ <input type="text" class="input-inline-num edit-item-total" value="${escapeHtml((Number(it.valor_total_centavos || 0) / 100).toFixed(2).replace('.', ','))}" aria-label="Preço total" />
          </td>
        </tr>
      `;
    }).join('');

    const card = document.getElementById('nota-edicao-card');
    card.classList.remove('hidden');
    card.scrollIntoView({ behavior: 'smooth' });
  } catch (err) {
    showAlert(err.message, 'error');
  }
}

document.getElementById('btn-fechar-edicao-nota').addEventListener('click', () => {
  notaEmEdicaoId = null;
  document.getElementById('nota-edicao-card').classList.add('hidden');
});

document.getElementById('btn-salvar-edicao-nota').addEventListener('click', async () => {
  if (!notaEmEdicaoId) return;
  const btn = document.getElementById('btn-salvar-edicao-nota');
  const nomeMercadoPadronizado = document.getElementById('edit-nota-mercado').value.trim();
  const itens = Array.from(document.querySelectorAll('#tbody-nota-edicao-itens tr[data-edit-item-id]')).map((tr) => ({
    itemId: Number(tr.dataset.editItemId),
    produtoId: Number(tr.querySelector('.select-edit-item-nota').value),
    quantidade: tr.querySelector('.edit-item-qtd').value.trim(),
    valorUnitario: tr.querySelector('.edit-item-unit').value.trim(),
    valorTotal: tr.querySelector('.edit-item-total').value.trim(),
  }));

  btn.disabled = true;
  btn.textContent = 'Salvando...';
  try {
    const res = await apiFetch(`/api/notas/${notaEmEdicaoId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nomeMercadoPadronizado, itens }),
    });
    showAlert(res.mensagem || 'Nota fiscal atualizada!', 'success');
    notaEmEdicaoId = null;
    loadNotasImportadas();
  } catch (err) {
    showAlert(err.message, 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Salvar Alterações';
  }
});

document.getElementById('btn-excluir-nota-aberta').addEventListener('click', () => {
  if (notaEmEdicaoId) {
    excluirNotaPorId(notaEmEdicaoId, '');
  }
});

async function excluirNotaPorId(notaId, numeroNota) {
  const label = numeroNota ? `Nº ${numeroNota}` : `#${notaId}`;
  if (!window.confirm(`Deseja realmente excluir a nota fiscal ${label}? Todos os itens e preços registrados por esta nota serão removidos.`)) {
    return;
  }
  try {
    const res = await apiFetch(`/api/notas/${notaId}`, { method: 'DELETE' });
    showAlert(res.mensagem || 'Nota excluída com sucesso!', 'success');
    notaEmEdicaoId = null;
    loadNotasImportadas();
  } catch (err) {
    showAlert(err.message, 'error');
  }
}

// ==================== HISTÓRICO DE PRODUTOS ====================
document.getElementById('form-busca-historico').addEventListener('submit', (e) => {
  e.preventDefault();
  loadHistoricoLista();
});

async function loadHistoricoLista() {
  const q = document.getElementById('input-busca-historico').value.trim();
  const container = document.getElementById('historico-resultados');
  document.getElementById('historico-detalhe-card').classList.add('hidden');

  try {
    const data = await apiFetch(`/api/historico/produtos?q=${encodeURIComponent(q)}`);
    if (!data.produtos.length) {
      container.innerHTML = '<p class="help-text">Nenhum produto encontrado.</p>';
      return;
    }

    container.innerHTML = data.produtos.map((p) => {
      const precosHtml = p.ultimosTresPrecos.length
        ? `<ul class="mini-list">
            ${p.ultimosTresPrecos.map((u) => `
              <li>
                <span>
                  ${escapeHtml(u.data_compra_br)} — ${escapeHtml(u.supermercado_nome)}
                  <br><small class="help-text">NF Nº ${escapeHtml(u.nota_numero || '-')}: ${escapeHtml(u.descricao_original_nota || '')}</small>
                </span>
                <strong>${escapeHtml(formatBRL(u.preco_unitario_centavos))}</strong>
              </li>
            `).join('')}
          </ul>`
        : '<p class="help-text">Sem compras registradas.</p>';

      return `
        <article class="hist-card">
          <div>
            <h4>${escapeHtml(p.nome_padronizado)}</h4>
            <small class="help-text">${escapeHtml([p.marca, p.peso_volume, p.unidade_referencia].filter(Boolean).join(' • '))}</small>
            ${precosHtml}
          </div>
          <button class="btn btn-primary btn-sm btn-ver-historico" data-prod-id="${p.id}" type="button">
            Ver histórico completo
          </button>
        </article>
      `;
    }).join('');

    container.querySelectorAll('.btn-ver-historico').forEach((btn) => {
      btn.addEventListener('click', () => abrirDetalheHistorico(Number(btn.dataset.prodId)));
    });
  } catch (err) {
    showAlert(err.message, 'error');
  }
}

async function abrirDetalheHistorico(produtoId) {
  try {
    const data = await apiFetch(`/api/historico/produtos/${produtoId}`);
    const card = document.getElementById('historico-detalhe-card');
    card.classList.remove('hidden');

    document.getElementById('detalhe-produto-nome').textContent = data.produto.nome_padronizado;
    document.getElementById('detalhe-produto-meta').textContent =
      [data.produto.marca, data.produto.peso_volume, data.produto.unidade_referencia].filter(Boolean).join(' • ');

    const tbody3 = document.getElementById('tbody-ultimos-tres');
    tbody3.innerHTML = data.ultimosTresPrecos.length
      ? data.ultimosTresPrecos.map((u) => `
          <tr>
            <td class="nowrap">${escapeHtml(u.data_compra_br)}</td>
            <td class="nowrap">Nº ${escapeHtml(u.nota_numero || '-')}</td>
            <td>${escapeHtml(u.supermercado_nome)}</td>
            <td>${escapeHtml(u.descricao_original_nota || '')}</td>
            <td class="nowrap"><strong>${escapeHtml(formatBRL(u.preco_unitario_centavos))}</strong></td>
          </tr>
        `).join('')
      : '<tr><td colspan="5" class="empty">Nenhuma compra registrada para este produto.</td></tr>';

    const tbodyFull = document.getElementById('tbody-historico-completo');
    tbodyFull.innerHTML = data.historicoCompleto.length
      ? data.historicoCompleto.map((h) => `
          <tr>
            <td class="nowrap">${escapeHtml(h.data_compra_br)}</td>
            <td class="nowrap">Nº ${escapeHtml(h.nota_numero || '-')}</td>
            <td>${escapeHtml(h.supermercado_nome)}</td>
            <td>${escapeHtml(h.descricao_original_nota)}</td>
            <td class="nowrap">${escapeHtml(h.quantidade_texto)}</td>
            <td>${escapeHtml(h.unidade_comercial)}</td>
            <td class="nowrap">${escapeHtml(formatBRL(h.preco_unitario_centavos))}</td>
            <td class="nowrap">${escapeHtml(formatBRL(h.preco_total_centavos))}</td>
          </tr>
        `).join('')
      : '<tr><td colspan="8" class="empty">Sem registros.</td></tr>';

    renderGraficoEvolucao(data.serieGrafico);
    card.scrollIntoView({ behavior: 'smooth' });
  } catch (err) {
    showAlert(err.message, 'error');
  }
}

document.getElementById('btn-fechar-detalhe').addEventListener('click', () => {
  document.getElementById('historico-detalhe-card').classList.add('hidden');
});

function renderGraficoEvolucao(serie) {
  const box = document.getElementById('grafico-evolucao');
  if (!serie || serie.length === 0) {
    box.innerHTML = '<p class="help-text">Não há registros suficientes para exibir o gráfico.</p>';
    return;
  }

  if (serie.length === 1) {
    box.innerHTML = `<p class="help-text">Apenas 1 registro armazenado (${escapeHtml(serie[0].dataBr)}: ${escapeHtml(formatBRL(serie[0].precoUnitarioCentavos))}). O gráfico de evolução será traçado conforme novas compras forem importadas.</p>`;
    return;
  }

  const width = Math.max(460, serie.length * 90);
  const height = 220;
  const padL = 55;
  const padR = 25;
  const padT = 20;
  const padB = 45;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const prices = serie.map((s) => s.precoUnitarioReais);
  const minP = Math.min(...prices) * 0.92;
  const maxP = Math.max(...prices) * 1.08 || 1;
  const rangeP = maxP - minP || 1;

  const coords = serie.map((pt, i) => {
    const x = padL + (i / (serie.length - 1)) * plotW;
    const y = padT + plotH - ((pt.precoUnitarioReais - minP) / rangeP) * plotH;
    return { x, y, pt };
  });

  const polyline = coords.map((c) => `${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(' ');

  const svg = `
    <svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="Evolução de preços">
      <line x1="${padL}" y1="${padT}" x2="${padL}" y2="${padT + plotH}" stroke="#cbd5e1" />
      <line x1="${padL}" y1="${padT + plotH}" x2="${width - padR}" y2="${padT + plotH}" stroke="#cbd5e1" />
      <polyline fill="none" stroke="#1d4ed8" stroke-width="3" points="${polyline}" />
      ${coords.map((c) => `
        <circle cx="${c.x.toFixed(1)}" cy="${c.y.toFixed(1)}" r="5" fill="#1d4ed8" />
        <text x="${c.x.toFixed(1)}" y="${(c.y - 10).toFixed(1)}" text-anchor="middle" font-size="11" fill="#0f172a">
          R$ ${c.pt.precoUnitarioReais.toFixed(2).replace('.', ',')}
        </text>
        <text x="${c.x.toFixed(1)}" y="${height - 15}" text-anchor="middle" font-size="10" fill="#64748b">
          ${escapeHtml(c.pt.dataBr)}
        </text>
      `).join('')}
    </svg>
  `;
  box.innerHTML = svg;
}

// ==================== CADASTRO DE PRODUTOS ====================
document.getElementById('form-busca-produtos').addEventListener('submit', (e) => {
  e.preventDefault();
  loadProdutos();
});

async function loadProdutos() {
  const q = document.getElementById('input-busca-produtos').value.trim();
  try {
    const data = await apiFetch(`/api/produtos?incluirInativos=1&q=${encodeURIComponent(q)}`);
    state.produtos = data.produtos;
    atualizarDatalistSecoes(data.produtos);
    const tbody = document.getElementById('tbody-produtos');

    if (!data.produtos.length) {
      tbody.innerHTML = '<tr><td colspan="9" class="empty">Nenhum produto cadastrado.</td></tr>';
      return;
    }

    tbody.innerHTML = groupBySecao(data.produtos).map(([secao, lista]) => {
      const headerRow = `<tr class="tr-secao-header"><td colspan="9">${escapeHtml(secao)} (${lista.length})</td></tr>`;
      const rows = lista.map((p) => {
        const alts = (p.descricoes_alternativas || []).map((a) => a.descricao_original).join(', ');
        return `
          <tr>
            <td><strong>${escapeHtml(p.nome_padronizado)}</strong></td>
            <td>${escapeHtml(p.secao || '-')}</td>
            <td>${escapeHtml(p.marca || '-')}</td>
            <td>${escapeHtml(p.peso_volume || '-')}</td>
            <td>${escapeHtml(p.unidade_referencia)}</td>
            <td><small>${escapeHtml(alts || '-')}</small></td>
            <td>${Number(p.total_compras || 0)}</td>
            <td>
              <span class="badge ${p.ativo ? 'badge-success' : 'badge-neutral'}">
                ${p.ativo ? 'Ativo' : 'Inativo'}
              </span>
            </td>
            <td>
              <button class="btn btn-secondary btn-sm btn-editar-prod" data-id="${p.id}" type="button">Editar</button>
              <button class="btn btn-primary btn-sm btn-hist-prod" data-id="${p.id}" type="button">Histórico</button>
            </td>
          </tr>
        `;
      }).join('');
      return headerRow + rows;
    }).join('');

    tbody.querySelectorAll('.btn-editar-prod').forEach((btn) => {
      btn.addEventListener('click', () => {
        const prod = state.produtos.find((x) => x.id === Number(btn.dataset.id));
        if (prod) abrirModalProduto(prod);
      });
    });

    tbody.querySelectorAll('.btn-hist-prod').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = Number(btn.dataset.id);
        switchView('historico');
        abrirDetalheHistorico(id);
      });
    });
  } catch (err) {
    showAlert(err.message, 'error');
  }
}

document.getElementById('btn-novo-produto').addEventListener('click', () => abrirModalProduto());

function abrirModalProduto(produto = null, prefill = null, onCreated = null) {
  state.callbackNovoProdutoModal = onCreated;
  document.getElementById('modal-produto-titulo').textContent = produto ? 'Editar Produto' : 'Cadastrar Produto';
  document.getElementById('prod-id').value = produto ? produto.id : '';
  document.getElementById('prod-nome').value = produto ? produto.nome_padronizado : (prefill?.nomePadronizado || '');
  document.getElementById('prod-secao').value = produto ? (produto.secao || '') : (prefill?.secao || '');
  document.getElementById('prod-marca').value = produto ? (produto.marca || '') : '';
  document.getElementById('prod-peso').value = produto ? (produto.peso_volume || '') : '';
  document.getElementById('prod-unidade').value = produto ? produto.unidade_referencia : (prefill?.unidadeReferencia || 'UN');

  const ativoWrap = document.getElementById('prod-ativo-wrap');
  ativoWrap.classList.toggle('hidden', !produto);
  document.getElementById('prod-ativo').checked = produto ? Boolean(produto.ativo) : true;

  document.getElementById('modal-produto').classList.remove('hidden');
}

function fecharModalProduto() {
  document.getElementById('modal-produto').classList.add('hidden');
  state.callbackNovoProdutoModal = null;
}

document.getElementById('btn-fechar-modal-produto').addEventListener('click', fecharModalProduto);
document.getElementById('btn-cancelar-modal-produto').addEventListener('click', fecharModalProduto);

document.getElementById('form-produto').addEventListener('submit', async (e) => {
  e.preventDefault();
  const id = document.getElementById('prod-id').value;
  const payload = {
    nomePadronizado: document.getElementById('prod-nome').value.trim(),
    secao: document.getElementById('prod-secao').value.trim() || null,
    marca: document.getElementById('prod-marca').value.trim() || null,
    pesoVolume: document.getElementById('prod-peso').value.trim() || null,
    unidadeReferencia: document.getElementById('prod-unidade').value,
    ativo: document.getElementById('prod-ativo').checked,
  };

  try {
    if (id) {
      await apiFetch(`/api/produtos/${id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      showAlert('Produto atualizado com sucesso!', 'success');
      fecharModalProduto();
      loadProdutos();
    } else {
      const data = await apiFetch('/api/produtos', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      showAlert('Produto cadastrado com sucesso!', 'success');
      const cb = state.callbackNovoProdutoModal;
      fecharModalProduto();
      if (cb) {
        cb(data.produto);
      } else {
        loadProdutos();
      }
    }
  } catch (err) {
    showAlert(err.message, 'error');
  }
});

// ==================== CADASTRO DE SUPERMERCADOS ====================
async function loadSupermercados() {
  try {
    const data = await apiFetch('/api/supermercados');
    state.supermercados = data.supermercados;
    const tbody = document.getElementById('tbody-supermercados');

    if (!data.supermercados.length) {
      tbody.innerHTML = '<tr><td colspan="5" class="empty">Nenhum supermercado cadastrado.</td></tr>';
      return;
    }

    tbody.innerHTML = data.supermercados.map((s) => `
      <tr>
        <td><strong>${escapeHtml(s.nome_exibicao || s.razao_social)}</strong></td>
        <td>${escapeHtml(s.razao_social)}</td>
        <td>${escapeHtml(formatCnpj(s.cnpj))}</td>
        <td>${Number(s.total_notas || 0)}</td>
        <td>
          <button class="btn btn-secondary btn-sm btn-editar-sup" data-id="${s.id}" type="button">Editar</button>
        </td>
      </tr>
    `).join('');

    tbody.querySelectorAll('.btn-editar-sup').forEach((btn) => {
      btn.addEventListener('click', () => {
        const sup = state.supermercados.find((x) => x.id === Number(btn.dataset.id));
        if (sup) abrirModalSupermercado(sup);
      });
    });
  } catch (err) {
    showAlert(err.message, 'error');
  }
}

document.getElementById('btn-novo-supermercado').addEventListener('click', () => abrirModalSupermercado());

function abrirModalSupermercado(sup = null) {
  document.getElementById('modal-supermercado-titulo').textContent = sup ? 'Editar Estabelecimento' : 'Cadastrar Estabelecimento';
  document.getElementById('sup-id').value = sup ? sup.id : '';
  document.getElementById('sup-cnpj').value = sup ? formatCnpj(sup.cnpj) : '';
  document.getElementById('sup-cnpj').disabled = Boolean(sup);
  document.getElementById('sup-razao').value = sup ? sup.razao_social : '';
  document.getElementById('sup-exibicao').value = sup ? (sup.nome_exibicao || '') : '';
  document.getElementById('modal-supermercado').classList.remove('hidden');
}

function fecharModalSupermercado() {
  document.getElementById('modal-supermercado').classList.add('hidden');
}

document.getElementById('btn-fechar-modal-supermercado').addEventListener('click', fecharModalSupermercado);
document.getElementById('btn-cancelar-modal-supermercado').addEventListener('click', fecharModalSupermercado);

document.getElementById('form-supermercado').addEventListener('submit', async (e) => {
  e.preventDefault();
  const id = document.getElementById('sup-id').value;
  const payload = {
    cnpj: document.getElementById('sup-cnpj').value.trim(),
    razaoSocial: document.getElementById('sup-razao').value.trim(),
    nomeExibicao: document.getElementById('sup-exibicao').value.trim(),
  };

  try {
    if (id) {
      await apiFetch(`/api/supermercados/${id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      showAlert('Supermercado atualizado com sucesso!', 'success');
    } else {
      await apiFetch('/api/supermercados', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      showAlert('Supermercado cadastrado com sucesso!', 'success');
    }
    fecharModalSupermercado();
    loadSupermercados();
  } catch (err) {
    showAlert(err.message, 'error');
  }
});

// ==================== USUÁRIOS ====================
async function loadUsuarios() {
  try {
    const data = await apiFetch('/api/usuarios');
    state.usuarios = data.usuarios;
    const tbody = document.getElementById('tbody-usuarios');

    if (!data.usuarios.length) {
      tbody.innerHTML = '<tr><td colspan="4" class="empty">Nenhum usuário encontrado.</td></tr>';
      return;
    }

    tbody.innerHTML = data.usuarios.map((u) => `
      <tr>
        <td><strong>${escapeHtml(u.nome)}</strong></td>
        <td>${escapeHtml(u.login)}</td>
        <td>
          <span class="badge ${u.ativo ? 'badge-success' : 'badge-neutral'}">
            ${u.ativo ? 'Ativo' : 'Inativo'}
          </span>
        </td>
        <td>
          <button class="btn btn-secondary btn-sm btn-editar-usr" data-id="${u.id}" type="button">Editar</button>
        </td>
      </tr>
    `).join('');

    tbody.querySelectorAll('.btn-editar-usr').forEach((btn) => {
      btn.addEventListener('click', () => {
        const usr = state.usuarios.find((x) => x.id === Number(btn.dataset.id));
        if (usr) abrirModalUsuario(usr);
      });
    });
  } catch (err) {
    showAlert(err.message, 'error');
  }
}

document.getElementById('btn-novo-usuario').addEventListener('click', () => abrirModalUsuario());

function abrirModalUsuario(usr = null) {
  document.getElementById('modal-usuario-titulo').textContent = usr ? 'Editar Usuário' : 'Novo Usuário';
  document.getElementById('usr-id').value = usr ? usr.id : '';
  document.getElementById('usr-nome').value = usr ? usr.nome : '';
  document.getElementById('usr-login').value = usr ? usr.login : '';
  document.getElementById('usr-senha').value = '';
  document.getElementById('usr-senha').required = !usr;
  document.getElementById('usr-senha-label').textContent = usr
    ? 'Nova senha (deixe em branco para manter a atual)'
    : 'Senha *';

  const ativoWrap = document.getElementById('usr-ativo-wrap');
  ativoWrap.classList.toggle('hidden', !usr);
  document.getElementById('usr-ativo').checked = usr ? Boolean(usr.ativo) : true;

  document.getElementById('modal-usuario').classList.remove('hidden');
}

function fecharModalUsuario() {
  document.getElementById('modal-usuario').classList.add('hidden');
}

document.getElementById('btn-fechar-modal-usuario').addEventListener('click', fecharModalUsuario);
document.getElementById('btn-cancelar-modal-usuario').addEventListener('click', fecharModalUsuario);

document.getElementById('form-usuario').addEventListener('submit', async (e) => {
  e.preventDefault();
  const id = document.getElementById('usr-id').value;
  const payload = {
    nome: document.getElementById('usr-nome').value.trim(),
    login: document.getElementById('usr-login').value.trim(),
    senha: document.getElementById('usr-senha').value,
    ativo: document.getElementById('usr-ativo').checked,
  };

  try {
    if (id) {
      if (!payload.senha) delete payload.senha;
      await apiFetch(`/api/usuarios/${id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      showAlert('Usuário atualizado com sucesso!', 'success');
    } else {
      await apiFetch('/api/usuarios', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      showAlert('Usuário adicionado com sucesso!', 'success');
    }
    fecharModalUsuario();
    loadUsuarios();
  } catch (err) {
    showAlert(err.message, 'error');
  }
});

// Inicialização
verificarSessaoInicial();
