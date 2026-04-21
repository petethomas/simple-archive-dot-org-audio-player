const EXTENSION_ROOT_ID = 'archive-direct-player-root'
const STORAGE_KEY = 'archiveDirectPlayerState'
const RETRY_LIMIT = 2
const MAX_BOOT_ATTEMPTS = 30
const BOOT_INTERVAL_MS = 500

function log(...args) {
  console.debug('[Archive Direct Player]', ...args)
}

function normalizeUrl(url) {
  try {
    return new URL(url, location.href).href
  } catch {
    return null
  }
}

function decodeMaybe(text) {
  try {
    return decodeURIComponent(text)
  } catch {
    return text
  }
}

function titleFromUrl(url) {
  try {
    const u = new URL(url)
    const file = u.pathname.split('/').pop() || 'Track'
    return decodeMaybe(file).replace(/\.mp3$/i, '')
  } catch {
    return 'Track'
  }
}

function getIdentifier() {
  const parts = location.pathname.split('/').filter(Boolean)
  const idx = parts.indexOf('details')
  return idx >= 0 ? (parts[idx + 1] || location.pathname) : location.pathname
}

function pathLooksLikeArchiveDownloadMp3(url) {
  try {
    const u = new URL(url, location.href)
    return /\.mp3$/i.test(u.pathname) && /\/download\//i.test(u.pathname)
  } catch {
    return false
  }
}

function isTrackUrlForCurrentItem(url) {
  try {
    const u = new URL(url, location.href)
    const id = getIdentifier()
    return pathLooksLikeArchiveDownloadMp3(u.href) && u.pathname.toLowerCase().includes(`/${id.toLowerCase()}/`)
  } catch {
    return false
  }
}

function cleanTrackTitle(text, url) {
  const raw = (text || '').replace(/\s+/g, ' ').trim()
  if (!raw) return titleFromUrl(url)
  if (/\b(download|share to|flag|misleading|misinformation|graphic violence|hate speech|explicit sexual content|marketing\/phishing\/advertising)\b/i.test(raw)) {
    return titleFromUrl(url)
  }
  if (raw.length > 140) return titleFromUrl(url)
  return raw.replace(/\.mp3$/i, '')
}

function uniqueByUrl(items) {
  const seen = new Set()
  const out = []
  for (const item of items) {
    if (!item?.url || seen.has(item.url)) continue
    seen.add(item.url)
    out.push(item)
  }
  return out
}

function naturalTrackSort(a, b) {
  return a.title.localeCompare(b.title, undefined, { numeric: true, sensitivity: 'base' })
}

function collectFromAnchors() {
  const items = []
  const anchors = [...document.querySelectorAll('a[href]')]
  for (const a of anchors) {
    const href = normalizeUrl(a.getAttribute('href'))
    if (!href || !isTrackUrlForCurrentItem(href)) continue

    const inUsefulRegion = Boolean(a.closest('#theatre-ia, #theatre-ia-wrap, .download-directory-listing, .item-download-options, .jwplaylist, .playlist-tracks, .track-list, .download-options'))
    const text = (a.textContent || '').trim()
    const filenameLikeText = /\.mp3$/i.test(text)

    if (!inUsefulRegion && !filenameLikeText) continue

    items.push({
      url: href,
      title: cleanTrackTitle(text, href),
      source: 'anchor'
    })
  }
  return items
}

