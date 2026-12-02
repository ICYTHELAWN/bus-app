'use strict';

require('dotenv').config();

const express = require('express');
const fs = require('node:fs');
const path = require('node:path');
const { parse: parseCsv } = require('csv-parse/sync');
const { XMLParser } = require('fast-xml-parser');

const app = express();
const ROOT = __dirname;
const PORT = Number(process.env.PORT) || 3000;
const DISTRICT_NAMES = ['동구', '중구', '서구', '유성구', '대덕구'];
const MAX_ADDRESS_SUGGESTIONS = 5;
const DEMO_MODE = /^(1|true|yes)$/i.test(process.env.DEMO_MODE || 'false');
const xmlParser = new XMLParser({ ignoreAttributes: true, trimValues: true, parseTagValue: false });

app.disable('x-powered-by');
app.use(express.json({ limit: '32kb' }));
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  next();
});

app.get('/', (_req, res) => res.sendFile(path.join(ROOT, 'index.html')));
app.get('/style.css', (_req, res) => res.sendFile(path.join(ROOT, 'style.css')));
app.get('/script.js', (_req, res) => res.sendFile(path.join(ROOT, 'script.js')));

app.get('/api/config', (_req, res) => {
  res.json({
    demoMode: DEMO_MODE,
    kakaoJavascriptKey: process.env.KAKAO_JAVASCRIPT_KEY || '',
    districts: DISTRICT_NAMES,
    radiusMeters: 1000,
    walkingSpeedMps: 1,
    refreshSeconds: 45,
    kakaoRestReady: Boolean(process.env.KAKAO_REST_API_KEY),
    arrivalApiReady: Boolean(process.env.DATA_GO_KR_SERVICE_KEY)
  });
});

const DEMO_ADDRESSES = [
  { id: 'bomun-road', name: '대전광역시 중구 보문로 104 (청란여자고등학교 인근)', district: '중구', x: 127.431150, y: 36.313583 },
  { id: 'dunsan', name: '대전광역시 서구 둔산동', district: '서구', x: 127.3786, y: 36.3511 },
  { id: 'bongmyeong', name: '대전광역시 유성구 봉명동', district: '유성구', x: 127.3418, y: 36.3544 },
  { id: 'station', name: '대전광역시 동구 대전역', district: '동구', x: 127.4330, y: 36.3326 },
  { id: 'eunhaeng', name: '대전광역시 중구 은행동', district: '중구', x: 127.4270, y: 36.3272 },
  { id: 'bomun', name: '대전광역시 중구 보문로 246, 대림빌딩', district: '중구', x: 127.4226800, y: 36.3245432 },
  { id: 'ojeong', name: '대전광역시 대덕구 오정동', district: '대덕구', x: 127.4117, y: 36.3520 }
];

