// 전장: 발판 위 스프라이트(상대 앞모습, 내 쪽 뒷모습)와 등장·공격·피격·기절 연출
import { motion, useAnimationControls, useReducedMotion } from 'framer-motion';
import { useEffect } from 'react';
import { Sprite } from '../../components/Sprite';
import type { BattleState, Side } from '../../core/types';
import { useAssetImage } from '../../lib/assetImage';
import { dex } from '../../lib/dex';
import { BattleBackdrop } from './BattleBackdrop';
import { TYPE_FX } from './effects';
import type { Cue, Shown } from './playback';
import { STAT_COLOR, StatArrows } from './StatArrows';

const LAYOUT = {
  // 스프라이트 발 위치 = BattleBackdrop의 발판 중심 (PLATFORMS)
  enemy: { sprite: 'left-[940px] top-[240px]', scale: 2.4, maxHeight: 220, dir: 1 },
  player: { sprite: 'left-[370px] top-[456px]', scale: 2.8, maxHeight: 280, dir: -1 },
} as const;

/**
 * 피격 번쩍임 색: 직전에 상대가 쓴 기술의 타입 색. 반동·독처럼 상대 기술이 아닌 데미지는 흰색.
 * 연타 기술은 피격이 여러 번 이어지므로 기술 이벤트 직후 몇 개의 연출 신호까지 같은 기술로 본다.
 */
function hitColor(shown: Shown, side: Side, cueKey: number) {
  const e = shown.effect;
  const mv = e && e.side !== side && cueKey - e.key <= 6 ? dex.moves[e.moveId] : undefined;
  return mv ? TYPE_FX[mv.type].glow : '#FFFFFF';
}

function BattleSprite({ side, state, shown }: { side: Side; state: BattleState; shown: Shown }) {
  const controls = useAnimationControls();
  const reduce = useReducedMotion();
  const view = shown[side];
  const mon = state[side].party[view.activeIdx];
  const cue: Cue | null = shown.cue?.side === side ? shown.cue : null;
  const { dir } = LAYOUT[side];

  useEffect(() => {
    if (!cue) {
      controls.set({ opacity: view.visible ? 1 : 0, x: 0, y: 0 });
      return;
    }
    if (reduce) {
      controls.set({ opacity: cue.kind === 'faint' ? 0 : 1, x: 0, y: 0 });
      return;
    }
    if (cue.kind === 'enter') {
      controls.set({ opacity: 0, x: 90 * dir, y: 0 });
      controls.start({ opacity: 1, x: 0, transition: { duration: 0.4, ease: 'easeOut' } });
    } else if (cue.kind === 'attack') {
      controls.start({ x: [0, -36 * dir, 0], y: [0, 18 * dir, 0], transition: { duration: 0.3 } });
    } else if (cue.kind === 'hit') {
      // 타입 색으로 두 번 번쩍이며 공격 반대 방향으로 밀려남
      const c = hitColor(shown, side, cue.key);
      const off = `drop-shadow(0 0 0px ${c}) brightness(1)`;
      const on = `drop-shadow(0 0 16px ${c}) brightness(1.9)`;
      controls.start({
        filter: [off, on, off, on, off],
        opacity: [1, 0.7, 1, 0.7, 1],
        x: [0, 18 * dir, 18 * dir, 0],
        transition: { duration: 0.5 },
      });
    } else if (cue.kind === 'statUp' || cue.kind === 'statDown') {
      const c = cue.kind === 'statUp' ? STAT_COLOR.up : STAT_COLOR.down;
      controls.start({
        filter: [`drop-shadow(0 0 0px ${c})`, `drop-shadow(0 0 14px ${c})`, `drop-shadow(0 0 0px ${c})`],
        transition: { duration: 0.5 },
      });
    } else {
      controls.start({ y: 70, opacity: 0, transition: { duration: 0.5, ease: 'easeIn' } });
    }
    // cue.key가 바뀔 때만 연출. visible은 cue가 없을 때의 초기 표시에만 쓴다
  }, [cue?.key, view.visible]);

  return (
    <div className={`absolute ${LAYOUT[side].sprite} -translate-x-1/2 -translate-y-full`}>
      <motion.div animate={controls} initial={{ opacity: 0 }} className="flex items-end justify-center">
        <Sprite speciesId={mon.card.speciesId} name={mon.name} back={side === 'player'} scale={LAYOUT[side].scale} maxHeight={LAYOUT[side].maxHeight} />
      </motion.div>
      {(cue?.kind === 'statUp' || cue?.kind === 'statDown') && <StatArrows key={cue.key} up={cue.kind === 'statUp'} />}
    </div>
  );
}

/**
 * 상대 트레이너 (원작처럼 전투 시작 때 발판 위에 서 있다가, 포켓몬을 내보내면 오른쪽으로 물러난다).
 * 그림이 없으면 아무것도 그리지 않는다.
 */
function TrainerSprite({ srcs, away }: { srcs: string[]; away: boolean }) {
  const src = useAssetImage(srcs);
  const reduce = useReducedMotion();
  if (!src) return null;
  return (
    <motion.img
      src={src}
      alt=""
      draggable={false}
      className="absolute -translate-x-1/2 -translate-y-full"
      style={{ left: 940, top: 246, width: 208, height: 208, imageRendering: 'pixelated' }}
      initial={false}
      animate={away ? { x: 180, opacity: 0 } : { x: 0, opacity: 1 }}
      transition={{ duration: reduce ? 0 : 0.45, ease: 'easeIn' }}
      aria-hidden
    />
  );
}

export function Field({ state, shown, env, trainerSrcs }: { state: BattleState; shown: Shown; env?: string; trainerSrcs?: string[] }) {
  return (
    <div className="absolute inset-x-0 top-0 h-[520px] overflow-hidden">
      <BattleBackdrop env={env} />
      {trainerSrcs && trainerSrcs.length > 0 && <TrainerSprite srcs={trainerSrcs} away={shown.enemy.visible} />}
      <BattleSprite side="enemy" state={state} shown={shown} />
      <BattleSprite side="player" state={state} shown={shown} />
    </div>
  );
}