function collectFromMetadataScripts() {
  const items = []
  const scripts = [...document.querySelectorAll('script')]
  for (const script of scripts) {
    const text = script.textContent || ''
    if (!text || !text.includes('.mp3')) continue

    const regex = /https?:\/\/[^"' \t\r\n<>()]+?\.mp3(?:\?[^"' \t\r\n<>()]*)?|\/download\/[^"' \t\r\n<>()]+?\.mp3(?:\?[^"' \t\r\n<>()]*)?/gi
    const matches = text.match(regex) || []
    for (const raw of matches) {
      const cleaned = raw.replace(/\\\//g, '/')
      const href = normalizeUrl(cleaned)
      if (!href || !isTrackUrlForCurrentItem(href)) continue
      items.push({
        url: href,
        title: titleFromUrl(href),
        source: 'script'
      })
    }
  }
  return items
}

function collectFromDownloadTiles() {
  const items = []
  const nodes = [...document.querySelectorAll('[data-original-title][href], .download-pill a[href], .download-options a[href], .item-download-options a[href]')]
  for (const node of nodes) {
    const href = normalizeUrl(node.getAttribute('href'))
    if (!href || !isTrackUrlForCurrentItem(href)) continue
    const label = node.getAttribute('data-original-title') || node.textContent || ''
    items.push({
      url: href,
      title: cleanTrackTitle(label, href),
      source: 'download-ui'
    })
  }
  return items
}

function collectTracks() {
  const candidates = [
    ...collectFromAnchors(),
    ...collectFromMetadataScripts(),
    ...collectFromDownloadTiles()
  ]

  return uniqueByUrl(candidates)
    .map(item => ({ ...item, title: (item.title || titleFromUrl(item.url)).trim() }))
    .sort(naturalTrackSort)
}

function findNativeArtwork() {
  const selectors = [
    '#theatre-ia img',
    '#theatre-ia-wrap img',
    '.item-image img',
    '.audio-image img'
  ]

  for (const selector of selectors) {
    for (const img of document.querySelectorAll(selector)) {
      const src = normalizeUrl(img.currentSrc || img.src || img.getAttribute('src'))
      if (!src) continue
      if (/audio_itemimage|tile_audio|iconochive-audio|\.svg($|\?)/i.test(src)) continue
      if ((img.naturalWidth && img.naturalWidth < 120) || (img.naturalHeight && img.naturalHeight < 120)) continue
      return {
        src,
        alt: (img.getAttribute('alt') || document.title || 'Item artwork').trim()
      }
    }
  }

  return null
}

function collapseNativePlayerContainer() {
  for (const el of document.querySelectorAll('#theatre-ia-wrap, #theatre-ia')) {
    el.classList.add('adp-collapsed-native')
    el.setAttribute('aria-hidden', 'true')
  }
}

function findMountTarget() {
  return (
    document.querySelector('#theatre-ia-wrap')?.parentElement ||
    document.querySelector('.container-ia') ||
    document.querySelector('#maincontent') ||
    document.body
  )
}

function storageApi() {
  return globalThis.browser?.storage?.local || globalThis.chrome?.storage?.local || null
}

function loadState() {
  const api = storageApi()
  if (!api) return Promise.resolve({})

  try {
    const maybePromise = api.get(STORAGE_KEY)
    if (maybePromise && typeof maybePromise.then === 'function') {
      return maybePromise.then(result => result?.[STORAGE_KEY] || {})
    }
  } catch {}

  return new Promise(resolve => {
    api.get([STORAGE_KEY], result => resolve(result?.[STORAGE_KEY] || {}))
  })
}

function saveState(state) {
  const api = storageApi()
  if (!api) return
  try {
    api.set({ [STORAGE_KEY]: state })
  } catch (err) {
    log('saveState failed', err)
  }
}

function formatTime(seconds) {
  if (!Number.isFinite(seconds)) return '--:--'
  const s = Math.max(0, Math.floor(seconds))
  const hrs = Math.floor(s / 3600)
  const mins = Math.floor((s % 3600) / 60)
  const secs = s % 60
  if (hrs > 0) return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
  return `${mins}:${String(secs).padStart(2, '0')}`
}

function createPlayer(tracks, artwork) {
  const root = document.createElement('section')
  root.id = EXTENSION_ROOT_ID
  root.className = 'adp-root'

  const artworkHtml = artwork
    ? `<div class="adp-artwork-wrap"><img class="adp-artwork" src="${artwork.src}" alt="${artwork.alt.replace(/"/g, '&quot;')}"></div>`
    : ''

  root.innerHTML = `
    <div class="adp-header">
      <div>
        <h2>Direct MP3 Player</h2>
        <p>Bypasses the page player and plays MP3 files directly.</p>
      </div>
      <button type="button" class="adp-collapse">Hide playlist</button>
    </div>
    <div class="adp-layout">
      ${artworkHtml}
      <div class="adp-main">
        <div class="adp-body">
          <audio class="adp-audio" controls preload="metadata"></audio>
          <div class="adp-status-row">
            <span class="adp-status">Ready</span>
            <span class="adp-time">--:-- / --:--</span>
          </div>
          <div class="adp-controls">
            <button type="button" class="adp-prev">Prev</button>
            <button type="button" class="adp-next">Next</button>
            <label class="adp-autoplay"><input type="checkbox" class="adp-autonext" checked> Auto-next</label>
          </div>
          <ol class="adp-playlist"></ol>
        </div>
      </div>
    </div>
  `

  const audio = root.querySelector('.adp-audio')
  const status = root.querySelector('.adp-status')
  const timeEl = root.querySelector('.adp-time')
  const list = root.querySelector('.adp-playlist')
  const collapseBtn = root.querySelector('.adp-collapse')
  const body = root.querySelector('.adp-body')
  const autoNextBox = root.querySelector('.adp-autonext')
  const itemId = getIdentifier()

  let currentIndex = 0
  let retryCount = 0
  let desiredAutoplay = false

  tracks.forEach((track, index) => {
    const li = document.createElement('li')
    li.className = 'adp-track'
    li.dataset.index = String(index)
    li.innerHTML = `
      <button type="button" class="adp-track-button">
        <span class="adp-track-index">${index + 1}.</span>
        <span class="adp-track-title"></span>
      </button>
    `
    li.querySelector('.adp-track-title').textContent = track.title
    li.querySelector('button').addEventListener('click', () => loadTrack(index, true))
    list.appendChild(li)
  })

  function renderActive() {
    for (const el of list.querySelectorAll('.adp-track')) {
      el.classList.toggle('is-active', Number(el.dataset.index) === currentIndex)
    }
  }

  function persist() {
    saveState({
      [itemId]: {
        index: currentIndex,
        currentTime: Number.isFinite(audio.currentTime) ? audio.currentTime : 0,
        paused: audio.paused,
        autoNext: autoNextBox.checked,
        src: audio.currentSrc || tracks[currentIndex]?.url || null,
        savedAt: Date.now()
      }
    })
  }

  function setStatus(text) {
    status.textContent = text
  }

  function loadTrack(index, autoplay = false, startTime = 0) {
    currentIndex = ((index % tracks.length) + tracks.length) % tracks.length
    retryCount = 0
    desiredAutoplay = autoplay
    const track = tracks[currentIndex]
    audio.src = track.url
    audio.load()
    renderActive()
    setStatus(`Loading: ${track.title}`)
    persist()

    const seekOnLoad = () => {
      if (startTime > 0 && Number.isFinite(audio.duration) && startTime < audio.duration) {
        audio.currentTime = startTime
      }
      audio.removeEventListener('loadedmetadata', seekOnLoad)
    }

    audio.addEventListener('loadedmetadata', seekOnLoad)

    if (autoplay) {
      audio.play().catch(err => {
        log('play() failed', err)
        setStatus(`Playback blocked or failed: ${track.title}`)
      })
    }
  }

  function nextTrack(autoplay = true) {
    loadTrack(currentIndex + 1, autoplay)
  }

  function prevTrack(autoplay = true) {
    loadTrack(currentIndex - 1, autoplay)
  }

  root.querySelector('.adp-next').addEventListener('click', () => nextTrack(true))
  root.querySelector('.adp-prev').addEventListener('click', () => prevTrack(true))
  collapseBtn.addEventListener('click', () => {
    body.hidden = !body.hidden
    collapseBtn.textContent = body.hidden ? 'Show playlist' : 'Hide playlist'
  })

  audio.addEventListener('playing', () => {
    setStatus(`Playing: ${tracks[currentIndex]?.title || 'Track'}`)
    persist()
  })

  audio.addEventListener('pause', () => {
    if (!audio.ended) {
      setStatus(`Paused: ${tracks[currentIndex]?.title || 'Track'}`)
      persist()
    }
  })

  audio.addEventListener('timeupdate', () => {
    timeEl.textContent = `${formatTime(audio.currentTime)} / ${formatTime(audio.duration)}`
    persist()
  })

  audio.addEventListener('ended', () => {
    setStatus(`Ended: ${tracks[currentIndex]?.title || 'Track'}`)
    persist()
    if (autoNextBox.checked && currentIndex < tracks.length - 1) {
      nextTrack(true)
    }
  })

  audio.addEventListener('error', () => {
    const track = tracks[currentIndex]
    const mediaError = audio.error
    const code = mediaError?.code || 'unknown'
    if (retryCount < RETRY_LIMIT) {
      retryCount += 1
      setStatus(`Retry ${retryCount}/${RETRY_LIMIT}: ${track.title}`)
      const resumeTime = Number.isFinite(audio.currentTime) ? audio.currentTime : 0
      setTimeout(() => loadTrack(currentIndex, desiredAutoplay, resumeTime), 750 * retryCount)
      return
    }

    setStatus(`Failed (${code}), skipping: ${track.title}`)
    persist()
    if (autoNextBox.checked && currentIndex < tracks.length - 1) {
      setTimeout(() => nextTrack(true), 300)
    }
  })

  loadState().then(allState => {
    const saved = allState?.[itemId]
    if (saved?.autoNext === false) autoNextBox.checked = false

    if (saved?.src) {
      const idx = tracks.findIndex(t => t.url === saved.src)
      if (idx >= 0) {
        loadTrack(idx, !saved.paused, saved.currentTime || 0)
        return
      }
    }

    if (Number.isInteger(saved?.index) && saved.index >= 0 && saved.index < tracks.length) {
      loadTrack(saved.index, !saved.paused, saved.currentTime || 0)
      return
    }

    loadTrack(0, false, 0)
  }).catch(err => {
    log('loadState failed', err)
    loadTrack(0, false, 0)
  })

  return root
}

function insertStatusNotice(message) {
  let root = document.getElementById(EXTENSION_ROOT_ID)
  if (!root) {
    root = document.createElement('section')
    root.id = EXTENSION_ROOT_ID
    root.className = 'adp-root'
    findMountTarget().prepend(root)
  }
  root.innerHTML = `
    <div class="adp-header">
      <div>
        <h2>Direct MP3 Player</h2>
        <p>${message}</p>
      </div>
    </div>
  `
}

function tryBoot() {
  if (document.getElementById(EXTENSION_ROOT_ID)?.dataset.ready === '1') return true
  const tracks = collectTracks()
  if (!tracks.length) return false

  const artwork = findNativeArtwork()
  const player = createPlayer(tracks, artwork)
  player.dataset.ready = '1'
  findMountTarget().prepend(player)
  collapseNativePlayerContainer()
  log(`Loaded ${tracks.length} tracks`)
  return true
}

function bootWithRetries() {
  let attempts = 0

  const tick = () => {
    attempts += 1
    try {
      if (tryBoot()) return
      if (attempts >= MAX_BOOT_ATTEMPTS) {
        insertStatusNotice('No MP3 links were found on this page.')
        log('No tracks found after retry window')
        return
      }
    } catch (err) {
      insertStatusNotice(`Extension error: ${err?.message || err}`)
      console.error('[Archive Direct Player] boot failed', err)
      return
    }
    setTimeout(tick, BOOT_INTERVAL_MS)
  }

  tick()
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bootWithRetries, { once: true })
} else {
  bootWithRetries()
}