const DEMO_STOPS = [
  { stopId: 'demo-dun-01', stopName: '시청역', x: 127.3841, y: 36.3509, district: '서구' },
  { stopId: 'demo-dun-02', stopName: '정부청사역', x: 127.3816, y: 36.3590, district: '서구' },
  { stopId: 'demo-dun-03', stopName: '둔산경찰서', x: 127.3771, y: 36.3557, district: '서구' },
  { stopId: 'demo-bong-01', stopName: '유성온천역', x: 127.3414, y: 36.3546, district: '유성구' },
  { stopId: 'demo-bong-02', stopName: '충남대학교', x: 127.3449, y: 36.3610, district: '유성구' },
  { stopId: 'demo-bong-03', stopName: '봉명네거리', x: 127.3374, y: 36.3524, district: '유성구' },
  { stopId: 'demo-sta-01', stopName: '대전역', x: 127.4330, y: 36.3326, district: '동구' },
  { stopId: 'demo-sta-02', stopName: '중앙시장', x: 127.4351, y: 36.3310, district: '동구' },
  { stopId: 'demo-eun-01', stopName: '중앙로역', x: 127.4261, y: 36.3282, district: '중구' },
  { stopId: 'demo-eun-02', stopName: '으능정이거리', x: 127.4279, y: 36.3261, district: '중구' },
  { stopId: 'demo-bomun-20640', stopName: '대고오거리', x: 127.4225830, y: 36.3237349, district: '중구' },
  { stopId: 'demo-bomun-20630', stopName: '중구청', x: 127.4214913, y: 36.3255774, district: '중구' },
  { stopId: 'demo-bomun-20610', stopName: '성모오거리', x: 127.4210988, y: 36.3234578, district: '중구' },
  { stopId: 'demo-bomun-20700', stopName: '대전고등학교', x: 127.4242703, y: 36.3229266, district: '중구' },
  { stopId: 'demo-bomun-21070', stopName: '청란여자고등학교', x: 127.431150, y: 36.313583, district: '중구' },
  { stopId: 'demo-bomun-21040', stopName: '남대전고등학교', x: 127.428120, y: 36.313843, district: '중구' },
  { stopId: 'demo-bomun-21120', stopName: '부사오거리', x: 127.434490, y: 36.314050, district: '중구' },
  { stopId: 'demo-bomun-21100', stopName: '한밭종합운동장', x: 127.432846, y: 36.317005, district: '중구' },
  { stopId: 'demo-bomun-23310', stopName: '보문산진입로', x: 127.425380, y: 36.315628, district: '중구' },
  { stopId: 'demo-oje-01', stopName: '오정농수산물시장', x: 127.4110, y: 36.3505, district: '대덕구' },
  { stopId: 'demo-oje-02', stopName: '한남대학교', x: 127.4210, y: 36.3522, district: '대덕구' }
];
// These stop points are display-only fixtures for DEMO_MODE; they do not provide live arrivals.

function compactSearchText(value) {
  return String(value || '').replace(/대전광역시|대전/g, '').replace(/\s+/g, '').toLowerCase();
}

function matchesDemoAddress(item, query) {
  const compact = compactSearchText(query);
  return !compact || compactSearchText(item.name).includes(compact) || compactSearchText(item.district).includes(compact);
}

function isDaejeonAddress(doc) {
  const address = doc.address || {};
  const road = doc.road_address || {};
  const name = [doc.address_name, doc.address?.address_name, doc.road_address?.address_name].filter(Boolean).join(' ');
  const city = address.region_1depth_name || road.region_1depth_name || '';
  const district = address.region_2depth_name || road.region_2depth_name || DISTRICT_NAMES.find((item) => name.includes(item)) || '';
  return (city.includes('대전') || /대전/.test(name)) && DISTRICT_NAMES.includes(district);
}

app.get('/api/demo/addresses', (req, res) => {
  const query = String(req.query.q || '').trim();
  const matched = DEMO_ADDRESSES.filter((item) => matchesDemoAddress(item, query));
  res.json({ documents: matched.map((item) => ({ address_name: item.name, district: item.district, x: String(item.x), y: String(item.y), demo: true })) });
});

