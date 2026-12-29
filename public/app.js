const state = {
  baseUrl: 'https://latinaugc.com',
  sessionKey: '',
  hasEnvKey: false,
  keyPrefix: null,
  testOrderId: null,
  activeTab: 'purchases',
  purchases: {
    kind: 'all',
    limit: 50,
    items: [],
    nextCursor: null,
    lastResponse: null,
    lastStatus: null,
    search: '',
  },
  discoveredOrderIds: new Map(), // orderId -> { label, orderKind }
  order: {
    lastResponse: null,
    lastStatus: null,
    lastOrderId: '',
  },
  spec: {
    format: 'markdown',
    content: '',
    loaded: false,
  },
  rateLimit: {
    limit: 60,
    remaining: null,
    reset: null,
    retryAfter: null,
  },
  countdownTimer: null,
}

const el = {
  baseUrlInput: document.getElementById('baseUrlInput'),
  presetProdBtn: document.getElementById('presetProdBtn'),
  envKeyStatus: document.getElementById('envKeyStatus'),
  sessionKeyInput: document.getElementById('sessionKeyInput'),
  clearKeyBtn: document.getElementById('clearKeyBtn'),
  pingBtn: document.getElementById('pingBtn'),
  connectionBanner: document.getElementById('connectionBanner'),
  rateDot: document.getElementById('rateDot'),
  rateText: document.getElementById('rateText'),
  rateReset: document.getElementById('rateReset'),

  tabs: Array.from(document.querySelectorAll('.tab')),
  panels: {
    purchases: document.getElementById('panel-purchases'),
    orders: document.getElementById('panel-orders'),
    docs: document.getElementById('panel-docs'),
  },

  kindPills: Array.from(document.querySelectorAll('[data-kind]')),
  limitSelect: document.getElementById('limitSelect'),
  fetchPurchasesBtn: document.getElementById('fetchPurchasesBtn'),
  nextPageBtn: document.getElementById('nextPageBtn'),
  loadAllBtn: document.getElementById('loadAllBtn'),
  searchPurchasesInput: document.getElementById('searchPurchasesInput'),
  purchasesStats: document.getElementById('purchasesStats'),
  purchasesError: document.getElementById('purchasesError'),
  purchasesList: document.getElementById('purchasesList'),
  purchasesRawMeta: document.getElementById('purchasesRawMeta'),
  purchasesRawJson: document.getElementById('purchasesRawJson'),
  copyPurchasesRawBtn: document.getElementById('copyPurchasesRawBtn'),

  orderIdInput: document.getElementById('orderIdInput'),
  fetchOrderBtn: document.getElementById('fetchOrderBtn'),
  orderChipsList: document.getElementById('orderChipsList'),
  orderError: document.getElementById('orderError'),
  orderSummaryCard: document.getElementById('orderSummaryCard'),
  orderCurlBox: document.getElementById('orderCurlBox'),
  orderCurlCode: document.getElementById('orderCurlCode'),
  copyOrderCurlBtn: document.getElementById('copyOrderCurlBtn'),
  orderVideosList: document.getElementById('orderVideosList'),
  orderRawMeta: document.getElementById('orderRawMeta'),
  orderRawJson: document.getElementById('orderRawJson'),
  copyOrderRawBtn: document.getElementById('copyOrderRawBtn'),

  specPills: Array.from(document.querySelectorAll('[data-spec]')),
  fetchSpecBtn: document.getElementById('fetchSpecBtn'),
  copySpecBtn: document.getElementById('copySpecBtn'),
  downloadSpecBtn: document.getElementById('downloadSpecBtn'),
  docsError: document.getElementById('docsError'),
  specContent: document.getElementById('specContent'),

  videoModal: document.getElementById('videoModal'),
  modalTitle: document.getElementById('modalTitle'),
  modalSubtitle: document.getElementById('modalSubtitle'),
  modalVideo: document.getElementById('modalVideo'),
  modalDownloadLink: document.getElementById('modalDownloadLink'),
  closeModalBtn: document.getElementById('closeModalBtn'),
}

function safeHttpUrl(raw) {
  if (!raw || typeof raw !== 'string') return null
  try {
    const parsed = new URL(raw)
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString()
    }
  } catch {
    return null
  }
  return null
}

