'use strict';

const WALKING_SPEED_MPS = 1.0;
const RADIUS_METERS = 1000;
const REFRESH_MS = 45_000;
const STALE_MS = 120_000;
const MAX_SEARCH_HISTORY = 5;
const MAX_ADDRESS_SUGGESTIONS = 5;

const $ = (selector) => document.querySelector(selector);
const els = {
  clockTime: $('#clock-time'), clockDate: $('#clock-date'), modePill: $('#mode-pill'),
  search: $('#address-search'), searchResults: $('#search-results'), searchFeedback: $('#search-feedback'),
  locationButton: $('#current-location'), quickChips: $('#quick-chips'), recent: $('#recent-searches'),
  mapCanvas: $('#map-canvas'), mapFallback: $('#map-fallback'), mapMeta: $('#map-meta'), mapLocation: $('#map-location-label'),
  mapCenter: $('#map-center'), selectionCaption: $('#selection-caption'), clearSelection: $('#clear-selection'),
  stopCount: $('#stop-count'), stopsList: $('#stops-list'), empty: $('#empty-state'), resultsFoot: $('#results-foot'), refreshLabel: $('#refresh-label'),
  sortToggle: $('#sort-toggle'), recommendation: $('#recommendation'), recommendationTitle: $('#recommend-title'), recommendationCopy: $('#recommend-copy'),
  detailPanel: $('#detail-panel'), detailTitle: $('#detail-title'), detailMeta: $('#detail-meta'), detailArrivals: $('#detail-arrivals'), detailClose: $('#detail-close'), toast: $('#toast')
};

const state = {
  config: null, map: null, mapReady: false, mapLoadFailed: false, kakaoCenterMarker: null, kakaoCircle: null, kakaoStopMarkers: [],
  selected: null, stops: [], sortBy: 'walk', arrivals: new Map(), walkRoutes: new Map(), selectedStopId: null,
  searchTimer: null, searchAbort: null, activeSearchIndex: -1, refreshTimer: null, toastTimer: null, sdkLoading: false,
  locationToken: 0, pendingLocationToken: 0
};

function updateClock() {
  const now = new Date();
  const date = new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', year: 'numeric', month: 'long', day: 'numeric', weekday: 'long' }).format(now);
  const time = new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).format(now);
  els.clockTime.textContent = time;
  els.clockDate.textContent = date;
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
}

function showToast(message) {
  els.toast.textContent = message;
  els.toast.classList.add('visible');
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => els.toast.classList.remove('visible'), 3200);
}

function parseKstTime(value) {
  if (!value) return null;
  if (typeof value === 'number') return value;
  let text = String(value).trim().replace(/\.(?=\s|$)/, '');
  if (!text.includes('T')) text = text.replace(' ', 'T');
  if (!/(Z|[+-]\d{2}:?\d{2})$/i.test(text)) text += '+09:00';
  const parsed = Date.parse(text);
  return Number.isFinite(parsed) ? parsed : null;
}

function kstClockAfter(minutes) {
  const date = new Date(Date.now() + minutes * 60_000);
  return new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(date);
}

function formatMeters(meters) {
  if (!Number.isFinite(Number(meters))) return '거리 확인 중';
  const value = Number(meters);
  return value < 1000 ? `${Math.round(value)}m` : `${(value / 1000).toFixed(value >= 9500 ? 0 : 1)}km`;
}

function estimateWalkSeconds(stop) {
  const route = state.walkRoutes.get(stop.stopId);
  const distance = route?.available ? route.distanceMeters : stop.distanceMeters;
  return Math.max(0, Math.ceil(distance / WALKING_SPEED_MPS));
}

function walkMinutes(seconds) {
  return Math.max(1, Math.ceil(seconds / 60));
}

function formatWalkTime(seconds) {
  return seconds < 60 ? '약 1분' : `${Math.ceil(seconds / 60)}분`;
}

function updateModePill() {
  const isDemo = state.config?.demoMode;
  els.modePill.classList.toggle('mode-demo', Boolean(isDemo));
  els.modePill.classList.toggle('mode-live', state.config && !isDemo);
  els.modePill.querySelector('span').textContent = !state.config ? '연결 확인 중' : isDemo ? '시연 모드' : '실시간 모드';
}

async function requestJson(url, options = {}) {
  const response = await fetch(url, { ...options, headers: { Accept: 'application/json', ...(options.headers || {}) } });
  let payload;
  try { payload = await response.json(); } catch { payload = {}; }
  if (!response.ok) throw new Error(payload.error || `요청에 실패했습니다 (${response.status})`);
  return payload;
}

async function init() {
  updateClock();
  setInterval(updateClock, 1000);
  try {
    state.config = await requestJson('/api/config');
    updateModePill();
    if (state.config.demoMode) document.body.classList.add('demo-mode');
    if (!state.config.demoMode && !state.config.kakaoJavascriptKey) showToast('카카오 JavaScript 키를 .env에 입력하면 실제 지도를 표시할 수 있습니다.');
    else if (state.config.kakaoJavascriptKey) loadKakaoSdk();
  } catch (error) {
    updateModePill();
    showToast(error.message);
  }
  renderSearchHistory();
  bindEvents();
  state.refreshTimer = setInterval(refreshVisibleArrivals, REFRESH_MS);
}