app.get('/api/address', async (req, res) => {
  const query = String(req.query.q || '').trim();
  if (query.length < 2) return res.json({ documents: [] });
  if (DEMO_MODE) {
    const matched = DEMO_ADDRESSES.filter((item) => matchesDemoAddress(item, query));
    return res.json({ documents: matched.map((item) => ({ address_name: item.name, district: item.district, x: String(item.x), y: String(item.y), demo: true })) });
  }
  if (!process.env.KAKAO_REST_API_KEY) return res.status(503).json({ error: 'KAKAO_REST_API_KEY가 설정되지 않았습니다.' });
  try {
    const url = new URL('https://dapi.kakao.com/v2/local/search/address.json');
    url.searchParams.set('query', query);
    url.searchParams.set('size', '30');
    const response = await fetch(url, { headers: { Authorization: `KakaoAK ${process.env.KAKAO_REST_API_KEY}` }, signal: AbortSignal.timeout(12000) });
    if (!response.ok) throw new Error(`카카오 주소 검색 응답 오류 (${response.status})`);
    const payload = await response.json();
    const matches = (payload.documents || []).filter(isDaejeonAddress);
    const documents = matches.map((doc) => ({
      address_name: doc.road_address?.address_name || doc.road_address_name || doc.address_name,
      district: doc.address?.region_2depth_name || doc.road_address?.region_2depth_name || DISTRICT_NAMES.find((item) => String(doc.address_name || doc.road_address_name || '').includes(item)) || '',
      x: doc.x,
      y: doc.y,
      demo: false
    }));

    if (documents.length < MAX_ADDRESS_SUGGESTIONS) {
      const placeUrl = new URL('https://dapi.kakao.com/v2/local/search/keyword.json');
      placeUrl.searchParams.set('query', query);
      placeUrl.searchParams.set('size', '15');
      const placeResponse = await fetch(placeUrl, { headers: { Authorization: `KakaoAK ${process.env.KAKAO_REST_API_KEY}` }, signal: AbortSignal.timeout(12000) });
      if (placeResponse.ok) {
        const places = await placeResponse.json();
        const placeMatches = (places.documents || []).filter((doc) => isDaejeonAddress({ ...doc, address_name: doc.address_name || doc.road_address_name }));
        const seen = new Set(documents.map((doc) => `${doc.x},${doc.y}`));
        for (const doc of placeMatches) {
          const candidate = {
            address_name: doc.address_name || doc.road_address_name,
            district: doc.address?.region_2depth_name || DISTRICT_NAMES.find((item) => String(doc.address_name || doc.road_address_name || '').includes(item)) || '',
            x: doc.x,
            y: doc.y,
            demo: false
          };
          const key = `${candidate.x},${candidate.y}`;
          if (!candidate.address_name || seen.has(key)) continue;
          seen.add(key);
          documents.push(candidate);
          if (documents.length >= MAX_ADDRESS_SUGGESTIONS) break;
        }
      }
    }
    res.json({ documents: documents.slice(0, MAX_ADDRESS_SUGGESTIONS) });
  } catch (error) {
    res.status(502).json({ error: error.message || '주소 검색에 실패했습니다.' });
  }
});

