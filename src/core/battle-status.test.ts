// src/core/battle-status.test.ts  (vitest)
// 변화기 묶음: 방어·버티기, 벽, 날씨, 씨뿌리기, 저주, 사슬묶기, 헤롱헤롱, 기충전, 잠자기, 대타출동, 조이기, 하품, 울부짖기,
// 설치기(스텔스록·압정뿌리기·독압정)와 고속스핀, 검은눈빛, 앙코르, 배턴터치
import { describe, expect, it } from 'vitest';
import speciesList from '../data/species.json';
import moves from '../data/moves.json';
import typeChart from '../data/typeChart.json';
import { battle, canEscape, createBattle, type BattleOptions } from './battle';
import { usableMoves } from './heldItems';
import type { BattleAction, BattleState, Card, Dex, Move, Species, TypeChart } from './types';

const dex: Dex = {
  species: Object.fromEntries((speciesList as Species[]).map((s) => [s.id, s])),
  moves: moves as unknown as Record<string, Move>,
  typeChart: typeChart as TypeChart,
};
const moveId = (slug: string) => Object.values(dex.moves).find((m) => m.slug === slug)!.id;
const IV31 = { hp: 31, atk: 31, def: 31, spAtk: 31, spDef: 31, spd: 31 };
const ZERO = { hp: 0, atk: 0, def: 0, spAtk: 0, spDef: 0, spd: 0 };
const card = (speciesId: string, level: number, slugs: string[], uid = `${speciesId}-${level}`): Card => ({
  uid, speciesId, lineId: speciesId, level, exp: 0, star: 1, dupProgress: 0,
  ivBase: IV31, ivAlloc: ZERO, ivPoints: 0, learnedMoves: slugs.map(moveId), moves: slugs.map(moveId), heldItem: null,
});
const use = (slug: string): BattleAction => ({ kind: 'move', moveId: moveId(slug) });
const start = (p: Card[], e: Card[], seed = 1, opts: BattleOptions = {}) => createBattle(p, e, dex, seed, opts);
const me = (s: BattleState) => s.player.party[s.player.activeIdx];
const foe = (s: BattleState) => s.enemy.party[s.enemy.activeIdx];

/** 시드를 바꿔가며 조건을 만족하는 결과 찾기 (명중·확률 효과용) */
function findTurn(make: () => BattleState, act: BattleAction, pred: (s: BattleState) => boolean) {
  for (let seed = 1; seed < 500; seed++) {
    const s = battle({ ...make(), seed }, act, dex);
    if (pred(s)) return s;
  }
  throw new Error('조건을 만족하는 시드 없음');
}

describe('방어·버티기', () => {
  it('방어: 그 턴 상대의 공격을 막는다', () => {
    const s = battle(start([card('143', 50, ['protect'])], [card('445', 60, ['dragon-claw'])]), use('protect'), dex);
    expect(me(s).currentHp).toBe(me(s).stats.hp);
    expect(s.log.join('\n')).toContain('몸을 지켰다');
  });

  it('연달아 쓰면 실패할 수 있고, 실패하면 연속 횟수가 초기화된다', () => {
    const make = () => {
      const s = start([card('143', 50, ['protect'])], [card('1', 5, ['growl'])]);
      s.player.party[0].vol.protectStreak = 3; // 성공 확률 1/27
      return s;
    };
    const failed = findTurn(make, use('protect'), (s) => !s.player.party[0].vol.protected);
    expect(failed.player.party[0].vol.protectStreak).toBe(0);
    expect(failed.log.join('\n')).toContain('실패');
  });

  it('버티기: 기절할 공격을 HP 1로 버틴다', () => {
    const s0 = start([card('143', 50, ['endure'])], [card('445', 100, ['dragon-claw'])]);
    s0.player.party[0].currentHp = 5;
    const s = battle(s0, use('endure'), dex);
    expect(me(s).currentHp).toBe(1);
  });
});