function loadKakaoSdk() {
  if (!state.config?.kakaoJavascriptKey || state.sdkLoading || window.kakao?.maps) return;
  state.sdkLoading = true;
  const script = document.createElement('script');
  script.src = `https://dapi.kakao.com/v2/maps/sdk.js?appkey=${encodeURIComponent(state.config.kakaoJavascriptKey)}&libraries=services&autoload=false`;
  script.async = true;
  script.onload = () => {
    if (!window.kakao?.maps?.load) {
      state.mapLoadFailed = true;
      state.sdkLoading = false;
      els.mapFallback.hidden = false;
      showToast('카카오 지도 SDK를 사용할 수 없습니다. 키와 웹 도메인 설정을 확인하세요.');
      return;
    }
    window.kakao.maps.load(() => {
    try {
      state.map = new kakao.maps.Map(els.mapCanvas, { center: new kakao.maps.LatLng(36.3505, 127.3848), level: 5 });
      state.mapReady = true;
      els.mapFallback.hidden = true;
      kakao.maps.event.addListener(state.map, 'click', (event) => selectCoordinates(event.latLng.getLat(), event.latLng.getLng(), '지도에서 선택한 위치'));
      drawKakaoMap();
    } catch {
      state.mapLoadFailed = true;
      els.mapFallback.hidden = false;
    }
    });
  };
  script.onerror = () => {
    state.mapLoadFailed = true;
    state.sdkLoading = false;
    els.mapFallback.hidden = false;
    showToast('카카오 지도를 불러오지 못했습니다. 키와 웹 도메인 설정을 확인하세요.');
  };
  document.head.append(script);
}

function bindEvents() {
  els.search.addEventListener('input', onSearchInput);
  els.search.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') closeSearchResults();
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (els.searchResults.hidden) return;
      const options = els.searchResults.querySelectorAll('[role="option"]');
      if (!options.length) return;
      event.preventDefault();
      const direction = event.key === 'ArrowDown' ? 1 : -1;
      const nextIndex = state.activeSearchIndex < 0
        ? (direction > 0 ? 0 : options.length - 1)
        : (state.activeSearchIndex + direction + options.length) % options.length;
      setActiveSearchResult(nextIndex);
    }
    if (event.key === 'Enter') {
      if (els.searchResults.hidden) return;
      const options = els.searchResults.querySelectorAll('[role="option"]');
      const selected = options[state.activeSearchIndex] || options[0];
      if (selected) { event.preventDefault(); selected.click(); }
    }
  });
  document.addEventListener('click', (event) => {
    if (!event.target.closest('.search-panel')) closeSearchResults();
  });
  els.quickChips.addEventListener('click', (event) => {
    const button = event.target.closest('[data-demo-query]');
    if (!button) return;
    els.search.value = button.dataset.demoQuery;
    runAddressSearch(button.dataset.demoQuery, true);
  });
  els.locationButton.addEventListener('click', useCurrentLocation);
  els.mapFallback.addEventListener('click', (event) => {
    if (event.target.closest('.fallback-stop-marker')) return;
    const bounds = els.mapFallback.getBoundingClientRect();
    const center = state.selected || { x: 127.3848, y: 36.3505 };
    const dx = (event.clientX - bounds.left) / bounds.width - 0.5;
    const dy = (event.clientY - bounds.top) / bounds.height - 0.5;
    selectCoordinates(center.y - dy * 0.026, center.x + dx * 0.033, '지도에서 선택한 위치');
  });
  els.mapFallback.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      const center = state.selected || { x: 127.3848, y: 36.3505 };
      selectCoordinates(center.y, center.x, '지도에서 선택한 위치');
    }
  });
  els.mapCenter.addEventListener('click', () => {
    if (!state.selected) return;
    if (state.mapReady) state.map.setCenter(new kakao.maps.LatLng(state.selected.y, state.selected.x));
    drawKakaoMap();
  });
  els.clearSelection.addEventListener('click', clearSelection);
  els.sortToggle.addEventListener('click', toggleSort);
  els.stopsList.addEventListener('click', (event) => {
    const button = event.target.closest('[data-stop-id]');
    if (button) openStopDetail(button.dataset.stopId);
  });
  els.detailClose.addEventListener('click', closeStopDetail);
  if ('IntersectionObserver' in window) {
    const observer = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting) return;
        const stop = state.stops.find((item) => item.stopId === entry.target.dataset.stopId);
        if (stop) enrichStop(stop);
      });
    }, { root: els.stopsList, rootMargin: '160px 0px', threshold: 0.01 });
    state.cardObserver = observer;
  }
}

function onSearchInput() {
  const query = els.search.value.trim();
  clearTimeout(state.searchTimer);
  state.searchAbort?.abort();
  state.activeSearchIndex = -1;
  if (query.length < 2) {
    closeSearchResults();
    els.searchFeedback.textContent = '';
    return;
  }
  state.searchTimer = setTimeout(() => runAddressSearch(query, false), 260);
}

async function runAddressSearch(query, quick = false) {
  if (state.searchAbort) state.searchAbort.abort();
  state.searchAbort = new AbortController();
  els.searchFeedback.textContent = '주소를 찾고 있어요…';
  try {
    const payload = await requestJson(`/api/address?q=${encodeURIComponent(query)}`, { signal: state.searchAbort.signal });
    showSearchResults(payload.documents || []);
    els.searchFeedback.textContent = payload.documents?.length ? '' : '대전광역시 동구·중구·서구·유성구·대덕구에서 주소를 찾아보세요.';
    if (quick && payload.documents?.length) chooseAddress(payload.documents[0]);
  } catch (error) {
    if (error.name === 'AbortError') return;
    closeSearchResults();
    els.searchFeedback.textContent = error.message;
  }
}