app.get('/api/region', async (req, res) => {
  const lat = Number(req.query.lat);
  const lng = Number(req.query.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return res.status(400).json({ error: '올바른 위치 좌표가 필요합니다.' });
  if (DEMO_MODE) {
    const inDaejeonDemoArea = lat >= 36.20 && lat <= 36.50 && lng >= 127.25 && lng <= 127.55;
    return inDaejeonDemoArea ? res.json({ allowed: true, district: '대전광역시 시연 위치', demo: true }) : res.status(400).json({ error: '시연 검색은 대전광역시 범위에서만 할 수 있습니다.' });
  }
  if (!process.env.KAKAO_REST_API_KEY) return res.status(503).json({ error: 'KAKAO_REST_API_KEY가 설정되지 않았습니다.' });
  try {
    const url = new URL('https://dapi.kakao.com/v2/local/geo/coord2regioncode.json');
    url.searchParams.set('x', String(lng));
    url.searchParams.set('y', String(lat));
    const response = await fetch(url, { headers: { Authorization: `KakaoAK ${process.env.KAKAO_REST_API_KEY}` }, signal: AbortSignal.timeout(12000) });
    if (!response.ok) throw new Error(`카카오 위치 확인 응답 오류 (${response.status})`);
    const payload = await response.json();
    const region = (payload.documents || []).find((item) => item.region_type === 'H') || payload.documents?.[0];
    const city = region?.region_1depth_name || '';
    const district = region?.region_2depth_name || '';
    if (!city.includes('대전') || !DISTRICT_NAMES.includes(district)) return res.status(400).json({ error: '대전광역시 5개 구 안의 위치만 검색할 수 있습니다.' });
    res.json({ allowed: true, district, address: region.address_name, demo: false });
  } catch (error) {
    res.status(502).json({ error: error.message || '위치 확인에 실패했습니다.' });
  }
});

function normalizeHeader(value) {
  return String(value || '').toLowerCase().replace(/[\s_().\-\/]/g, '');
}

function getField(row, names) {
  const wanted = new Set(names.map(normalizeHeader));
  for (const [key, value] of Object.entries(row)) if (wanted.has(normalizeHeader(key))) return String(value ?? '').trim();
  return '';
}

function loadStopsCsv() {
  const configured = process.env.DAEJEON_STOPS_CSV || 'data/daejeon-stops.csv';
  const filePath = path.isAbsolute(configured) ? configured : path.resolve(ROOT, configured);
  if (!fs.existsSync(filePath)) return { filePath, rows: null };
  const stat = fs.statSync(filePath);
  if (loadStopsCsv.cache?.filePath === filePath && loadStopsCsv.cache.mtimeMs === stat.mtimeMs) return loadStopsCsv.cache;
  const raw = fs.readFileSync(filePath, 'utf8');
  const rows = parseCsv(raw, { columns: true, bom: true, skip_empty_lines: true, relax_column_count: true, trim: true });
  loadStopsCsv.cache = { filePath, mtimeMs: stat.mtimeMs, rows };
  return loadStopsCsv.cache;
}

function normalizeStop(row, index) {
  const lat = Number(getField(row, ['GPS_LATI', 'GPS_LAT', 'latitude', 'lat', '위도', '정류소위도', '정류장위도']));
  const lng = Number(getField(row, ['GPS_LONG', 'GPS_LON', 'longitude', 'lng', 'lon', '경도', '정류소경도', '정류장경도']));
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < 35 || lat > 37 || lng < 126 || lng > 129) return null;
  const stopName = getField(row, ['BUSSTOP_NM', 'BUS_STOP_NM', 'STOP_NAME', 'stopName', '정류소명', '정류장명', '정류소']) || '이름 미확인 정류장';
  const configuredArsField = process.env.DAEJEON_ARS_ID_FIELD || '';
  const configuredId = getField(row, [configuredArsField]);
  const nodeFromFile = getField(row, ['BUS_NODE_ID', 'BusStopID', 'BUSSTOP_ID', 'NODE_ID', 'nodeId', '정류소ID', '정류장ID']);
  const arsFromFile = getField(row, ['BUS_STOP_ID', 'arsId', 'ARS_ID', 'ARSID', 'mobileId', '정류소ARSID', '정류장번호']);
  const nodeId = /^\d{7}$/.test(configuredId) ? configuredId : /^\d{7}$/.test(nodeFromFile) ? nodeFromFile : /^\d{7}$/.test(arsFromFile) ? arsFromFile : nodeFromFile;
  const arsId = /^\d{5}$/.test(configuredId) ? configuredId : /^\d{5}$/.test(arsFromFile) ? arsFromFile : /^\d{5}$/.test(nodeFromFile) ? nodeFromFile : arsFromFile;
  const arrivalId = /^\d{5}$/.test(arsId) ? arsId : /^\d{7}$/.test(nodeId) ? nodeId : '';
  const arrivalType = /^\d{5}$/.test(arrivalId) ? 'ars' : 'node';
  const stopId = nodeId || arsId || `stop-${lat.toFixed(6)}-${lng.toFixed(6)}`;
  return { stopId, stopName, nodeId, arsId, arrivalId, arrivalType, x: lng, y: lat, district: getField(row, ['district', '구', '구명']) };
}

function haversineMeters(lat1, lng1, lat2, lng2) {
  const rad = (deg) => deg * Math.PI / 180;
  const dLat = rad(lat2 - lat1);
  const dLng = rad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 6371000 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

app.get('/api/stops', (req, res) => {
  const lat = Number(req.query.lat);
  const lng = Number(req.query.lng);
  const radius = Math.min(1000, Math.max(0, Number(req.query.radius) || 1000));
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < 35 || lat > 37 || lng < 126 || lng > 129) return res.status(400).json({ error: '대전광역시 안의 올바른 위치 좌표가 필요합니다.' });
  if (DEMO_MODE) {
    const stops = DEMO_STOPS.map((stop) => ({ ...stop, distanceMeters: Math.round(haversineMeters(lat, lng, stop.y, stop.x)), demo: true }))
      .filter((stop) => stop.distanceMeters <= radius).sort((a, b) => a.distanceMeters - b.distanceMeters);
    return res.json({ stops, demo: true, radiusMeters: radius, sourceDate: null });
  }
  let dataset;
  try { dataset = loadStopsCsv(); } catch (error) { return res.status(500).json({ error: `정류장 CSV를 읽지 못했습니다: ${error.message}` }); }
  if (!dataset.rows) return res.status(503).json({ error: `정류장 기반정보 CSV를 찾을 수 없습니다. 공공데이터포털에서 내려받아 ${path.relative(ROOT, dataset.filePath)}에 저장하세요.` });
  const byId = new Map();
  dataset.rows.forEach((row, index) => {
    const stop = normalizeStop(row, index);
    if (!stop) return;
    const distanceMeters = Math.round(haversineMeters(lat, lng, stop.y, stop.x));
    if (distanceMeters > radius) return;
    const existing = byId.get(stop.stopId);
    if (!existing || stop.arsId) byId.set(stop.stopId, { ...stop, distanceMeters, demo: false });
  });
  const stops = [...byId.values()].sort((a, b) => a.distanceMeters - b.distanceMeters);
  res.json({ stops, demo: false, radiusMeters: radius, sourceDate: fs.statSync(dataset.filePath).mtime.toISOString() });
});