describe('리플렉터·빛의장막', () => {
  it('리플렉터: 5턴 동안 우리 편이 받는 물리 데미지 절반 (급소 제외)', () => {
    const hits = (screen: boolean) => {
      const out: number[] = [];
      for (let seed = 1; seed <= 20; seed++) {
        const s0 = start([card('143', 50, ['growl'])], [card('68', 50, ['tackle'])], seed);
        if (screen) s0.player.screens.reflect = 5;
        const s = battle(s0, use('growl'), dex);
        out.push(me(s).stats.hp - me(s).currentHp);
      }
      return out;
    };
    const plain = hits(false);
    const halved = hits(true);
    halved.forEach((d, i) => expect(d).toBeLessThanOrEqual(plain[i]));
    expect(halved.reduce((a, b) => a + b)).toBeLessThan(plain.reduce((a, b) => a + b) * 0.7);
  });

  it('쓰면 5턴, 턴이 지나면 줄고 이미 있으면 실패', () => {
    let s = battle(start([card('121', 50, ['light-screen'])], [card('1', 5, ['growl'])]), use('light-screen'), dex);
    expect(s.player.screens.lightScreen).toBe(4); // 이번 턴 끝에 한 번 줄었다
    s = battle(s, use('light-screen'), dex);
    expect(s.log.join('\n')).toContain('실패');
  });
});

describe('날씨', () => {
  it('쾌청: 불꽃 기술 ×1.5', () => {
    const dmg = (sun: boolean) => {
      const s0 = start([card('6', 50, ['flamethrower'])], [card('143', 60, ['growl'])], 7);
      if (sun) s0.weather = { kind: 'sun', turns: 5 };
      const s = battle(s0, use('flamethrower'), dex);
      return foe(s).stats.hp - foe(s).currentHp;
    };
    expect(dmg(true)).toBeGreaterThan(dmg(false) * 1.3);
  });

  it('모래바람: 바위·땅·강철이 아니면 턴 끝에 최대 HP 1/16', () => {
    const s = battle(start([card('445', 50, ['sandstorm'])], [card('143', 50, ['growl'])]), use('sandstorm'), dex);
    expect(s.weather).toEqual({ kind: 'sand', turns: 4 });
    expect(me(s).currentHp).toBe(me(s).stats.hp); // 한카리아스(땅)는 멀쩡
    expect(foe(s).currentHp).toBe(foe(s).stats.hp - Math.floor(foe(s).stats.hp / 16));
  });
});

describe('씨뿌리기·저주·조이기', () => {
  it('씨뿌리기: 턴 끝에 상대 HP 1/8을 빼앗는다', () => {
    const make = () => {
      const s = start([card('1', 50, ['leech-seed'])], [card('143', 50, ['growl'])]);
      s.player.party[0].currentHp = 50;
      return s;
    };
    const s = findTurn(make, use('leech-seed'), (x) => foe(x).vol.seeded);
    const drain = Math.floor(foe(s).stats.hp / 8);
    expect(foe(s).currentHp).toBe(foe(s).stats.hp - drain);
    expect(me(s).currentHp).toBe(50 + drain);
  });

  it('씨뿌리기는 풀 타입에 효과 없음', () => {
    const s = battle(start([card('1', 50, ['leech-seed'])], [card('1', 50, ['growl'])]), use('leech-seed'), dex);
    expect(foe(s).vol.seeded).toBe(false);
  });

  it('저주(고스트 아님): 공격·방어 +1, 스피드 −1', () => {
    const s = battle(start([card('143', 50, ['curse'])], [card('1', 5, ['harden'])]), use('curse'), dex);
    expect(me(s).stages).toMatchObject({ atk: 1, def: 1, spd: -1 });
  });

  it('저주(고스트): 자기 HP 절반을 깎고, 상대는 턴마다 1/4', () => {
    const s = battle(start([card('94', 50, ['curse'])], [card('143', 50, ['growl'])]), use('curse'), dex);
    expect(me(s).currentHp).toBe(me(s).stats.hp - Math.floor(me(s).stats.hp / 2));
    expect(foe(s).vol.cursed).toBe(true);
    expect(foe(s).currentHp).toBe(foe(s).stats.hp - Math.floor(foe(s).stats.hp / 4));
  });

  it('김밥말이: 맞은 뒤 턴 끝마다 1/8', () => {
    const s = findTurn(
      () => start([card('23', 50, ['wrap'])], [card('143', 50, ['growl'])]),
      use('wrap'),
      (x) => foe(x).vol.trapTurns > 0,
    );
    const next = battle(s, use('wrap'), dex); // 다음 턴에도 조인다
    expect(next.log.filter((l) => l.includes('조여서 데미지')).length).toBe(2);
    expect(foe(next).currentHp).toBeLessThan(foe(s).currentHp);
  });
});

