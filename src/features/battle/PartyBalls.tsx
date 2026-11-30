// 파티 몬스터볼 줄 (원작처럼 대결 시작·교체 때 잠깐 보인다): 최대 6칸.
// 싸울 수 있는 포켓몬은 몬스터볼, 상태이상이면 노란 테, 기절하면 회색, 빈 칸은 테두리만.
import { motion, useReducedMotion } from 'framer-motion';
import type { ShownSide } from './playback';

const SLOTS = 6;

function Ball({ state }: { state: 'ok' | 'status' | 'fainted' | 'empty' }) {
  if (state === 'empty') {
    return <circle cx="10" cy="10" r="7.5" fill="none" stroke="#5B6B84" strokeWidth="1.5" strokeDasharray="2 2" />;
  }
  const top = state === 'fainted' ? '#6B7385' : '#E34B4B';
  const bottom = state === 'fainted' ? '#9AA2B1' : '#F4F4F4';
  return (
    <g>
      <path d="M2.5 10 A7.5 7.5 0 0 1 17.5 10 Z" fill={top} />
      <path d="M2.5 10 A7.5 7.5 0 0 0 17.5 10 Z" fill={bottom} />
      <circle cx="10" cy="10" r="7.5" fill="none" stroke={state === 'status' ? '#F2C14E' : '#1B2233'} strokeWidth={state === 'status' ? 2 : 1.5} />
      <line x1="2.5" y1="10" x2="17.5" y2="10" stroke="#1B2233" strokeWidth="1.5" />
      <circle cx="10" cy="10" r="2.4" fill="#F4F4F4" stroke="#1B2233" strokeWidth="1.2" />
    </g>
  );
}

/** side: 상대는 왼쪽에서, 나는 오른쪽에서 밀려 들어온다 */
export function PartyBalls({ view, side }: { view: ShownSide; side: 'player' | 'enemy' }) {
  const reduce = useReducedMotion();
  const slots = Array.from({ length: SLOTS }, (_, i) => {
    const m = view.mons[i];
    if (!m) return 'empty' as const;
    if (m.hp <= 0) return 'fainted' as const;
    return m.ailment !== 'none' ? ('status' as const) : ('ok' as const);
  });
  const alive = view.mons.filter((m) => m.hp > 0).length;
  const dir = side === 'enemy' ? -1 : 1;
  return (
    <motion.div
      className="flex items-center gap-1 rounded-full border border-line bg-bg/85 px-2.5 py-1.5 shadow-lg"
      initial={{ opacity: 0, x: reduce ? 0 : 40 * dir }}
      animate={{ opacity: 1, x: 0 }}
      exit={{ opacity: 0, x: reduce ? 0 : 40 * dir }}
      transition={{ duration: reduce ? 0 : 0.25, ease: 'easeOut' }}
      role="img"
      aria-label={`${side === 'enemy' ? '상대' : '내'} 포켓몬 ${view.mons.length}마리 중 ${alive}마리가 싸울 수 있다`}
    >
      {slots.map((s, i) => (
        <svg key={i} width="20" height="20" viewBox="0 0 20 20" aria-hidden>
          <Ball state={s} />
        </svg>
      ))}
    </motion.div>
  );
}