function formatPrice(cents) {
  if (typeof cents !== 'number' || !Number.isFinite(cents)) return '-'
  return `$${(cents / 100).toFixed(2)}`
}

function formatDate(iso) {
  if (!iso) return '-'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return String(iso)
  return d.toISOString().replace('T', ' ').slice(0, 19) + 'Z'
}

function formatErrorMessage(data, fallbackStatus) {
  const payload = data?.data?.error ? data.data : data
  if (!payload) return `Request failed (HTTP ${fallbackStatus})`
  if (payload.error === 'rate_limit_exceeded') {
    const wait = payload.retryAfterSeconds ? ` Retry in ${payload.retryAfterSeconds}s.` : ''
    return `Rate limit exceeded (HTTP 429): ${payload.message || 'Too many requests.'}${wait}`
  }
  if (payload.error && typeof payload.error === 'object') {
    return `HTTP ${fallbackStatus} (${payload.error.code || 'error'}): ${payload.error.message || 'Request failed'}`
  }
  if (typeof payload.message === 'string') {
    return `HTTP ${fallbackStatus}: ${payload.message}`
  }
  return `Request failed (HTTP ${fallbackStatus})`
}

function showBanner(node, message, tone = 'err') {
  node.textContent = message
  node.className = `status-banner ${tone}`
}

function hideBanner(node) {
  node.textContent = ''
  node.className = 'status-banner hidden'
}

function makeEl(tag, className, text) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined && text !== null) node.textContent = String(text)
  return node
}

function makeMetaCell(label, value) {
  const cell = makeEl('div', 'meta-cell')
  cell.appendChild(makeEl('span', '', label))
  cell.appendChild(makeEl('strong', '', value ?? '-'))
  return cell
}

function buildRequestHeaders() {
  const headers = {}
  const baseUrl = el.baseUrlInput.value.trim()
  if (baseUrl) {
    headers['x-latinaugc-base-url'] = baseUrl
  }
  if (state.sessionKey.trim()) {
    headers['x-latinaugc-api-key'] = state.sessionKey.trim()
  }
  return headers
}

function updateRateLimitUI(rateLimit) {
  if (!rateLimit) return
  if (rateLimit.limit !== null && rateLimit.limit !== undefined) {
    state.rateLimit.limit = rateLimit.limit
  }
  if (rateLimit.remaining !== null && rateLimit.remaining !== undefined) {
    state.rateLimit.remaining = rateLimit.remaining
  }
  if (rateLimit.reset !== null && rateLimit.reset !== undefined) {
    state.rateLimit.reset = rateLimit.reset
  }
  state.rateLimit.retryAfter = rateLimit.retryAfter ?? null

  const lim = state.rateLimit.limit ?? 60
  const rem = state.rateLimit.remaining
  el.rateText.textContent = rem === null ? `Rate: -- / ${lim}` : `${rem} / ${lim} remaining`

  el.rateDot.className = 'status-dot'
  if (rem !== null) {
    if (rem <= 5) {
      el.rateDot.classList.add('err')
    } else if (rem <= 15) {
      el.rateDot.classList.add('warn')
    } else {
      el.rateDot.classList.add('ok')
    }
  }

  startCountdown()
}

function startCountdown() {
  if (state.countdownTimer) {
    clearInterval(state.countdownTimer)
    state.countdownTimer = null
  }

  const updateTick = () => {
    if (!state.rateLimit.reset) {
      el.rateReset.textContent = ''
      return
    }
    const secondsLeft = Math.max(0, Math.ceil(state.rateLimit.reset - Date.now() / 1000))
    el.rateReset.textContent = secondsLeft > 0 ? `(reset ${secondsLeft}s)` : '(reset now)'
    if (secondsLeft <= 0 && state.countdownTimer) {
      clearInterval(state.countdownTimer)
      state.countdownTimer = null
    }
  }

  updateTick()
  if (state.rateLimit.reset) {
    state.countdownTimer = setInterval(updateTick, 1000)
  }
}