describe('사슬묶기·헤롱헤롱·하품', () => {
  it('사슬묶기: 상대가 마지막에 쓴 기술을 못 쓰게 한다', () => {
    const s0 = start([card('143', 50, ['tackle'])], [card('143', 50, ['disable', 'harden'])], 1, { ai: 'random' });
    s0.player.party[0].vol.lastMoveId = moveId('tackle');
    // 상대(잠만보)가 사슬묶기를 쓰는 시드를 찾는다
    const s = findTurn(() => structuredClone(s0), use('tackle'), (x) => me(x).vol.disabled !== null);
    expect(me(s).vol.disabled?.moveId).toBe(moveId('tackle'));
    expect(usableMoves(me(s), dex.moves)).not.toContain(moveId('tackle'));
  });

  it('헤롱헤롱: 걸리면 절반 확률로 움직이지 못한다', () => {
    const s = findTurn(
      () => start([card('39', 50, ['attract'])], [card('143', 50, ['growl'])]),
      use('attract'),
      (x) => foe(x).vol.infatuated,
    );
    let stuck = 0;
    for (let seed = 1; seed <= 40; seed++) {
      const t = battle({ ...s, seed }, use('attract'), dex);
      if (t.log.join('\n').includes('헤롱헤롱해서')) stuck++;
    }
    expect(stuck).toBeGreaterThan(8);
    expect(stuck).toBeLessThan(32);
  });

  it('하품: 다음 턴 끝에 잠든다', () => {
    const s1 = battle(start([card('143', 50, ['yawn'])], [card('1', 50, ['growl'])]), use('yawn'), dex);
    expect(foe(s1).ailment).toBe('none');
    const s2 = battle(s1, use('yawn'), dex);
    expect(foe(s2).ailment).toBe('sleep');
  });
});

describe('기충전·잠자기·대타출동·울부짖기', () => {
  it('기충전: 두 번째는 실패', () => {
    const s1 = battle(start([card('143', 50, ['focus-energy'])], [card('1', 5, ['growl'])]), use('focus-energy'), dex);
    expect(me(s1).vol.focusEnergy).toBe(true);
    expect(battle(s1, use('focus-energy'), dex).log.join('\n')).toContain('실패');
  });

  it('잠자기: HP를 모두 회복하고 2턴 잠든다, HP가 가득하면 실패', () => {
    const s0 = start([card('143', 50, ['rest'])], [card('1', 5, ['growl'])]);
    s0.player.party[0].currentHp = 10;
    s0.player.party[0].ailment = 'poison';
    const s = battle(s0, use('rest'), dex);
    expect(me(s).currentHp).toBe(me(s).stats.hp);
    expect(me(s).ailment).toBe('sleep');
    expect(battle(start([card('143', 50, ['rest'])], [card('1', 5, ['growl'])]), use('rest'), dex).log.join('\n')).toContain('가득');
  });

  it('대타출동: HP 1/4로 대타를 만들고, 대타가 공격과 변화기를 대신 받는다', () => {
    const s1 = battle(start([card('143', 50, ['substitute'])], [card('1', 5, ['tackle', 'growl'])], 1, { ai: 'random' }), use('substitute'), dex);
    const cost = Math.floor(me(s1).stats.hp / 4);
    // 첫 턴엔 상대가 먼저 움직일 수도 있으니 대타 이후 HP만 확인
    expect(me(s1).vol.substitute).toBeGreaterThan(0);
    expect(me(s1).currentHp).toBeLessThanOrEqual(me(s1).stats.hp - cost);
    const hp = me(s1).currentHp;
    for (let seed = 1; seed <= 10; seed++) {
      const t = battle({ ...s1, seed }, use('substitute'), dex);
      expect(me(t).currentHp).toBe(hp); // 몸통박치기는 대타가 받고, 울음소리는 막힌다
      expect(me(t).stages.atk).toBe(0);
    }
  });

  it('울부짖기: 트레이너전은 상대를 교체시키고, 야생전은 실패', () => {
    const trainer = battle(start([card('143', 50, ['roar'])], [card('1', 20, ['growl']), card('4', 20, ['growl'])]), use('roar'), dex);
    expect(trainer.enemy.activeIdx).toBe(1);
    const wild = battle(start([card('143', 50, ['roar'])], [card('1', 20, ['growl'])], 1, { wild: true }), use('roar'), dex);
    expect(wild.log.join('\n')).toContain('실패');
  });
});