function showSearchResults(documents) {
  const suggestions = documents.slice(0, MAX_ADDRESS_SUGGESTIONS);
  if (!suggestions.length) { closeSearchResults(); return; }
  state.activeSearchIndex = -1;
  els.searchResults.innerHTML = suggestions.map((doc, index) => `<button class="search-result" id="address-suggestion-${index}" type="button" role="option" aria-selected="false" data-result-index="${index}"><span class="result-pin">⌖</span><span class="result-copy"><strong>${escapeHtml(doc.address_name)}</strong><small>${escapeHtml(doc.district || '대전광역시')} · ${doc.demo ? '시연 주소' : '추천 주소'}</small></span><span class="result-arrow">↗</span></button>`).join('');
  els.searchResults.hidden = false;
  els.search.setAttribute('aria-expanded', 'true');
  els.search.removeAttribute('aria-activedescendant');
  els.searchResults.querySelectorAll('[data-result-index]').forEach((button, index) => button.addEventListener('click', () => chooseAddress(suggestions[index])));
}

function setActiveSearchResult(index) {
  const options = [...els.searchResults.querySelectorAll('[role="option"]')];
  if (!options.length) return;
  state.activeSearchIndex = index;
  options.forEach((option, optionIndex) => {
    const active = optionIndex === index;
    option.classList.toggle('active', active);
    option.setAttribute('aria-selected', String(active));
  });
  const activeOption = options[index];
  els.search.setAttribute('aria-activedescendant', activeOption.id);
  activeOption.scrollIntoView({ block: 'nearest' });
}

function closeSearchResults() {
  els.searchResults.hidden = true;
  els.search.setAttribute('aria-expanded', 'false');
  els.search.removeAttribute('aria-activedescendant');
  state.activeSearchIndex = -1;
}

async function chooseAddress(doc) {
  closeSearchResults();
  els.search.value = doc.address_name;
  await setLocation({ x: Number(doc.x), y: Number(doc.y), label: doc.address_name, district: doc.district, demo: Boolean(doc.demo), kind: 'address' });
  saveSearch(doc.address_name);
}

async function selectCoordinates(lat, lng, label) {
  const requestToken = ++state.pendingLocationToken;
  try {
    const region = await requestJson(`/api/region?lat=${encodeURIComponent(lat)}&lng=${encodeURIComponent(lng)}`);
    if (requestToken !== state.pendingLocationToken) return;
    const name = region.address || `${region.district || '대전광역시'} · 지도 선택 위치`;
    await setLocation({ x: lng, y: lat, label: name, district: region.district, demo: region.demo, kind: 'map' });
  } catch (error) {
    if (requestToken !== state.pendingLocationToken) return;
    showToast(error.message || `${label}은(는) 대전광역시 범위 밖입니다.`);
  }
}

async function useCurrentLocation() {
  if (!navigator.geolocation) { showToast('이 브라우저에서는 현재 위치를 사용할 수 없습니다.'); return; }
  const requestToken = ++state.pendingLocationToken;
  els.locationButton.disabled = true;
  els.locationButton.classList.add('loading');
  navigator.geolocation.getCurrentPosition(async (position) => {
    try {
      const { latitude, longitude } = position.coords;
      const region = await requestJson(`/api/region?lat=${encodeURIComponent(latitude)}&lng=${encodeURIComponent(longitude)}`);
      if (requestToken !== state.pendingLocationToken) return;
      await setLocation({ x: longitude, y: latitude, label: region.address || `${region.district} · 현재 위치`, district: region.district, demo: region.demo, kind: 'current' });
    } catch (error) { if (requestToken === state.pendingLocationToken) showToast(error.message); }
    finally { els.locationButton.disabled = false; els.locationButton.classList.remove('loading'); }
  }, (error) => {
    if (requestToken === state.pendingLocationToken) {
      els.locationButton.disabled = false;
      els.locationButton.classList.remove('loading');
      showToast(error.code === 1 ? '현재 위치 권한을 허용해 주세요.' : '현재 위치를 확인할 수 없습니다.');
    }
  }, { enableHighAccuracy: true, timeout: 12000, maximumAge: 30_000 });
}

async function setLocation(location) {
  if (!Number.isFinite(location.x) || !Number.isFinite(location.y)) { showToast('위치 좌표를 확인할 수 없습니다.'); return; }
  state.pendingLocationToken += 1;
  const locationToken = ++state.locationToken;
  els.locationButton.disabled = false;
  els.locationButton.classList.remove('loading');
  state.selected = location;
  state.stops = [];
  state.arrivals.clear();
  state.walkRoutes.clear();
  state.selectedStopId = null;
  closeStopDetail();
  els.selectionCaption.textContent = location.label;
  els.mapLocation.textContent = location.district || '대전광역시';
  els.mapMeta.textContent = location.district ? `${location.district} · 반경 1km` : '대전광역시 · 반경 1km';
  els.clearSelection.hidden = false;
  els.stopCount.textContent = '…';
  els.recommendation.hidden = true;
  els.resultsFoot.hidden = false;
  els.empty.hidden = true;
  els.stopsList.innerHTML = `<div class="loading-state"><span class="loader"></span><strong>주변 정류장을 찾고 있어요</strong><p>선택한 위치에서 반경 1km를 살펴봅니다.</p></div>`;
  if (state.mapReady) {
    state.map.setCenter(new kakao.maps.LatLng(location.y, location.x));
    state.map.setLevel(5);
  }
  drawKakaoMap();
  drawFallbackMap();
  await loadNearbyStops(locationToken);
}