function switchTab(tabName) {
  state.activeTab = tabName
  for (const tab of el.tabs) {
    const active = tab.dataset.tab === tabName
    tab.classList.toggle('active', active)
    tab.setAttribute('aria-selected', String(active))
  }
  for (const [name, panel] of Object.entries(el.panels)) {
    const active = name === tabName
    panel.classList.toggle('active', active)
    panel.hidden = !active
  }

  if (tabName === 'docs' && !state.spec.loaded) {
    fetchSpec()
  }
}

function openVideoModal({ filename, subtitle, url }) {
  const safe = safeHttpUrl(url)
  if (!safe) return
  el.modalTitle.textContent = filename || 'clip.mp4'
  el.modalSubtitle.textContent = subtitle || ''
  el.modalVideo.src = safe
  el.modalDownloadLink.href = safe
  el.modalDownloadLink.setAttribute('download', filename || 'clip.mp4')
  el.videoModal.showModal()
}

function closeVideoModal() {
  el.modalVideo.pause()
  el.modalVideo.removeAttribute('src')
  el.modalVideo.load()
  el.videoModal.close()
}

function recordDiscoveredOrder(orderId, orderKind, productName) {
  if (!orderId) return
  const shortId = orderId.slice(0, 8)
  const label = productName ? `${productName} (${shortId})` : `${orderKind || 'order'} (${shortId})`
  state.discoveredOrderIds.set(orderId, { label, orderKind })
}

function renderOrderChips() {
  el.orderChipsList.textContent = ''
  if (state.discoveredOrderIds.size === 0) {
    el.orderChipsList.appendChild(
      makeEl('span', 'muted small', 'Fetch purchases or set LATINAUGC_TEST_ORDER_ID to populate order UUIDs.')
    )
    return
  }

  for (const [orderId, info] of state.discoveredOrderIds.entries()) {
    const chip = makeEl('button', 'chip', info.label)
    chip.type = 'button'
    chip.title = orderId
    chip.addEventListener('click', () => {
      el.orderIdInput.value = orderId
      fetchOrder(orderId)
    })
    el.orderChipsList.appendChild(chip)
  }
}

function renderEnvKeyStatus() {
  if (state.sessionKey.trim()) {
    el.envKeyStatus.textContent = 'Using session key override'
    el.envKeyStatus.className = 'env-pill ok'
    return
  }
  if (state.hasEnvKey && state.keyPrefix) {
    el.envKeyStatus.textContent = `Env key loaded: ${state.keyPrefix}`
    el.envKeyStatus.className = 'env-pill ok'
  } else {
    el.envKeyStatus.textContent = 'No .env key'
    el.envKeyStatus.className = 'env-pill warn'
  }
}