describe('설치기', () => {
  it('스텔스록: 들어오는 포켓몬이 바위 상성 × 1/8을 받는다 (리자몽 4배 → 1/2)', () => {
    const s1 = battle(start([card('76', 50, ['stealth-rock', 'roar'])], [card('143', 50, ['growl']), card('6', 50, ['growl'])]), use('stealth-rock'), dex);
    expect(s1.enemy.hazards.stealthRock).toBe(true);
    const s2 = battle(s1, use('roar'), dex);
    expect(s2.enemy.activeIdx).toBe(1);
    expect(foe(s2).currentHp).toBe(foe(s2).stats.hp - Math.floor(foe(s2).stats.hp / 2));
  });

  it('압정뿌리기는 3겹까지, 비행 타입은 밟지 않는다', () => {
    const s0 = start([card('143', 50, ['roar'])], [card('1', 50, ['growl']), card('18', 50, ['growl'])]);
    s0.enemy.hazards.spikes = 3;
    const s = battle(s0, use('roar'), dex);
    expect(foe(s).currentHp).toBe(foe(s).stats.hp); // 피존투(비행)
    const t0 = start([card('143', 50, ['spikes'])], [card('1', 50, ['growl'])]);
    t0.enemy.hazards.spikes = 3;
    expect(battle(t0, use('spikes'), dex).log.join('\n')).toContain('실패');
  });

  it('독압정 2겹: 맹독, 독 타입이 들어오면 걷어낸다', () => {
    const s0 = start([card('143', 50, ['roar'])], [card('143', 50, ['growl'], 'a'), card('4', 50, ['growl'])]);
    s0.enemy.hazards.toxicSpikes = 2;
    expect(foe(battle(s0, use('roar'), dex)).ailment).toBe('toxic');
    const t0 = start([card('143', 50, ['roar'])], [card('143', 50, ['growl'], 'a'), card('1', 50, ['growl'])]);
    t0.enemy.hazards.toxicSpikes = 2;
    const t = battle(t0, use('roar'), dex);
    expect(foe(t).ailment).toBe('none');
    expect(t.enemy.hazards.toxicSpikes).toBe(0);
  });

  it('쓰러진 뒤 들어온 포켓몬도 설치기를 밟고, 그걸로 쓰러질 수 있다', () => {
    const s0 = start([card('445', 100, ['earthquake'])], [card('4', 5, ['growl']), card('6', 50, ['growl'])]);
    s0.enemy.hazards.stealthRock = true;
    s0.enemy.party[1].currentHp = 10;
    const s = battle(s0, use('earthquake'), dex);
    expect(s.result).toBe('win');
    expect(s.knockouts).toHaveLength(2);
  });

  it('고속스핀: 우리 편 설치기를 걷어낸다', () => {
    const s0 = start([card('91', 50, ['rapid-spin'])], [card('143', 50, ['growl'])]);
    s0.player.hazards = { stealthRock: true, spikes: 2, toxicSpikes: 1, stickyWeb: false };
    const s = findTurn(() => structuredClone(s0), use('rapid-spin'), (x) => foe(x).currentHp < foe(x).stats.hp);
    expect(s.player.hazards).toEqual({ stealthRock: false, spikes: 0, toxicSpikes: 0, stickyWeb: false });
  });
});

