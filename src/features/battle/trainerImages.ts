// 전투 상대 트레이너 그림 후보 (assets.json). 앞에서부터 처음으로 있는 파일을 쓴다. 야생은 없음.
import assets from '../../data/assets.json';
import type { Opponent } from '../../core/encounter';

const leaders = assets.leaders as Record<string, string>;
const classes = assets.trainerClasses as Record<string, string>;

/** leaderKey: 이번 챕터 관장 키 (관장전 상대의 그림) */
export function trainerImages(op: Opponent, leaderKey: string): string[] {
  if (op.kind === 'wild') return [];
  if (op.kind === 'leader') return [leaders[leaderKey]].filter(Boolean);
  if (op.rival) return [assets.rival];
  const own = op.trainerClass ? classes[op.trainerClass] : undefined;
  return [own, op.kind === 'elite' ? assets.eliteDefault : undefined].filter((s): s is string => !!s);
}