app.get('/api/walk', async (req, res) => {
  const startX = Number(req.query.startX);
  const startY = Number(req.query.startY);
  const endX = Number(req.query.endX);
  const endY = Number(req.query.endY);
  if (![startX, startY, endX, endY].every(Number.isFinite)) return res.status(400).json({ error: '출발지와 도착지 좌표가 필요합니다.' });
  if (DEMO_MODE) return res.json({ available: false, demo: true });
  if (!process.env.KAKAO_REST_API_KEY) return res.status(503).json({ error: 'KAKAO_REST_API_KEY가 설정되지 않았습니다.' });
  try {
    const url = new URL('https://dapi.kakao.com/v2/routing/walk');
    url.searchParams.set('start_x', String(startX));
    url.searchParams.set('start_y', String(startY));
    url.searchParams.set('end_x', String(endX));
    url.searchParams.set('end_y', String(endY));
    const response = await fetch(url, { headers: { Authorization: `KakaoAK ${process.env.KAKAO_REST_API_KEY}` }, signal: AbortSignal.timeout(12000) });
    if (!response.ok) throw new Error(`카카오 도보 경로 응답 오류 (${response.status})`);
    const payload = await response.json();
    const distanceMeters = Number(payload.route?.properties?.totalDistance);
    if (!Number.isFinite(distanceMeters) || distanceMeters <= 0) return res.json({ available: false, demo: false });
    res.json({ available: true, distanceMeters, demo: false });
  } catch (error) {
    res.status(502).json({ error: error.message || '도보 경로 조회에 실패했습니다.' });
  }
});

function findItems(value, output = []) {
  if (!value) return output;
  if (Array.isArray(value)) { value.forEach((item) => findItems(item, output)); return output; }
  if (typeof value !== 'object') return output;
  const keys = Object.keys(value).map(normalizeHeader);
  if (keys.some((key) => ['extimesec', 'extimemin', 'routeno', 'routecd'].includes(key))) output.push(value);
  for (const child of Object.values(value)) if (child && typeof child === 'object') findItems(child, output);
  return output;
}

function valueByNames(object, names) {
  const wanted = new Set(names.map(normalizeHeader));
  for (const [key, value] of Object.entries(object || {})) if (wanted.has(normalizeHeader(key))) return String(value ?? '').trim();
  return '';
}

