# myBUS · 대전 버스 정류장 찾기

대전광역시 동구·중구·서구·유성구·대덕구에서 주소, 현재 위치, 지도 클릭으로 기준 위치를 정하고 반경 1km 안의 버스 정류장과 공식 도착정보를 살펴보는 웹앱입니다.

## 실행하기

필요한 환경은 Node.js 18 이상입니다.

```powershell
npm install
Copy-Item .env.example .env
npm start
```

브라우저에서 [http://localhost:3000](http://localhost:3000)을 엽니다. API 키 없이 화면을 둘러볼 때는 `.env`의 `DEMO_MODE=true`를 유지하세요. 둔산동, 봉명동, 대전역, 은행동, 오정동 위치와 시연 정류장이 표시됩니다. 시연 데이터에는 버스 도착 시간이 없습니다.

실제 서비스를 연결하려면 키를 발급받고 정류장 기반정보 CSV를 내려받아 아래 설정을 완료한 뒤 `DEMO_MODE=false`로 바꿉니다.

## API 키와 정류장 데이터

카카오디벨로퍼스에서 Kakao Map 사용 설정을 켜고 JavaScript 키와 REST API 키를 발급합니다. JavaScript 키의 웹 플랫폼 도메인에 `http://localhost:3000`을 등록하세요. 실제 배포 주소도 허용 목록에 추가해야 합니다. JavaScript 키는 지도 SDK가 브라우저에서 실행될 때 사용되므로 브라우저 요청에 포함됩니다. REST API 키는 서버의 `.env`에만 둡니다.

공공데이터포털에서 아래 두 서비스를 찾아 활용 신청을 합니다.

- [대전광역시 시내버스 기반정보](https://www.data.go.kr/data/15081730/fileData.do): 정류장 위치가 담긴 CSV입니다. 내려받은 파일을 기본 경로인 `data/daejeon-stops.csv`에 저장하세요. 실제 CSV의 좌표·정류장명·정류장 코드 컬럼을 읽어 주변 정류장을 찾습니다.
- [대전광역시 정류소별 도착정보 조회](https://www.data.go.kr/data/15157920/openapi.do): 실시간 XML 응답입니다. 활용 신청이 승인된 공공데이터포털 일반 인증키를 사용합니다.

CSV 파일 경로나 API 서비스 설정이 다르면 `.env` 값을 조정합니다.

```dotenv
KAKAO_JAVASCRIPT_KEY=카카오_JavaScript_키
KAKAO_REST_API_KEY=카카오_REST_API_키
DATA_GO_KR_SERVICE_KEY=공공데이터포털_일반_인증키
DEMO_MODE=false
PORT=3000

DAEJEON_STOPS_CSV=data/daejeon-stops.csv
DAEJEON_ARRIVAL_API_BASE=https://apis.data.go.kr/6300000/arrive
DAEJEON_ARRIVAL_OPERATION_ARS=getArrInfoByUid
DAEJEON_ARRIVAL_OPERATION_NODE=getArrInfoByStopID
DAEJEON_ARS_ID_FIELD=arsId
```

정류장 기반정보의 갱신은 연간이며 실시간 도착 API의 갱신과 다릅니다. CSV 헤더가 앱의 자동 인식 컬럼과 다르거나 ARS 코드 컬럼을 바꿔야 하면 `DAEJEON_ARS_ID_FIELD`를 실제 CSV 헤더명으로 지정하세요. 현재 인식하는 주요 코드명은 `BUS_NODE_ID`(7자리), `BUS_STOP_ID` 또는 `arsId`(5자리)입니다. 5자리 ARS ID가 있으면 그 값을 우선 사용합니다. 발급된 계정에서 다른 오퍼레이션 경로를 안내하면 해당 `DAEJEON_ARRIVAL_OPERATION_*` 값을 조정하세요.

`.env`와 내려받은 데이터 파일을 버전 관리에 올리지 마세요. 공개 저장소에 키를 커밋했다면 키를 재발급하세요.

## 화면 동작

- 화면의 날짜와 시각은 KST 24시간제로 1초마다 갱신됩니다.
- 주소 입력 중 대전광역시 5개 구의 추천 주소를 최대 5개까지 보여줍니다. 키보드 위·아래와 Enter로 후보를 고를 수 있으며, 지도 클릭과 브라우저의 현재 위치도 사용할 수 있습니다.
- 검색 반경 1km는 기준 위치와 정류장 사이의 직선거리로 계산합니다. 도보 경로 거리는 도로를 따라 계산하므로 1km보다 길 수 있습니다.
- 카카오 도보 경로가 반환되면 그 거리로 도보 시간을 계산합니다. 경로가 없을 때는 직선거리를 이용한 추정임을 표시합니다. `script.js`의 `WALKING_SPEED_MPS = 1.0`은 앱의 추정 설정값이며 특정 인구 집단의 확정 평균을 뜻하지 않습니다. 60초 미만은 약 1분으로, 그 이상은 분 단위 올림으로 보여줍니다.
- 정류장 카드는 직선거리와 보행 경로 거리를 구분해 보여주며 직선거리 순 또는 도보시간 순으로 정렬할 수 있습니다.
- 보이는 정류장 카드와 선택한 정류장의 도착정보를 45초마다 새로 조회합니다. 실제 API 호출을 할 수 없는 정류장 코드에는 도착정보를 만들지 않습니다.
- 도착까지 남은 초가 API 응답에 있으면 초 값을 우선 사용하고, 없으면 분 값을 사용합니다. 도보 시간과 버스 대기시간을 각각 분 단위 올림해 합산 예상 시간을 표시합니다.
- 도착까지 남은 시간이 실제 보행 경로 시간보다 짧으면 `탑승 어려움`, 도보 시간에 앱 설정의 60초 여유를 더한 시간 이상이면 `탑승 가능 예상`으로 분류합니다. 그 사이 시간, 도착 시각 없음, 2분보다 오래된 응답, 갱신 실패는 `판단 불가`입니다. 이 표시는 참고용이며 탑승을 보장하지 않습니다.
- 마지막 갱신이 실패하면 정상 응답 시각을 남겨두고 해당 도착정보를 최신 정보 추천과 탑승 판단에서 제외합니다.
- 최근 검색 주소는 현재 브라우저의 로컬 저장소에 저장됩니다.

## 주요 파일

```text
myBUS/
├─ index.html       화면 구조와 한국어 안내
├─ style.css        반응형 대시보드 디자인
├─ script.js        검색, 지도, 거리, 기록, 도착정보 화면 동작
├─ server.js        API 키 관리와 외부 API 프록시, CSV 정류장 조회
├─ package.json
├─ .env.example
├─ data/            내려받은 정류장 CSV 저장 위치
└─ README.md
```

## 문제 해결

- 지도가 표시되지 않으면 JavaScript 키의 웹 플랫폼에 `http://localhost:3000`이 등록됐는지, Kakao Map 사용 설정이 켜졌는지 확인하세요. 키를 바꾼 뒤 페이지를 새로고침하세요.
- 검색이 되지 않으면 `KAKAO_REST_API_KEY`와 `DEMO_MODE` 값을 확인하세요. REST 키는 서버 환경변수에 있어야 합니다.
- 실제 모드에서 정류장이 없거나 CSV 오류가 나면 `DAEJEON_STOPS_CSV` 파일 경로와 CSV 헤더의 위도·경도 컬럼을 확인하세요. 앱은 API 오류를 시연 데이터로 대체하지 않습니다.
- 실시간 도착정보가 없으면 공공데이터포털 서비스 신청 승인 상태, 인증키, 정류장 코드 길이와 `DAEJEON_ARS_ID_FIELD` 설정을 확인하세요. 코드가 맞지 않거나 공식 응답이 비어 있으면 앱이 시간을 임의로 계산하지 않습니다.
- 현재 위치 기능은 브라우저 위치 권한이 필요합니다. 보통 `localhost` 또는 HTTPS 환경에서 쓸 수 있습니다.
- 포트가 사용 중이면 `.env`의 `PORT`를 예를 들어 `3001`로 바꾸고 `http://localhost:3001`을 사용하세요. 카카오 JavaScript 키의 허용 도메인도 새 포트로 갱신하세요.
- HTTPS 요청이 `fetch failed`로 끝나면 회사·학교의 프록시나 인증서 설정을 확인하세요. TLS 검증을 끄지 마세요. 지원되는 Node.js 버전과 환경변수는 [Node.js 엔터프라이즈 네트워크 설정](https://nodejs.org/learn/http/enterprise-network-configuration)을 참고하세요.