describe('검은눈빛·앙코르·배턴터치', () => {
  it('검은눈빛: 교체할 수 없고 교체 행동은 무시된다, 고스트는 걸리지 않는다', () => {
    const s0 = start([card('143', 50, ['tackle']), card('1', 50, ['tackle'])], [card('94', 50, ['mean-look'])]);
    const s1 = battle(s0, use('tackle'), dex);
    expect(me(s1).vol.cantEscape).toBe(true);
    expect(canEscape(me(s1))).toBe(false);
    expect(battle(s1, { kind: 'switch', toIdx: 1 }, dex)).toBe(s1);
    const ghost = battle(start([card('143', 50, ['mean-look'])], [card('94', 50, ['growl'])]), use('mean-look'), dex);
    expect(foe(ghost).vol.cantEscape).toBe(false);
  });

  it('앙코르: 상대가 마지막에 쓴 기술만 쓰게 되고, 이번 턴에 고른 기술도 그걸로 바뀐다', () => {
    // 쥬피썬더가 먼저 움직인다. 상대(보통 AI)는 몸통박치기를 골랐지만 울음소리가 나간다
    const s0 = start([card('135', 50, ['encore'])], [card('1', 50, ['growl', 'tackle'])]);
    s0.enemy.party[0].vol.lastMoveId = moveId('growl');
    const s = battle(s0, use('encore'), dex);
    expect(foe(s).vol.encore?.moveId).toBe(moveId('growl'));
    expect(usableMoves(foe(s), dex.moves)).toEqual([moveId('growl')]);
    expect(s.log.join('\n')).toContain('이상해씨의 울음소리!');
    expect(me(s).currentHp).toBe(me(s).stats.hp);
  });

  it('배턴터치: 고른 포켓몬에게 랭크 변화와 대타를 넘긴다', () => {
    const s0 = start([card('143', 50, ['baton-pass'], 'a'), card('1', 50, ['tackle'], 'b'), card('4', 50, ['tackle'], 'c')], [card('16', 5, ['harden'])]);
    s0.player.party[0].stages.atk = 2;
    s0.player.party[0].vol.substitute = 30;
    const s = battle(s0, { kind: 'move', moveId: moveId('baton-pass'), toIdx: 2 }, dex);
    expect(s.player.activeIdx).toBe(2);
    expect(me(s).stages.atk).toBe(2);
    expect(me(s).vol.substitute).toBe(30);
    expect(s.player.party[0].stages.atk).toBe(0);
  });
});

describe('필드 효과: 순풍·트릭룸·중력·신비의부적', () => {
  it('트릭룸: 같은 우선도면 느린 쪽이 먼저 움직인다', () => {
    const s0 = start([card('143', 50, ['tackle'])], [card('25', 50, ['tackle'])]); // 잠만보(느림) vs 피카츄(빠름)
    const first = (s: BattleState) => s.log.findIndex((l) => l.includes('잠만보의 몸통박치기')) < s.log.findIndex((l) => l.includes('피카츄의 몸통박치기'));
    expect(first(battle(s0, use('tackle'), dex))).toBe(false);
    const t0 = structuredClone(s0);
    t0.trickRoom = 5;
    expect(first(battle(t0, use('tackle'), dex))).toBe(true);
  });

  it('순풍: 우리 편 스피드 ×2, 4턴', () => {
    const s0 = start([card('143', 50, ['tailwind', 'tackle'])], [card('108', 50, ['tackle'])]);
    const s1 = battle(s0, use('tailwind'), dex);
    expect(s1.player.tailwind).toBe(3);
  });

  it('중력: 비행 타입도 땅 기술을 맞는다', () => {
    const s0 = start([card('50', 50, ['earthquake'])], [card('16', 50, ['harden'])]);
    expect(foe(battle(s0, use('earthquake'), dex)).currentHp).toBe(foe(s0).stats.hp);
    s0.gravity = 5;
    expect(foe(battle(s0, use('earthquake'), dex)).currentHp).toBeLessThan(foe(s0).stats.hp);
  });

  it('신비의부적: 상대의 상태이상을 막는다', () => {
    const s0 = start([card('143', 50, ['harden'])], [card('25', 50, ['thunder-wave'])]);
    s0.player.safeguard = 5;
    const s = battle(s0, use('harden'), dex);
    expect(me(s).ailment).toBe('none');
    expect(s.log.join('\n')).toContain('신비의 베일');
  });
});

