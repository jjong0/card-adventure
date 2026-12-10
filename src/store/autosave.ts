// src/store/autosave.ts
// 자동 저장 (spec §7): 진행 상태가 바뀌면 잠깐 모았다가 지금 슬롯에 저장한다.
// 노드 완료·상점 구매·카드 편성 변경이 모두 상태 변화라 여기서 한꺼번에 다룬다.
// 플레이 시간은 매초 바뀌므로 그것만으로는 저장하지 않고 30초마다, 그리고 창을 닫거나 숨길 때 저장한다.
// 구글로 로그인했으면 브라우저에 저장한 뒤 조금 모았다가 클라우드에도 올린다 (cloud.ts).
import { useGameStore } from './gameStore';
import { deleteCloudSlot, pushSlot } from './cloud';
import { deleteSlot, writeSlot } from './saveRepository';

const DEBOUNCE_MS = 400;
const PLAYTIME_SAVE_MS = 30_000;
/** 클라우드에는 이만큼 모았다가 올린다 (자주 바뀌어도 쓰기 횟수를 줄이려고) */
const CLOUD_DEBOUNCE_MS = 3_000;
/** 바뀌어도 저장할 필요가 없는 값 */
const IGNORED = new Set(['playTimeSec', 'lastLost', 'slot']);
// gameOver는 바뀌면 바로 처리해야 해서 따로 본다

let timer: ReturnType<typeof setTimeout> | null = null;
let failed = false;
let cloudTimer: ReturnType<typeof setTimeout> | null = null;

/** 지금 슬롯의 세이브를 클라우드에 올린다 (now면 바로, 아니면 모았다가) */
function scheduleCloud(slot: number, now = false) {
  if (cloudTimer) clearTimeout(cloudTimer);
  const push = () => {
    cloudTimer = null;
    const s = useGameStore.getState();
    if (s.slot === slot && !s.gameOver) pushSlot(slot, s.toSave()).catch(() => {}); // 오프라인 등으로 실패해도 다음 저장 때 다시 올린다
  };
  if (now) push();
  else cloudTimer = setTimeout(push, CLOUD_DEBOUNCE_MS);
}

/** leaving: 창을 닫거나 숨길 때 (클라우드에도 바로 올린다) */
export function saveNow(leaving = false): boolean {
  if (timer) clearTimeout(timer);
  timer = null;
  const s = useGameStore.getState();
  if (s.slot === null) return true;
  // 너즐록 게임 오버: 그 자리에서 세이브를 지운다. 새로고침으로 전투 전 세이브를 이어하지 못하게
  if (s.gameOver) {
    deleteSlot(s.slot);
    deleteCloudSlot(s.slot).catch(() => {});
    return true;
  }
  const ok = writeSlot(s.slot, s.toSave());
  failed = !ok;
  if (ok) scheduleCloud(s.slot, leaving);
  return ok;
}

/** 마지막 저장이 실패했는지 (화면에 경고를 띄우는 용도) */
export const lastSaveFailed = () => failed;

/** 앱 시작 시 한 번 호출. 해제 함수를 돌려준다 */
export function startAutosave(): () => void {
  const unsubscribe = useGameStore.subscribe((s, prev) => {
    if (s.slot === null) return;
    const changed = (Object.keys(s) as (keyof typeof s)[]).some((k) => typeof s[k] !== 'function' && !IGNORED.has(k) && s[k] !== prev[k]);
    if (s.gameOver && !prev.gameOver) return void saveNow();
    if (!changed) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(saveNow, DEBOUNCE_MS);
  });
  const interval = setInterval(saveNow, PLAYTIME_SAVE_MS);
  const onHide = () => document.visibilityState === 'hidden' && saveNow(true);
  const onLeave = () => saveNow(true);
  window.addEventListener('pagehide', onLeave);
  document.addEventListener('visibilitychange', onHide);
  return () => {
    unsubscribe();
    clearInterval(interval);
    window.removeEventListener('pagehide', onLeave);
    document.removeEventListener('visibilitychange', onHide);
  };
}