async function loadNearbyStops(locationToken = state.locationToken) {
  if (!state.selected) return;
  try {
    const query = new URLSearchParams({ lat: String(state.selected.y), lng: String(state.selected.x), radius: String(RADIUS_METERS) });
    const payload = await requestJson(`/api/stops?${query}`);
    if (locationToken !== state.locationToken) return;
    state.stops = payload.stops || [];
    els.stopCount.textContent = String(state.stops.length);
    if (state.stops.length) {
      renderStops();
      els.resultsFoot.hidden = false;
      els.refreshLabel.textContent = `표시 중인 정류장 도착 정보는 45초마다 갱신 · 반경 ${formatMeters(payload.radiusMeters || RADIUS_METERS)}`;
    } else {
      els.stopsList.innerHTML = `<div class="empty-state compact-empty"><span class="empty-illustration"><span>⌖</span><i></i><i></i><i></i></span><strong>반경 1km 안에 정류장이 없어요</strong><p>지도를 조금 옮겨 다른 위치를 살펴보세요.</p></div>`;
      els.resultsFoot.hidden = true;
      els.recommendation.hidden = true;
    }
    drawKakaoMap();
    drawFallbackMap();
  } catch (error) {
    if (locationToken !== state.locationToken) return;
    els.stopCount.textContent = '—';
    els.stopsList.innerHTML = `<div class="error-state"><span>!</span><strong>정류장을 불러오지 못했어요</strong><p>${escapeHtml(error.message)}</p><small>${state.config?.demoMode ? '시연 위치를 다시 선택해 주세요.' : '정류장 기반정보 CSV와 API 설정을 확인해 주세요.'}</small></div>`;
    els.resultsFoot.hidden = true;
    els.recommendation.hidden = true;
  }
}

function orderedStops() {
  const stops = [...state.stops];
  if (state.sortBy === 'distance') return stops.sort((a, b) => a.distanceMeters - b.distanceMeters);
  return stops.sort((a, b) => estimateWalkSeconds(a) - estimateWalkSeconds(b) || a.distanceMeters - b.distanceMeters);
}

function toggleSort() {
  state.sortBy = state.sortBy === 'walk' ? 'distance' : 'walk';
  els.sortToggle.innerHTML = `${state.sortBy === 'walk' ? '도보시간 순' : '직선거리 순'} <span>⌄</span>`;
  renderStops();
}

function getArrivalState(stopId) {
  if (!state.arrivals.has(stopId)) state.arrivals.set(stopId, { items: [], loading: false, refreshFailed: false, lastSuccessAt: null, lastAttemptAt: null, error: null });
  return state.arrivals.get(stopId);
}

function arrivalIsFresh(item, arrivalState) {
  if (!arrivalState || arrivalState.refreshFailed || !arrivalState.lastSuccessAt) return false;
  if (Date.now() - arrivalState.lastSuccessAt > STALE_MS) return false;
  const timestamp = parseKstTime(item.infoOfferTime) || arrivalState.lastSuccessAt;
  return timestamp <= Date.now() + 30_000 && Date.now() - timestamp <= STALE_MS;
}

function classifyBus(item, stop) {
  const arrivalState = state.arrivals.get(stop.stopId);
  const walkSeconds = estimateWalkSeconds(stop);
  if (!arrivalIsFresh(item, arrivalState) || !Number.isFinite(item.seconds)) return { key: 'unknown', label: '판단 불가', walkSeconds };
  if (item.seconds < walkSeconds) return { key: 'late', label: '탑승 어려움', walkSeconds };
  if (item.seconds >= walkSeconds + 60) return { key: 'possible', label: '탑승 가능 예상', walkSeconds };
  return { key: 'unknown', label: '판단 불가', walkSeconds };
}

function summaryForStop(stop) {
  const result = getArrivalState(stop.stopId);
  if (stop.demo || state.config?.demoMode) return { title: '시연용 정류장', sub: '도착 시간은 제공하지 않아요', status: null };
  if (!stop.arrivalId) return { title: '도착 정보 연결 불가', sub: '정류장 코드 없음', status: 'unknown' };
  if (result.loading && !result.lastSuccessAt) return { title: '도착 정보를 확인하고 있어요', sub: '공식 API 조회 중', status: 'loading' };
  if (result.refreshFailed || (result.lastSuccessAt && Date.now() - result.lastSuccessAt > STALE_MS)) return { title: '최신 도착정보 확인 불가', sub: result.lastSuccessAt ? `마지막 정상 응답 ${relativeTime(result.lastSuccessAt)}` : 'API 갱신에 실패했습니다', status: 'unknown' };
  if (!result.lastSuccessAt) return { title: '도착 정보를 확인하고 있어요', sub: '공식 API 조회 중', status: 'loading' };
  if (!result.items.length) return { title: '현재 도착 정보를 확인할 수 없습니다', sub: `조회 ${kstShortTime(result.lastSuccessAt)}`, status: 'unknown' };
  const freshItems = result.items.filter((item) => arrivalIsFresh(item, result));
  if (!freshItems.length) return { title: '도착 응답이 오래되었습니다', sub: `마지막 정상 응답 ${relativeTime(result.lastSuccessAt)}`, status: 'unknown' };
  const sorted = [...freshItems].sort((a, b) => (a.seconds ?? Infinity) - (b.seconds ?? Infinity));
  const next = sorted[0];
  const status = classifyBus(next, stop);
  return { title: `${next.routeNo}번 · ${arrivalTimeLabel(next)}`, sub: status.label, status: status.key };
}

