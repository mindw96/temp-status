# NLP Lab · 연구실 GPU & Slurm

연구실 GPU·Slurm 대시보드의 소스 저장소입니다. 현재 기본 배포 주소는 **[연구실 대시보드](https://status.nlp.io.kr/)**이며 로그인 없이 열람할 수 있습니다. 기존 Render `temp-status` 서비스에 연결한 도메인이므로 새 Blueprint나 서비스를 만들 필요는 없습니다. 설정과 새 환경에 배포하는 방법은 [Render 운영 안내](RENDER_SETUP.md)를 참고하세요.

AIGS은 대여 기간에만 연결되며, 대여 기간 외에는 보고서가 없어도 정상입니다. 임시 Kubernetes 환경은 **[AIGS 작업 현황](https://status.nlp.io.kr/aigs)**에서 별도로 확인합니다. 기존 `/a100` 링크도 그대로 동작합니다. 작업별 GPU 활동·VRAM, 연구실 GPU 요청 쿼터와 GPFS 저장공간을 표시하며, 기존 Slurm 페이지와 수신 토큰·데이터를 분리합니다. 수집기 설치와 종료 방법은 [AIGS 운영 안내](A100_SETUP.md)를 참고하세요.

AIGS 화면은 **Running jobs**만 표시합니다. 완료·실패·대기 작업은 수집·전송·화면에서 제외하며, 사용자 필터와 검색은 실행 중인 작업에 적용됩니다. 작업이 더 이상 실행 중으로 보고되지 않으면 카드가 사라지고 열린 상세창도 해당 작업이 현재 목록에 없음을 표시합니다. GPU UTIL·VRAM, 연구실 GPU 할당량과 공유 저장공간은 계속 갱신합니다.

Render에서는 동일한 화면과 API를 Node 서버로 실행하며 최신 보고만 메모리에 보관합니다. 홈페이지 배포와 수집기 연결은 별도이므로 실제 데이터 수신 여부는 화면의 노드·Slurm 보고 시각으로 확인합니다. [Cloudflare 대체 배포](https://temp-status.mindw96-3c8.workers.dev/)의 설치 방법은 [Cloudflare 설정 안내](SETUP.md)에 유지합니다. [기존 Sites 대시보드](https://lattice-lab-gpu.mindw96.chatgpt.site/)는 별도의 비공개 배포입니다.

메인 화면은 첫 응답 전 카드 자리를 확보하고 로딩 상태를 표시합니다. 정상 응답이 비어 있을 때만 수집 대기 상태를 표시합니다. 각 보고 수신 후 90초부터 지연을 표시하고, 새로고침 실패 시 180초 미만인 계측만 마지막 보고로 구분하여 유지합니다. 최근 보고의 수치는 현재 할당 가능 여부를 보장하지 않습니다. 180초가 지나면 현재 수치와 장치 할당은 숨깁니다. 마지막 작업 목록에는 수신 시각과 지연 안내가 남습니다. 일반 오류 재시도 간격은 15초, 30초, 60초, 120초, 최대 300초입니다. 수동 갱신은 요청 간격을 5초 이상으로 제한합니다. 숨긴 탭에서는 갱신을 멈추고 돌아올 때 보고 나이를 다시 판단합니다.

이미 열린 화면에서 재배포 직후 일부 수집 보고가 빠진 응답을 받으면, 수신한 지 3분 이내인 직전 화면을 지연 상태로 유지하고 15초 뒤 다시 확인합니다. 오래된 사용률·할당을 현재 값으로 표시하지 않으며, 보고가 다시 들어오면 새 정보로 교체합니다. 정상 Slurm 보고의 빈 작업 목록은 작업이 없는 상태로 바로 반영합니다. 새로 연 페이지는 첫 수집 보고가 들어올 때까지 대기 화면을 표시합니다.

GitHub 업로드에는 웹 화면, 수신 API, D1 스키마, 수집기 연결 브리지를 포함합니다. 인증 토큰, 실제 보고 데이터, 배포 빌드, Sites 프로젝트 식별 파일은 포함하지 않습니다.

기존 `status_agent/agent.py`와 `slurm_agent.py`가 전송하는 JSON을 받는 연구실 대시보드입니다. `render.yaml`은 현재 Render 배포를, `wrangler.jsonc`는 별도 Cloudflare 계정의 `temp-status` Worker와 D1 배포를 설정합니다. 기존 Sites 배포는 소유자 전용 접근 정책을 사용합니다.

## 화면

현재 디자인은 **v261011**입니다. 2026-10-12에 원래 디자인으로 복원했으며, 직전 **vToss**는 같은 이름의 Git 태그와 소스 ZIP·화면 캡처·체크섬으로 보존했습니다. [디자인 버전·복원 기록](docs/design/versions.md), [v261011 복원 내역](docs/design/restore-v261011-20261012.md), 현재 [디자인 기준](DESIGN.md)을 참고하세요.

- 실시간 보고와 명시적으로 분리된 가상 예시 모드
- Server1~4의 GPU별 Job ID·사용자·작업명
- 노드별 GPU 연산, 전체 VRAM 점유, CPU 및 RAM
- 여러 GPU에 할당된 작업 카드에 마우스를 올리거나 Tab 키로 포커스를 옮기면, Slurm의 Job ID와 사용자명이 일치하는 GPU가 함께 강조됩니다. 현재 할당 정보가 확인된 경우에만 표시합니다.
- 작업명·사용자·ID·요청 서버 검색, 사용자·서버·상태 필터, 10행 페이지 이동, 상세 정보
- GPU 카드의 배지 색은 표시된 QoS 풀을 따릅니다. Server 4의 GPU 0·1번도 Slurm에 등록되면 실제 작업의 QoS 배지를 표시합니다. 보고가 3분 이상 끊긴 서버의 GPU는 사선 배경과 Offline으로 구분합니다.
- 최신 디스크 보고에서 여유 공간이 20 GiB 이하면 빨간색 경고를 표시합니다. 그 외에는 사용률이 95% 이상이고 남은 공간이 Main 100 GiB 이하 또는 Data 500 GiB 이하일 때 주황색으로 표시합니다. 갱신 실패나 불완전한 측정값에는 경고가 표시되지 않습니다.
- 작업 표의 Partition·Elapsed 열을 제외하고 Job name을 넓게 표시하며 긴 이름은 두 줄까지 표시
- All jobs에서는 NODE/REASON에 상태를 함께 표시합니다. Running 작업의 Slurm 제한 시간이 마지막 정상 보고 기준 15분 이하로 남으면 시계 아이콘을 표시합니다. 실제 작업 종료 시각은 예측하지 않습니다.
- GPU 사용 추이 및 파티션 현황 패널은 표시하지 않으며 이력 저장·조회도 수행하지 않음
- 수집기 15초 전송, 메인 화면 15초 조회. 3분 이상 지연되거나 조회 실패한 계측은 현재 값으로 표시하지 않음
- 수동 **Refresh Now** 버튼은 상단의 최근 수신 시각 옆에 표시. 정상 상태의 경과 시간 배너·상태 범례는 없으며, 대기·실제 조회 오류는 필요할 때만 표시
- 노드 수신 시각과 Slurm 수신 시각을 별도로 표시
- 우측 상단에서 라이트·다크 모드 전환. 처음에는 기기 설정을 따르고, 직접 선택한 모드는 브라우저에 저장
- 메인과 AIGS 페이지에서 `Classic`을 누르면 이전 연구실 대시보드 디자인으로 전환되고 `Modern`을 누르면 기본 디자인(v261011)으로 돌아갑니다. 디자인과 라이트·다크 모드 선택은 브라우저에 각각 저장됩니다.

## 화면 수정과 자동 배포

- 두 화면의 사용자 표시 이름은 `public/lab-users.js`에서 관리합니다. 그룹과 서버 정보는 메인 대시보드에만 적용됩니다.

- 가로 1024px 이상에서 GPU 0이 화면 상단에 오도록 스크롤하면 GPU 0–7을 한 화면에서 볼 수 있습니다. `public/compact.css`는 상단 메뉴와 서버 요약의 간격을 유지하고, 표시 높이가 970px 미만일 때 GPU 카드의 여백만 줄입니다. 높이 755px 이하에서는 VRAM 용량을 사용률 옆으로 옮깁니다. 여러 작업이 있는 GPU에서 `+N more`를 선택하면 해당 장치의 전체 목록이 열립니다.
- `public/mobile.css`와 `public/mobile.js`는 740px 이하의 Jobs 바로가기, 더보기 메뉴(Groups, Rule, 다크 모드, 디자인 전환, 앱 설치), 서버별 접기, 작업 카드와 정렬을 담당합니다. 접은 상태는 열어 둔 페이지에서 수집 갱신과 화면 회전 후에도 유지됩니다.
- `pnpm test`는 새 배포 파일을 빌드하고 테스트합니다. JS·CSS는 빌드가 생성한 버전과 파일 내용이 일치할 때만 장기 캐시됩니다. HTML과 API에는 장기 캐시를 적용하지 않습니다. 직접 실행하거나 배포하기 전 `pnpm run build`로 `dist`를 갱신합니다.

`public/design-classic.css`는 이전 대시보드의 그라데이션, 서버 요약과 GPU 배치를 적용합니다. Classic에서만 Pretendard Variable을 불러옵니다. CPU·RAM 숫자는 두 디자인 모두 Slurm의 여유량 / 전체 용량을 표시하며 Classic의 막대는 할당률을 나타냅니다.

`public/design-system.css`와 `public/styles.css`가 기본 디자인인 v261011의 색상·카드·반응형 배치와 Noto Sans / Noto Sans KR 폰트를 정의합니다. AIGS 페이지는 `public/a100.css`를 함께 사용합니다. 이전 `design-vapple*.css`와 `design-vtoss*.css`는 이력 보존용으로 남아 있지만 현재 페이지에서는 로드하지 않습니다. 화면 상태와 API는 기존 JavaScript를 사용하며, `public/theme.js`는 테마 선택과 저장을 담당합니다.

화면 구성과 문구는 `public/index.html`, 색상·간격·레이아웃은 `public/styles.css`, 공통 화면 기능과 노드 표시 이름은 `public/app.js`, 실제 수신 데이터 표시는 `public/live.js`에서 수정합니다. `public/app.js`의 `nodeDisplayNames`는 `devbox → Server1`, `server2 → Server2`, `ubuntu → Server3`, `server4 → Server4`를 화면에만 적용합니다. 수집기와 DB의 hostname, 노드 연결 키는 변경하지 않습니다.

실제 화면 갱신에는 [Stageshow](https://www.ui-skills.com/skills/benjitaylor/stageshow)의 Meter 방식과 모션 원칙을 적용합니다. GPU UTIL·VRAM·디스크 그래프는 유효한 이전 값에서 새 값으로 360ms 동안 이어지고, 숫자와 접근성 값은 최신 보고로 즉시 갱신됩니다. Off와 만료된 보고의 그래프를 비우며, 새로 수신된 값은 가짜 0% 시작점 없이 표시합니다. Slurm Jobs 정렬·필터·페이지 이동은 최신 목록을 즉시 표시하면서 본문을 180ms 동안 짧게 전환하고, Ranking 기간 변경은 본문을 200ms 동안 전환합니다. 같은 데이터가 반복 수신되면 효과를 재생하지 않습니다. `public/motion.js`가 기존 팝업·테마·접기 효과와 갱신 효과를 함께 관리하며, 동작 줄이기 설정과 숨겨진 탭에서는 갱신 애니메이션을 정리합니다. 출처·포팅 범위와 MIT 라이선스는 [Stageshow 기록](third-party/stageshow/NOTICE.md)에 보관합니다.

수정 후 `pnpm run build`로 확인하고 변경 파일을 커밋해 `main`에 푸시합니다. Git 자동 배포가 켜져 있으면 연결된 Render 서비스가 새 코드를 배포하며, 진행 상황은 기존 `temp-status` 서비스의 Events에서 확인합니다. Cloudflare Workers Builds 연결도 별도로 유지됩니다. 각 호스팅 편집기에서 코드를 따로 수정하기보다 이 저장소를 기준으로 관리합니다.

사용자 이름은 제공된 명단을 기준으로 `민동욱(mindw)`처럼 표시합니다. 명단에 없는 사용자명은 그대로 유지합니다. GPU 카드·작업 표·상세창·사용자 필터에 동일하게 적용하며 한글 이름과 원래 사용자명 모두 검색할 수 있습니다. 명단은 `public/app.js`의 `userDisplayNames`에서 관리하며, Slurm 사용자 ID와 필터 값은 바꾸지 않습니다.

상단 **Groups** 버튼은 연구 그룹별 구성원 팝업을 엽니다. RAG&Reasoning, Merging, Knowledge Editing, Agent&Diffusion과 Unassigned(미포함)의 29명을 표시하며, UID는 포함하지 않습니다. 이름은 같은 `userDisplayNames`를 사용하고 한글 별칭이 없는 `nash`는 사용자명만 표시합니다. 그룹 명단은 `public/app.js`의 `researchGroups`에서 관리하는 표시용 정보이며 서버 계정·Slurm 권한과는 별개입니다. 팝업은 닫기 버튼·Esc·바깥 영역 클릭으로 닫을 수 있습니다.

서버 이름 옆 같은 줄의 **On / Off**는 수집기 보고 상태입니다. 최근 3분 이내 보고는 On, 이전 보고는 있지만 3분 이상 새 보고가 없으면 Off이며, 실제 전원을 직접 측정한 값은 아닙니다. 대시보드 조회 실패 또는 유효한 보고가 없는 경우에는 Unknown을 표시합니다. 옆의 **Slurm**은 별도 Slurm 보고의 Drain, Mix, Idle 등 상태이며, Slurm 보고가 오래되거나 없으면 Unknown입니다. 상태 위에 마우스를 올리면 판단 기준과 원문을 확인할 수 있습니다. 서버가 **Off**이면 모든 GPU 슬롯은 비활성 빈 상태로 표시합니다. 마지막 보고의 Job ID·사용자·작업명을 숨기고 UTIL·VRAM은 `—`로 표시하며 그래프를 비웁니다. 이는 사용 가능한 GPU가 아니라 보고가 끊겨 사용할 수 없는 표시 상태입니다. 최신 노드 보고로 On이 되면 작업·계측 표시를 복원합니다. Slurm 작업 목록은 별도 Slurm 보고를 유지합니다.

**My Jobs**에서 Slurm 계정을 한 번 선택하면 버튼으로 내 작업만 보거나 전체 사용자로 돌아갈 수 있습니다. 사용자 필터와 같은 계정을 사용하므로 Running·Pending 및 서버·그룹 조건을 함께 적용할 수 있습니다. 본인이 Slurm에서 할당받은 GPU에는 작은 강조선이 표시됩니다. 선택한 계정과 필터(서버·그룹·상태·내 작업 여부)는 브라우저의 `gpu-dashboard-my-jobs` 설정에 저장됩니다. 검색어는 저장하지 않습니다. 로그인이나 접근 권한 부여 기능은 없습니다.

상세창에서 **Pin job**을 누르면 현재 필터에 맞는 작업 중 맨 위에 표시됩니다. 고정은 ID와 사용자명으로 구분하고 새 Slurm 보고에서 사라지면 해제합니다. **Reset filters**는 계정과 고정을 유지합니다. **My Jobs** 옆 화살표에서 계정을 바꾸거나 **Forget account**로 개인 설정과 고정을 모두 지울 수 있습니다.

대기 작업의 **Priority** 숫자를 누르면 Slurm의 총점과 가중치 적용 후의 항목별 점수가 열립니다. Server1 수집기는 대상 작업이 있으면 최대 15초에 한 번 `sprio`를 일괄 조회합니다. 작업 식별자, 파티션, 총점이 `squeue`와 일치해야 세부 점수를 보냅니다. 점수 조회 실패나 의존성 대기 등으로 일치하는 내역이 없을 때는 총점과 확인 가능한 대기 사유만 표시합니다. 서버가 `labgpu24` 정책과 대기 가중치를 확인한 경우만 `priority_policy=labgpu24_v1`을 전송하고 팝업에 계산식을 표시합니다. 같은 서버에서 해당 사용자가 28일간 할당받은 GPU 시간에 24시간 반감기를 적용하고 `round(10000 / (1 + 가중 GPU 시간 / 24))`로 정책 점수를 정합니다. 실행 가능한 상태로 대기한 시간은 7일에 최대 1,000점입니다. 화면은 실제 `sprio` 기여 점수만 표시하고 점수에서 개인 사용량을 역산하지 않습니다. 반올림과 최저점 처리에 따라 개별 항목의 합이 실제 총점과 다를 수 있습니다. 제한 시간과 경과 시간이 유효한 실행 중 작업은 보고 당시 남은 시간과 제한 도달 예상 시각(KST)도 표시합니다. 작업은 더 일찍 종료될 수 있습니다.

Pending 행의 **Reason**에 마우스를 올리면 짧은 설명이 나오며, 클릭하면 작업 상세창에서 원문과 설명을 확인할 수 있습니다. `QOSGrpGRES`에 해당하는 최신 풀 정보가 있으면 행에 풀의 사용량과 한도를 함께 표시합니다. 상세창에서 해당 서버의 Rule로 이동할 수 있습니다. 내 그룹 표시는 기존에 선택한 계정의 표시용 소속을 사용합니다. Slurm의 대기 사유만으로 시작 시각을 예측하지 않습니다.

모바일에서 두 페이지 상단의 **Install app**으로 홈 화면에 **NLP Status**를 추가할 수 있습니다. 설치 창을 지원하지 않는 경우 Safari와 Chrome의 직접 추가 방법을 안내합니다. 설치 버전은 메인 대시보드에서 시작하며 현재 보고서를 보려면 인터넷 연결이 필요합니다. 오래된 보고서를 오프라인 데이터로 저장하지 않습니다.

Slurm jobs의 **User**와 **Server** 선택은 검색어·작업 상태와 함께 적용됩니다. 서버 필터는 실행 중인 작업의 실제 배정 노드와 Pending 작업의 명시적 요청 노드(`req_node_list`)를 기준으로 합니다. Pending 행에는 **Requested: Server2**처럼 요청 서버와 대기 사유를 함께 표시하며, 요청 노드가 보고되지 않으면 **Server not specified**로 표시합니다. 대기 사유나 `batch_host`로 서버를 추정하지 않습니다. 모든 Pending 작업은 **Unassigned / pending**에서도 확인할 수 있습니다. 여러 서버에 걸친 배정·요청은 해당 서버 각각에서 조회할 수 있으며, 요청 서버가 최종 배정을 의미하지는 않습니다. 15초 자동 갱신 중에도 선택한 조건을 유지하고, **Reset filters**로 모든 작업 필터를 초기화할 수 있습니다. 필터를 바꾸면 첫 페이지부터 표시합니다. Partition과 Elapsed는 작업 상세창에서 확인할 수 있으며, 별도 파티션 필터는 표시하지 않습니다.

Slurm jobs의 **ID**, **Name**, **User**, **Priority** 열 제목을 누르면 첫 클릭에 내림차순, 같은 열을 다시 누르면 오름차순으로 정렬합니다. 다른 열을 선택하면 내림차순부터 시작하며 화살표와 접근성 정렬 상태로 방향을 표시합니다. JOB ID는 숫자 순서를 적용하고 Slurm 배열 작업 ID를 보존합니다. Job name과 User는 화면에 표시된 이름을 기준으로 한글·영문·숫자를 자연스럽게 비교합니다. 전체 필터 결과를 정렬한 뒤 10개씩 페이지를 나누고, 정렬 변경 시 첫 페이지로 이동합니다. 선택한 정렬은 필터 변경·필터 초기화·자동 갱신 중에도 유지되며, 페이지를 새로 열면 원래 수집 순서로 시작합니다.

## Sbatch Top 5

Slurm jobs 제목 옆의 **Ranking** 버튼에서 사용자별 `sbatch` 제출 횟수 상위 5명을 확인합니다.
**Today / This week / This month / All time** 탭은 한국 시간(Asia/Seoul)을 사용하며 주는
월요일 00:00에 시작합니다. 횟수 내림차순, 동률이면 원래 사용자명 순서입니다.
한글 이름은 기존 사용자 명단을 재사용합니다.

집계 대상은 Slurm 회계 DB가 보관한 제출 기록입니다. `sbatch`로 접수된 작업은
성공·실패·취소 상태와 무관하게 세고, 배열 작업은 제출 한 번으로 셉니다.
step, resize, 재실행 기록을 추가 제출로 세지 않습니다. 접수에 실패한 터미널
명령과 `srun`/`salloc` 제출은 대상이 아닙니다. **전체**는 Slurm에 남아 있는
기록 범위입니다. 팝업 하단에는 마지막 집계 시각만 표시합니다.
삭제된 계정은 회계 기록의 숫자 UID로 표시하며, JSON에서 빠진 UID·원본 식별자는
해당 작업의 숫자 필드만 별도로 조회해 보완합니다. 제출 시각과 재실행 식별자는
[Slurm sacct 필드 정의](https://slurm.schedmd.com/sacct.html)에 맞춰 처리합니다.

일반 `mindw` 계정의 `sacct -a` 조회에서는 다른 사용자 이력이 보이지 않는
것을 확인했습니다. 관리자 조회에서는 전체 사용자가 확인되어, 원래 에이전트에
관리자 권한을 부여하지 않고 별도의 읽기 전용 집계기를 사용합니다.
`sbatch_rankings.py`는 root 소유의 systemd 서비스로 실행하며 Slurm 설정이나
작업을 변경하지 않습니다. 제출 명령·작업 이름·경로를 저장하거나 웹에 전송하지
않습니다. 웹에는 네 기간의 Top 5와 합계·집계 시각만 전달합니다.

Server1에 검토한 소스와 `ops/`, `scripts/` 파일을 준비한 뒤 최초 한 번 실행합니다.

```bash
sudo bash /home/mindw/status_agent/cloudflare-status/scripts/install-sbatch-rankings.sh
```

이 명령은 `/usr/local/lib/nlp-status-ranking/sbatch_rankings.py`와
`nlp-status-sbatch-rankings.service`를 설치합니다. 최소한의 중복 제거용 기록은
`/var/lib/nlp-status-ranking/cache.json`에 권한 600으로 저장하고, 집계 결과만
같은 디렉터리의 `sbatch-rankings.json`에 권한 644로 저장합니다. 기존 파일이
있으면 설치 전에 백업하며, 캐시를 지우지 않습니다.

수집기 `config.json`의 `sbatch_rankings_path`에 집계 결과의 절대 경로를 지정하면
기존 Slurm POST에 작은 집계를 함께 전송합니다. 집계기는 30초마다 최근 기록을
확인하고 6시간마다 전체 기록을 재확인합니다. 최초 전체 기록을 읽는 동안에는
대기 상태를 표시합니다. 팝업은 열려 있고 화면이 보일 때만 30초마다 갱신합니다.
수집·전송·브라우저 갱신 주기에 따른 지연이 있으므로 초 단위 즉시 반영은 아닙니다.

`GET /api/sbatch-rankings`는 기존 대시보드의 읽기 권한을 사용하며, 일반
`/api/snapshot` 응답에는 랭킹을 넣지 않습니다. 수집 오류 시 마지막 정상 집계를
오래된 집계로 표시하고, 이전 집계가 없으면 0회로 오인하지 않도록 대기/실패를
표시합니다. 실제 집계 시각과 수신 시각을 따로 검사하므로 오래된 자료를 새로
전송해도 최신으로 표시하지 않습니다.

## Fun Job IDs 공유 보관함 — 현재 화면에서 숨김

현재 Fun IDs 버튼과 팝업은 화면에서 숨겼습니다. 기존 소스·보관 기록·API는
보존하며, 아래는 다시 사용할 때 참고할 기존 기능 설명입니다.
4–10자리의 순수 숫자 Job ID 중 다음 패턴을 자동 기록합니다.

| 패턴 | 예시 |
|---|---|
| 같은 숫자 반복 | `1111`, `2222`, `55555` |
| 오름차순 연속 | `1234`, `12345`, `23456` |
| 내림차순 연속 | `4321`, `54321`, `98765` |
| 한 자리 숫자 뒤가 모두 0인 기념 번호 | `1000`, `9000`, `10000`, `20000`, `100000` |

`22622`, `30003` 같은 대칭 번호와 `1212`, `123123` 같은 묶음 반복은
대상에서 제외합니다. `7890`처럼 순환하는 번호, 배열 작업의 접미사나 별칭도
대상으로 삼지 않습니다.

화면에는 **Job ID와 사용자명만** 간결한 두 열로 표시합니다. Job ID를 숫자 기준
내림차순으로 정렬하므로 자릿수나 발견 시각과 무관하게 가장 큰 번호가 맨 위에 옵니다.
동일 ID는 한 번만 저장하며, 현재 큐에서 사라져도 보관합니다. 검색은 ID·
한글 이름·사용자명을 지원하고 20개씩 더 볼 수 있습니다. 보관함은 다른 화면을
사용하면서 열어 둘 수 있으며 Escape 또는 닫기 버튼으로 닫습니다.

기록의 원본은 Server1 수집기의 `fun-jobs.json`입니다. 기록은 페이지를 닫아 두어도
15초 주기의 실제 Slurm 보고에서 수집되며, Render가 재배포되어도 다음 수집 보고에서
복구됩니다. 발견 시각은 제출 시각이 아니며, 보고 사이에 종료된 짧은 작업은
발견되지 않을 수 있습니다. Slurm 회계 DB에 남아 있는 과거 작업은 아래의
별도 가져오기 명령으로 추가할 수 있습니다. 예시는 보관함에 넣지 않습니다.

수집기 설정 파일의 `fun_jobs_path`에 기존 디렉터리 안의 절대 경로를 지정하면
Slurm 수집기에서만 활성화됩니다. 운영 경로는
`/home/mindw/status_agent/cloudflare-status/fun-jobs.json`입니다. 파일과 별도
`.lock` 파일은 권한 600을 사용하고 새 ID가 추가될 때만 원자적으로 저장합니다.
동시 실행은 잠금으로 조정합니다. 손상된 기록 파일은 덮어쓰지 않으며, 저장 오류는
보관함에 표시하되 기존 GPU·Slurm 보고를 중단하지 않습니다. 최대 1,000개에 도달하면
기존 기록을 보존하고 새 기록 수집 중단을 명시합니다. 장기적으로 같은 ID가 재사용되어도
별개의 실행으로 추가 기록하지 않습니다.

인증된 기존 Slurm POST에 `fun_jobs`를 포함하고, `GET /api/fun-jobs`는 대시보드와
동일한 조회 권한 정책을 사용합니다. 일반 `/api/snapshot`에는 보관함 전체를 넣지
않습니다. 보관함은 열린 동안만 30초마다 조회하며, 닫힘·백그라운드에서는 조회를 멈춥니다.
별도 공개 쓰기 API나 새 외부 DB는 사용하지 않습니다. 주기적인 보고에서는
추가 Slurm 조회를 하지 않으며, 과거 기록 가져오기를 실행할 때만 `sacct`를 조회합니다.

### Slurm 과거 기록 가져오기

`scripts/backfill-fun-jobs.py`는 현재 클러스터의 Job ID 범위 안에서 패턴에 맞는
후보 번호만 지정해 모든 사용자의 회계 기록을 읽습니다. 후보는 512개씩 순차 조회하며,
모든 조회가 성공한 뒤에만 보관함을 변경합니다. 배열 작업·step·heterogeneous
작업을 숫자 Job ID로 오인하지 않도록 제외합니다. 오래된 기록이 삭제되었거나
접근 권한으로 보이지 않는 경우에는 가져올 수 없습니다.

수집기와 같은 디렉터리의 `scripts/` 아래에 스크립트를 두고 다음처럼 실행합니다.
기본 실행은 조회 결과만 확인하며 `--apply`가 있어야 실제 저장합니다.

```bash
cd /home/mindw/status_agent/cloudflare-status
/home/mindw/status_agent/.venv/bin/python scripts/backfill-fun-jobs.py --config config.json
/home/mindw/status_agent/.venv/bin/python scripts/backfill-fun-jobs.py --config config.json --apply
```

저장 직전에 최신 보관함을 잠금 아래 다시 읽고 변경 전 파일을 별도 백업합니다.
기존 ID는 덮어쓰지 않으며, 같은 번호의 회계 기록이 여러 개면 가장 이른 유효 제출일의
기록을 고릅니다. 반복 실행해도 동일 ID는 한 번만 저장됩니다.

과거 기록은 `source: "sacct"`와 `submitted_at`을 함께 저장합니다.
`submitted_at`에는 Slurm의 실제 제출 시각, `first_seen_at`에는 보관함에 가져온 시각을
기록합니다. 패턴·작업명·출처·시각은 원본 기록에 보존하며, 보관함 화면은 ID와 사용자명만
표시합니다. `started_at`은 자동 수집을 켠 날짜로 유지합니다.
기존 필드만 있는 기록도 계속 읽습니다. 배포 시 웹 API·화면을 먼저 갱신하고,
수집기 코드를 교체·재시작한 뒤 가져오기를 실행해야 합니다.

검증: `python3 scripts/test-fun-job-collector.py`와
`python3 scripts/test-fun-job-backfill.py`, `node scripts/test-fun-jobs.mjs`로
패턴·영구 저장·동시 쓰기·과거 기록 중복 방지·오류 격리·조회 권한·
종료 작업 보관·웹서버 재시작 후 복구를 확인합니다.

## 데이터 계약

Job 상세창의 **Requested CPUs**와 **Requested RAM**은 Slurm 요청량입니다. 수집기 래퍼는 `squeue --json`을 한 번 일괄 조회해 원본 에이전트의 200개 상세 조회 한도와 무관하게 요청량을 보완합니다. RAM은 요청 TRES의 전체량을 우선 사용하며, 노드당·CPU당 값만 보고되면 그 범위를 표시합니다. `--mem=0`에 해당하는 노드 메모리 요청은 **All node memory**로, 누락된 값은 **Not reported**로 표시합니다. 원본 에이전트 파일은 수정하지 않습니다.

작업 상세창의 **Requested time limit**는 Slurm의 실행 시간 제한(`--time` / `TimeLimit`)이며, 실제 경과 시간인 **Elapsed**와 별개입니다. 명시적 요청이 없으면 Slurm이 적용한 파티션 기본값도 포함될 수 있습니다. 수집기는 동일한 일괄 조회에서 분 단위 `time_limit`을 `[D-]HH:MM:SS` 또는 `UNLIMITED`로 정규화하며, 화면에서는 `2 days`, `1 hour 30 minutes`, `Unlimited`처럼 표시합니다. 실행·대기 작업 모두 지원하고, 누락·미설정·잘못된 값은 **Not reported**로 표시합니다. 제출 시각이나 예상 종료 시각에서 시간 제한을 추정하지 않습니다.

서버 요약의 CPU·RAM은 Slurm 할당 기준입니다. CPU는 `idle_cpus`를 남은 수량으로 표시하며(`4 free / 64`), `Other` 상태 CPU를 여유 자원으로 더하지 않습니다. RAM은 Slurm `real_memory`에서 `alloc_memory`와 보고된 시스템 예약량(`mem_spec_limit`)을 제외하고 MiB를 GiB로 변환합니다. CPU·RAM은 `남은 용량 / 전체 용량`으로 표시합니다(`CPU 92 free / 128`, `RAM 1284 free / 1500 GiB`). 마우스를 올리거나 서버 상세를 열면 할당량·여유량·총량을 확인할 수 있습니다. 이 수치는 OS의 실제 사용률이 아니며, 작업 조건·예약·스케줄링 정책에 따라 즉시 실행 가능한 양과 다를 수 있습니다. Slurm 보고가 오래됐거나 누락된 경우, 노드가 DOWN·DRAIN 등인 경우에는 여유량을 확정해 표시하지 않습니다. 저장공간과 개별 GPU 카드의 실제 측정값은 유지합니다.

`POST /api/report/node`와 `POST /api/report/slurm`는 기존 연구실 에이전트 JSON 형식을 받습니다. `POST /api/report/cloud-gpu`는 `server`, `system`, `gpus` 형식의 독립 클라우드 노드를 지원합니다. 운영 종료된 노드의 보고는 저장하지 않습니다. `X-Status-Token`은 수신 서버의 비밀 환경 변수 `STATUS_REPORT_TOKEN`과 일치해야 합니다. 공개 열람을 선택해도 데이터 전송 인증은 유지됩니다. 토큰은 소스, URL, 브라우저 JS, Git에 넣지 않습니다. 기존 비공개 Sites로 전송하는 경우에만 별도의 `OAI-Sites-Authorization: Bearer ...` 헤더가 추가로 필요합니다.

`GET /api/snapshot`은 최신 보고만 반환합니다. 호환성을 위해 `history`는 빈 배열로 반환하며 기존 이력 테이블과 데이터는 삭제하지 않습니다. 현재 Render와 Cloudflare 설정은 `SNAPSHOT_AUTH_MODE=public`으로 로그인 없이 조회할 수 있습니다. 기존 Sites 모드는 플랫폼 사용자 인증을 유지합니다. 보고 원문 중 UI에 필요한 필드만 저장하고 서버가 생성한 수신 시각을 사용합니다. 기존 에이전트는 실제 수집 시각을 포함하지 않으므로 수신 시각과 수집 시각은 동일하지 않습니다.

GPU `vram_percent`는 프로세스 메모리의 합계이며 전체 VRAM이 아닙니다. 화면은 `vram_total_used_mb / vram_total_mb`를 사용합니다. 저장·표시 단위는 원래 바이트 계산에 맞춰 MiB/GiB로 해석합니다. `vram_utilization`을 메모리 용량 점유율로 쓰지 않습니다.

GPU 카드에는 작업 ID, 사용자, 작업명, GPU 번호와 사용량이 표시됩니다. UTIL과 VRAM 막대는 각 테마의 기존 사용률 색상을 따릅니다. Modern은 초록·주황·빨강으로, Classic은 초록에서 빨강까지 연속으로 변합니다. My Jobs에서 설정한 계정의 Slurm 할당은 2px 테두리로 표시합니다.

서버별 **Unallocated**는 현재 보고된 Slurm 관리 GPU 중 할당과 관측된 프로세스가 모두 없는 장치 수입니다. Server 4의 GPU 0·1번은 NDMI 전용으로 확인될 때만 미할당 집계에서 제외합니다. Slurm 상태, 장치 매핑이나 수집 결과가 불확실하면 숫자를 생략합니다. 미할당 수는 작업 시작 가능 수를 보장하지 않습니다.

GPU 카드의 사용자·Job은 Slurm의 실제 장치 할당 기준입니다. 서버 요약은 `A6000 × 8 · 1 unallocated` 형태입니다. 제조사·NVL·Blackwell·에디션 수식어는 생략하고, 서로 다른 모델이 있으면 모델별로 개수를 집계합니다. 원본 Slurm 상태는 서버 상세에 유지합니다. 수집기는 `gres_detail`의 IDX와 명시적 할당 노드를 읽고, 각 노드의 `/etc/slurm/gres.conf` File 순서를 NVIDIA `minor_number`에 연결합니다. NVIDIA 표시 번호를 GRES 번호로 가정하지 않으므로 Server3처럼 순서가 다른 경우에도 해당 물리 장치에 연결됩니다. 할당된 GPU에는 프로세스·VRAM 사용이 없어도 사용자와 Job을 표시하며, 사용률·VRAM은 실제 측정값을 유지합니다. 매핑이 불명확하거나 보고가 오래되면 현재 할당을 추정하지 않습니다. 프로세스 정보만 있는 경우에는 `Observed:`로 구분합니다. 현재 파서는 명시적으로 한 노드에 연결되는 할당을 지원하며, 노드별 GRES 대응이 불명확한 다중 노드 보고는 미확인으로 처리합니다. 작업 상세의 할당 장치와 프로세스 관측 장치는 별도로 표시합니다.

노드별 파티션 목록, GPU 온도/전력, 작업 제출 시각은 수집하지 않습니다. 대기 작업의 실행 시간 0:00을 대기시간으로 해석하지 않습니다. 작업 표의 **GPUS**는 요청 GPU 수이며, 작업 상세의 **Requested GPUs**와 **Slurm allocated GPUs**는 각각 요청·할당 TRES의 GPU 수입니다. 같은 일괄 조회로 200개 제한 이후 작업까지 수집하며, 일반 GPU 합계와 모델별 GPU 수를 중복 합산하지 않습니다. **GPUs with observed processes**는 프로세스가 확인된 장치만 표시하므로 할당 수보다 적을 수 있습니다. Slurm GRES 인덱스를 NVIDIA 물리 GPU 번호로 추정해 표시하지 않습니다. 다중 노드 NodeList와 작업 배열 ID도 문자열 그대로 보존합니다. 과거 `sacct` 기록은 이 화면의 범위에 포함하지 않고 수신 응답에 `accounting_status: not_enabled`를 명시합니다.

Server1·2·4의 GPU 카드에는 작업의 Slurm QoS에 따라 작은 그룹·풀 배지를 표시합니다. Server1의 `lg_s1_rag`는 **R&R**, `lg_s1_merging`은 **Merging**, `lg_s1_leesh`는 **Leesh**, Server2의 `lg_s2_editing`은 **Editing**(Knowledge Editing), `lg_s2_agent`는 **A&D**(Agent&Diffusion), `lg_s2_chunmei`는 **Mei**(Chunmei), Server4의 `lg_s4_rag`는 **R&R**, `lg_s4_shared`는 **Shared**, `lg_s4_zuchi`는 **Zuchi**, `lg_s4_leeki`는 **LeeKI**입니다. 배지에 마우스를 올리면 전체 그룹명을 확인할 수 있습니다. 사용자 소속이나 물리 GPU 번호로 구분하지 않으므로 R&R 소속 사용자가 공용 QoS로 실행한 작업도 Shared로 표시합니다. 수집기는 기존 `squeue --json` 일괄 조회에서 작업 ID가 정확히 일치한 QoS만 전달합니다. 미할당·누락·모호한 작업·오래된 보고·Off 상태에는 배지가 없습니다. Server4의 미포함(Unassigned) 사용자 작업에 쓰이는 `lg_s4_open`도 화면에서는 **Shared**로 표시합니다. 이 표시 규칙은 실제 Slurm QoS·권한·할당 한도를 변경하지 않으며, Server1·2의 `_open`에는 배지를 표시하지 않습니다.

상단 **Rule** 버튼은 서버별 GPU 풀 배정 한도를 기존 상세 팝업에 표시합니다. Slurm 수집기가 읽기 전용 `sacctmgr -n -P show qos format=Name,GrpTRES` 일괄 조회를 60초마다 캐시하고, 15초 주기의 대시보드 갱신으로 전달하므로 규칙 변경에 별도 프런트엔드 요청이 필요하지 않습니다. **Allocated**는 해당 서버와 QoS에 배정된 GPU 수, **Limit**는 QoS에 명시된 `gres/gpu` 한도, **Quota left**는 한도에서 배정 수를 뺀 값(최소 0)입니다. Pending 요청이나 사용자의 그룹으로 배정량을 추정하지 않습니다. 서버별 **unallocated**는 Slurm에서 할당하지 않은 GPU 수입니다. 풀에 한도가 남아도 다른 그룹의 할당이나 노드 상태 등으로 즉시 실행하지 못할 수 있습니다. 불확실한 값은 **—**로 표시합니다. `0`은 그대로 표시하며, 명시된 전체 GPU 한도가 없으면 **Not specified**, 조회 실패·3분 이상 지연 시에는 **Current GPU rules unavailable**로 표시합니다. CPU·open 정책은 별도 배정으로 합산하지 않으며, Leesh·Mei·LeeKI·Zuchi 항목은 Rule 팝업에서 제외합니다. 새 QoS의 표시 이름을 모르면 원래 QoS 이름을 보여주고, 기존 그룹은 GPU 배지 이름을 재사용합니다.

Server 4는 매번 수집기가 보고한 Slurm 장치 매핑을 따릅니다. 8장 전부가 등록되면 GPU 0·1번도 일반 슬롯으로 처리하고 Rule에서 NDMI 행을 숨깁니다. 최신 보고에서 GPU 0·1번만 매핑이 없고 나머지 6장에 GRES 인덱스 0–5가 하나씩 확인되면 NDMI 전용 표시와 Rule의 별도 활동 행을 복원합니다. 매핑이 불완전하면 전용 여부를 추정하지 않습니다.

## 기존 수집기를 보존하는 연결

`collector_bridge.py`는 기존 Python 모듈을 읽어서 새 목적지와 인증 헤더를 설정합니다. 원본 파일을 수정하거나 기존 프로세스를 중지하지 않습니다. 실행 환경은 기존 `/home/mindw/status_agent/.venv/bin/python`을 사용합니다. 노드 보고는 각 GPU 서버에서, Slurm 보고는 컨트롤러 하나에서 실행합니다.

자격 증명 파일 형식은 아래와 같습니다. 실제 값은 별도 비밀 파일에 저장하고 권한을 600으로 설정합니다.

```json
{"site_url":"https://status.nlp.io.kr","auth_mode":"cloudflare","report_token":"<secret>"}
```

2026-09-28 도메인 전환 후 기존 `https://temp-status.onrender.com`은 HTTP 404를 반환하므로 수집기의 `site_url`도 `https://status.nlp.io.kr`을 사용합니다. Render 서비스와 전송 토큰은 기존 설정을 유지합니다.

```sh
python collector_bridge.py node --config /secure/path/lattice.json --once
python collector_bridge.py slurm --config /secure/path/lattice.json --once
```

`--once`는 JSON 성공 응답까지 검증합니다. 상시 실행할 때만 해당 옵션을 제거합니다. 다른 환경에 설치할 때는 대상 서버의 실제 사용자 홈과 서비스 관리 방식을 확인한 뒤 자동 시작을 등록합니다. 롤백은 새로 추가한 Lattice 수집 프로세스만 중지하면 됩니다.

`auth_mode: cloudflare`는 Render에서도 사용하는 전송 토큰 인증 방식입니다. 기본 전송 주기는 15초이며 설정 파일의 `report_interval_sec`로 1~300초 범위에서 변경할 수 있습니다. 실패 시 재시도 간격을 최대 5분까지 늘리고, 성공하면 기본 주기로 돌아갑니다. 메인 화면은 정상 상태에서 15초마다 조회하고 D1 일일 한도 초과 시 재설정 시각을 표시합니다. 이미 소진된 일일 한도는 코드 배포로 초기화되지 않으며 UTC 자정(한국 시간 오전 9시)에 초기화됩니다. [D1 요금제와 한도](https://developers.cloudflare.com/d1/platform/pricing/)

기존 Sites용 설정은 `auth_mode` 생략 또는 `sites`를 사용하며 `sites_bypass_token`도 필요합니다. Cloudflare 설치 도구 `scripts/install-collectors.py`는 기존 Lattice 서비스와 원본 에이전트를 유지하고 별도 서비스를 등록합니다.

## 서버별 저장공간

각 서버의 Storage 영역은 `Main disk: / 99.1% used · 15 GiB free` 형식으로 표기합니다. GiB 단위이며 수집한 `used / (used + free)`를 퍼센트와 그래프에 함께 사용합니다. 일반 사용자가 쓸 수 없는 예약 공간을 제외합니다. 전체 용량과 사용량은 서버 상세에서 확인합니다. 잔여량은 에이전트가 보고한 `free_disk_gb`와 `free_subdisk_gb`만 사용합니다. 필수 값이 누락되거나 모순되면 사용률을 추정하지 않습니다.

브리지가 원본 에이전트의 실제 `DISK_PATH`와 `SUBDISK_PATH`를 `disk_path`, `subdisk_path`로 함께 전송합니다. 2026-09-26 확인한 경로는 다음과 같으며, 서버 전체의 디스크를 합산한 값은 아닙니다.

| 서버 | 기본 파일시스템 | 추가 파일시스템 |
| --- | --- | --- |
| Server1 | `/` | `/mnt/raid5` |
| Server2 | `/` | `/mnt/raid5` |
| Server3 | `/` | `/data` |
| Server4 | `/` | `/data` |

연구실 에이전트가 이미 전송하는 `psutil.disk_usage(...).free`는 유지합니다. 클라우드 브리지는 `shutil.disk_usage(...).free`를 사용합니다. Linux에서 이 값은 일반 사용자가 사용할 수 있는 블록(`f_bavail`)을 사용하며, 디스크 조회가 실패하면 해당 용량을 `null`로 전송합니다.

### Storage 팝업과 하루 두 번 집계

`Rule` 옆의 `Storage`(모바일에서는 더보기)를 열면 Server 1~4의 디스크별 상위 3명이 표시됩니다. Data disk가 기본입니다. 각 카드의 사용량과 여유 공간은 기존 노드 보고를 따르고, 사용자별 집계 완료 시각은 별도로 표시합니다. 측정 후 14시간(다음 집계까지 12시간과 처리 여유 2시간)이 지나거나 노드 보고가 오래되면 순위에 Stale을 표시합니다. 이때나 순위 합이 현재 사용 공간보다 클 때는 사용자별 그래프와 비율을 숨깁니다.

- 메인 디스크는 `/home/<계정>`, 데이터 디스크는 위 표의 추가 파일시스템 바로 아래에 있는 연구실 계정 폴더를 집계합니다. 계정 목록은 `storage_rankings.py`의 `USERS`에서 관리합니다. 파일 소유자와 폴더의 사용자가 다를 수 있습니다.
- `mindw`는 스캔과 순위에서 제외합니다. 관리자가 사용한 공간과 시스템 파일 등은 Other used에 포함됩니다. NAS와 하위 마운트, 심볼릭 링크를 따라가지 않습니다. 동일 디스크의 하드 링크는 처음 만날 때만 집계합니다.
- 매일 한국 시간 00시와 12시에 각 서버에서 집계를 시작합니다. 설치할 때는 타이머만 다시 시작합니다. 실행 중인 집계는 이어가고 완료한 디스크는 같은 오전 또는 오후에 다시 읽지 않습니다.
- Main disk와 Data disk를 차례로 읽습니다. 집계 시간, CPU 사용량, RAM 사용량에 별도 상한을 두지 않습니다. 학습 작업을 우선하도록 낮은 실행 우선순위와 집계기 스왑 차단을 유지합니다. 디스크가 바쁘면 집계만 잠시 멈추고 여유가 생기면 이어갑니다.
- 이전 집계가 다음 예약 시각까지 이어지면 중복 실행하지 않습니다. 14시간 경과 표시는 실행 중인 집계에 영향을 주지 않습니다. 집계에 실패하면 해당 디스크의 직전 정상 값을 유지합니다.
- 읽기 전용 바인드 경로를 사용합니다. 집계기에는 네트워크나 보고 토큰이 없습니다. 노드 브리지가 `/var/lib/nlp-status-storage/rankings.json`에서 읽은 상위 사용자명과 사용 바이트, 집계 시각만 기존 보고에 첨부합니다. 공개 대시보드에서는 이 값도 공개됩니다. 팝업을 열어도 추가 스캔이나 API 요청이 발생하지 않습니다.

관리자 Mac에서 최신 노드 브리지를 적용한 후 아래 명령으로 검사 및 설치합니다. 선택적으로 `Server1` 등의 SSH 별칭을 뒤에 추가하면 해당 서버에만 적용합니다. 비밀번호는 각 SSH 터미널에 입력합니다.

```bash
python3 scripts/install-storage.py --check
python3 scripts/install-storage.py
```

서버에서 `systemctl list-timers nlp-status-storage.timer`와 `sudo journalctl -u nlp-status-storage.service -n 15`로 동작을 확인합니다. 중단하려면 `sudo systemctl disable --now nlp-status-storage.timer` 후 `sudo systemctl stop nlp-status-storage.service`를 실행합니다. 중단 시에도 마지막 캐시는 유지됩니다. 공개 순위까지 없애려면 집계 중단 후 서버에서 `sudo mv /var/lib/nlp-status-storage/rankings.json /var/lib/nlp-status-storage/rankings.disabled`로 캐시를 보관합니다.

예약과 별도로 두 디스크를 지금 한 번 다시 집계하려면 Mac에서 `python3 scripts/install-storage.py --run-now`를 실행합니다. 이 옵션은 설치 후 저장공간 집계기만 다시 시작합니다. 진행 중이던 집계는 처음부터 다시 하고, 디스크별로 새 결과가 완성될 때까지 기존 순위를 유지합니다.

## BARO 대여 서버

2026-12-29부터 BARO4(4장), BARO2(2장)를 별도 클라우드 카드로 표시합니다. 같은 호스트명을 사용하므로 보고 시 이름을 명시합니다. CPU와 RAM은 호스트 실측치이며, GPU별로 NVIDIA 연산 프로세스가 관찰된 사용자와 개수, UTIL, VRAM을 보여줍니다. 두 서버 모두 `/`의 여유 공간을 보고합니다. GPU UUID와 PID는 수집기 내부에서만 사용하며, 명령행과 SSH 접속 정보는 보내지 않습니다. Slurm 및 Rule 집계에 포함되지 않습니다.

- `agents/baro_agent.py`는 Python 3, requests, nvidia-smi를 사용합니다. 설치 위치는 두 서버의 `~/.local/share/nlp-baro-status/`(0700)입니다. 로그인 없이도 사용자 crontab이 매분 `flock -n`으로 단일 수집기의 실행을 보장합니다. 정상 주기는 15초이며 연속 오류 시 최대 5분까지 간격을 늘립니다.
- POST 경로는 `/api/report/cloud-gpu`입니다. `X-Status-Node`와 `server.name`은 일치해야 합니다. `X-Status-Token`에는 신뢰하는 서버에서 발급한 해당 노드 전용 값만 사용합니다. `src/worker.js`의 `baroLeases`에 등록한 대여 식별자로 `HMAC-SHA256(STATUS_REPORT_TOKEN, "cloud-gpu:<name>:<lease>")`의 소문자 hex를 생성해 SSH로 해당 호스트의 `report.token`(0600)에 전달합니다. 공용 키는 대여 서버에 저장하지 않습니다.
- 수동 점검은 설치 디렉터리에서 `python3 -I baro_agent.py BARO4 --once`로 합니다. BARO2에서는 이름을 바꿉니다. 반납 시 사용자 crontab의 해당 줄과 실행 중인 수집기를 정리하고 전용 키를 삭제합니다. 서버에 접근할 수 없더라도 `baroLeases`에서 해당 항목을 삭제하고 배포하면 그 키가 폐기됩니다. 다시 대여할 때는 새 식별자를 사용합니다.

## 운영 종료된 노드

Baro(`baro-1`)는 2026-09-27 대여 종료에 따라 대시보드에서 제외했습니다. API는 저장된 Baro 보고를 스냅샷에서 제외하고, 인증된 후속 node/cloud-gpu 보고에도 `410 node_retired`를 반환해 다시 등록되지 않게 합니다. Server1~4와 Slurm 수집에는 영향을 주지 않습니다. 대여 종료된 서버에 접속하거나 원격 파일을 변경할 필요는 없습니다.

## 개발 및 검증

Node 24와 pnpm을 사용합니다. macOS와 Linux에서 `pnpm test`를 실행하면 빌드 후 JavaScript와 Python 3 테스트가 모두 실행됩니다. 배포할 정적 파일을 추가할 때는 `scripts/static-assets.mjs`의 목록에 등록하면 Worker 빌드와 Render 캐시에 함께 적용됩니다.

```sh
pnpm install --frozen-lockfile
pnpm db:generate
pnpm test
pnpm deploy:check
node scripts/preview.mjs
```

마이그레이션은 `drizzle/`에서 Sites 배포 전에 적용됩니다. 로컬 미리보기는 127.0.0.1:4173의 메모리 SQLite를 사용하며 로그인 사용자를 모의합니다. 로컬 수신용 토큰은 `preview-local-only`이고 배포 코드에는 포함되지 않습니다. Cloudflare 배포는 영구 D1을 사용하고, Render 배포는 최신 보고만 메모리에 보관합니다.

검증: 전송 인증, 공개/비공개 조회 정책, 입력 오류, 빈 작업 목록, 0과 null의 구분, 최신 보고 덮어쓰기, 이력 접근 제거, 한도 초과 응답과 UTC 재설정 경계, 수집기 재시도 간격을 검사합니다. 브라우저에서는 한도 안내, 수동 재시도, 15초 조회/3분 유효 기간, 이전 데이터의 지연 표시와 모바일 레이아웃을 확인합니다.

## Cloudflare Workers 배포

Cloudflare에서 이 저장소의 `main` 브랜치를 연결한 뒤, Worker의 **Settings → Build**에서 아래 값을 사용합니다.

| 설정 | 값 |
| --- | --- |
| Worker 이름 | `temp-status` |
| Root directory | 저장소 루트 |
| Build command | `pnpm run build` |
| Deploy command | `pnpm run deploy` |

기존 `npx wrangler deploy` 명령도 저장소에 고정한 Wrangler와 루트 설정을 사용하므로 그대로 실행할 수 있습니다. `pnpm deploy:check`는 실제 게시 없이 번들·설정을 검사합니다.

`wrangler.jsonc`의 `main`은 화면과 API를 함께 제공하는 `dist/server/index.js`입니다. `dist/`를 static assets 디렉터리로 설정하지 않습니다. 이 폴더에는 서버 코드도 포함되어 있습니다. 빌드 시 Sites용 Wrangler 설정이나 가짜 데이터베이스 ID를 생성하지 않습니다.

Wrangler는 `package.json`과 lockfile에 고정되어 있으며, `pnpm-workspace.yaml`은 `esbuild`와 `workerd`에만 설치 스크립트 실행을 허용합니다. `ERR_PNPM_IGNORED_BUILDS`를 피하기 위해 CI에서 대화형 `pnpm approve-builds`를 실행하거나 전체 패키지에 스크립트 실행을 허용할 필요가 없습니다.

루트 설정의 `DB`는 첫 배포 시 Wrangler가 D1을 자동 생성·연결하는 바인딩입니다. Workers Builds용 API 토큰에 계정의 **D1 Edit** 권한이 필요합니다. 권한이 없다는 오류가 발생하면 Cloudflare의 **My Profile → API Tokens**에서 해당 빌드 토큰을 수정하거나 필요한 권한을 가진 토큰을 Build 설정에 지정합니다. 기존 데이터베이스를 연결하려면 `wrangler.jsonc`의 `DB` 항목에 실제 `database_name`과 `database_id`를 추가합니다.

[Workers Builds 설정](https://developers.cloudflare.com/workers/ci-cd/builds/configuration/), [D1 자동 생성](https://developers.cloudflare.com/changelog/post/2025-10-24-automatic-resource-provisioning/), [pnpm 패키지 실행 정책](https://pnpm.io/settings#allowbuilds)

## Cloudflare 실시간 데이터 연결

Worker 배포와 실제 클러스터 데이터 이전은 별도 단계입니다. 기존 Sites와 Server1~4 수집기는 기존 목적지를 계속 사용합니다.

1. `pnpm exec wrangler d1 info DB`로 조회한 DB가 Cloudflare Worker의 `DB` 바인딩과 같은지 확인하고, `pnpm run db:migrate:remote`로 테이블을 생성합니다. 로컬 검증에는 `pnpm run db:migrate:local`을 사용합니다. 현재 자동 생성 이름은 `temp-status-db`이며, 직접 이름을 바꾸거나 다른 DB에 연결했다면 루트 설정의 `DB`에 해당 이름과 ID를 추가해야 합니다.
2. Workers의 **Settings → Variables & Secrets**에서 런타임 Secret `STATUS_REPORT_TOKEN`을 설정합니다. Build 전용 변수에만 넣으면 런타임에서 사용할 수 없습니다.
3. 현재 루트 설정은 사용자가 선택한 공개 열람(`SNAPSHOT_AUTH_MODE=public`)입니다. 별도의 로그인 설정이 필요하지 않습니다.
4. [단계별 안내](SETUP.md)의 설치 명령으로 각 서버에 별도 Cloudflare 수집기를 등록한 뒤 실제 수신을 확인합니다.

화면과 API를 함께 실행하는 Cloudflare Workers + D1 구성이 현재 코드와 맞습니다. GitHub Pages는 정적 화면만 제공하므로 별도 백엔드가 필요합니다.
