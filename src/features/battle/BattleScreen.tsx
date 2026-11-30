// 전투 화면 (spec §8 화면 5): 전장 + 정보창 + 메시지 상자 + 명령 패널, 이벤트를 하나씩 재생
import { AnimatePresence } from 'framer-motion';
import { useEffect, useRef, useState } from 'react';
import { fixJosa } from '../../core/battle';
import type { BattleState } from '../../core/types';
import { useBattleStore } from '../../store/battleStore';
import { CommandPanel } from './CommandPanel';
import { Field } from './Field';
import { InfoCard } from './InfoCard';
import { MessageBox } from './MessageBox';
import { MoveEffect, ShakeLayer } from './MoveEffect';
import { PartyBalls } from './PartyBalls';
import { eventDuration } from './playback';

interface Props {
  /** 도망쳤을 때. 없으면 도망칠 수 없다 (트레이너전) */
  onRun?: () => void;
  /** 승부가 난 뒤 버튼을 눌렀을 때 */
  onEnd: (state: BattleState) => void;
  /** 결과 창 버튼 문구 (이겼을 때 / 졌을 때) */
  endLabel: { win: string; lose: string };
  /** 가방 (없으면 전투 중 가방을 쓸 수 없다) */
  bag?: Record<string, number>;
  /** 배경 장소 (battleEnv). 없으면 풀밭 */
  env?: string;
  /** 상대 트레이너 (야생이면 없음): 전투 시작 때 그림과 "○○이(가) 승부를 걸어왔다!"를 잠시 보여준다 */
  trainer?: { name: string; srcs: string[] };
}

/** 트레이너 등장 연출 시간 (ms) */
const INTRO_MS = 1300;
/** 포켓몬을 내보낸 뒤 파티 몬스터볼 줄을 보여주는 시간 (ms) */
const BALLS_MS = 1800;

export function BattleScreen({ onRun, onEnd, endLabel, bag, env, trainer }: Props) {
  const { state, shown, queue, current, act, next, skip } = useBattleStore();
  const [detail, setDetail] = useState<string | null>(null);
  const busy = queue.length > 0;
  // 트레이너 등장: 첫 이벤트(상대가 포켓몬을 내보냄)를 재생하기 전에 잠시 멈춘다
  const [introDone, setIntroDone] = useState(!trainer);
  const intro = !introDone && !current && queue.length > 0;

  // 파티 몬스터볼 줄: 대결 시작(트레이너 등장 중)에는 양쪽, 포켓몬을 내보낼 때마다 그쪽을 잠깐 보여준다
  const [balls, setBalls] = useState({ player: false, enemy: false });
  const ballTimers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  const cue = shown?.cue;
  useEffect(() => {
    if (!cue || cue.kind !== 'enter') return;
    const side = cue.side;
    setBalls((b) => ({ ...b, [side]: true }));
    clearTimeout(ballTimers.current[side]);
    ballTimers.current[side] = setTimeout(() => setBalls((b) => ({ ...b, [side]: false })), BALLS_MS);
  }, [cue?.key]);
  useEffect(() => () => Object.values(ballTimers.current).forEach(clearTimeout), []);

  // 이벤트 재생: 방금 보여준 이벤트의 표시 시간이 지나면 다음 이벤트
  useEffect(() => {
    if (!queue.length) return;
    const t = setTimeout(
      () => {
        setIntroDone(true);
        next();
      },
      intro ? INTRO_MS : current ? eventDuration(current) : 0,
    );
    return () => clearTimeout(t);
  }, [queue, current, next, intro]);

  if (!state || !shown) return null;
  const ended = !busy && state.result !== 'ongoing';

  return (
    <div className="relative h-full w-full select-none">
      <ShakeLayer effect={shown.effect}>
        <Field state={state} shown={shown} env={env} trainerSrcs={trainer?.srcs} />
        <MoveEffect effect={shown.effect} />
      </ShakeLayer>

      {/* 파티 몬스터볼 줄 (야생은 상대가 한 마리라 내 쪽만) */}
      <div className="pointer-events-none absolute left-10 top-[146px]">
        <AnimatePresence>{!state.wild && (intro || balls.enemy) && <PartyBalls key="enemy" view={shown.enemy} side="enemy" />}</AnimatePresence>
      </div>
      <div className="pointer-events-none absolute right-10 top-[276px]">
        <AnimatePresence>{(intro || balls.player) && <PartyBalls key="player" view={shown.player} side="player" />}</AnimatePresence>
      </div>

      {/* 트레이너가 포켓몬을 내보내기 전에는 상대 정보를 숨긴다 */}
      {!intro && (
        <div className="absolute left-10 top-8">
          <InfoCard side="enemy" mon={state.enemy.party[shown.enemy.activeIdx]} shown={shown.enemy} />
        </div>
      )}
      <div className="absolute right-10 top-[318px]">
        <InfoCard side="player" mon={state.player.party[shown.player.activeIdx]} shown={shown.player} />
      </div>

      <div className="absolute inset-x-0 bottom-0 grid h-[200px] grid-cols-[1fr_460px] gap-3 border-t-2 border-line bg-bg p-3">
        <MessageBox
          text={intro && trainer ? fixJosa(`${trainer.name}이(가) 승부를 걸어왔다!`) : shown.message}
          detail={busy ? null : detail}
          busy={busy}
          onNext={() => {
            setIntroDone(true);
            next();
          }}
          onSkip={() => {
            setIntroDone(true);
            skip();
          }}
        />
        <CommandPanel state={state} shown={shown} busy={busy || ended} onRun={onRun} onAct={act} onHover={setDetail} bag={bag} />
      </div>

      {ended && (
        <div className="absolute inset-0 flex items-center justify-center bg-bg/70">
          <div className="w-[420px] rounded-2xl border border-line bg-surface p-8 text-center shadow-2xl">
            <p className={`font-title text-[44px] ${state.result === 'win' ? 'text-accent' : 'text-text-dim'}`}>
              {state.result === 'win' ? '승리!' : '패배…'}
            </p>
            <p className="mt-2 font-pixel text-[15px] text-text-dim">{state.turn - 1}턴 만에 승부가 났다.</p>
            <button
              type="button"
              onClick={() => onEnd(state)}
              autoFocus
              className="mt-6 rounded-lg bg-accent px-6 py-2.5 font-pixel text-[18px] font-bold text-bg hover:brightness-110 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
            >
              {endLabel[state.result === 'win' ? 'win' : 'lose']}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