function arrivalTimeLabel(item) {
  if (!Number.isFinite(item.seconds)) return '도착 시각 정보 없음';
  if (item.seconds <= 60) return '곧 도착';
  const mins = Math.ceil(item.seconds / 60);
  return `약 ${mins}분 후`;
}

function retainedArrivalCards(stop, arrivalState, walkSeconds) {
  return arrivalState.items.map((item) => {
    const responseTime = parseKstTime(item.infoOfferTime) || arrivalState.lastSuccessAt;
    return `<article class="arrival-card arrival-card-stale"><div class="arrival-card-top"><div class="route-no">${escapeHtml(item.routeNo)}</div><div class="arrival-verdict verdict-unknown">판단 불가</div></div><div class="arrival-destination">${item.destination ? `<span class="bus-destination">${escapeHtml(item.destination)} 방향</span>` : '<span>방향 정보 없음</span>'}<span>응답 당시 잔여 정류장 ${escapeHtml(item.remainingStops || '—')}</span></div><div class="arrival-stats"><span><small>응답 당시 도착 정보</small><b>${escapeHtml(arrivalTimeLabel(item))}</b><em>${responseTime ? kstShortTime(responseTime) : '시각 정보 없음'}</em></span><span><small>도보 예상</small><b>${formatWalkTime(walkSeconds)}</b><em>현재 경로 기준</em></span><span><small>탑승 판단</small><b>판단 불가</b><em>이전 응답은 추천 제외</em></span></div><div class="arrival-card-foot"><span>마지막 정상 API 응답 · 최신 정보 아님</span></div></article>`;
  }).join('');
}

function relativeTime(timestamp) {
  const seconds = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
  if (seconds < 60) return `${seconds}초 전`;
  return `${Math.floor(seconds / 60)}분 전`;
}

function kstShortTime(timestamp) {
  return new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(timestamp);
}

function renderStops() {
  const ordered = orderedStops();
  if (!ordered.length) return;
  els.stopsList.innerHTML = ordered.map((stop, index) => {
    const walkSeconds = estimateWalkSeconds(stop);
    const route = state.walkRoutes.get(stop.stopId);
    const summary = summaryForStop(stop);
    const selected = state.selectedStopId === stop.stopId;
    const arrival = getArrivalState(stop.stopId);
    const directLabel = `직선 ${formatMeters(stop.distanceMeters)}`;
    const routeLabel = route?.available ? `보행 ${formatMeters(route.distanceMeters)} · ${formatWalkTime(walkSeconds)}` : `보행 추정 ${formatWalkTime(walkSeconds)}`;
    return `<button class="stop-card ${selected ? 'selected' : ''}" type="button" data-stop-id="${escapeHtml(stop.stopId)}" style="--card-index:${Math.min(index, 10)}" aria-label="${escapeHtml(stop.stopName)} 정류장 상세 정보">
      <span class="stop-index">${String(index + 1).padStart(2, '0')}</span>
      <span class="stop-main"><span class="stop-name-row"><strong>${escapeHtml(stop.stopName)}</strong>${stop.demo || state.config?.demoMode ? '<span class="demo-mini">DEMO</span>' : ''}</span>
        <span class="stop-distance"><span>${directLabel}</span><i></i><span>${routeLabel}</span></span>
        <span class="arrival-summary ${summary.status ? `arrival-${summary.status}` : ''}"><span class="arrival-dot"></span><span class="arrival-summary-copy"><b>${escapeHtml(summary.title)}</b><small>${escapeHtml(summary.sub)}</small></span>${arrival.loading && arrival.lastSuccessAt ? '<span class="mini-loader"></span>' : ''}</span>
      </span>
      <span class="stop-chevron">↗</span>
    </button>`;
  }).join('');
  if (state.cardObserver) els.stopsList.querySelectorAll('.stop-card').forEach((card) => state.cardObserver.observe(card));
  updateRecommendation();
  drawFallbackMap();
}

async function enrichStop(stop) {
  const route = state.walkRoutes.get(stop.stopId);
  if (!route && !state.config?.demoMode) loadWalkRoute(stop);
  else if (!route && state.config?.demoMode) {
    state.walkRoutes.set(stop.stopId, { available: false, demo: true });
    renderStops();
  }
  if (!stop.demo && !state.config?.demoMode) loadArrival(stop, false);
}

async function loadWalkRoute(stop) {
  if (state.walkRoutes.get(stop.stopId)?.loading) return;
  const locationToken = state.locationToken;
  state.walkRoutes.set(stop.stopId, { loading: true });
  let routeResult;
  try {
    const query = new URLSearchParams({ startX: String(state.selected.x), startY: String(state.selected.y), endX: String(stop.x), endY: String(stop.y) });
    const payload = await requestJson(`/api/walk?${query}`);
    routeResult = { available: Boolean(payload.available), distanceMeters: payload.distanceMeters, demo: Boolean(payload.demo) };
  } catch {
    routeResult = { available: false, fallback: true };
  }
  if (locationToken !== state.locationToken) return;
  state.walkRoutes.set(stop.stopId, routeResult);
  renderStops();
  renderDetailIfOpen(stop.stopId);
}