describe('그 밖의 변화기', () => {
  it('배북: HP 절반을 깎고 공격 +6', () => {
    const s = battle(start([card('143', 50, ['belly-drum'])], [card('1', 5, ['harden'])]), use('belly-drum'), dex);
    expect(me(s).stages.atk).toBe(6);
    expect(me(s).currentHp).toBe(me(s).stats.hp - Math.floor(me(s).stats.hp / 2));
  });

  it('아픔나누기: 두 HP의 평균으로 맞춘다', () => {
    const s0 = start([card('94', 50, ['pain-split'])], [card('143', 50, ['harden'])]);
    s0.player.party[0].currentHp = 20;
    const avg = Math.floor((20 + foe(s0).currentHp) / 2);
    const s = battle(s0, use('pain-split'), dex);
    expect(me(s).currentHp).toBe(avg);
    expect(foe(s).currentHp).toBe(avg);
  });

  it('길동무: 상대 기술로 쓰러지면 상대도 쓰러진다', () => {
    const s0 = start([card('94', 50, ['destiny-bond'])], [card('76', 70, ['earthquake']), card('1', 5, ['harden'])]); // 팬텀이 딱구리보다 빠르다
    const s = battle(s0, use('destiny-bond'), dex);
    expect(s.player.party[0].currentHp).toBe(0);
    expect(s.enemy.party[0].currentHp).toBe(0);
  });

  it('흑안개: 양쪽 랭크를 모두 되돌린다', () => {
    const s0 = start([card('109', 50, ['haze'])], [card('1', 5, ['harden'])]);
    s0.enemy.party[0].stages.atk = 4;
    s0.player.party[0].stages.def = -2;
    const s = battle(s0, use('haze'), dex);
    expect(foe(s).stages.atk).toBe(0);
    expect(me(s).stages.def).toBe(0);
  });

  it('원한: 상대가 마지막에 쓴 기술 PP −4', () => {
    const s0 = start([card('94', 50, ['spite'])], [card('1', 5, ['harden'])]);
    const id = moveId('harden');
    s0.enemy.party[0].vol.lastMoveId = id;
    const before = s0.enemy.party[0].pp[id];
    const s = battle(s0, use('spite'), dex);
    expect(foe(s).pp[id]).toBe(before - 4 - 1); // 원한 −4, 이번 턴에 단단해지기를 한 번 더 썼다
  });

  it('아쿠아링: 턴 끝마다 1/16 회복', () => {
    const s0 = start([card('131', 50, ['aqua-ring'])], [card('1', 5, ['harden'])]);
    s0.player.party[0].currentHp = 50;
    const s = battle(s0, use('aqua-ring'), dex);
    expect(me(s).currentHp).toBe(50 + Math.floor(me(s).stats.hp / 16));
  });

  it('잠꼬대: 잠든 채로 자기 다른 기술을 쓴다, 깨어 있으면 실패', () => {
    const s0 = start([card('143', 50, ['sleep-talk', 'tackle'])], [card('143', 50, ['harden'])]);
    s0.player.party[0].ailment = 'sleep';
    s0.player.party[0].sleepTurns = 2;
    const s = battle(s0, use('sleep-talk'), dex);
    expect(s.log.join('\n')).toContain('잠만보의 몸통박치기!');
    expect(battle(start([card('143', 50, ['sleep-talk', 'tackle'])], [card('1', 5, ['harden'])]), use('sleep-talk'), dex).log.join('\n')).toContain('실패');
  });

  it('손가락흔들기: 공격기 하나가 나간다', () => {
    const s = battle(start([card('35', 50, ['metronome'])], [card('143', 50, ['harden'])]), use('metronome'), dex);
    expect(s.log.filter((l) => l.startsWith('삐삐의 ')).length).toBe(2);
  });

  it('텍스처: 자기 첫 기술 타입이 되고, 교체하면 돌아온다', () => {
    const s1 = battle(start([card('137', 50, ['conversion', 'flamethrower']), card('1', 50, ['tackle'])], [card('1', 5, ['harden'])]), use('conversion'), dex);
    expect(me(s1).types).toEqual(['fire']);
    const s2 = battle(s1, { kind: 'switch', toIdx: 1 }, dex);
    expect(s2.player.party[0].types).toEqual(['normal']);
  });

  it('특성·더블배틀 전용 기술은 아무 일도 없다', () => {
    const s = battle(start([card('143', 50, ['skill-swap'])], [card('1', 5, ['harden'])]), use('skill-swap'), dex);
    expect(s.log.join('\n')).toContain('아무 일도 일어나지 않았다');
  });
});