function normalizeArrival(item) {
  const secValue = valueByNames(item, ['EXTIME_SEC', 'remainSec', 'arrivalSec']);
  const minValue = valueByNames(item, ['EXTIME_MIN', 'remainMin', 'arrivalMin']);
  const secRaw = secValue === '' ? NaN : Number(secValue);
  const minRaw = minValue === '' ? NaN : Number(minValue);
  const seconds = Number.isFinite(secRaw) && secRaw >= 0 ? secRaw : Number.isFinite(minRaw) && minRaw >= 0 ? minRaw * 60 : null;
  return {
    routeNo: valueByNames(item, ['ROUTE_NO', 'routeNo', 'BUS_ROUTE_NO', 'lineNo']) || '노선 정보 없음',
    routeId: valueByNames(item, ['ROUTE_CD', 'routeId', 'BUS_ROUTE_ID']),
    destination: valueByNames(item, ['DESTINATION', 'DEST_NM', 'END_NODE_NAME', 'direction']),
    seconds,
    minutes: Number.isFinite(minRaw) && minRaw >= 0 ? minRaw : seconds === null ? null : Math.ceil(seconds / 60),
    infoOfferTime: valueByNames(item, ['INFO_OFFER_TM', 'infoOfferTime', 'updatedAt']),
    messageType: valueByNames(item, ['MSG_TP', 'messageType']),
    lastCategory: valueByNames(item, ['LAST_CAT', 'lastCategory']),
    remainingStops: valueByNames(item, ['STATUS_POS', 'remainStopCnt', 'remainingStops']),
    lastStopName: valueByNames(item, ['STOP_NAME', 'LAST_STOP_NAME', 'lastStopName'])
  };
}

function findHeader(value, keyName) {
  if (!value || typeof value !== 'object') return '';
  if (Array.isArray(value)) { for (const item of value) { const found = findHeader(item, keyName); if (found) return found; } return ''; }
  for (const [key, child] of Object.entries(value)) {
    if (normalizeHeader(key) === normalizeHeader(keyName)) return String(child ?? '').trim();
    if (child && typeof child === 'object') { const found = findHeader(child, keyName); if (found) return found; }
  }
  return '';
}

function serviceKeyForUrl(key) {
  try { return decodeURIComponent(key); } catch { return key; }
}

app.get('/api/arrival/:stopId', async (req, res) => {
  if (DEMO_MODE) return res.json({ items: [], fetchedAt: null, demo: true });
  if (!process.env.DATA_GO_KR_SERVICE_KEY) return res.status(503).json({ error: 'DATA_GO_KR_SERVICE_KEY가 설정되지 않았습니다.' });
  const stopId = String(req.params.stopId || '').trim();
  const type = String(req.query.type || 'ars');
  const parameter = type === 'node' ? 'BusStopID' : 'arsId';
  if ((type === 'node' && !/^\d{7}$/.test(stopId)) || (type !== 'node' && !/^\d{5}$/.test(stopId))) return res.status(400).json({ error: '정류장 ID 형식이 올바르지 않습니다.' });
  const operation = type === 'node'
    ? (process.env.DAEJEON_ARRIVAL_OPERATION_NODE || 'getArrInfoByStopID')
    : (process.env.DAEJEON_ARRIVAL_OPERATION_ARS || 'getArrInfoByUid');
  const base = (process.env.DAEJEON_ARRIVAL_API_BASE || 'https://apis.data.go.kr/6300000/arrive').replace(/\/+$/, '');
  try {
    const url = new URL(`${base}/${encodeURIComponent(operation)}`);
    url.searchParams.set('serviceKey', serviceKeyForUrl(process.env.DATA_GO_KR_SERVICE_KEY));
    url.searchParams.set(parameter, stopId);
    const response = await fetch(url, { headers: { Accept: 'application/xml,text/xml' }, signal: AbortSignal.timeout(15000) });
    const xmlText = await response.text();
    if (!response.ok) throw new Error(`대전 도착정보 API 응답 오류 (${response.status})`);
    const parsed = xmlParser.parse(xmlText);
    const headerCode = findHeader(parsed, 'headerCd');
    const headerMessage = findHeader(parsed, 'headerMsg');
    if (headerCode && !['0', '00'].includes(headerCode)) throw new Error(headerMessage || `대전 도착정보 API 코드 ${headerCode}`);
    const items = findItems(parsed).map(normalizeArrival).filter((item) => item.routeNo !== '노선 정보 없음' || item.seconds !== null);
    res.json({ items, fetchedAt: new Date().toISOString(), demo: false });
  } catch (error) {
    res.status(502).json({ error: error.message || '실시간 도착 정보를 조회하지 못했습니다.' });
  }
});

app.listen(PORT, () => {
  console.log(`myBUS is running at http://localhost:${PORT} (${DEMO_MODE ? 'DEMO' : 'LIVE'} mode)`);
});