async function loadArrival(stop, force) {
  if (!stop.arrivalId) return;
  const result = getArrivalState(stop.stopId);
  if (result.loading || (!force && result.lastAttemptAt && Date.now() - result.lastAttemptAt < REFRESH_MS - 1000)) return;
  result.loading = true;
  result.lastAttemptAt = Date.now();
  renderStops();
  try {
    const payload = await requestJson(`/api/arrival/${encodeURIComponent(stop.arrivalId)}?type=${encodeURIComponent(stop.arrivalType || 'ars')}`);
    result.items = payload.items || [];
    result.lastSuccessAt = parseKstTime(payload.fetchedAt) || Date.now();
    result.refreshFailed = false;
    result.error = null;
  } catch (error) {
    result.refreshFailed = true;
    result.error = error.message;
  } finally {
    result.loading = false;
    renderStops();
    renderDetailIfOpen(stop.stopId);
  }
}

function refreshVisibleArrivals() {
  const visibleIds = new Set();
  els.stopsList.querySelectorAll('.stop-card').forEach((card) => {
    const rect = card.getBoundingClientRect();
    if (rect.bottom >= 0 && rect.top <= window.innerHeight) visibleIds.add(card.dataset.stopId);
  });
  if (state.selectedStopId) visibleIds.add(state.selectedStopId);
  visibleIds.forEach((id) => {
    const stop = state.stops.find((item) => item.stopId === id);
    if (stop) loadArrival(stop, true);
  });
}

function updateRecommendation() {
  if (state.config?.demoMode || !state.stops.length) { els.recommendation.hidden = true; return; }
  const options = [];
  state.stops.forEach((stop) => {
    const arrivalState = state.arrivals.get(stop.stopId);
    if (!arrivalState?.items?.length) return;
    arrivalState.items.forEach((item) => {
      const classification = classifyBus(item, stop);
      if (classification.key !== 'possible') return;
      const walkMin = walkMinutes(classification.walkSeconds);
      const waitMin = Number.isFinite(item.seconds) ? Math.ceil(item.seconds / 60) : 0;
      options.push({ stop, item, totalMin: walkMin + waitMin });
    });
  });
  els.recommendation.hidden = false;
  if (!options.length) {
    els.recommendation.classList.add('recommend-empty');
    els.recommendationTitle.textContent = '아직 추천할 버스가 없어요';
    els.recommendationCopy.textContent = '최신 도착정보를 확인하면 탑승 가능 여부를 알려드려요.';
    return;
  }
  options.sort((a, b) => a.totalMin - b.totalMin || (a.item.seconds ?? Infinity) - (b.item.seconds ?? Infinity));
  const best = options[0];
  els.recommendation.classList.remove('recommend-empty');
  els.recommendationTitle.textContent = `${best.stop.stopName} · ${best.item.routeNo}번`;
  els.recommendationCopy.textContent = `도보 ${formatWalkTime(estimateWalkSeconds(best.stop))} + 버스 대기 · ${kstClockAfter(best.totalMin)}쯤 탑승 예상`;
}

