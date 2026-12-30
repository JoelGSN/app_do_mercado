/**
 * Persistência offline e fila de sincronização para a Lista de Compras (PWA).
 */

const KEY_USER = 'cpm_offline_user';
const KEY_LISTAS = 'cpm_offline_listas_summary';
const KEY_PRODUTOS = 'cpm_offline_produtos';
const KEY_QUEUE = 'cpm_offline_queue';
const KEY_LISTA_PREFIX = 'cpm_offline_lista_';

function readJson(key, fallback = null) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function writeJson(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignora caso o armazenamento local esteja cheio
  }
}

export function isNetworkError(err) {
  if (!navigator.onLine) return true;
  if (!err) return false;
  if (err.name === 'TypeError') return true;
  const msg = String(err.message || '');
  return /Failed to fetch|NetworkError|Load failed|network/i.test(msg);
}

export function saveCachedUser(usuario) {
  if (usuario) writeJson(KEY_USER, usuario);
  else localStorage.removeItem(KEY_USER);
}

export function getCachedUser() {
  return readJson(KEY_USER, null);
}

export function saveCachedProdutos(produtos) {
  writeJson(KEY_PRODUTOS, { produtos: produtos || [], syncedAt: new Date().toISOString() });
}

export function getCachedProdutos() {
  return readJson(KEY_PRODUTOS, { produtos: [], syncedAt: null });
}

export function saveCachedListasSummary(listas) {
  writeJson(KEY_LISTAS, { listas: listas || [], syncedAt: new Date().toISOString() });
}

export function getCachedListasSummary() {
  return readJson(KEY_LISTAS, { listas: [], syncedAt: null });
}

export function saveCachedListaDetalhe(listaId, payload) {
  writeJson(`${KEY_LISTA_PREFIX}${listaId}`, {
    lista: payload.lista,
    itens: payload.itens || [],
    syncedAt: new Date().toISOString(),
  });
}

export function getCachedListaDetalhe(listaId) {
  return readJson(`${KEY_LISTA_PREFIX}${listaId}`, null);
}

export function getOfflineQueue() {
  return readJson(KEY_QUEUE, []);
}

export function enqueueOfflineMutation(op) {
  const queue = getOfflineQueue();
  queue.push({
    ...op,
    queuedAt: new Date().toISOString(),
  });
  writeJson(KEY_QUEUE, queue);
}

function updateSummaryCountsFromDetail(listaId, itens) {
  const summary = getCachedListasSummary();
  if (!summary || !Array.isArray(summary.listas)) return;
  const paraLevar = (itens || []).filter((i) => Number(i.levar ?? 1) !== 0);
  const pegos = paraLevar.filter((i) => i.pegou).length;
  const updated = summary.listas.map((l) =>
    Number(l.id) === Number(listaId)
      ? { ...l, total_itens: paraLevar.length, total_pegos: pegos }
      : l
  );
  writeJson(KEY_LISTAS, { ...summary, listas: updated });
}

/**
 * Aplica imediatamente uma alteração offline no cache local da lista para a interface responder na hora.
 */
export function applyLocalListaMutation(listaId, mutatorFn) {
  const cached = getCachedListaDetalhe(listaId);
  if (!cached) return null;
  const nextItens = mutatorFn([...(cached.itens || [])]);
  saveCachedListaDetalhe(listaId, { lista: cached.lista, itens: nextItens });
  updateSummaryCountsFromDetail(listaId, nextItens);
  return { lista: cached.lista, itens: nextItens };
}

/**
 * Envia todas as alterações pendentes na fila offline para o servidor quando houver internet.
 */
export async function flushOfflineQueue(apiFetchFn) {
  const queue = getOfflineQueue();
  if (!queue.length) return { flushed: 0, remaining: 0 };

  const remaining = [];
  let flushed = 0;

  for (let i = 0; i < queue.length; i++) {
    const op = queue[i];
    // Itens criados offline (ID negativo temporário) ainda não existem no servidor para PATCH/DELETE
    if (op.localTempId && Number(op.localTempId) < 0 && op.url && op.url.includes(String(op.localTempId))) {
      continue;
    }
    try {
      await apiFetchFn(op.url, {
        method: op.method,
        headers: op.body ? { 'Content-Type': 'application/json' } : undefined,
        body: op.body ? JSON.stringify(op.body) : undefined,
      });
      flushed += 1;
    } catch (err) {
      if (isNetworkError(err)) {
        // Sem internet novamente: mantém o restante na fila
        remaining.push(...queue.slice(i));
        break;
      }
      // Erro 4xx (ex: item removido no servidor): descarta esta operação para não travar a fila
    }
  }

  writeJson(KEY_QUEUE, remaining);
  return { flushed, remaining: remaining.length };
}

/**
 * Baixa automaticamente em segundo plano todas as listas em aberto + produtos para uso offline.
 */
export async function syncAllOpenListsToOffline(apiFetchFn, listas) {
  saveCachedListasSummary(listas);
  try {
    const prodData = await apiFetchFn('/api/produtos');
    if (prodData?.produtos) saveCachedProdutos(prodData.produtos);
  } catch {
    // ignora falha silenciosa
  }

  const abertas = (listas || []).filter((l) => !l.finalizada);
  await Promise.all(
    abertas.map(async (l) => {
      try {
        const detalhe = await apiFetchFn(`/api/listas/${l.id}`);
        if (detalhe?.lista) {
          saveCachedListaDetalhe(l.id, detalhe);
        }
      } catch {
        // ignora falha silenciosa por lista
      }
    })
  );
}

export function getOfflineStatusInfo() {
  const summary = getCachedListasSummary();
  const queue = getOfflineQueue();
  return {
    online: navigator.onLine,
    syncedAt: summary?.syncedAt || null,
    pendingCount: queue.length,
    cachedListsCount: Array.isArray(summary?.listas) ? summary.listas.length : 0,
  };
}
