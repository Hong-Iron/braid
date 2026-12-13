# Braid Feature Map (`FEATURE_MAP.md`)

> 에이전트 컨텍스트 표준화 지도 — 탐색 전 추측성 전체 검색 대신 이 지도와 `docs/feature-map.yaml`에서 정확한 진입 파일과 API 경로를 찾습니다.

| 단축키 · 위치 | 화면 / 기능 | 진입 컴포넌트 | 핵심 백엔드 서비스 | 주요 API |
| --- | --- | --- | --- | --- |
| `⌘1` | 홈 (깃허브식 잔디심기 · 캘린더 · TODO 리스트) | `web/src/views/HomeView.tsx` | `server/services/telemetry.ts`, `server/db.ts` | `/api/home/activity`, `/api/todos/*`, `/send-to-task` |
| `⌘2` | 통합 워크스페이스 · 병렬 서브 세션 | `web/src/views/WorkspaceView.tsx` | `server/services/runner.ts`, `handoff.ts`, `router.ts` | `/api/threads/*`, `/subsessions`, `/merge`, `/handoff` |
| `⌘3` | 테스크 보드 (Kanban) | `web/src/views/TasksView.tsx` | `server/services/runner.ts`, `server/db.ts` | `/api/tasks`, `/api/tasks/:id/run` |
| `⌘4` | 토큰 · 비용 분석 · 일일 예산 가드 | `web/src/views/TelemetryView.tsx` | `server/services/telemetry.ts`, `router.ts` | `/api/telemetry/overview`, `/api/budgets` |
| `⌘5` | 프로젝트별 역할 · 파이프라인 · 실시간 모델 | `web/src/views/RoutingView.tsx` | `server/services/router.ts`, `server/adapters/*` | `/api/projects/:id/roles`, `/api/pipelines`, `/api/routing/*` |
| `⌘6` | 프로젝트 지식 저널 (4단계 자동 축적 · 하네스 공유) | `web/src/views/KnowledgeView.tsx` | `server/services/knowledge.ts`, `runner.ts`, `mcp-bridge.ts` | `/api/knowledge/*`, `/knowledge/backfill`, `/knowledge/sync` |
| `⌘, › 일반` | 설정 (6종 테마) & 상시 5h/주간 잔여 HUD | `web/src/views/SettingsView.tsx` | `server/services/quotas.ts`, `server/db.ts` | `/api/settings`, `/api/quotas`, `/api/quotas/limits` |
| `⌘, › 스케줄러` | 예약 스케줄러 · 5시간 롤링 리뉴얼 | `web/src/views/SchedulerView.tsx` | `server/services/scheduler.ts`, `runner.ts` | `/api/schedules`, `/presets/five-hour`, `/logs` |
| `⌘, › 세션` | 통합 세션 · 서브 세션 탐색 · 삭제 & 결과물 인스펙터 | `web/src/views/SessionsView.tsx` | `server/services/inspector.ts`, `telemetry.ts` | `/api/sessions`, `/inspect`, `DELETE /api/sessions` |
| `⌘, › 스킬 · 검증` | 공유 스킬 · Graphify · 신뢰 피라미드 검증 | `web/src/views/SkillsView.tsx` | `server/services/skills.ts`, `graphify.ts`, `arch-lint.ts`, `formal-verify.ts` | `/api/skills/*`, `/api/projects/:id/graphify`, `/trust-pyramid` |
| `⌘, › 프로젝트 · MCP` | 프로젝트 · Git Worktree · MCP 브리지 | `web/src/views/ProjectsMcpView.tsx` | `server/services/connectors.ts`, `git.ts`, `mcp-bridge.ts` | `/api/projects`, `/api/connectors/*` |

## 표준 검증 CLI 명령어

```bash
npm run typecheck           # server · web · tests 전체 strict TypeScript 타입 검사
npm run verify              # 타입 검사 + 4단계 전체 신뢰 피라미드 검증 + 증거 아티팩트 생성 (.braid/evidence/)
npm run verify:arch         # 1단계: 결정론적 디렉터리 경계 · 도피성 주석 · any · 보안 · 테마 정적 린트
npm run verify:feature-map  # 2단계: docs/feature-map.yaml 내 모든 경로 실존 여부 드리프트 검증
npm run verify:pbt          # 3단계: fast-check 속성 기반 테스트 (PBT 불변조건 무작위 탐색)
npm run verify:formal       # 4단계: 핵심 동시성 상태 머신 유계 모델 체킹 (데드락 · 경합 조건 0건 검증)
npm run cli -- health       # 실행 중인 로컬 서버 헬스 · 쿼터 상태 점검
npm run cli -- graph        # 현재 프로젝트 Graphify 지식 그래프 즉시 재구축
```