function openStopDetail(stopId) {
  state.selectedStopId = stopId;
  const stop = state.stops.find((item) => item.stopId === stopId);
  if (!stop) return;
  els.detailPanel.hidden = false;
  els.detailTitle.textContent = stop.stopName;
  const route = state.walkRoutes.get(stopId);
  const walkSeconds = estimateWalkSeconds(stop);
  els.detailMeta.innerHTML = `<span>직선거리 <b>${formatMeters(stop.distanceMeters)}</b></span><span>${route?.available ? '카카오 보행 경로' : '직선거리 기반 추정'} <b>${route?.available ? formatMeters(route.distanceMeters) : formatMeters(stop.distanceMeters)}</b></span><span>도보 예상 <b>${formatWalkTime(walkSeconds)}</b></span>`;
  renderDetailIfOpen(stopId);
  renderStops();
  if (!stop.demo && !state.config?.demoMode) loadArrival(stop, true);
  if (!state.walkRoutes.has(stopId) && !state.config?.demoMode) loadWalkRoute(stop);
  els.detailPanel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function renderDetailIfOpen(stopId) {
  if (state.selectedStopId !== stopId || els.detailPanel.hidden) return;
  const stop = state.stops.find((item) => item.stopId === stopId);
  if (!stop) return;
  const arrivalState = getArrivalState(stopId);
  const walkSeconds = estimateWalkSeconds(stop);
  const route = state.walkRoutes.get(stopId);
  els.detailMeta.innerHTML = `<span>직선거리 <b>${formatMeters(stop.distanceMeters)}</b></span><span>${route?.available ? '카카오 보행 경로' : '직선거리 기반 추정'} <b>${route?.available ? formatMeters(route.distanceMeters) : formatMeters(stop.distanceMeters)}</b></span><span>도보 예상 <b>${formatWalkTime(walkSeconds)}</b></span>`;
  if (stop.demo || state.config?.demoMode) {
    els.detailArrivals.innerHTML = `<div class="no-arrivals"><span>○</span><strong>시연용 정류장</strong><p>이 정류장은 화면 기능을 살펴보기 위한 예시입니다.<br>실시간 버스 도착 시각은 만들거나 표시하지 않습니다.</p></div>`;
    return;
  }
  if (!stop.arrivalId) {
    els.detailArrivals.innerHTML = `<div class="no-arrivals"><span>○</span><strong>도착정보 조회용 정류장 코드가 없습니다.</strong><p>정류장 기반정보의 ARS ID(5자리) 또는 정류소 ID(7자리)를 확인해 주세요.</p></div>`;
    return;
  }
  if (arrivalState.loading && !arrivalState.lastSuccessAt) {
    els.detailArrivals.innerHTML = `<div class="no-arrivals"><span class="loader"></span><strong>공식 도착 정보를 확인하고 있어요</strong></div>`;
    return;
  }
  const allItemsStale = arrivalState.items.length > 0 && arrivalState.items.every((item) => !arrivalIsFresh(item, arrivalState));
  if (arrivalState.refreshFailed || (arrivalState.lastSuccessAt && Date.now() - arrivalState.lastSuccessAt > STALE_MS) || allItemsStale) {
    const retained = arrivalState.items.length ? `<div class="arrival-list retained-arrivals">${retainedArrivalCards(stop, arrivalState, walkSeconds)}</div>` : '';
    els.detailArrivals.innerHTML = `<div class="stale-notice"><b>최신 도착정보를 확인하지 못했어요</b><span>${arrivalState.lastSuccessAt ? `마지막 정상 갱신 ${relativeTime(arrivalState.lastSuccessAt)} · ${kstShortTime(arrivalState.lastSuccessAt)}` : escapeHtml(arrivalState.error || 'API 응답을 기다리는 중입니다')}</span><small>이전 응답은 보관하지만 최신 정보 추천과 탑승 판단에서 제외합니다.</small><button type="button" id="manual-refresh">다시 확인 <span>↻</span></button></div>${retained}`;
    $('#manual-refresh')?.addEventListener('click', () => loadArrival(stop, true));
    return;
  }
  if (!arrivalState.lastSuccessAt) {
    els.detailArrivals.innerHTML = `<div class="no-arrivals"><span class="loader"></span><strong>공식 도착 정보를 확인하고 있어요</strong><p>조회 시각 ${arrivalState.lastSuccessAt ? kstShortTime(arrivalState.lastSuccessAt) : '—'}</p></div>`;
    return;
  }
  if (!arrivalState.items.length) {
    els.detailArrivals.innerHTML = `<div class="no-arrivals"><span>○</span><strong>현재 도착 정보를 확인할 수 없습니다.</strong><p>공식 API가 이 정류소에 반환한 도착 항목이 없습니다.<br>조회 시각 ${kstShortTime(arrivalState.lastSuccessAt)}</p></div>`;
    return;
  }
  const fresh = arrivalState.items.every((item) => arrivalIsFresh(item, arrivalState));
  const cards = arrivalState.items.map((item) => {
    const classification = classifyBus(item, stop);
    const isFresh = arrivalIsFresh(item, arrivalState);
    const totalMinutes = walkMinutes(walkSeconds) + (Number.isFinite(item.seconds) ? Math.ceil(item.seconds / 60) : null);
    const expectedTime = totalMinutes === null ? '—' : kstClockAfter(totalMinutes);
    const actualTime = Number.isFinite(item.seconds) ? kstClockAfter(Math.ceil(item.seconds / 60)) : '—';
    const routeLabel = escapeHtml(item.routeNo);
    const destination = item.destination ? `<span class="bus-destination">${escapeHtml(item.destination)} 방향</span>` : '';
    const details = Number.isFinite(item.seconds)
      ? `<div class="arrival-stats"><span><small>도착 예정</small><b>${actualTime}</b><em>${arrivalTimeLabel(item)}</em></span><span><small>도보 시간</small><b>${formatWalkTime(walkSeconds)}</b><em>${route?.available ? `보행 ${formatMeters(route.distanceMeters)}` : `직선 ${formatMeters(stop.distanceMeters)} 기준`}</em></span><span><small>합산 예상</small><b>${totalMinutes}분</b><em>${expectedTime}쯤 탑승</em></span></div>`
      : '<div class="missing-time">공식 응답에 도착 남은 시간이 포함되지 않았습니다.</div>';
    return `<article class="arrival-card ${isFresh ? '' : 'arrival-card-stale'}"><div class="arrival-card-top"><div class="route-no">${routeLabel}</div><div class="arrival-verdict verdict-${classification.key}">${classification.label}</div></div><div class="arrival-destination">${destination || '<span>방향 정보 없음</span>'}<span>잔여 정류장 ${item.remainingStops || '—'}</span></div>${details}<div class="arrival-card-foot"><span>공식 도착정보 · ${escapeHtml(item.infoOfferTime ? item.infoOfferTime.replace('T', ' ').replace(/\.0$/, '') : `조회 ${kstShortTime(arrivalState.lastSuccessAt)}`)}</span>${item.messageType ? `<span>정보 유형 ${escapeHtml(item.messageType)}</span>` : ''}</div></article>`;
  }).join('');
  els.detailArrivals.innerHTML = `${!fresh ? '<div class="stale-notice inline-stale"><b>일부 도착 응답이 오래되었습니다</b><span>최신 정보 갱신 전까지 탑승 판정은 판단 불가입니다.</span></div>' : ''}<div class="arrival-list">${cards}</div><div class="detail-refresh"><span>마지막 정상 갱신 ${kstShortTime(arrivalState.lastSuccessAt)}</span><button type="button" id="manual-refresh">지금 새로고침 <span>↻</span></button></div>`;
  $('#manual-refresh')?.addEventListener('click', () => loadArrival(stop, true));
}

function closeStopDetail() {
  els.detailPanel.hidden = true;
  state.selectedStopId = null;
  renderStops();
}

function clearSelection() {
  state.pendingLocationToken += 1;
  state.locationToken += 1;
  state.selected = null;
  state.stops = [];
  state.arrivals.clear();
  state.walkRoutes.clear();
  state.selectedStopId = null;
  els.stopCount.textContent = '—';
  els.mapLocation.textContent = '위치 미선택';
  els.mapMeta.textContent = '위치를 선택해 시작하세요';
  els.selectionCaption.textContent = '주소를 검색하거나 지도를 눌러 위치를 선택하세요.';
  els.clearSelection.hidden = true;
  els.resultsFoot.hidden = true;
  els.recommendation.hidden = true;
  els.stopsList.innerHTML = '';
  els.stopsList.append(els.empty);
  els.empty.hidden = false;
  closeStopDetail();
  if (state.mapReady) state.kakaoCircle?.setMap(null);
  if (state.mapReady) state.kakaoCenterMarker?.setMap(null);
  state.kakaoStopMarkers.forEach((marker) => marker.setMap(null));
  state.kakaoStopMarkers = [];
  drawFallbackMap();
}

function saveSearch(name) {
  let history = [];
  try {
    const saved = JSON.parse(localStorage.getItem('mybus.recentSearches') || '[]');
    history = Array.isArray(saved) ? saved.filter((item) => typeof item === 'string') : [];
  } catch { history = []; }
  history = [name, ...history.filter((item) => item !== name)].slice(0, MAX_SEARCH_HISTORY);
  try { localStorage.setItem('mybus.recentSearches', JSON.stringify(history)); } catch { /* recent search history is optional */ }
  renderSearchHistory();
}

function renderSearchHistory() {
  let history = [];
  try {
    const saved = JSON.parse(localStorage.getItem('mybus.recentSearches') || '[]');
    history = Array.isArray(saved) ? saved.filter((item) => typeof item === 'string') : [];
  } catch { history = []; }
  els.recent.innerHTML = history.length ? `<span class="recent-label">최근</span>${history.map((name) => `<button type="button" class="recent-chip" data-history="${escapeHtml(name)}">${escapeHtml(name)}</button>`).join('')}` : '';
  els.recent.querySelectorAll('[data-history]').forEach((button) => button.addEventListener('click', () => {
    els.search.value = button.dataset.history;
    runAddressSearch(button.dataset.history, true);
  }));
}

function drawFallbackMap() {
  const oldMarkers = els.mapFallback.querySelectorAll('.fallback-stop-marker, .fallback-radius, .fallback-origin');
  oldMarkers.forEach((element) => element.remove());
  const centerPrompt = els.mapFallback.querySelector('.fallback-center');
  if (centerPrompt) centerPrompt.hidden = Boolean(state.selected);
  if (!state.selected) return;
  const radius = document.createElement('div');
  radius.className = 'fallback-radius';
  els.mapFallback.append(radius);
  const origin = document.createElement('div');
  origin.className = 'fallback-origin';
  origin.style.left = '50%'; origin.style.top = '50%';
  origin.innerHTML = '<span></span>';
  els.mapFallback.append(origin);
  state.stops.forEach((stop) => {
    const dx = (stop.x - state.selected.x) / 0.033 * 100;
    const dy = (state.selected.y - stop.y) / 0.026 * 100;
    if (Math.abs(dx) > 46 || Math.abs(dy) > 43) return;
    const marker = document.createElement('button');
    marker.type = 'button'; marker.className = 'fallback-stop-marker'; marker.title = stop.stopName;
    marker.setAttribute('aria-label', `${stop.stopName} 정류장`);
    marker.style.left = `${50 + dx}%`; marker.style.top = `${50 + dy}%`;
    marker.innerHTML = '<span>⌁</span>';
    marker.addEventListener('click', (event) => { event.stopPropagation(); openStopDetail(stop.stopId); });
    els.mapFallback.append(marker);
  });
}

function drawKakaoMap() {
  if (!state.mapReady) return;
  if (state.kakaoCircle) state.kakaoCircle.setMap(null);
  if (state.kakaoCenterMarker) state.kakaoCenterMarker.setMap(null);
  state.kakaoStopMarkers.forEach((marker) => marker.setMap(null));
  state.kakaoStopMarkers = [];
  if (!state.selected) return;
  const center = new kakao.maps.LatLng(state.selected.y, state.selected.x);
  state.kakaoCircle = new kakao.maps.Circle({ center, radius: RADIUS_METERS, strokeWeight: 2, strokeColor: '#11a37f', strokeOpacity: 0.8, strokeStyle: 'dash', fillColor: '#20b88d', fillOpacity: 0.08, map: state.map });
  state.kakaoCenterMarker = new kakao.maps.Marker({ position: center, map: state.map, title: '검색 위치' });
  state.stops.forEach((stop) => {
    const marker = new kakao.maps.Marker({ position: new kakao.maps.LatLng(stop.y, stop.x), map: state.map, title: stop.stopName });
    kakao.maps.event.addListener(marker, 'click', () => openStopDetail(stop.stopId));
    state.kakaoStopMarkers.push(marker);
  });
}

init();
