// 대화 화면 확인용: 주소에 ?test=talk&leader=falkner (또는 &rival=8) 를 붙이면 그 대사를 바로 연다
import assets from '../../data/assets.json';
import { bossTitle } from '../../core/encounter';
import { leaderLines, rivalLines } from '../../content/dialogue';
import { chapters } from '../../lib/dex';
import { battleEnv } from '../battle/BattleBackdrop';
import { DialogueScreen } from './DialogueScreen';

export function DialogueTestScreen() {
  const q = new URLSearchParams(window.location.search);
  const rival = q.get('rival');
  const ch = rival ? chapters.find((c) => c.chapter === Number(rival)) : chapters.find((c) => c.leader.key === (q.get('leader') ?? 'falkner'));
  if (!ch) return <p className="p-8 font-pixel">없는 관장·챕터</p>;
  const title = bossTitle(ch.chapter);
  const leaders = assets.leaders as Record<string, string>;
  const props = rival
    ? { speaker: '라이벌', srcs: [assets.rival], lines: rivalLines(ch.chapter), env: battleEnv(ch.chapter, false) }
    : {
        speaker: title ? `${title} ${ch.leader.name}` : ch.leader.name,
        srcs: [leaders[ch.leader.key]].filter(Boolean),
        lines: [...leaderLines(ch.leader.key, 'before'), ...leaderLines(ch.leader.key, 'after')],
        env: battleEnv(ch.chapter, true),
      };
  return <DialogueScreen key={window.location.search} {...props} onDone={() => window.location.reload()} />;
}