describe('방어·가드 변형', () => {
  it('킹실드: 공격을 막고 접촉한 상대 공격 −1, 변화기는 막지 않는다', () => {
    const s = battle(start([card('681', 50, ['kings-shield'])], [card('143', 50, ['tackle'])]), use('kings-shield'), dex);
    expect(me(s).currentHp).toBe(me(s).stats.hp);
    expect(foe(s).stages.atk).toBe(-1);
    const t = battle(start([card('681', 50, ['kings-shield'])], [card('143', 50, ['growl'])]), use('kings-shield'), dex);
    expect(me(t).stages.atk).toBe(-1); // 울음소리는 통과
  });

  it('니들가드: 접촉한 상대가 최대 HP 1/8 데미지', () => {
    const s = battle(start([card('652', 50, ['spiky-shield'])], [card('143', 50, ['tackle'])]), use('spiky-shield'), dex);
    expect(foe(s).currentHp).toBe(foe(s).stats.hp - Math.floor(foe(s).stats.hp / 8));
  });

  it('패스트가드: 선공기를 막는다', () => {
    const s = battle(start([card('143', 50, ['quick-guard'])], [card('25', 50, ['quick-attack'])]), use('quick-guard'), dex);
    expect(me(s).currentHp).toBe(me(s).stats.hp);
  });

  it('마룻바닥세워막기: 나온 첫 턴에만', () => {
    const s0 = start([card('143', 50, ['mat-block'])], [card('1', 5, ['harden'])]);
    const s1 = battle(s0, use('mat-block'), dex);
    expect(s1.log.join('\n')).not.toContain('실패');
    expect(battle(s1, use('mat-block'), dex).log.join('\n')).toContain('실패');
  });
});

describe('회복류', () => {
  it('치료방울: 벤치까지 파티 전체 상태이상을 고치고, 벤치는 idx가 붙은 이벤트', () => {
    const s0 = start([card('113', 50, ['heal-bell'], 'a'), card('1', 50, ['tackle'], 'b')], [card('1', 5, ['harden'])]);
    s0.player.party[0].ailment = 'burn';
    s0.player.party[1].ailment = 'paralysis';
    const s = battle(s0, use('heal-bell'), dex);
    expect(s.player.party.map((m) => m.ailment)).toEqual(['none', 'none']);
    expect(s.events).toContainEqual({ type: 'status', side: 'player', ailment: 'none', idx: 1 });
  });

  it('희망사항: 다음 턴 끝에 최대 HP 1/2 회복', () => {
    const s0 = start([card('143', 50, ['wish', 'harden'])], [card('1', 5, ['harden'])]);
    s0.player.party[0].currentHp = 20;
    const s1 = battle(s0, use('wish'), dex);
    expect(me(s1).currentHp).toBe(20);
    const s2 = battle(s1, use('harden'), dex);
    expect(me(s2).currentHp).toBe(20 + Math.floor(me(s2).stats.hp / 2));
  });

  it('치유소원: 자신은 쓰러지고 다음 포켓몬이 모두 회복', () => {
    const s0 = start([card('143', 50, ['healing-wish'], 'a'), card('1', 50, ['tackle'], 'b')], [card('1', 5, ['harden'])]);
    s0.player.party[1].currentHp = 5;
    s0.player.party[1].ailment = 'poison';
    const s1 = battle(s0, use('healing-wish'), dex);
    expect(s1.player.party[0].currentHp).toBe(0);
    const s2 = battle(s1, { kind: 'switch', toIdx: 1 }, dex);
    expect(me(s2).currentHp).toBe(me(s2).stats.hp);
    expect(me(s2).ailment).toBe('none');
  });

  it('힘흡수: 상대 공격만큼 회복하고 공격 −1', () => {
    const s0 = start([card('754', 50, ['strength-sap'])], [card('68', 50, ['harden'])]);
    s0.player.party[0].currentHp = 10;
    const atk = s0.enemy.party[0].stats.atk;
    const s = battle(s0, use('strength-sap'), dex);
    expect(me(s).currentHp).toBe(Math.min(me(s).stats.hp, 10 + atk));
    expect(foe(s).stages.atk).toBe(-1);
  });
});