function getFilteredPurchases() {
  const query = state.purchases.search.trim().toLowerCase()
  if (!query) return state.purchases.items
  return state.purchases.items.filter((item) => {
    const haystack = [
      item.filename,
      item.creatorAlias,
      item.deliverableKind,
      item.license,
      item.orderKind,
      item.orderId,
      item.purchaseId,
      item.metadata?.emotion,
      item.metadata?.productName,
      item.metadata?.description,
      item.metadata?.sceneDescription,
      item.metadata?.sceneActivity,
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase()
    return haystack.includes(query)
  })
}

function renderPurchases() {
  const filtered = getFilteredPurchases()
  const total = state.purchases.items.length
  const cursorNote = state.purchases.nextCursor ? ' | more pages available' : ''
  el.purchasesStats.textContent =
    filtered.length === total
      ? `${total} item(s) loaded${cursorNote}`
      : `${filtered.length} of ${total} item(s) shown${cursorNote}`

  el.nextPageBtn.disabled = !state.purchases.nextCursor

  el.purchasesList.textContent = ''
  if (filtered.length === 0) {
    const empty = makeEl('div', 'empty-state card')
    empty.appendChild(makeEl('h2', '', total === 0 ? 'No purchases returned' : 'No matching items'))
    empty.appendChild(
      makeEl(
        'p',
        '',
        total === 0
          ? 'No deliverables matched this filter. Try switching to All or clicking Fetch.'
          : 'Clear or broaden your search text to see all loaded items.'
      )
    )
    el.purchasesList.appendChild(empty)
    return
  }

  for (const item of filtered) {
    const card = makeEl('article', 'card item-card')

    const header = makeEl('div', 'item-header')
    const badges = makeEl('div', 'badges')
    const isOrder = item.deliverableKind === 'order_video'
    badges.appendChild(
      makeEl('span', `badge ${isOrder ? 'badge-kind-order' : 'badge-kind-hook'}`, item.deliverableKind)
    )
    if (item.license) {
      badges.appendChild(
        makeEl(
          'span',
          `badge ${item.license === 'exclusive' ? 'badge-exclusive' : 'badge-shared'}`,
          item.license
        )
      )
    }
    if (item.orderKind) {
      badges.appendChild(makeEl('span', 'badge', item.orderKind))
    }
    header.appendChild(badges)
    header.appendChild(makeEl('div', 'price-tag', formatPrice(item.priceCents)))
    card.appendChild(header)

    card.appendChild(makeEl('h3', 'item-filename', item.filename || item.purchaseId))

    const meta = item.metadata || {}
    const metaGrid = makeEl('div', 'meta-grid')
    metaGrid.appendChild(makeMetaCell('Creator', item.creatorAlias || '-'))
    metaGrid.appendChild(makeMetaCell('Emotion', meta.emotion || '-'))
    if (isOrder) {
      metaGrid.appendChild(
        makeMetaCell(
          'Resolution / FPS',
          `${meta.width ?? '?'}x${meta.height ?? '?'} @ ${meta.fps ?? '?'} fps`
        )
      )
      metaGrid.appendChild(
        makeMetaCell('Product / Slot', `${meta.productName || '-'} (slot ${item.slotIndex ?? '-'})`)
      )
    } else {
      metaGrid.appendChild(
        makeMetaCell(
          'Format',
          `${meta.width ?? '?'}x${meta.height ?? '?'} (${meta.aspectRatio || '-'}, ${meta.durationSeconds ?? '?'}s)`
        )
      )
      metaGrid.appendChild(makeMetaCell('Purchased', formatDate(item.purchasedAt)))
    }
    card.appendChild(metaGrid)

    const desc = meta.description || meta.sceneDescription || meta.sceneActivity
    if (desc) {
      card.appendChild(makeEl('p', 'item-desc', desc))
    }

    const actions = makeEl('div', 'item-actions')
    const safeUrl = safeHttpUrl(item.downloadUrl)
    if (safeUrl) {
      const previewBtn = makeEl('button', 'btn btn-primary btn-sm', 'Preview')
      previewBtn.type = 'button'
      previewBtn.addEventListener('click', () => {
        openVideoModal({
          filename: item.filename,
          subtitle: `${item.deliverableKind} | ${item.license} | creator: ${item.creatorAlias || '-'}`,
          url: safeUrl,
        })
      })
      actions.appendChild(previewBtn)

      const dlLink = makeEl('a', 'btn btn-secondary btn-sm', 'Download MP4')
      dlLink.href = safeUrl
      dlLink.setAttribute('download', item.filename || 'clip.mp4')
      dlLink.rel = 'noopener noreferrer'
      actions.appendChild(dlLink)
    } else {
      actions.appendChild(makeEl('span', 'badge', 'No downloadUrl'))
    }

    if (item.orderId) {
      const inspectBtn = makeEl('button', 'btn btn-ghost btn-sm', 'Inspect Order ->')
      inspectBtn.type = 'button'
      inspectBtn.addEventListener('click', () => {
        el.orderIdInput.value = item.orderId
        switchTab('orders')
        fetchOrder(item.orderId)
      })
      actions.appendChild(inspectBtn)
    }

    card.appendChild(actions)
    el.purchasesList.appendChild(card)
  }
}

function renderOrderView(orderId, payload, status) {
  el.orderRawMeta.textContent = `HTTP ${status}`
  el.orderRawJson.textContent = JSON.stringify(payload, null, 2)

  const baseUrl = (el.baseUrlInput.value.trim() || state.baseUrl).replace(/\/$/, '')
  const curl = `curl -sS -H "Authorization: Bearer $LATINAUGC_API_KEY" \\\n  "${baseUrl}/api/v1/orders/${encodeURIComponent(orderId)}/videos"`
  el.orderCurlCode.textContent = curl
  el.orderCurlBox.classList.remove('hidden')

  el.orderSummaryCard.textContent = ''
  el.orderSummaryCard.classList.remove('hidden')

  const head = makeEl('div', 'order-summary-head')
  head.appendChild(makeEl('h2', '', payload.productName || `Order ${payload.orderId}`))
  const badges = makeEl('div', 'badges')
  badges.appendChild(makeEl('span', 'badge badge-kind-order', payload.orderKind || 'order'))
  badges.appendChild(
    makeEl(
      'span',
      `badge ${payload.license === 'exclusive' ? 'badge-exclusive' : 'badge-shared'}`,
      payload.license || '-'
    )
  )
  badges.appendChild(makeEl('span', 'badge', `status: ${payload.status || '-'}`))
  head.appendChild(badges)
  el.orderSummaryCard.appendChild(head)

  const grid = makeEl('div', 'order-summary-grid')
  grid.appendChild(makeMetaCell('Order ID', payload.orderId))
  grid.appendChild(makeMetaCell('Order Kind', payload.orderKind))
  grid.appendChild(makeMetaCell('Status', payload.status))
  grid.appendChild(makeMetaCell('License', payload.license))
  grid.appendChild(makeMetaCell('Approved Videos', String(payload.totalApprovedVideos ?? 0)))
  el.orderSummaryCard.appendChild(grid)

  el.orderVideosList.textContent = ''
  const videos = Array.isArray(payload.videos) ? payload.videos : []
  if (videos.length === 0) {
    const empty = makeEl('div', 'empty-state card')
    empty.appendChild(makeEl('h2', '', '0 approved videos available yet'))
    empty.appendChild(
      makeEl(
        'p',
        '',
        'This order currently has totalApprovedVideos: 0. That is expected while clips are pending creator delivery or while a wholesale post-pay Wise transfer is awaiting confirmation. Re-run this lookup once approved or paid.'
      )
    )
    el.orderVideosList.appendChild(empty)
    return
  }

  for (const video of videos) {
    const card = makeEl('article', 'card item-card')
    const header = makeEl('div', 'item-header')
    const vBadges = makeEl('div', 'badges')
    vBadges.appendChild(makeEl('span', 'badge badge-kind-order', `slot ${video.slotIndex}`))
    if (video.blockIndex !== null && video.blockIndex !== undefined) {
      vBadges.appendChild(makeEl('span', 'badge', `block ${video.blockIndex}`))
    }
    header.appendChild(vBadges)
    header.appendChild(makeEl('span', 'small muted mono', video.creatorAlias || '-'))
    card.appendChild(header)

    card.appendChild(makeEl('h3', 'item-filename', video.filename || video.slotId))

    const meta = video.metadata || {}
    const metaGrid = makeEl('div', 'meta-grid')
    metaGrid.appendChild(makeMetaCell('Emotion', meta.emotion || '-'))
    metaGrid.appendChild(
      makeMetaCell(
        'Resolution / FPS',
        `${meta.width ?? '?'}x${meta.height ?? '?'} @ ${meta.fps ?? '?'} fps`
      )
    )
    metaGrid.appendChild(makeMetaCell('Approved At', formatDate(video.approvedAt)))
    metaGrid.appendChild(makeMetaCell('URL TTL', `${video.downloadUrlExpiresInSeconds ?? 3600}s`))
    card.appendChild(metaGrid)

    const actions = makeEl('div', 'item-actions')
    const safeUrl = safeHttpUrl(video.downloadUrl)
    if (safeUrl) {
      const previewBtn = makeEl('button', 'btn btn-primary btn-sm', 'Preview')
      previewBtn.type = 'button'
      previewBtn.addEventListener('click', () => {
        openVideoModal({
          filename: video.filename,
          subtitle: `slot ${video.slotIndex} | creator: ${video.creatorAlias || '-'} | ${meta.emotion || '-'}`,
          url: safeUrl,
        })
      })
      actions.appendChild(previewBtn)

      const dlLink = makeEl('a', 'btn btn-secondary btn-sm', 'Download MP4')
      dlLink.href = safeUrl
      dlLink.setAttribute('download', video.filename || 'clip.mp4')
      dlLink.rel = 'noopener noreferrer'
      actions.appendChild(dlLink)
    }
    card.appendChild(actions)
    el.orderVideosList.appendChild(card)
  }
}

async function fetchConfig() {
  try {
    const res = await fetch('/api/config')
    const cfg = await res.json()
    state.baseUrl = cfg.baseUrl || 'https://latinaugc.com'
    state.hasEnvKey = Boolean(cfg.hasEnvKey)
    state.keyPrefix = cfg.keyPrefix || null
    state.testOrderId = cfg.testOrderId || null

    el.baseUrlInput.value = state.baseUrl
    renderEnvKeyStatus()

    if (state.testOrderId) {
      recordDiscoveredOrder(state.testOrderId, 'test order', 'Env test order')
      el.orderIdInput.value = state.testOrderId
    }
    renderOrderChips()
  } catch (err) {
    showBanner(el.connectionBanner, `Could not load local server config: ${err.message}`, 'err')
  }
}

async function fetchPurchases({ append = false, cursor = null } = {}) {
  hideBanner(el.purchasesError)
  const params = new URLSearchParams({
    kind: state.purchases.kind,
    limit: String(state.purchases.limit),
  })
  if (cursor) {
    params.set('cursor', cursor)
  }

  let envelope
  try {
    const res = await fetch(`/api/purchases?${params.toString()}`, {
      headers: buildRequestHeaders(),
    })
    envelope = await res.json()
  } catch (err) {
    showBanner(el.purchasesError, `Network error loading purchases: ${err.message}`, 'err')
    return { ok: false, nextCursor: null }
  }
  updateRateLimitUI(envelope.rateLimit)

  state.purchases.lastResponse = envelope.data
  state.purchases.lastStatus = envelope.status
  el.purchasesRawMeta.textContent = `HTTP ${envelope.status}`
  el.purchasesRawJson.textContent = JSON.stringify(envelope.data, null, 2)

  if (!envelope.ok) {
    const msg = formatErrorMessage(envelope.data, envelope.status)
    showBanner(el.purchasesError, msg, envelope.status === 429 ? 'warn' : 'err')
    return { ok: false, nextCursor: null }
  }

  const newItems = Array.isArray(envelope.data?.items) ? envelope.data.items : []
  if (append) {
    const seen = new Set(state.purchases.items.map((x) => x.purchaseId))
    for (const item of newItems) {
      if (!seen.has(item.purchaseId)) {
        state.purchases.items.push(item)
        seen.add(item.purchaseId)
      }
    }
  } else {
    state.purchases.items = newItems
  }

  for (const item of newItems) {
    if (item.orderId) {
      recordDiscoveredOrder(item.orderId, item.orderKind, item.metadata?.productName)
    }
  }
  renderOrderChips()

  state.purchases.nextCursor = envelope.data?.nextCursor || null
  renderPurchases()
  return { ok: true, nextCursor: state.purchases.nextCursor }
}

async function loadAllPages() {
  el.loadAllBtn.disabled = true
  el.fetchPurchasesBtn.disabled = true
  el.nextPageBtn.disabled = true
  try {
    let cursor = null
    let append = false
    let pages = 0
    while (pages < 25) {
      pages += 1
      const result = await fetchPurchases({ append, cursor })
      if (!result.ok || !result.nextCursor) {
        break
      }
      append = true
      cursor = result.nextCursor
    }
  } finally {
    el.loadAllBtn.disabled = false
    el.fetchPurchasesBtn.disabled = false
    el.nextPageBtn.disabled = !state.purchases.nextCursor
  }
}

async function fetchOrder(orderId) {
  const trimmed = (orderId || el.orderIdInput.value).trim()
  if (!trimmed) {
    showBanner(el.orderError, 'Enter an order UUID first.', 'warn')
    return
  }

  hideBanner(el.orderError)
  el.fetchOrderBtn.disabled = true
  try {
    const res = await fetch(`/api/orders/${encodeURIComponent(trimmed)}/videos`, {
      headers: buildRequestHeaders(),
    })
    const envelope = await res.json()
    updateRateLimitUI(envelope.rateLimit)

    state.order.lastResponse = envelope.data
    state.order.lastStatus = envelope.status
    state.order.lastOrderId = trimmed

    if (!envelope.ok) {
      el.orderSummaryCard.classList.add('hidden')
      el.orderCurlBox.classList.add('hidden')
      el.orderRawMeta.textContent = `HTTP ${envelope.status}`
      el.orderRawJson.textContent = JSON.stringify(envelope.data, null, 2)
      showBanner(
        el.orderError,
        formatErrorMessage(envelope.data, envelope.status),
        envelope.status === 429 ? 'warn' : 'err'
      )
      el.orderVideosList.textContent = ''
      return
    }

    recordDiscoveredOrder(trimmed, envelope.data?.orderKind, envelope.data?.productName)
    renderOrderChips()
    renderOrderView(trimmed, envelope.data, envelope.status)
  } catch (err) {
    showBanner(el.orderError, `Network error loading order: ${err.message}`, 'err')
  } finally {
    el.fetchOrderBtn.disabled = false
  }
}

async function fetchSpec() {
  hideBanner(el.docsError)
  el.specContent.textContent = 'Loading specification...'
  const query = state.spec.format === 'markdown' ? '?format=markdown' : ''
  try {
    const res = await fetch(`/api/openapi${query}`, {
      headers: buildRequestHeaders(),
    })
    const text = await res.text()
    if (!res.ok) {
      let msg = text
      try {
        const parsed = JSON.parse(text)
        msg = parsed?.data?.error?.message || parsed?.error?.message || text
      } catch {
        // Keep raw text when error body is not JSON
      }
      showBanner(el.docsError, `Failed to load OpenAPI spec (HTTP ${res.status}): ${msg}`, 'err')
      el.specContent.textContent = text
      return
    }

    if (state.spec.format === 'json') {
      try {
        state.spec.content = JSON.stringify(JSON.parse(text), null, 2)
      } catch {
        state.spec.content = text
      }
    } else {
      state.spec.content = text
    }
    state.spec.loaded = true
    el.specContent.textContent = state.spec.content
  } catch (err) {
    showBanner(el.docsError, `Network error loading spec: ${err.message}`, 'err')
    el.specContent.textContent = ''
  }
}

async function pingAuth() {
  hideBanner(el.connectionBanner)
  el.pingBtn.disabled = true
  try {
    const res = await fetch('/api/purchases?kind=all&limit=1', {
      headers: buildRequestHeaders(),
    })
    const envelope = await res.json()
    updateRateLimitUI(envelope.rateLimit)

    if (envelope.ok) {
      const count = Array.isArray(envelope.data?.items) ? envelope.data.items.length : 0
      const hasMore = Boolean(envelope.data?.nextCursor)
      showBanner(
        el.connectionBanner,
        `Authenticated against ${el.baseUrlInput.value.trim()} (sample returned ${count} item${count === 1 ? '' : 's'}${hasMore ? ', more available' : ''}).`,
        'ok'
      )
    } else {
      showBanner(
        el.connectionBanner,
        formatErrorMessage(envelope.data, envelope.status),
        envelope.status === 429 ? 'warn' : 'err'
      )
    }
  } catch (err) {
    showBanner(el.connectionBanner, `Ping failed: ${err.message}`, 'err')
  } finally {
    el.pingBtn.disabled = false
  }
}

async function copyText(text, buttonEl, defaultLabel) {
  try {
    await navigator.clipboard.writeText(text)
    buttonEl.textContent = 'Copied'
    setTimeout(() => {
      buttonEl.textContent = defaultLabel
    }, 1500)
  } catch {
    buttonEl.textContent = 'Copy failed'
    setTimeout(() => {
      buttonEl.textContent = defaultLabel
    }, 1500)
  }
}

function resetEnvironmentState() {
  state.spec.loaded = false
  state.purchases.items = []
  state.purchases.nextCursor = null
  state.purchases.lastResponse = null
  state.purchases.lastStatus = null
  state.discoveredOrderIds.clear()
  if (state.testOrderId && currentBaseUrl() === state.baseUrl) {
    state.discoveredOrderIds.set(state.testOrderId, {
      label: 'Configured LATINAUGC_TEST_ORDER_ID',
      orderKind: null,
    })
  }
  state.order.lastResponse = null
  state.order.lastStatus = null
  state.order.lastOrderId = ''

  el.nextPageBtn.disabled = true
  el.purchasesRawMeta.textContent = 'No response yet'
  el.purchasesRawJson.textContent = ''
  el.orderSummaryCard.classList.add('hidden')
  el.orderCurlBox.classList.add('hidden')
  el.orderVideosList.textContent = ''
  el.orderRawMeta.textContent = 'No response yet'
  el.orderRawJson.textContent = ''

  renderOrderChips()
  renderPurchases()
}

function wireEvents() {
  el.presetProdBtn.addEventListener('click', () => {
    el.baseUrlInput.value = state.baseUrl || 'https://latinaugc.com'
    resetEnvironmentState()
  })
  el.baseUrlInput.addEventListener('change', () => {
    resetEnvironmentState()
  })

  el.sessionKeyInput.addEventListener('input', () => {
    state.sessionKey = el.sessionKeyInput.value
    renderEnvKeyStatus()
  })
  el.clearKeyBtn.addEventListener('click', () => {
    el.sessionKeyInput.value = ''
    state.sessionKey = ''
    renderEnvKeyStatus()
  })
  el.pingBtn.addEventListener('click', pingAuth)

  for (const tab of el.tabs) {
    tab.addEventListener('click', () => switchTab(tab.dataset.tab))
  }

  for (const pill of el.kindPills) {
    pill.addEventListener('click', () => {
      state.purchases.kind = pill.dataset.kind
      state.purchases.nextCursor = null
      el.nextPageBtn.disabled = true
      for (const p of el.kindPills) {
        p.classList.toggle('active', p === pill)
      }
    })
  }

  el.limitSelect.addEventListener('change', () => {
    state.purchases.limit = Number(el.limitSelect.value) || 50
    state.purchases.nextCursor = null
    el.nextPageBtn.disabled = true
  })

  el.fetchPurchasesBtn.addEventListener('click', () => fetchPurchases({ append: false, cursor: null }))
  el.nextPageBtn.addEventListener('click', () => {
    if (state.purchases.nextCursor) {
      fetchPurchases({ append: true, cursor: state.purchases.nextCursor })
    }
  })
  el.loadAllBtn.addEventListener('click', loadAllPages)

  el.searchPurchasesInput.addEventListener('input', () => {
    state.purchases.search = el.searchPurchasesInput.value
    renderPurchases()
  })

  el.copyPurchasesRawBtn.addEventListener('click', () =>
    copyText(el.purchasesRawJson.textContent, el.copyPurchasesRawBtn, 'Copy JSON')
  )

  el.fetchOrderBtn.addEventListener('click', () => fetchOrder(el.orderIdInput.value))
  el.orderIdInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      fetchOrder(el.orderIdInput.value)
    }
  })
  el.copyOrderCurlBtn.addEventListener('click', () =>
    copyText(el.orderCurlCode.textContent, el.copyOrderCurlBtn, 'Copy cURL')
  )
  el.copyOrderRawBtn.addEventListener('click', () =>
    copyText(el.orderRawJson.textContent, el.copyOrderRawBtn, 'Copy JSON')
  )

  for (const pill of el.specPills) {
    pill.addEventListener('click', () => {
      state.spec.format = pill.dataset.spec
      for (const p of el.specPills) {
        p.classList.toggle('active', p === pill)
      }
      fetchSpec()
    })
  }
  el.fetchSpecBtn.addEventListener('click', fetchSpec)
  el.copySpecBtn.addEventListener('click', () =>
    copyText(state.spec.content, el.copySpecBtn, 'Copy')
  )
  el.downloadSpecBtn.addEventListener('click', () => {
    if (!state.spec.content) return
    const isMd = state.spec.format === 'markdown'
    const blob = new Blob([state.spec.content], {
      type: isMd ? 'text/markdown;charset=utf-8' : 'application/json;charset=utf-8',
    })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = isMd ? 'latinaugc-agent-api.md' : 'latinaugc-agent-api.openapi.json'
    document.body.appendChild(a)
    a.click()
    a.remove()
    URL.revokeObjectURL(url)
  })

  el.closeModalBtn.addEventListener('click', closeVideoModal)
  el.videoModal.addEventListener('click', (event) => {
    if (event.target === el.videoModal) {
      closeVideoModal()
    }
  })
  el.videoModal.addEventListener('cancel', () => {
    el.modalVideo.pause()
    el.modalVideo.removeAttribute('src')
    el.modalVideo.load()
  })
}

wireEvents()
fetchConfig()
