import { describe, expect, it } from 'vitest';
import chaptersJson from '../data/chapters.json';
import type { ChapterData } from '../core/types';
import { leaderLines, rivalLines } from './dialogue';

const chapters = chaptersJson as ChapterData[];

describe('대사', () => {
  it('모든 챕터 관장에게 도전·승리 대사가 있다', () => {
    for (const c of chapters) {
      expect(leaderLines(c.leader.key, 'before').length, c.leader.name).toBeGreaterThan(0);
      expect(leaderLines(c.leader.key, 'after').length, c.leader.name).toBeGreaterThan(0);
    }
  });

  it('라이벌전이 있는 챕터에는 라이벌 대사가 있다', () => {
    for (const c of chapters.filter((x) => x.rivals)) expect(rivalLines(c.chapter).length, `${c.chapter}장`).toBeGreaterThan(0);
  });
});