describe('방해·전장', () => {
  it('도발: 3턴 동안 변화기를 못 쓴다', () => {
    const s0 = start([card('248', 60, ['taunt'])], [card('1', 30, ['harden', 'tackle'])]);
    const s = battle(s0, use('taunt'), dex);
    expect(foe(s).vol.taunt).toBe(2);
    expect(usableMoves(foe(s), dex.moves)).toEqual([moveId('tackle')]);
  });

  it('흰안개: 상대가 거는 능력 하락을 막는다', () => {
    const s0 = start([card('143', 50, ['harden'])], [card('1', 50, ['growl'])]);
    s0.player.mist = 5;
    expect(me(battle(s0, use('harden'), dex)).stages.atk).toBe(0);
  });

  it('일렉트릭필드: 땅에 닿은 포켓몬은 잠들지 않고, 전기 기술 ×1.3', () => {
    const s0 = start([card('143', 50, ['harden'])], [card('1', 50, ['sleep-powder'])]);
    s0.terrain = { kind: 'electric', turns: 5 };
    const s = findTurn(() => structuredClone(s0), use('harden'), (x) => x.log.join('\n').includes('일렉트릭필드가'));
    expect(me(s).ailment).toBe('none');
  });

  it('끈적끈적네트: 들어오는 포켓몬 스피드 −1', () => {
    const s0 = start([card('143', 50, ['roar'])], [card('1', 50, ['harden']), card('4', 50, ['harden'])]);
    s0.enemy.hazards.stickyWeb = true;
    expect(foe(battle(s0, use('roar'), dex)).stages.spd).toBe(-1);
  });

  it('안개제거: 양쪽 설치기를 걷어낸다', () => {
    const s0 = start([card('16', 50, ['defog'])], [card('1', 50, ['harden'])]);
    s0.player.hazards.stealthRock = true;
    s0.enemy.hazards.spikes = 2;
    const s = battle(s0, use('defog'), dex);
    expect(s.player.hazards.stealthRock).toBe(false);
    expect(s.enemy.hazards.spikes).toBe(0);
  });

  it('매직코트: 상대의 변화기를 되받아친다', () => {
    const s = battle(start([card('143', 50, ['magic-coat'])], [card('1', 50, ['growl'])]), use('magic-coat'), dex);
    expect(me(s).stages.atk).toBe(0);
    expect(foe(s).stages.atk).toBe(-1);
  });

  it('매직룸: 지닌 도구가 효과를 잃고, 전투가 끝나면 돌아온다', () => {
    const lefties = { ...card('143', 50, ['magic-room', 'tackle']), heldItem: 'leftovers' };
    const s0 = start([lefties], [card('1', 5, ['harden'])]);
    s0.player.party[0].currentHp = 50;
    const s = battle(s0, use('magic-room'), dex);
    expect(me(s).item).toBe(null);
    expect(me(s).currentHp).toBe(50); // 먹다남은음식이 회복하지 않는다
    const won = battle(s, use('tackle'), dex);
    expect(won.result).toBe('win');
    expect(won.player.party[0].item).toBe('leftovers');
  });
});

describe('능력·타입', () => {
  it('껍질깨기: 공격·특수공격·스피드 +2, 방어·특수방어 −1', () => {
    const s = battle(start([card('91', 50, ['shell-smash'])], [card('1', 5, ['harden'])]), use('shell-smash'), dex);
    expect(me(s).stages).toMatchObject({ atk: 2, spAtk: 2, spd: 2, def: -1, spDef: -1 });
  });

  it('파워트릭: 공격과 방어를 바꾸고, 교체하면 돌아온다', () => {
    const s0 = start([card('213', 50, ['power-trick']), card('1', 50, ['tackle'])], [card('1', 5, ['harden'])]);
    const { atk, def } = s0.player.party[0].stats;
    const s1 = battle(s0, use('power-trick'), dex);
    expect(me(s1).stats).toMatchObject({ atk: def, def: atk });
    const s2 = battle(s1, { kind: 'switch', toIdx: 1 }, dex);
    expect(s2.player.party[0].stats).toMatchObject({ atk, def });
  });

  it('물붓기: 상대를 물 타입으로', () => {
    const s = battle(start([card('143', 50, ['soak'])], [card('4', 50, ['harden'])]), use('soak'), dex);
    expect(foe(s).types).toEqual(['water']);
  });

  it('하트스왑: 랭크 변화를 모두 맞바꾼다', () => {
    const s0 = start([card('490', 50, ['heart-swap'])], [card('1', 5, ['harden'])]);
    s0.enemy.party[0].stages.atk = 3;
    const s = battle(s0, use('heart-swap'), dex);
    expect(me(s).stages.atk).toBe(3);
    expect(foe(s).stages.atk).toBe(0);
  });
});
