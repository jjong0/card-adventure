// src/core/battle.ts
// 순수 전투 엔진: battle(state, action, dex) → 새 state
// 데미지 공식·랭크·급소·상태이상·날씨·설치기는 5세대 이후 원작 기준 (특성은 미구현)
// 지닌 도구 효과 수치는 heldItems.ts
import { effectiveIvs } from './card';
import { smartEnemyAction } from './ai';
import { HEAL_ITEMS, PP_ITEMS } from './bagItems';
import { createRng } from './gacha';
import {
  accuracyMultiplier, attackMultiplier, CHOICE_ITEMS, critBonus, CURE_BERRY, defenseMultiplier, finalMultiplier,
  hpBerryAmount, isConsumable, powerMultiplier, resistBerryTriggers, speedMultiplier, usableMoves,
} from './heldItems';
import type {
  AiLevel, BattleAction, BattleEvent, BattleMon, BattleSide, BattleStat, BattleState, Card, Dex,
  ElementType, Hazards, Move, MoveCategory, Side, Stats, Terrain, Volatile, Weather,
} from './types';

type Rng = () => number;

// ════════════════════════════════════════════
// 로그 조사 처리: "갸라도스은(는)" → "갸라도스는"
// ════════════════════════════════════════════

function jongseong(ch: string): number | null {
  const code = ch.charCodeAt(0) - 0xac00;
  if (code < 0 || code > 11171) return null; // 한글 음절 아님
  return code % 28; // 0 = 받침 없음, 8 = ㄹ
}

export function fixJosa(text: string): string {
  return text.replace(/(.)(은\(는\)|이\(가\)|을\(를\)|\(으\)로)/g, (_, prev: string, josa: string) => {
    const j = jongseong(prev);
    if (j === null) return prev + josa; // 영문·숫자 등은 그대로
    const has = j !== 0;
    switch (josa) {
      case '은(는)': return prev + (has ? '은' : '는');
      case '이(가)': return prev + (has ? '이' : '가');
      case '을(를)': return prev + (has ? '을' : '를');
      default: return prev + (has && j !== 8 ? '으로' : '로');
    }
  });
}

function finalize(state: BattleState): BattleState {
  if (state.result !== 'ongoing') restoreItems(state, true); // 매직룸·부식가스로 맡아 둔 도구는 전투가 끝나면 돌려놓는다
  state.log = state.log.map(fixJosa);
  state.events = state.events.map((e) => (e.type === 'message' ? { ...e, text: fixJosa(e.text) } : e));
  return state;
}

// ════════════════════════════════════════════
// 기록: 로그(누적)와 연출용 이벤트(이번 호출분)를 같은 순서로 쌓는다
// ════════════════════════════════════════════

interface Recorder {
  say(text: string): void;
  emit(e: BattleEvent): void;
  sideOf(mon: BattleMon): Side;
}

function recorder(state: BattleState): Recorder {
  return {
    say(text) {
      state.log.push(text);
      state.events.push({ type: 'message', text });
    },
    emit(e) {
      state.events.push(e);
    },
    sideOf(mon) {
      return state.player.party.includes(mon) ? 'player' : 'enemy';
    },
  };
}

/** HP 감소 + damage 이벤트. 실제로 깎인 양을 돌려준다 */
function hurt(rec: Recorder, mon: BattleMon, amount: number, effectiveness = 1, crit = false): number {
  const from = mon.currentHp;
  const to = Math.max(0, from - amount);
  mon.currentHp = to;
  rec.emit({ type: 'damage', side: rec.sideOf(mon), from, to, effectiveness, crit });
  return from - to;
}

/** HP 회복 + heal 이벤트 (변화가 없으면 이벤트 없음) */
function heal(rec: Recorder, mon: BattleMon, amount: number) {
  const from = mon.currentHp;
  const to = Math.min(mon.stats.hp, from + amount);
  mon.currentHp = to;
  if (to !== from) rec.emit({ type: 'heal', side: rec.sideOf(mon), from, to });
}

// ════════════════════════════════════════════
// 능력치
// ════════════════════════════════════════════

/** 실능력치 (노력치 0, 성격 보정 없음) */
export function calcStats(base: Stats, ivs: Stats, level: number): Stats {
  const other = (b: number, iv: number) => Math.floor(((2 * b + iv) * level) / 100) + 5;
  return {
    hp: base.hp === 1 ? 1 : Math.floor(((2 * base.hp + ivs.hp) * level) / 100) + level + 10, // 껍질몬 HP 1 고정
    atk: other(base.atk, ivs.atk),
    def: other(base.def, ivs.def),
    spAtk: other(base.spAtk, ivs.spAtk),
    spDef: other(base.spDef, ivs.spDef),
    spd: other(base.spd, ivs.spd),
  };
}

const ZERO_STAGES: Record<BattleStat, number> = {
  atk: 0, def: 0, spAtk: 0, spDef: 0, spd: 0, accuracy: 0, evasion: 0,
};

export function createBattleMon(card: Card, dex: Dex): BattleMon {
  const sp = dex.species[card.speciesId];
  const stats = calcStats(sp.baseStats, effectiveIvs(card), card.level);
  return {
    card,
    name: sp.name,
    types: sp.types,
    weight: sp.weight,
    stats,
    currentHp: stats.hp,
    pp: Object.fromEntries(card.moves.map((id) => [id, dex.moves[id]?.pp ?? 0])),
    ailment: 'none',
    sleepTurns: 0,
    toxicCounter: 0,
    confusedTurns: 0,
    flinched: false,
    stages: { ...ZERO_STAGES },
    lastHit: null,
    facedBy: [],
    item: card.heldItem,
    choiceLock: null,
    mustRecharge: false,
    vol: freshVolatile(),
  };
}

export function freshVolatile(): Volatile {
  return {
    protected: false, protectStreak: 0, enduring: false, substitute: 0, seeded: false, cursed: false,
    infatuated: false, focusEnergy: false, disabled: null, lastMoveId: null, trapTurns: 0, yawnTurns: 0, cantEscape: false, encore: null,
    destinyBond: false, lockOn: false, aquaRing: false, magnetRise: 0, stockpile: 0, originalTypes: null,
    shield: null, guard: null, taunt: 0, imprison: false, imprisoned: [], grudge: false, magicCoat: false, laserFocus: 0,
    powdered: false, electrified: false, octolocked: false, fairyLocked: 0, statBackup: null, turnsOut: 0,
  };
}

/** 땅에 닿아 있는지 (비행 타입·전자부유는 떠 있다. 중력이면 모두 땅에) */
function grounded(mon: BattleMon, state: BattleState): boolean {
  if (state.gravity > 0) return true;
  return !mon.types.includes('flying') && mon.vol.magnetRise === 0;
}

export function noHazards(): Hazards {
  return { stealthRock: false, spikes: 0, toxicSpikes: 0, stickyWeb: false };
}

/** 교체·도망할 수 있는지. 검은눈빛류·조이기류·문어굳히기·페어리록은 막고, 고스트 타입은 빠져나간다 (6세대 이후) */
export function canEscape(mon: BattleMon): boolean {
  if (mon.types.includes('ghost')) return true;
  return !mon.vol.cantEscape && mon.vol.trapTurns === 0 && !mon.vol.octolocked && mon.vol.fairyLocked === 0;
}

/** 지금 마주한 두 포켓몬을 서로의 facedBy에 기록 (경험치 분배용, 쓰러진 쪽은 제외) */
function markFaced(state: BattleState) {
  const p = active(state.player);
  const e = active(state.enemy);
  if (p.currentHp <= 0 || e.currentHp <= 0) return;
  if (!e.facedBy.includes(state.player.activeIdx)) e.facedBy.push(state.player.activeIdx);
  if (!p.facedBy.includes(state.enemy.activeIdx)) p.facedBy.push(state.enemy.activeIdx);
}

export interface BattleOptions {
  /** 전투 시작 HP (Card.uid → HP). 없는 카드는 가득. 지도에서는 전투가 끝나도 HP가 이어진다 */
  playerHp?: Record<string, number>;
  /** 전투 시작 PP (Card.uid → 기술 id → PP). 없는 기술은 가득. HP처럼 전투 사이에 이어진다 */
  playerPp?: Record<string, Record<string, number>>;
  /** 야생전: 등장 문구가 다르다. 야생 포켓몬은 늘 기술을 무작위로 고른다 (spec §5.3) */
  wild?: boolean;
  /** 상대 AI 수준 (기본 basic). 야생은 늘 random */
  ai?: AiLevel;
  /** 가방 약을 쓸 수 있는지 (기본 true, 익스트림 관장전은 false) */
  itemsAllowed?: boolean;
}

export function createBattle(playerCards: Card[], enemyCards: Card[], dex: Dex, seed: number, opts: BattleOptions = {}): BattleState {
  const player = playerCards.map((c) => {
    const mon = createBattleMon(c, dex);
    const hp = opts.playerHp?.[c.uid];
    if (hp !== undefined) mon.currentHp = Math.max(0, Math.min(mon.stats.hp, hp));
    const pp = opts.playerPp?.[c.uid];
    if (pp) for (const id of Object.keys(mon.pp)) if (pp[id] !== undefined) mon.pp[id] = Math.max(0, Math.min(mon.pp[id], pp[id]));
    return mon;
  });
  const enemy = enemyCards.map((c) => createBattleMon(c, dex));
  // 쓰러진 채로 시작하는 카드는 건너뛰고 첫 번째로 싸울 수 있는 카드를 내보낸다
  const lead = player.findIndex((m) => m.currentHp > 0);
  if (lead === -1) throw new Error('싸울 수 있는 포켓몬이 없다');
  const state: BattleState = {
    turn: 1,
    seed,
    wild: !!opts.wild,
    ai: opts.wild ? 'random' : opts.ai ?? 'basic',
    enemySwitchTurn: 0,
    itemsAllowed: opts.itemsAllowed ?? true,
    itemsUsed: [],
    player: { party: player, activeIdx: lead, screens: { reflect: 0, lightScreen: 0 }, hazards: noHazards(), tailwind: 0, safeguard: 0, mist: 0, luckyChant: 0, auroraVeil: 0, wish: null, healingWish: null },
    enemy: { party: enemy, activeIdx: 0, screens: { reflect: 0, lightScreen: 0 }, hazards: noHazards(), tailwind: 0, safeguard: 0, mist: 0, luckyChant: 0, auroraVeil: 0, wish: null, healingWish: null },
    weather: null,
    trickRoom: 0,
    gravity: 0,
    terrain: null,
    wonderRoom: 0,
    magicRoom: 0,
    mudSport: 0,
    waterSport: 0,
    ionDeluge: false,
    log: [],
    events: [],
    knockouts: [],
    pendingSwitch: false,
    result: 'ongoing',
  };
  markFaced(state);
  const rec = recorder(state);
  rec.emit({ type: 'switchIn', side: 'enemy', idx: 0 });
  rec.say(opts.wild ? `야생 ${enemy[0].name}이(가) 나타났다!` : `상대가 ${enemy[0].name}을(를) 내보냈다!`);
  rec.emit({ type: 'switchIn', side: 'player', idx: lead });
  rec.say(`가랏! ${player[lead].name}!`);
  return finalize(state);
}

/** 랭크 배율: 능력치 2/2 기준, 명중·회피 3/3 기준 */
function stageMult(stage: number, base = 2) {
  return stage >= 0 ? (base + stage) / base : base / (base - stage);
}

function effectiveSpeed(mon: BattleMon) {
  let spd = Math.floor(mon.stats.spd * stageMult(mon.stages.spd) * speedMultiplier(mon.item));
  if (mon.ailment === 'paralysis') spd = Math.floor(spd / 2); // 7세대~: 1/2
  return spd;
}

// ════════════════════════════════════════════
// 데미지 공식
// ════════════════════════════════════════════

/** 원작 보정 반올림: 0.5는 내림 */
function pokeRound(x: number) {
  return x % 1 > 0.5 ? Math.ceil(x) : Math.floor(x);
}

export function typeEffectiveness(moveType: ElementType, defTypes: ElementType[], dex: Dex) {
  return defTypes.reduce((m, t) => m * (dex.typeChart[moveType]?.[t] ?? 1), 1);
}

export interface DamageInput {
  level: number;
  power: number;
  attack: number;      // 랭크 반영 후
  defense: number;     // 랭크 반영 후
  stab: boolean;
  effectiveness: number;
  crit: boolean;
  burned: boolean;     // 화상 + 물리기
  randomRoll: number;  // 85~100
  /** 최종 보정 (생명의구슬·달인의띠·반감 열매 등을 곱한 값, 없으면 1) */
  modifier?: number;
}

/**
 * 데미지 = ((2×Lv/5+2) × 위력 × A/D / 50 + 2) × 급소 × 난수 × 자속 × 상성 × 화상
 * 적용 순서와 내림/반올림은 원작과 동일
 */
export function calcDamage(i: DamageInput): number {
  if (i.effectiveness === 0) return 0;
  let d = Math.floor(Math.floor((Math.floor((2 * i.level) / 5 + 2) * i.power * i.attack) / i.defense) / 50) + 2;
  if (i.crit) d = pokeRound(d * 1.5);
  d = Math.floor((d * i.randomRoll) / 100);
  if (i.stab) d = pokeRound(d * 1.5);
  d = Math.floor(d * i.effectiveness);
  if (i.burned) d = pokeRound(d * 0.5);
  if (i.modifier !== undefined && i.modifier !== 1) d = pokeRound(d * i.modifier);
  return Math.max(1, d);
}

/** 급소 확률: 랭크 0 1/24, 1 1/8, 2 1/2, 3+ 확정 */
const CRIT_CHANCE = [1 / 24, 1 / 8, 1 / 2, 1];

// ════════════════════════════════════════════
// 위력 가변 기술 (effectId 기준)
// ════════════════════════════════════════════

const EFFECT = {
  OHKO: 39,
  LEVEL_DAMAGE: 88,       // 지구던지기, 나이트헤드
  HALF_HP: 41,            // 분노의앞니, 자연의분노
  COUNTER: 90,
  MIRROR_COAT: 145,
  METAL_BURST: 228,
  FLAIL: 100,             // 바둥바둥, 기사회생
  PRESENT: 123,
  ENDEAVOR: 190,
  GYRO_BALL: 220,
  ELECTRO_BALL: 294,
  WEIGHT_TARGET: 197,     // 안다리걸기, 풀묶기
  WEIGHT_RATIO: 292,      // 헤비봄버, 히트스탬프
  CRUSH_GRIP: 238,        // 묵사발
  FINAL_GAMBIT: 321,
  SONIC_BOOM: 131,        // 소닉붐: 20 고정
  DRAGON_RAGE: 42,        // 용의분노: 40 고정
  PSYWAVE: 89,            // 사이코웨이브
  MAGNITUDE: 127,         // 매그니튜드
  TOXIC: 34,              // 맹독 (meta.ailment는 poison으로 들어옴)
  RECHARGE: 81,           // 파괴광선·기가임팩트 등: 맞히면 다음 턴 움직일 수 없다
} as const;

/**
 * 매그니튜드 4~10의 위력과 확률(%) — 원작 2세대 이후 동일
 * 출처: https://bulbapedia.bulbagarden.net/wiki/Magnitude_(move)
 */
const MAGNITUDE_TABLE = [
  { n: 4, power: 10, chance: 5 }, { n: 5, power: 30, chance: 10 }, { n: 6, power: 50, chance: 20 },
  { n: 7, power: 70, chance: 30 }, { n: 8, power: 90, chance: 20 }, { n: 9, power: 110, chance: 10 },
  { n: 10, power: 150, chance: 5 },
];

type VariableResult =
  | { kind: 'power'; power: number; message?: string }
  | { kind: 'fixed'; damage: number }   // 상성 무효만 적용, 나머지 보정 없음
  | { kind: 'heal'; amount: number }
  | { kind: 'fail'; reason: string };

function variablePower(move: Move, user: BattleMon, target: BattleMon, rng: Rng): VariableResult {
  switch (move.effectId) {
    case EFFECT.LEVEL_DAMAGE:
      return { kind: 'fixed', damage: user.card.level };
    case EFFECT.SONIC_BOOM:
      return { kind: 'fixed', damage: 20 };
    case EFFECT.DRAGON_RAGE:
      return { kind: 'fixed', damage: 40 };
    case EFFECT.PSYWAVE:
      // 5세대~: floor(레벨 × (난수 0~100 + 50) / 100), 최소 1 → 레벨의 0.5~1.5배
      // 출처: https://bulbapedia.bulbagarden.net/wiki/Psywave_(move)
      return { kind: 'fixed', damage: Math.max(1, Math.floor((user.card.level * (Math.floor(rng() * 101) + 50)) / 100)) };
    case EFFECT.MAGNITUDE: {
      let x = rng() * 100;
      const pick = MAGNITUDE_TABLE.find((m) => (x -= m.chance) < 0) ?? MAGNITUDE_TABLE[MAGNITUDE_TABLE.length - 1];
      return { kind: 'power', power: pick.power, message: `매그니튜드 ${pick.n}!` };
    }
    case EFFECT.HALF_HP:
      return { kind: 'fixed', damage: Math.max(1, Math.floor(target.currentHp / 2)) };
    case EFFECT.ENDEAVOR:
      return target.currentHp > user.currentHp
        ? { kind: 'fixed', damage: target.currentHp - user.currentHp }
        : { kind: 'fail', reason: '하지만 실패했다!' };
    case EFFECT.FINAL_GAMBIT:
      return { kind: 'fixed', damage: user.currentHp };
    case EFFECT.COUNTER:
    case EFFECT.MIRROR_COAT:
    case EFFECT.METAL_BURST: {
      const need: MoveCategory | null =
        move.effectId === EFFECT.COUNTER ? 'physical' : move.effectId === EFFECT.MIRROR_COAT ? 'special' : null;
      const hit = user.lastHit;
      if (!hit || hit.damage === 0 || (need && hit.category !== need)) return { kind: 'fail', reason: '하지만 실패했다!' };
      return { kind: 'fixed', damage: Math.floor(hit.damage * (need ? 2 : 1.5)) };
    }
    case EFFECT.FLAIL: {
      const p = Math.floor((48 * user.currentHp) / user.stats.hp);
      return { kind: 'power', power: p <= 1 ? 200 : p <= 4 ? 150 : p <= 9 ? 100 : p <= 16 ? 80 : p <= 32 ? 40 : 20 };
    }
    case EFFECT.GYRO_BALL:
      return { kind: 'power', power: Math.min(150, Math.floor((25 * effectiveSpeed(target)) / Math.max(1, effectiveSpeed(user))) + 1) };
    case EFFECT.ELECTRO_BALL: {
      const r = effectiveSpeed(user) / Math.max(1, effectiveSpeed(target));
      return { kind: 'power', power: r >= 4 ? 150 : r >= 3 ? 120 : r >= 2 ? 80 : r >= 1 ? 60 : 40 };
    }
    case EFFECT.WEIGHT_TARGET: {
      const w = target.weight;
      return { kind: 'power', power: w >= 200 ? 120 : w >= 100 ? 100 : w >= 50 ? 80 : w >= 25 ? 60 : w >= 10 ? 40 : 20 };
    }
    case EFFECT.WEIGHT_RATIO: {
      const r = user.weight / target.weight;
      return { kind: 'power', power: r >= 5 ? 120 : r >= 4 ? 100 : r >= 3 ? 80 : r >= 2 ? 60 : 40 };
    }
    case EFFECT.CRUSH_GRIP:
      return { kind: 'power', power: Math.max(1, Math.floor((120 * target.currentHp) / target.stats.hp)) };
    case EFFECT.PRESENT: {
      const r = rng();
      if (r < 0.4) return { kind: 'power', power: 40 };
      if (r < 0.7) return { kind: 'power', power: 80 };
      if (r < 0.8) return { kind: 'power', power: 120 };
      return { kind: 'heal', amount: Math.floor(target.stats.hp / 4) };
    }
    default:
      // 참기, 집단구타, 토해내기, 자연의은혜, 내던지기, 마지막수단, 혼내기: 아이템/누적 시스템 필요
      // 은혜갚기, 화풀이: 친밀도 시스템 없음 / Z기술: 이 게임에서 쓰지 않음
      return { kind: 'fail', reason: '(아직 구현되지 않은 기술이다)' };
  }
}

// ════════════════════════════════════════════
// 상태이상
// ════════════════════════════════════════════

const STAT_LABEL: Record<BattleStat, string> = {
  atk: '공격', def: '방어', spAtk: '특수공격', spDef: '특수방어', spd: '스피드', accuracy: '명중률', evasion: '회피율',
};
const AILMENT_LABEL = {
  paralysis: '마비되어 기술이 나오기 어려워졌다!',
  sleep: '잠들어 버렸다!',
  freeze: '얼어붙었다!',
  burn: '화상을 입었다!',
  poison: '독에 걸렸다!',
  toxic: '맹독을 입었다!',
} as const;

type MajorAilment = keyof typeof AILMENT_LABEL;

function immuneToAilment(mon: BattleMon, a: MajorAilment) {
  const t = mon.types;
  if (a === 'burn') return t.includes('fire');
  if (a === 'paralysis') return t.includes('electric');
  if (a === 'freeze') return t.includes('ice');
  if (a === 'poison' || a === 'toxic') return t.includes('poison') || t.includes('steel');
  return false;
}

/** 성공하면 true */
function inflictAilment(target: BattleMon, a: MajorAilment, rng: Rng, rec: Recorder, silentFail: boolean): boolean {
  if (target.currentHp <= 0) return false;
  if (target.ailment !== 'none' || immuneToAilment(target, a)) {
    if (!silentFail) rec.say(`하지만 ${target.name}에게는 효과가 없는 것 같다...`);
    return false;
  }
  target.ailment = a;
  if (a === 'sleep') target.sleepTurns = 1 + Math.floor(rng() * 3); // 1~3턴
  if (a === 'toxic') target.toxicCounter = 0;
  rec.emit({ type: 'status', side: rec.sideOf(target), ailment: a });
  rec.say(`${target.name}은(는) ${AILMENT_LABEL[a]}`);
  return true;
}

function inflictConfusion(target: BattleMon, rng: Rng, rec: Recorder, silentFail: boolean) {
  if (target.currentHp <= 0) return;
  if (target.confusedTurns > 0) {
    if (!silentFail) rec.say(`${target.name}은(는) 이미 혼란에 빠져 있다!`);
    return;
  }
  target.confusedTurns = 2 + Math.floor(rng() * 4); // 2~5턴
  rec.say(`${target.name}은(는) 혼란에 빠졌다!`);
}

function changeStage(mon: BattleMon, stat: BattleStat, delta: number, rec: Recorder) {
  if (mon.currentHp <= 0) return;
  const before = mon.stages[stat];
  const after = Math.max(-6, Math.min(6, before + delta));
  if (after === before) {
    rec.say(`${mon.name}의 ${STAT_LABEL[stat]}은(는) 더 이상 ${delta > 0 ? '올라가지' : '떨어지지'} 않는다!`);
    return;
  }
  mon.stages[stat] = after;
  rec.emit({ type: 'stage', side: rec.sideOf(mon), stat, delta: after - before });
  const amount = Math.abs(after - before);
  const word = delta > 0
    ? amount >= 3 ? '극적으로 올라갔다!' : amount === 2 ? '크게 올라갔다!' : '올라갔다!'
    : amount >= 3 ? '매우 크게 떨어졌다!' : amount === 2 ? '크게 떨어졌다!' : '떨어졌다!';
  rec.say(`${mon.name}의 ${STAT_LABEL[stat]}이(가) ${word}`);
}

/** 행동 전 체크: 행동 가능하면 true */
function canAct(mon: BattleMon, move: Move, rng: Rng, rec: Recorder): boolean {
  // 반동 턴은 다른 무엇보다 먼저 소모된다 (잠듦·혼란 판정도 하지 않음)
  if (mon.mustRecharge) {
    mon.mustRecharge = false;
    rec.say(`${mon.name}은(는) 공격의 반동으로 움직일 수 없다!`);
    return false;
  }
  if (mon.ailment === 'sleep') {
    if (mon.sleepTurns > 0) {
      mon.sleepTurns--;
      rec.say(`${mon.name}은(는) 쿨쿨 잠들어 있다.`);
      return move.slug === 'sleep-talk'; // 잠꼬대는 잠든 채로 쓴다
    }
    mon.ailment = 'none';
    rec.emit({ type: 'status', side: rec.sideOf(mon), ailment: 'none' });
    rec.say(`${mon.name}은(는) 잠에서 깨어났다!`);
  }
  if (mon.ailment === 'freeze') {
    const thawingMove = move.type === 'fire' && move.category !== 'status';
    if (thawingMove || rng() < 0.2) {
      mon.ailment = 'none';
      rec.emit({ type: 'status', side: rec.sideOf(mon), ailment: 'none' });
      rec.say(`${mon.name}의 얼음이 녹았다!`);
    } else {
      rec.say(`${mon.name}은(는) 얼어버려서 움직일 수 없다!`);
      return false;
    }
  }
  if (mon.flinched) {
    rec.say(`${mon.name}은(는) 풀이 죽어 기술을 쓸 수 없었다!`);
    return false;
  }
  if (mon.confusedTurns > 0) {
    mon.confusedTurns--;
    if (mon.confusedTurns === 0) {
      rec.say(`${mon.name}의 혼란이 풀렸다!`);
    } else {
      rec.say(`${mon.name}은(는) 혼란에 빠져 있다!`);
      if (rng() < 1 / 3) {
        const dmg = calcDamage({
          level: mon.card.level, power: 40,
          attack: Math.floor(mon.stats.atk * stageMult(mon.stages.atk)),
          defense: Math.floor(mon.stats.def * stageMult(mon.stages.def)),
          stab: false, effectiveness: 1, crit: false, burned: false,
          randomRoll: 85 + Math.floor(rng() * 16),
        });
        hurt(rec, mon, dmg);
        rec.say('영문도 모른 채 자신을 공격했다!');
        return false;
      }
    }
  }
  if (mon.vol.infatuated) {
    rec.say(`${mon.name}은(는) 헤롱헤롱해 있다!`);
    if (rng() < 0.5) {
      rec.say(`${mon.name}은(는) 헤롱헤롱해서 기술을 쓸 수 없었다!`);
      return false;
    }
  }
  if (mon.ailment === 'paralysis' && rng() < 0.25) {
    rec.say(`${mon.name}은(는) 몸이 저려서 움직일 수 없다!`);
    return false;
  }
  return true;
}

// ════════════════════════════════════════════
// 지닌 도구 (수치는 heldItems.ts)
// ════════════════════════════════════════════

function itemName(dex: Dex, slug: string) {
  return dex.items?.[slug]?.name ?? slug;
}

function canEvolve(mon: BattleMon, dex: Dex) {
  return (dex.evolutions?.[mon.card.speciesId]?.length ?? 0) > 0;
}

/**
 * 기합의띠(HP가 가득일 때, 한 번)·기합의머리띠(10%): 쓰러질 데미지를 HP 1을 남기고 버틴다.
 * 버틴 도구 slug를 돌려준다. 띠를 지니지 않았으면 난수를 쓰지 않는다 (도구 없는 전투의 시드 결과가 그대로).
 */
function endure(target: BattleMon, dmg: number, rng: Rng): { dmg: number; item: string | null } {
  // 버티기 기술: 이번 턴 쓰러질 공격을 HP 1로 버틴다
  if (target.vol.enduring && dmg >= target.currentHp && target.currentHp > 1) return { dmg: target.currentHp - 1, item: ENDURE_MOVE };
  const item = target.item;
  if (!item || dmg < target.currentHp || target.currentHp <= 1) return { dmg, item: null };
  if (item === 'focus-sash' && target.currentHp === target.stats.hp) {
    target.item = null;
    return { dmg: target.currentHp - 1, item };
  }
  if (item === 'focus-band' && rng() < 0.1) return { dmg: target.currentHp - 1, item };
  return { dmg, item: null };
}

/** endure의 결과가 도구가 아니라 버티기 기술이었다는 표시 */
const ENDURE_MOVE = '__endure';

function enduredMessage(rec: Recorder, dex: Dex, target: BattleMon, item: string | null) {
  if (!item) return;
  rec.say(item === ENDURE_MOVE ? `${target.name}은(는) 공격을 버텼다!` : `${target.name}은(는) ${itemName(dex, item)}(으)로 버텼다!`);
}

/** endure를 거쳐 공격 데미지를 준다 */
function hurtByAttack(rec: Recorder, dex: Dex, rng: Rng, target: BattleMon, amount: number, effectiveness = 1, crit = false) {
  const r = endure(target, amount, rng);
  const dealt = hurt(rec, target, r.dmg, effectiveness, crit);
  enduredMessage(rec, dex, target, r.item);
  return dealt;
}

/**
 * 열매 먹기: 상태이상·혼란 회복 열매는 걸리면 바로, HP 회복 열매는 HP가 절반 이하가 되면.
 * 행동이 하나 끝날 때와 턴 끝에 확인한다 (연속기 도중에는 확인하지 않는다).
 */
function checkBerries(mon: BattleMon, dex: Dex, rec: Recorder) {
  const item = mon.item;
  if (!item || mon.currentHp <= 0) return;
  const cures = CURE_BERRY[item];
  if (cures) {
    const ailment = mon.ailment !== 'none' && cures.includes(mon.ailment);
    const confusion = mon.confusedTurns > 0 && cures.includes('confusion');
    if (!ailment && !confusion) return;
    mon.item = null;
    if (ailment) {
      mon.ailment = 'none';
      mon.sleepTurns = 0;
      mon.toxicCounter = 0;
      rec.emit({ type: 'status', side: rec.sideOf(mon), ailment: 'none' });
    }
    if (confusion) mon.confusedTurns = 0;
    rec.say(`${mon.name}은(는) ${itemName(dex, item)}을(를) 먹고 ${ailment ? '상태이상' : '혼란'}이(가) 나았다!`);
    return;
  }
  const amount = hpBerryAmount(item, mon.stats.hp);
  if (amount && mon.currentHp <= Math.floor(mon.stats.hp / 2)) {
    mon.item = null;
    heal(rec, mon, amount);
    rec.say(`${mon.name}은(는) ${itemName(dex, item)}을(를) 먹고 체력을 회복했다!`);
  }
}

/** 턴 끝 도구: 먹다남은음식 1/16 회복, 검은오물 독 타입 1/16 회복·그 외 1/8 데미지 */
function endOfTurnItem(mon: BattleMon, dex: Dex, rec: Recorder) {
  const item = mon.item;
  if (!item || mon.currentHp <= 0) return;
  const max = mon.stats.hp;
  const healing = item === 'leftovers' || (item === 'black-sludge' && mon.types.includes('poison'));
  if (healing && mon.currentHp < max) {
    heal(rec, mon, Math.max(1, Math.floor(max / 16)));
    rec.say(`${mon.name}은(는) ${itemName(dex, item)}(으)로 체력을 조금 회복했다!`);
  } else if (item === 'black-sludge' && !mon.types.includes('poison')) {
    hurt(rec, mon, Math.max(1, Math.floor(max / 8)));
    rec.say(`${mon.name}은(는) ${itemName(dex, item)}(으)로 데미지를 입었다!`);
  }
}

// ════════════════════════════════════════════
// 특수 변화기 (방어·벽·날씨·대타 등) — 원작 4~5세대 기준
// 출처: Bulbapedia 각 기술 항목 (방어 연속 성공 1/3^n, 벽 5턴·데미지 1/2, 날씨 5턴·불꽃/물 1.5배·0.5배,
//       모래바람·싸라기눈 1/16, 씨뿌리기 1/8, 저주 1/4, 조이기 1/8, 대타 최대 HP 1/4)
// ════════════════════════════════════════════

const WEATHER_START: Record<Weather, string> = {
  sun: '햇살이 강해졌다!', rain: '비가 내리기 시작했다!', sand: '모래바람이 불기 시작했다!', hail: '싸라기눈이 내리기 시작했다!',
};
const WEATHER_END: Record<Weather, string> = {
  sun: '햇살이 원래대로 돌아왔다!', rain: '비가 그쳤다!', sand: '모래바람이 가라앉았다!', hail: '싸라기눈이 그쳤다!',
};
const TERRAIN_START: Record<Terrain, string> = {
  electric: '발밑에 전기가 흐르기 시작했다!', grassy: '발밑에 풀이 무성해졌다!',
  misty: '발밑에 안개가 자욱해졌다!', psychic: '발밑이 이상한 느낌으로 가득해졌다!',
};
const TERRAIN_END: Record<Terrain, string> = {
  electric: '발밑의 전기가 사라졌다!', grassy: '발밑의 풀이 사라졌다!',
  misty: '발밑의 안개가 걷혔다!', psychic: '발밑의 이상한 느낌이 사라졌다!',
};
const TERRAIN_MOVES: Record<string, Terrain> = {
  'electric-terrain': 'electric', 'grassy-terrain': 'grassy', 'misty-terrain': 'misty', 'psychic-terrain': 'psychic',
};
const WEATHER_MOVES: Record<string, Weather> = { 'sunny-day': 'sun', 'rain-dance': 'rain', sandstorm: 'sand', hail: 'hail' };
const PROTECT_MOVES = new Set(['protect', 'detect', 'endure', 'kings-shield', 'spiky-shield', 'baneful-bunker', 'obstruct']);
/** 방어류 중 반격이 있는 것 */
const SHIELD_KIND: Record<string, Volatile['shield']> = { 'kings-shield': 'king', 'spiky-shield': 'spiky', 'baneful-bunker': 'bunker', obstruct: 'obstruct' };
/** 가드류 (연속으로 써도 실패하지 않는다, 6세대 이후) */
const GUARD_MOVES: Record<string, NonNullable<Volatile['guard']>> = { 'wide-guard': 'wide', 'quick-guard': 'quick', 'crafty-shield': 'crafty', 'mat-block': 'mat' };
/** 진영·전장 전체에 거는 기술: 상대를 노리지 않으므로 방어·대타에 막히지 않는다 */
const FIELD_TARGETS = new Set(['users-field', 'opponents-field', 'entire-field']);

const sideLabel = (side: Side) => (side === 'player' ? '우리 편' : '상대 편');

/**
 * 필드·흙놀이·물놀이 배율 (8세대). 일렉트릭·그래스·사이코필드는 땅에 닿은 쪽이 쓰는 그 타입 기술 ×1.3,
 * 미스트필드는 땅에 닿은 상대에게 드래곤 기술 ×0.5, 그래스필드는 땅에 닿은 상대에게 지진·땅고르기·매그니튜드 ×0.5.
 * 흙놀이·물놀이는 전기·불꽃 기술 ×⅓ (6세대 이후)
 */
function fieldMultiplier(state: BattleState, move: Move, user: BattleMon, target: BattleMon): number {
  let m = 1;
  const t = state.terrain?.kind;
  const boost = { electric: 'electric', grassy: 'grass', psychic: 'psychic' } as const;
  if (t && t !== 'misty' && move.type === boost[t] && grounded(user, state)) m *= 1.3;
  if (t === 'misty' && move.type === 'dragon' && grounded(target, state)) m *= 0.5;
  if (t === 'grassy' && ['earthquake', 'bulldoze', 'magnitude'].includes(move.slug) && grounded(target, state)) m *= 0.5;
  if (state.mudSport > 0 && move.type === 'electric') m /= 3;
  if (state.waterSport > 0 && move.type === 'fire') m /= 3;
  return m;
}

/** 날씨에 따른 데미지 배율 (쾌청: 불꽃 1.5·물 0.5, 비바라기: 물 1.5·불꽃 0.5) */
function weatherMultiplier(state: BattleState, type: ElementType): number {
  const w = state.weather?.kind;
  if (w === 'sun') return type === 'fire' ? 1.5 : type === 'water' ? 0.5 : 1;
  if (w === 'rain') return type === 'water' ? 1.5 : type === 'fire' ? 0.5 : 1;
  return 1;
}

/**
 * 특수 변화기 처리. 처리했으면 true (일반 변화기 흐름을 건너뛴다).
 * 방어·대타 판정은 호출하기 전에 끝난 상태다.
 */
function specialStatus(state: BattleState, side: Side, move: Move, dex: Dex, rng: Rng, rec: Recorder, batonTo?: number): boolean {
  const userSide = state[side];
  const targetSide = state[side === 'player' ? 'enemy' : 'player'];
  const user = active(userSide);
  const target = active(targetSide);
  /** 메시지를 남기고 처리 끝 (기본은 실패 메시지) */
  const done = (text = '하지만 실패했다!') => {
    rec.say(text);
    return true;
  };

  if (PROTECT_MOVES.has(move.slug)) {
    // 연달아 쓰면 성공 확률이 1/3씩 줄어든다
    if (rng() >= 1 / 3 ** user.vol.protectStreak) {
      user.vol.protectStreak = 0;
      return done();
    }
    user.vol.protectStreak++;
    if (move.slug === 'endure') {
      user.vol.enduring = true;
      return done(`${user.name}은(는) 버티기 태세에 들어갔다!`);
    }
    user.vol.protected = true;
    user.vol.shield = SHIELD_KIND[move.slug] ?? null;
    return done(`${user.name}은(는) 몸을 지키는 태세에 들어갔다!`);
  }
  if (move.slug in GUARD_MOVES) {
    // 마룻바닥세워막기는 나온 첫 턴에만
    if (move.slug === 'mat-block' && user.vol.turnsOut > 0) return done();
    user.vol.guard = GUARD_MOVES[move.slug];
    return done(`${sideLabel(side)}은(는) ${move.name}(으)로 몸을 지키는 태세에 들어갔다!`);
  }
  if (move.slug in TERRAIN_MOVES) {
    const kind = TERRAIN_MOVES[move.slug];
    if (state.terrain?.kind === kind) return done();
    state.terrain = { kind, turns: 5 };
    return done(TERRAIN_START[kind]);
  }
  if (move.slug in WEATHER_MOVES) {
    const kind = WEATHER_MOVES[move.slug];
    if (state.weather?.kind === kind) return done();
    state.weather = { kind, turns: 5 };
    return done(WEATHER_START[kind]);
  }
  if (move.slug === 'reflect' || move.slug === 'light-screen') {
    const key = move.slug === 'reflect' ? 'reflect' : 'lightScreen';
    if (userSide.screens[key] > 0) return done();
    userSide.screens[key] = 5;
    return done(`${sideLabel(side)}은(는) ${move.name}로 ${key === 'reflect' ? '물리' : '특수'} 공격에 강해졌다!`);
  }
  switch (move.slug) {
    case 'focus-energy':
      if (user.vol.focusEnergy) return done();
      user.vol.focusEnergy = true;
      return done(`${user.name}은(는) 의욕이 넘친다!`);
    case 'rest':
      // 잠자기: HP와 상태이상을 모두 고치고 2턴 잠든다
      if (user.currentHp >= user.stats.hp) return done(`${user.name}의 체력은 가득 차 있다!`);
      heal(rec, user, user.stats.hp);
      user.ailment = 'sleep';
      user.sleepTurns = 2;
      user.toxicCounter = 0;
      rec.emit({ type: 'status', side: rec.sideOf(user), ailment: 'sleep' });
      return done(`${user.name}은(는) 잠들어 기운을 되찾았다!`);
    case 'substitute': {
      const cost = Math.floor(user.stats.hp / 4);
      if (user.vol.substitute > 0) return done(`${user.name}의 대타는 이미 나와 있다!`);
      if (user.currentHp <= cost || cost < 1) return done('대타를 만들 체력이 부족하다!');
      hurt(rec, user, cost);
      user.vol.substitute = cost;
      return done(`${user.name}의 대타가 나타났다!`);
    }
    case 'curse':
      // 저주: 고스트 타입은 HP 절반을 깎아 상대를 저주, 그 밖은 공격·방어 +1, 스피드 −1
      if (!user.types.includes('ghost')) {
        changeStage(user, 'spd', -1, rec);
        changeStage(user, 'atk', 1, rec);
        changeStage(user, 'def', 1, rec);
        return true;
      }
      if (target.currentHp <= 0 || target.vol.cursed) return done();
      if (target.vol.protected) return done(`${target.name}은(는) 몸을 지켰다!`);
      hurt(rec, user, Math.max(1, Math.floor(user.stats.hp / 2)));
      target.vol.cursed = true;
      return done(`${user.name}은(는) 자신의 체력을 깎아 ${target.name}에게 저주를 걸었다!`);
    case 'disable': {
      const last = target.vol.lastMoveId;
      if (!last || target.vol.disabled || (target.pp[last] ?? 0) <= 0) return done();
      target.vol.disabled = { moveId: last, turns: 4 };
      return done(`${target.name}의 ${dex.moves[last]?.name ?? last}을(를) 쓸 수 없게 되었다!`);
    }
    case 'roar':
    case 'whirlwind': {
      // 강제 교체: 야생전이나 남은 포켓몬이 없으면 실패
      const bench = targetSide.party.map((m, i) => ({ m, i })).filter(({ m, i }) => i !== targetSide.activeIdx && m.currentHp > 0);
      if (state.wild || !bench.length) return done();
      const pick = bench[Math.floor(rng() * bench.length)].i;
      rec.say(`${target.name}은(는) 끌려 나갔다!`);
      switchIn(state, side === 'player' ? 'enemy' : 'player', pick, dex, rec);
      return true;
    }
    case 'stealth-rock':
      if (targetSide.hazards.stealthRock) return done();
      targetSide.hazards.stealthRock = true;
      return done(`${sideLabel(foeOf(side))}의 주변에 뾰족한 바위가 떠다니기 시작했다!`);
    case 'spikes':
      if (targetSide.hazards.spikes >= 3) return done();
      targetSide.hazards.spikes++;
      return done(`${sideLabel(foeOf(side))}의 발밑에 압정이 뿌려졌다!`);
    case 'toxic-spikes':
      if (targetSide.hazards.toxicSpikes >= 2) return done();
      targetSide.hazards.toxicSpikes++;
      return done(`${sideLabel(foeOf(side))}의 발밑에 독압정이 뿌려졌다!`);
    case 'mean-look':
    case 'block':
    case 'spider-web':
      if (target.vol.cantEscape || target.types.includes('ghost')) return done();
      target.vol.cantEscape = true;
      return done(`${target.name}은(는) 이제 도망칠 수 없다!`);
    case 'encore': {
      // 앙코르: 상대가 마지막에 쓴 기술만 3턴 동안 쓰게 한다 (5세대 이후)
      const last = target.vol.lastMoveId;
      const bad = !last || target.vol.encore || (target.pp[last] ?? 0) <= 0 || ['encore', 'struggle', 'mirror-move', 'transform'].includes(dex.moves[last]?.slug ?? '');
      if (bad) return done();
      target.vol.encore = { moveId: last, turns: 3 };
      return done(`${target.name}은(는) 앙코르를 받았다!`);
    }
    case 'baton-pass': {
      // 배턴터치: 랭크 변화·기충전·대타·씨뿌리기·저주·검은눈빛·혼란을 넘겨주고 교체한다
      const bench = userSide.party.map((m, i) => ({ m, i })).filter(({ m, i }) => i !== userSide.activeIdx && m.currentHp > 0);
      if (!bench.length) return done();
      const to = bench.some(({ i }) => i === batonTo) ? batonTo! : bench.reduce((a, b) => (b.m.currentHp / b.m.stats.hp > a.m.currentHp / a.m.stats.hp ? b : a)).i;
      const passed = {
        stages: { ...user.stages }, confusedTurns: user.confusedTurns,
        vol: { focusEnergy: user.vol.focusEnergy, substitute: user.vol.substitute, seeded: user.vol.seeded, cursed: user.vol.cursed, cantEscape: user.vol.cantEscape },
      };
      rec.say(`${user.name}은(는) ${userSide.party[to].name}에게 배턴을 넘겼다!`);
      switchIn(state, side, to, dex, rec);
      const next = active(userSide);
      next.stages = passed.stages;
      next.confusedTurns = passed.confusedTurns;
      Object.assign(next.vol, passed.vol);
      return true;
    }
    case 'splash':
      return done('하지만 아무 일도 일어나지 않았다!');
    case 'skill-swap':
    case 'role-play':
    case 'gastro-acid':
    case 'helping-hand':
      // 이 게임에는 특성이 없고 싱글배틀만 있어 효과가 없다
      return done('하지만 아무 일도 일어나지 않았다!');
    case 'destiny-bond':
      user.vol.destinyBond = true;
      return done(`${user.name}은(는) 상대를 길동무로 삼으려 하고 있다!`);
    case 'lock-on':
      if (target.currentHp <= 0) return done();
      user.vol.lockOn = true;
      return done(`${user.name}은(는) ${target.name}을(를) 노리고 있다!`);
    case 'belly-drum': {
      // 배북: 최대 HP 절반을 깎고 공격을 최대(+6)로
      const cost = Math.floor(user.stats.hp / 2);
      if (user.currentHp <= cost || user.stages.atk >= 6) return done();
      hurt(rec, user, cost);
      rec.say(`${user.name}은(는) 체력을 깎아서 힘을 끌어올렸다!`);
      changeStage(user, 'atk', 12, rec);
      return true;
    }
    case 'stockpile':
      if (user.vol.stockpile >= 3) return done();
      user.vol.stockpile++;
      rec.say(`${user.name}은(는) ${user.vol.stockpile}개 비축했다!`);
      changeStage(user, 'def', 1, rec);
      changeStage(user, 'spDef', 1, rec);
      return true;
    case 'psycho-shift': {
      // 사이코시프트: 내 상태이상을 상대에게 옮긴다
      if (user.ailment === 'none' || target.ailment !== 'none' || target.currentHp <= 0) return done();
      if (!inflictAilment(target, user.ailment as MajorAilment, rng, rec, false)) return true;
      user.ailment = 'none';
      user.toxicCounter = 0;
      rec.emit({ type: 'status', side: rec.sideOf(user), ailment: 'none' });
      return done(`${user.name}의 상태이상이 나았다!`);
    }
    case 'teleport': {
      // 순간이동: 트레이너전은 교체 (8세대 이후), 야생전은 실패
      const bench = userSide.party.map((m, i) => ({ m, i })).filter(({ m, i }) => i !== userSide.activeIdx && m.currentHp > 0);
      if (state.wild || !bench.length) return done();
      const to = bench.some(({ i }) => i === batonTo) ? batonTo! : bench[0].i;
      rec.say(`${user.name}은(는) 순간이동으로 물러났다!`);
      switchIn(state, side, to, dex, rec);
      return true;
    }
    case 'tailwind':
      if (userSide.tailwind > 0) return done();
      userSide.tailwind = 4; // 쓴 턴 포함 4턴 (5세대 이후)
      return done(`${sideLabel(side)} 뒤에서 순풍이 불기 시작했다!`);
    case 'safeguard':
      if (userSide.safeguard > 0) return done();
      userSide.safeguard = 5;
      return done(`${sideLabel(side)}은(는) 신비의 베일에 둘러싸였다!`);
    case 'aqua-ring':
      if (user.vol.aquaRing) return done();
      user.vol.aquaRing = true;
      return done(`${user.name}은(는) 물의 베일을 둘렀다!`);
    case 'magnet-rise':
      if (user.vol.magnetRise > 0 || state.gravity > 0) return done();
      user.vol.magnetRise = 5;
      return done(`${user.name}은(는) 전자기력으로 떠올랐다!`);
    case 'pain-split': {
      // 아픔나누기: 두 포켓몬의 HP를 합쳐 반씩 나눈다
      if (target.currentHp <= 0) return done();
      const avg = Math.floor((user.currentHp + target.currentHp) / 2);
      for (const mon of [user, target]) {
        if (mon.currentHp < avg) heal(rec, mon, avg - mon.currentHp);
        else if (mon.currentHp > avg) hurt(rec, mon, mon.currentHp - avg);
      }
      return done('서로의 체력을 나눠 가졌다!');
    }
    case 'spite': {
      // 원한: 상대가 마지막에 쓴 기술 PP −4 (4세대 이후)
      const last = target.vol.lastMoveId;
      const left = last ? target.pp[last] ?? 0 : 0;
      if (!last || left <= 0) return done();
      const cut = Math.min(4, left);
      target.pp[last] = left - cut;
      return done(`${target.name}의 ${dex.moves[last]?.name ?? last}의 PP가 ${cut} 줄었다!`);
    }
    case 'psych-up':
      setStages(user, { ...target.stages }, rec);
      return done(`${user.name}은(는) ${target.name}의 능력 변화를 따라 했다!`);
    case 'haze':
      setStages(user, { ...ZERO_STAGES }, rec);
      setStages(target, { ...ZERO_STAGES }, rec);
      return done('모든 능력 변화가 원래대로 돌아왔다!');
    case 'gravity':
      if (state.gravity > 0) return done();
      state.gravity = 5;
      for (const mon of [user, target]) mon.vol.magnetRise = 0;
      return done('중력이 강해졌다!');
    case 'trick-room':
      // 트릭룸: 5턴 동안 느린 쪽부터. 이미 있으면 원래대로
      if (state.trickRoom > 0) {
        state.trickRoom = 0;
        return done('뒤틀린 시공이 원래대로 돌아왔다!');
      }
      state.trickRoom = 5;
      return done(`${user.name}은(는) 시공을 뒤틀었다!`);
    case 'memento':
      // 추억의선물: 자신은 쓰러지고 상대의 공격·특수공격 −2
      if (target.currentHp <= 0) return done();
      hurt(rec, user, user.currentHp);
      changeStage(target, 'atk', -2, rec);
      changeStage(target, 'spAtk', -2, rec);
      return true;
    case 'conversion': {
      // 텍스처: 자기 기술 중 첫 번째와 같은 타입으로 바뀐다 (이미 그 타입이면 다음 기술)
      const type = user.card.moves.map((id) => dex.moves[id]?.type).find((t) => t && !user.types.includes(t));
      if (!type) return done();
      changeType(user, type);
      return done(`${user.name}은(는) ${TYPE_NAME[type]} 타입이 되었다!`);
    }
    case 'conversion-2': {
      // 텍스처2: 상대가 마지막에 쓴 기술을 반감 이하로 받는 타입으로 바뀐다
      const last = target.vol.lastMoveId && dex.moves[target.vol.lastMoveId];
      if (!last) return done();
      const type = ALL_TYPES.find((t) => typeEffectiveness(last.type, [t], dex) < 1 && !(user.types.length === 1 && user.types[0] === t));
      if (!type) return done();
      changeType(user, type);
      return done(`${user.name}은(는) ${TYPE_NAME[type]} 타입이 되었다!`);
    }
    case 'metronome': {
      // 손가락흔들기: 공격기 중 하나를 무작위로 (부르면 안 되는 기술 제외)
      const pool = Object.values(dex.moves).filter((m) => m.category !== 'status' && !CALL_BANNED.has(m.slug));
      return callMove(state, side, pool[Math.floor(rng() * pool.length)], dex, rng, rec);
    }
    case 'sleep-talk': {
      // 잠꼬대: 잠들어 있을 때 자기 다른 기술 하나를 무작위로
      if (user.ailment !== 'sleep') return done();
      const pool = user.card.moves.map((id) => dex.moves[id]).filter((m) => m && !CALL_BANNED.has(m.slug));
      if (!pool.length) return done();
      return callMove(state, side, pool[Math.floor(rng() * pool.length)], dex, rng, rec);
    }
    case 'assist': {
      // 조수: 함께 있는 다른 포켓몬의 기술 하나를 무작위로
      const pool = userSide.party
        .filter((_, i) => i !== userSide.activeIdx)
        .flatMap((m) => m.card.moves.map((id) => dex.moves[id]))
        .filter((m) => m && !CALL_BANNED.has(m.slug));
      if (!pool.length) return done();
      return callMove(state, side, pool[Math.floor(rng() * pool.length)], dex, rng, rec);
    }
    case 'nature-power': {
      // 자연의힘: 4세대 실내(체육관 등) 기준 트라이어택이 나간다
      const tri = Object.values(dex.moves).find((m) => m.slug === 'tri-attack');
      return tri ? callMove(state, side, tri, dex, rng, rec) : done();
    }
    case 'mimic': {
      // 흉내내기: 상대가 마지막에 쓴 기술을 따라 쓴다 (원작은 기술 칸을 바꾸지만, 카드 기술은 그대로 두고 한 번 쓰는 것으로 단순화)
      const last = target.vol.lastMoveId && dex.moves[target.vol.lastMoveId];
      if (!last || CALL_BANNED.has(last.slug)) return done();
      return callMove(state, side, last, dex, rng, rec);
    }
    // ── 회복 ──
    case 'heal-bell':
    case 'aromatherapy': {
      // 파티 전체의 상태이상을 고친다 (벤치 포함)
      const sick = userSide.party.filter((m) => m.currentHp > 0 && m.ailment !== 'none');
      if (!sick.length) return done();
      for (const m of sick) cureAilment(userSide, m, side, rec);
      return done(move.slug === 'heal-bell' ? '방울 소리가 울려 퍼졌다! 우리 편의 상태이상이 나았다!' : '상쾌한 향기가 퍼졌다! 우리 편의 상태이상이 나았다!');
    }
    case 'refresh':
      if (!['burn', 'poison', 'toxic', 'paralysis'].includes(user.ailment)) return done();
      cureAilment(userSide, user, side, rec);
      return done(`${user.name}의 상태이상이 나았다!`);
    case 'jungle-healing':
      // 정글힐: 최대 HP 1/4 회복 + 상태이상 회복
      if (user.currentHp >= user.stats.hp && user.ailment === 'none') return done();
      if (user.currentHp < user.stats.hp) heal(rec, user, Math.floor(user.stats.hp / 4));
      if (user.ailment !== 'none') cureAilment(userSide, user, side, rec);
      return done(`${user.name}의 체력이 회복되었다!`);
    case 'purify':
      // 정화: 상대의 상태이상을 고치고 자신은 최대 HP 1/2 회복
      if (target.ailment === 'none' || target.currentHp <= 0) return done();
      cureAilment(targetSide, target, foeOf(side), rec);
      if (user.currentHp < user.stats.hp) heal(rec, user, Math.floor(user.stats.hp / 2));
      return done(`${target.name}의 상태이상이 나았다! ${user.name}은(는) 체력을 회복했다!`);
    case 'wish':
      if (userSide.wish) return done();
      userSide.wish = { turns: 2, amount: Math.floor(user.stats.hp / 2) };
      return done(`${user.name}은(는) 희망사항을 빌었다!`);
    case 'healing-wish':
    case 'lunar-dance':
      // 치유소원·초승달춤: 자신은 쓰러지고 다음에 들어오는 포켓몬을 모두 회복
      if (!userSide.party.some((m, i) => i !== userSide.activeIdx && m.currentHp > 0)) return done();
      userSide.healingWish = move.slug === 'lunar-dance' ? 'lunar' : 'wish';
      hurt(rec, user, user.currentHp);
      return true;
    case 'strength-sap': {
      // 힘흡수: 상대 공격(랭크 반영)만큼 회복하고 상대 공격 −1
      if (target.currentHp <= 0 || target.stages.atk <= -6) return done();
      const amount = Math.floor(target.stats.atk * stageMult(target.stages.atk));
      changeStage(target, 'atk', -1, rec);
      if (user.currentHp < user.stats.hp) heal(rec, user, amount);
      return done(`${user.name}은(는) ${target.name}의 힘을 흡수했다!`);
    }
    case 'teatime':
      // 다과회: 양쪽 모두 지닌 나무열매를 먹는다
      if (![user, target].some((m) => m.currentHp > 0 && m.item?.endsWith('-berry'))) return done();
      for (const m of [user, target]) if (m.currentHp > 0) eatBerry(m, dex, rec);
      return true;

    // ── 막기·방해 ──
    case 'taunt':
      if (target.vol.taunt > 0 || target.currentHp <= 0) return done();
      target.vol.taunt = 3;
      return done(`${target.name}은(는) 도발에 넘어갔다!`);
    case 'imprison':
      if (user.vol.imprison) return done();
      user.vol.imprison = true;
      target.vol.imprisoned = [...user.card.moves];
      return done(`${user.name}은(는) 상대가 같은 기술을 쓰지 못하게 봉인했다!`);
    case 'grudge':
      user.vol.grudge = true;
      return done(`${user.name}은(는) 상대에게 원념을 품었다!`);
    case 'magic-coat':
      user.vol.magicCoat = true;
      return done(`${user.name}은(는) 매직코트에 둘러싸였다!`);
    case 'mind-reader':
      if (target.currentHp <= 0) return done();
      user.vol.lockOn = true;
      return done(`${user.name}은(는) ${target.name}의 움직임을 읽었다!`);
    case 'octolock':
      if (target.vol.octolocked || target.currentHp <= 0 || target.types.includes('ghost')) return done();
      target.vol.octolocked = true;
      return done(`${target.name}은(는) 문어굳히기에 걸려 도망칠 수 없다!`);
    case 'fairy-lock':
      for (const m of [user, target]) m.vol.fairyLocked = 2; // 다음 턴 끝까지
      return done('다음 턴에는 아무도 도망칠 수 없게 되었다!');
    case 'powder':
      if (target.currentHp <= 0) return done();
      target.vol.powdered = true;
      return done(`${target.name}은(는) 분진을 뒤집어썼다!`);
    case 'electrify':
      if (target.currentHp <= 0) return done();
      target.vol.electrified = true;
      return done(`${target.name}의 기술이 전기 타입이 되었다!`);
    case 'ion-deluge':
      state.ionDeluge = true;
      return done('전자가 퍼져 노말 기술이 전기 타입이 되었다!');
    case 'laser-focus':
      user.vol.laserFocus = 2; // 다음 턴 끝까지
      return done(`${user.name}은(는) 신경을 곤두세웠다!`);

    // ── 편·전장 ──
    case 'mist':
      if (userSide.mist > 0) return done();
      userSide.mist = 5;
      return done(`${sideLabel(side)}은(는) 흰안개에 둘러싸였다!`);
    case 'lucky-chant':
      if (userSide.luckyChant > 0) return done();
      userSide.luckyChant = 5;
      return done(`${sideLabel(side)}은(는) 주술로 급소를 피하게 되었다!`);
    case 'aurora-veil':
      // 싸라기눈일 때만 (7세대 이후)
      if (state.weather?.kind !== 'hail' || userSide.auroraVeil > 0) return done();
      userSide.auroraVeil = 5;
      return done(`${sideLabel(side)}은(는) 오로라베일로 공격에 강해졌다!`);
    case 'sticky-web':
      if (targetSide.hazards.stickyWeb) return done();
      targetSide.hazards.stickyWeb = true;
      return done(`${sideLabel(foeOf(side))}의 발밑에 끈적끈적네트가 펼쳐졌다!`);
    case 'court-change': {
      // 코트체인지: 양쪽 편의 설치기·벽·순풍 등을 맞바꾼다
      const p = state.player;
      const e = state.enemy;
      [p.hazards, e.hazards] = [e.hazards, p.hazards];
      [p.screens, e.screens] = [e.screens, p.screens];
      [p.tailwind, e.tailwind] = [e.tailwind, p.tailwind];
      [p.safeguard, e.safeguard] = [e.safeguard, p.safeguard];
      [p.mist, e.mist] = [e.mist, p.mist];
      [p.luckyChant, e.luckyChant] = [e.luckyChant, p.luckyChant];
      [p.auroraVeil, e.auroraVeil] = [e.auroraVeil, p.auroraVeil];
      return done('양쪽 편의 효과가 뒤바뀌었다!');
    }
    case 'defog':
      // 안개제거: 상대 회피 −1, 상대 편 벽·신비의부적·흰안개와 양쪽 설치기, 필드를 걷어낸다 (8세대)
      if (target.currentHp > 0) changeStage(target, 'evasion', -1, rec);
      targetSide.screens = { reflect: 0, lightScreen: 0 };
      targetSide.safeguard = 0;
      targetSide.mist = 0;
      targetSide.auroraVeil = 0;
      state.player.hazards = noHazards();
      state.enemy.hazards = noHazards();
      state.terrain = null;
      return done('안개가 걷히고 주변이 깨끗해졌다!');
    case 'mud-sport':
    case 'water-sport': {
      const key = move.slug === 'mud-sport' ? 'mudSport' : 'waterSport';
      if (state[key] > 0) return done();
      state[key] = 5;
      return done(key === 'mudSport' ? '전기의 위력이 약해졌다!' : '불꽃의 위력이 약해졌다!');
    }
    case 'wonder-room':
    case 'magic-room': {
      // 이미 있으면 원래대로 (트릭룸과 같음)
      const key = move.slug === 'wonder-room' ? 'wonderRoom' : 'magicRoom';
      if (state[key] > 0) {
        state[key] = 0;
        if (key === 'magicRoom') restoreItems(state, false);
        return done(`${move.name}이(가) 풀렸다!`);
      }
      state[key] = 5;
      if (key === 'magicRoom') for (const m of [user, target]) suppressItem(state, m);
      return done(key === 'wonderRoom' ? '방어와 특수방어가 뒤바뀌는 공간이 펼쳐졌다!' : '도구의 효과가 사라지는 공간이 펼쳐졌다!');
    }

    // ── 능력·랭크 ──
    case 'shell-smash':
      changeStage(user, 'def', -1, rec);
      changeStage(user, 'spDef', -1, rec);
      changeStage(user, 'atk', 2, rec);
      changeStage(user, 'spAtk', 2, rec);
      changeStage(user, 'spd', 2, rec);
      return true;
    case 'acupressure': {
      // 경혈찌르기: 아직 최대가 아닌 능력 하나를 무작위로 +2
      const open = (['atk', 'def', 'spAtk', 'spDef', 'spd', 'accuracy', 'evasion'] as BattleStat[]).filter((k) => user.stages[k] < 6);
      if (!open.length) return done();
      changeStage(user, open[Math.floor(rng() * open.length)], 2, rec);
      return true;
    }
    case 'flower-shield': {
      // 플라워가드: 풀 타입 포켓몬의 방어 +1
      const grass = [user, target].filter((m) => m.currentHp > 0 && m.types.includes('grass'));
      if (!grass.length) return done();
      for (const m of grass) changeStage(m, 'def', 1, rec);
      return true;
    }
    case 'power-swap':
    case 'guard-swap':
    case 'heart-swap': {
      const stats: BattleStat[] =
        move.slug === 'power-swap' ? ['atk', 'spAtk'] : move.slug === 'guard-swap' ? ['def', 'spDef'] : ['atk', 'def', 'spAtk', 'spDef', 'spd', 'accuracy', 'evasion'];
      const mine = { ...user.stages };
      const theirs = { ...target.stages };
      for (const k of stats) [mine[k], theirs[k]] = [target.stages[k], user.stages[k]];
      setStages(user, mine, rec);
      setStages(target, theirs, rec);
      return done(`${user.name}은(는) ${target.name}과(와) 능력 변화를 맞바꿨다!`);
    }
    case 'topsy-turvy': {
      if (Object.values(target.stages).every((v) => v === 0)) return done();
      const flipped = { ...target.stages };
      for (const k of Object.keys(flipped) as BattleStat[]) flipped[k] = -flipped[k];
      setStages(target, flipped, rec);
      return done(`${target.name}의 능력 변화가 뒤집혔다!`);
    }
    case 'power-trick':
      backupStats(user);
      [user.stats.atk, user.stats.def] = [user.stats.def, user.stats.atk];
      return done(`${user.name}은(는) 공격과 방어를 맞바꿨다!`);
    case 'speed-swap':
      backupStats(user);
      backupStats(target);
      [user.stats.spd, target.stats.spd] = [target.stats.spd, user.stats.spd];
      return done(`${user.name}은(는) ${target.name}과(와) 스피드를 맞바꿨다!`);
    case 'power-split':
    case 'guard-split': {
      // 파워셰어·가드셰어: 두 포켓몬의 공격·특수공격(방어·특수방어) 실능력치를 평균 낸다
      const keys = move.slug === 'power-split' ? (['atk', 'spAtk'] as const) : (['def', 'spDef'] as const);
      backupStats(user);
      backupStats(target);
      for (const k of keys) user.stats[k] = target.stats[k] = Math.floor((user.stats[k] + target.stats[k]) / 2);
      return done(`${user.name}은(는) ${target.name}과(와) 힘을 나눠 가졌다!`);
    }

    // ── 타입·도구 ──
    case 'soak':
    case 'magic-powder': {
      const type: ElementType = move.slug === 'soak' ? 'water' : 'psychic';
      if (target.currentHp <= 0 || (target.types.length === 1 && target.types[0] === type)) return done();
      changeType(target, type);
      return done(`${target.name}은(는) ${TYPE_NAME[type]} 타입이 되었다!`);
    }
    case 'trick-or-treat':
    case 'forests-curse': {
      // 핼러윈·숲의저주: 상대에게 고스트·풀 타입을 더한다 (먼저 더한 타입은 바뀐다)
      const type: ElementType = move.slug === 'trick-or-treat' ? 'ghost' : 'grass';
      if (target.currentHp <= 0 || target.types.includes(type)) return done();
      target.vol.originalTypes ??= target.types;
      target.types = [...target.vol.originalTypes, type];
      return done(`${target.name}에게 ${TYPE_NAME[type]} 타입이 더해졌다!`);
    }
    case 'reflect-type':
      if (target.currentHp <= 0) return done();
      user.vol.originalTypes ??= user.types;
      user.types = [...target.types];
      return done(`${user.name}은(는) ${target.name}과(와) 같은 타입이 되었다!`);
    case 'camouflage': {
      // 보호색: 필드가 있으면 그 타입, 없으면 노말 (실내 기준)
      const byTerrain: Record<Terrain, ElementType> = { electric: 'electric', grassy: 'grass', misty: 'fairy', psychic: 'psychic' };
      const type = state.terrain ? byTerrain[state.terrain.kind] : 'normal';
      if (user.types.length === 1 && user.types[0] === type) return done();
      changeType(user, type);
      return done(`${user.name}은(는) ${TYPE_NAME[type]} 타입이 되었다!`);
    }
    case 'recycle':
      // 리사이클: 이번 전투에서 써 버린 도구(열매·기합의띠)를 되살린다
      if (user.item || !user.card.heldItem || !isConsumable(user.card.heldItem) || user.suppressedItem) return done();
      user.item = user.card.heldItem;
      return done(`${user.name}은(는) ${itemName(dex, user.item)}을(를) 주웠다!`);
    case 'bestow':
      if (!user.item || target.item || target.currentHp <= 0) return done();
      target.item = user.item;
      user.item = null;
      return done(`${user.name}은(는) ${target.name}에게 ${itemName(dex, target.item)}을(를) 건넸다!`);
    case 'corrosive-gas':
      // 부식가스: 상대 도구를 이번 전투 동안 못 쓰게 한다 (전투가 끝나면 돌아온다)
      if (!target.item || target.currentHp <= 0) return done();
      rec.say(`${target.name}의 ${itemName(dex, target.item)}이(가) 녹아 버렸다!`);
      target.suppressedItem = CORRODED + target.item;
      target.item = null;
      return true;
  }
  return false;
}

const foeOf = (side: Side): Side => (side === 'player' ? 'enemy' : 'player');

/** 전투 로그용 타입 이름 (화면 배지는 lib/labels의 TYPE_LABEL. core는 lib를 가져오지 않는다) */
const TYPE_NAME: Record<ElementType, string> = {
  normal: '노말', fighting: '격투', flying: '비행', poison: '독', ground: '땅', rock: '바위',
  bug: '벌레', ghost: '고스트', steel: '강철', fire: '불꽃', water: '물', grass: '풀',
  electric: '전기', psychic: '에스퍼', ice: '얼음', dragon: '드래곤', dark: '악', fairy: '페어리',
};
const ALL_TYPES = Object.keys(TYPE_NAME) as ElementType[];

/** 다른 기술을 불러 쓰는 기술(손가락흔들기·잠꼬대·조수 등)이 부르면 안 되는 기술 */
const CALL_BANNED = new Set([
  'metronome', 'sleep-talk', 'assist', 'mimic', 'nature-power', 'struggle', 'protect', 'detect', 'endure', 'destiny-bond',
  'baton-pass', 'teleport', 'roar', 'whirlwind', 'transform', 'counter', 'mirror-coat', 'focus-punch', 'bide', 'sketch',
  'thief', 'covet', 'trick', 'switcheroo', 'mirror-move', 'copycat', 'me-first', 'helping-hand', 'snatch', 'feint',
]);

/** 불러낸 기술을 쓴다 ("○○의 △△!" 뒤 효과) */
function callMove(state: BattleState, side: Side, called: Move, dex: Dex, rng: Rng, rec: Recorder): boolean {
  const user = active(state[side]);
  rec.say(`${user.name}의 ${called.name}!`);
  rec.emit({ type: 'move', side, moveId: called.id });
  performMove(state, side, called, dex, rng, rec);
  return true;
}

/** 랭크를 통째로 바꾼다 (흑안개·자기암시). 연출용 stage 이벤트만 내고 메시지는 부르는 쪽에서 */
function setStages(mon: BattleMon, next: BattleMon['stages'], rec: Recorder) {
  for (const stat of Object.keys(next) as BattleStat[]) {
    const delta = next[stat] - mon.stages[stat];
    if (delta) rec.emit({ type: 'stage', side: rec.sideOf(mon), stat, delta });
  }
  mon.stages = next;
}

/** 상태이상 회복 (벤치 포켓몬이면 idx를 붙인 status 이벤트) */
function cureAilment(sideState: BattleSide, mon: BattleMon, side: Side, rec: Recorder) {
  mon.ailment = 'none';
  mon.sleepTurns = 0;
  mon.toxicCounter = 0;
  const idx = sideState.party.indexOf(mon);
  rec.emit(idx === sideState.activeIdx ? { type: 'status', side, ailment: 'none' } : { type: 'status', side, ailment: 'none', idx });
}

/** 실능력치를 바꾸기 전 원래 값을 남겨 둔다 (교체하면 되돌린다) */
function backupStats(mon: BattleMon) {
  mon.vol.statBackup ??= { ...mon.stats };
}

/** 다과회: 지닌 나무열매를 조건과 관계없이 먹는다 (HP·상태이상 열매는 효과, 반감 열매는 그냥 먹는다) */
function eatBerry(mon: BattleMon, dex: Dex, rec: Recorder) {
  const item = mon.item;
  if (!item?.endsWith('-berry')) return;
  mon.item = null;
  rec.say(`${mon.name}은(는) ${itemName(dex, item)}을(를) 먹었다!`);
  const amount = hpBerryAmount(item, mon.stats.hp);
  if (amount && mon.currentHp < mon.stats.hp) heal(rec, mon, amount);
  const cures = CURE_BERRY[item];
  if (cures && mon.ailment !== 'none' && cures.includes(mon.ailment)) {
    mon.ailment = 'none';
    mon.sleepTurns = 0;
    mon.toxicCounter = 0;
    rec.emit({ type: 'status', side: rec.sideOf(mon), ailment: 'none' });
  }
  if (cures?.includes('confusion')) mon.confusedTurns = 0;
}

/** 텍스처류: 타입을 바꾼다 (교체하면 원래 타입으로) */
function changeType(mon: BattleMon, type: ElementType) {
  mon.vol.originalTypes ??= mon.types;
  mon.types = [type];
}

/** 턴 끝: 날씨 데미지, 씨뿌리기, 저주, 조이기, 하품, 사슬묶기·벽·날씨 남은 턴 */
function endOfTurnField(state: BattleState, rng: Rng, rec: Recorder) {
  const sides = [['player', 'enemy'], ['enemy', 'player']] as const;
  for (const [me, foeSide] of sides) {
    const mon = active(state[me]);
    const foe = active(state[foeSide]);
    if (mon.currentHp <= 0) continue;
    const max = mon.stats.hp;
    const w = state.weather?.kind;
    if (w === 'sand' && !mon.types.some((t) => t === 'rock' || t === 'ground' || t === 'steel')) {
      hurt(rec, mon, Math.max(1, Math.floor(max / 16)));
      rec.say(`모래바람이 ${mon.name}을(를) 덮쳤다!`);
    }
    if (w === 'hail' && !mon.types.includes('ice') && mon.currentHp > 0) {
      hurt(rec, mon, Math.max(1, Math.floor(max / 16)));
      rec.say(`싸라기눈이 ${mon.name}을(를) 덮쳤다!`);
    }
    if (mon.vol.seeded && mon.currentHp > 0) {
      const dealt = hurt(rec, mon, Math.max(1, Math.floor(max / 8)));
      if (foe.currentHp > 0) heal(rec, foe, dealt);
      rec.say(`씨뿌리기가 ${mon.name}의 체력을 빼앗는다!`);
    }
    if (mon.vol.cursed && mon.currentHp > 0) {
      hurt(rec, mon, Math.max(1, Math.floor(max / 4)));
      rec.say(`${mon.name}은(는) 저주를 받고 있다!`);
    }
    if (mon.vol.trapTurns > 0 && mon.currentHp > 0) {
      mon.vol.trapTurns--;
      if (mon.vol.trapTurns === 0) rec.say(`${mon.name}은(는) 조임에서 풀려났다!`);
      else {
        hurt(rec, mon, Math.max(1, Math.floor(max / 8)));
        rec.say(`${mon.name}은(는) 조여서 데미지를 입고 있다!`);
      }
    }
    if (mon.vol.yawnTurns > 0 && mon.currentHp > 0) {
      mon.vol.yawnTurns--;
      if (mon.vol.yawnTurns === 0 && mon.ailment === 'none' && !statusGuard(state, state[me], mon, 'sleep')) {
        mon.ailment = 'sleep';
        mon.sleepTurns = 1 + Math.floor(rng() * 3); // 1~3턴
        rec.emit({ type: 'status', side: me, ailment: 'sleep' });
        rec.say(`${mon.name}은(는) 잠들어 버렸다!`);
      }
    }
    if (mon.vol.encore) {
      mon.vol.encore.turns--;
      if (mon.vol.encore.turns <= 0 || (mon.pp[mon.vol.encore.moveId] ?? 0) <= 0) {
        mon.vol.encore = null;
        rec.say(`${mon.name}의 앙코르 상태가 풀렸다!`);
      }
    }
    if (state.terrain?.kind === 'grassy' && grounded(mon, state) && mon.currentHp > 0 && mon.currentHp < max) {
      heal(rec, mon, Math.max(1, Math.floor(max / 16)));
      rec.say(`${mon.name}은(는) 그래스필드로 체력을 회복했다!`);
    }
    if (mon.vol.octolocked && mon.currentHp > 0) {
      rec.say(`${mon.name}은(는) 문어굳히기에 조여지고 있다!`);
      changeStage(mon, 'def', -1, rec);
      changeStage(mon, 'spDef', -1, rec);
    }
    if (mon.vol.taunt > 0 && --mon.vol.taunt === 0) rec.say(`${mon.name}의 도발이 풀렸다!`);
    if (mon.vol.laserFocus > 0) mon.vol.laserFocus--;
    if (mon.vol.fairyLocked > 0) mon.vol.fairyLocked--;
    mon.vol.turnsOut++;
    if (mon.vol.aquaRing && mon.currentHp > 0 && mon.currentHp < max) {
      heal(rec, mon, Math.max(1, Math.floor(max / 16)));
      rec.say(`${mon.name}은(는) 아쿠아링으로 체력을 회복했다!`);
    }
    if (mon.vol.magnetRise > 0 && --mon.vol.magnetRise === 0) rec.say(`${mon.name}의 전자부유가 끝났다!`);
    if (mon.vol.disabled) {
      mon.vol.disabled.turns--;
      if (mon.vol.disabled.turns <= 0) {
        mon.vol.disabled = null;
        rec.say(`${mon.name}의 사슬묶기가 풀렸다!`);
      }
    }
  }
  for (const side of ['player', 'enemy'] as const) {
    const sc = state[side].screens;
    for (const [key, name] of [['reflect', '리플렉터'], ['lightScreen', '빛의장막']] as const) {
      if (sc[key] > 0 && --sc[key] === 0) rec.say(`${sideLabel(side)}의 ${name} 효과가 사라졌다!`);
    }
    const sd = state[side];
    if (sd.tailwind > 0 && --sd.tailwind === 0) rec.say(`${sideLabel(side)}의 순풍이 멈췄다!`);
    if (sd.safeguard > 0 && --sd.safeguard === 0) rec.say(`${sideLabel(side)}의 신비의 베일이 사라졌다!`);
    if (sd.mist > 0 && --sd.mist === 0) rec.say(`${sideLabel(side)}의 흰안개가 사라졌다!`);
    if (sd.luckyChant > 0 && --sd.luckyChant === 0) rec.say(`${sideLabel(side)}의 주술 효과가 사라졌다!`);
    if (sd.auroraVeil > 0 && --sd.auroraVeil === 0) rec.say(`${sideLabel(side)}의 오로라베일이 사라졌다!`);
    // 희망사항: 쓴 다음 턴 끝에 그때 나와 있는 포켓몬이 회복
    if (sd.wish && --sd.wish.turns === 0) {
      const mon = active(sd);
      if (mon.currentHp > 0 && mon.currentHp < mon.stats.hp) {
        heal(rec, mon, sd.wish.amount);
        rec.say(`${mon.name}의 희망사항이 이루어졌다!`);
      }
      sd.wish = null;
    }
  }
  if (state.terrain && --state.terrain.turns === 0) {
    rec.say(TERRAIN_END[state.terrain.kind]);
    state.terrain = null;
  }
  if (state.wonderRoom > 0 && --state.wonderRoom === 0) rec.say('원더룸이 풀려 방어와 특수방어가 원래대로 돌아왔다!');
  if (state.magicRoom > 0 && --state.magicRoom === 0) {
    restoreItems(state, false);
    rec.say('매직룸이 풀려 도구의 효과가 돌아왔다!');
  }
  if (state.mudSport > 0 && --state.mudSport === 0) rec.say('흙놀이의 효과가 사라졌다!');
  if (state.waterSport > 0 && --state.waterSport === 0) rec.say('물놀이의 효과가 사라졌다!');
  if (state.trickRoom > 0 && --state.trickRoom === 0) rec.say('뒤틀린 시공이 원래대로 돌아왔다!');
  if (state.gravity > 0 && --state.gravity === 0) rec.say('중력이 원래대로 돌아왔다!');
  if (state.weather && --state.weather.turns <= 0) {
    rec.say(WEATHER_END[state.weather.kind]);
    state.weather = null;
  }
}

// ════════════════════════════════════════════
// 기술 실행
// ════════════════════════════════════════════

/** PP가 모두 떨어졌을 때 쓰는 발버둥 (타입 없음, 위력 50, 최대 HP 1/4 반동) */
const STRUGGLE: Move = {
  id: 'struggle', name: '발버둥', slug: 'struggle', type: 'normal', category: 'physical',
  power: 50, variablePower: false, accuracy: null, pp: 1, priority: 0, target: 'selected-pokemon',
  effectId: null, contact: true, effectChance: null, meta: null, description: '', descriptionLang: 'ko',
};

const SELF_TARGETS = new Set(['user', 'users-field', 'user-or-ally', 'user-and-allies', 'all-allies']);

/** 자신(또는 자기 편)이 대상인 기술인지. 화면 연출에서도 같은 기준을 쓴다 */
export function isSelfTarget(move: Move) {
  return SELF_TARGETS.has(move.target);
}
/** 신비의부적이 막는 상태 */
const SAFEGUARDED = new Set(['paralysis', 'sleep', 'freeze', 'burn', 'poison', 'confusion', 'yawn']);
/** 매직코트로 되받아치지 못하는 기술 (상대에게 거는 효과가 아니거나 따라 하는 기술) */
const NOT_REFLECTED = new Set(['transform', 'pain-split', 'psych-up', 'spite', 'mimic', 'curse', 'conversion-2', 'imprison', 'sketch']);
/** 와이드가드가 막는 범위 기술 */
const SPREAD_TARGETS = new Set(['all-opponents', 'all-other-pokemon']);
const GUARD_NAME = { wide: '와이드가드', quick: '패스트가드', crafty: '트릭가드', mat: '마룻바닥세워막기' } as const;

/**
 * 상태이상을 막는 것: 신비의부적, 미스트필드(땅에 닿은 포켓몬의 상태이상·혼란), 일렉트릭필드(땅에 닿은 포켓몬의 잠듦).
 * 막으면 메시지, 아니면 null
 */
function statusGuard(state: BattleState, side: BattleSide, target: BattleMon, ailment: string): string | null {
  if (!SAFEGUARDED.has(ailment)) return null;
  if (side.safeguard > 0) return `${target.name}은(는) 신비의 베일에 보호받고 있다!`;
  const t = state.terrain?.kind;
  if (t === 'misty' && grounded(target, state)) return `미스트필드가 ${target.name}을(를) 지켰다!`;
  if (t === 'electric' && grounded(target, state) && (ailment === 'sleep' || ailment === 'yawn')) return `일렉트릭필드가 ${target.name}을(를) 지켰다!`;
  return null;
}

/**
 * 방어류·가드류·사이코필드에 막히는지. 막히면 메시지와 반격(킹실드 공격 −1, 니들가드 1/8, 토치카 독, 블로킹 방어 −2. 접촉 기술만)을 처리하고 true.
 * 킹실드·블로킹은 변화기를 막지 않는다 (8세대 기준).
 */
function blockedByProtection(state: BattleState, move: Move, user: BattleMon, target: BattleMon, rng: Rng, rec: Recorder): boolean {
  const v = target.vol;
  if (v.protected && !((v.shield === 'king' || v.shield === 'obstruct') && move.category === 'status')) {
    rec.say(`${target.name}은(는) 몸을 지켰다!`);
    if (move.contact && user.currentHp > 0) {
      if (v.shield === 'king') changeStage(user, 'atk', -1, rec);
      else if (v.shield === 'obstruct') changeStage(user, 'def', -2, rec);
      else if (v.shield === 'spiky') {
        hurt(rec, user, Math.max(1, Math.floor(user.stats.hp / 8)));
        rec.say(`${user.name}은(는) 가시에 찔렸다!`);
      } else if (v.shield === 'bunker') inflictAilment(user, 'poison', rng, rec, true);
    }
    return true;
  }
  const g = v.guard;
  const guarded =
    (g === 'wide' && SPREAD_TARGETS.has(move.target)) ||
    (g === 'quick' && move.priority > 0) ||
    (g === 'crafty' && move.category === 'status') ||
    (g === 'mat' && move.category !== 'status');
  if (g && guarded) {
    rec.say(`${target.name}은(는) ${GUARD_NAME[g]}(으)로 몸을 지켰다!`);
    return true;
  }
  if (state.terrain?.kind === 'psychic' && move.priority > 0 && grounded(target, state)) {
    rec.say(`사이코필드가 ${target.name}을(를) 지켰다!`);
    return true;
  }
  return false;
}

const UNSUPPORTED_STATUS = new Set(['unique', 'field-effect', 'whole-field-effect', 'force-switch']);

function accuracyCheck(move: Move, user: BattleMon, target: BattleMon, rng: Rng, gravity = false): boolean {
  if (move.accuracy === null) return true;
  if (user.vol.lockOn) {
    user.vol.lockOn = false; // 록온: 한 번은 반드시 맞는다
    if (move.meta?.category !== 'ohko' || user.card.level >= target.card.level) return true;
  }
  if (move.meta?.category === 'ohko') {
    if (user.card.level < target.card.level) return false;
    return rng() * 100 < move.accuracy + (user.card.level - target.card.level);
  }
  const stage = Math.max(-6, Math.min(6, user.stages.accuracy - target.stages.evasion));
  return rng() * 100 < move.accuracy * stageMult(stage, 3) * accuracyMultiplier(user.item) * (gravity ? 5 / 3 : 1);
}

function applyMoveAilment(move: Move, target: BattleMon, rng: Rng, rec: Recorder, fromDamage: boolean) {
  const meta = move.meta;
  if (!meta || meta.ailment === 'none') return;
  const chance = meta.ailmentChance || 100; // 0 = 확정
  if (rng() * 100 >= chance) return;
  const silent = fromDamage; // 추가효과 실패는 메시지 없음
  if (meta.ailment === 'confusion') return inflictConfusion(target, rng, rec, silent);
  if (meta.ailment === 'poison' && move.effectId === EFFECT.TOXIC) return void inflictAilment(target, 'toxic', rng, rec, silent);
  if (meta.ailment in AILMENT_LABEL) return void inflictAilment(target, meta.ailment as MajorAilment, rng, rec, silent);
  if (target.currentHp <= 0) return;
  const fail = () => !silent && rec.say('하지만 실패했다!');
  switch (meta.ailment) {
    case 'trap': // 김밥말이·회오리불꽃 등: 4~5턴 동안 턴 끝에 최대 HP 1/8 (5세대 이후)
      if (target.vol.trapTurns > 0) return;
      target.vol.trapTurns = 4 + Math.floor(rng() * 2);
      return void rec.say(`${target.name}은(는) ${move.name}에 갇혔다!`);
    case 'yawn': // 하품: 다음 턴 끝에 잠든다
      if (target.ailment !== 'none' || target.vol.yawnTurns > 0) return fail();
      target.vol.yawnTurns = 2;
      return void rec.say(`${target.name}은(는) 졸음이 쏟아진다!`);
    case 'leech-seed': // 씨뿌리기: 풀 타입에는 효과 없음
      if (target.types.includes('grass')) return void rec.say(`${target.name}에게는 효과가 없는 것 같다...`);
      if (target.vol.seeded) return fail();
      target.vol.seeded = true;
      return void rec.say(`${target.name}에게 씨앗을 심었다!`);
    case 'infatuation': // 헤롱헤롱: 이 게임은 성별이 없어 누구에게나 걸린다
      if (target.vol.infatuated) return fail();
      target.vol.infatuated = true;
      return void rec.say(`${target.name}은(는) 헤롱헤롱해졌다!`);
  }
  if (!fromDamage) rec.say('(아직 구현되지 않은 효과다)');
}

function applyStatChanges(move: Move, user: BattleMon, target: BattleMon, rng: Rng, rec: Recorder, fromDamage: boolean) {
  const meta = move.meta;
  if (!meta?.statChanges.length) return;
  const chance = meta.statChance || 100;
  if (rng() * 100 >= chance) return;
  // 데미지기: 'damage-raise'는 자신의 능력 변화(인파이트·오버히트의 하락 포함), 그 외는 상대
  // 변화기: target 필드 기준
  const who = fromDamage
    ? meta.category === 'damage-raise' ? user : target
    : SELF_TARGETS.has(move.target) ? user : target;
  for (const { stat, change } of meta.statChanges) changeStage(who, stat, change, rec);
}

function useMove(state: BattleState, side: Side, moveId: string, dex: Dex, rng: Rng, rec: Recorder, batonTo?: number) {
  const user = active(state[side]);

  // 고를 수 있는 기술이 하나도 없으면(PP 소진, 구애 고정 기술 PP 소진 등) 발버둥
  const usable = usableMoves(user, dex.moves);
  const hasPp = usable.length > 0;
  // 앙코르: 이번 턴에 다른 기술을 골랐어도 앙코르 받은 기술이 나간다
  if (user.vol.encore && usable.includes(user.vol.encore.moveId)) moveId = user.vol.encore.moveId;
  const move = hasPp ? dex.moves[moveId] : STRUGGLE;
  if (!move) return;
  if (hasPp && (user.pp[moveId] ?? 0) <= 0) {
    rec.say(`${move.name}의 PP가 없다!`);
    return;
  }
  if (hasPp && !usable.includes(moveId)) {
    const why = user.vol.disabled?.moveId === moveId ? '사슬묶기로' : user.vol.taunt > 0 && move.category === 'status' ? '도발당해서' : user.vol.imprisoned.includes(moveId) ? '봉인당해서' : `${itemName(dex, user.item ?? '')} 때문에`;
    rec.say(`${user.name}은(는) ${why} ${move.name}을(를) 쓸 수 없다!`);
    return;
  }

  if (!canAct(user, move, rng, rec)) return;
  if (hasPp) user.pp[moveId]--;
  if (hasPp && user.item && CHOICE_ITEMS.has(user.item) && !user.choiceLock) user.choiceLock = moveId;
  if (!hasPp) rec.say(`${user.name}은(는) 쓸 수 있는 기술이 없다!`);
  // 메시지가 먼저, 기술 연출이 뒤따른다 ("○○의 △△!" → 이펙트)
  rec.say(`${user.name}의 ${move.name}!`);
  rec.emit({ type: 'move', side, moveId: move.id });
  if (hasPp) user.vol.lastMoveId = move.id;
  if (!PROTECT_MOVES.has(move.slug)) user.vol.protectStreak = 0;
  user.vol.destinyBond = false; // 길동무·원념은 다음 행동까지만
  user.vol.grudge = false;
  // 분진: 불꽃 기술을 쓰려 하면 폭발해 최대 HP 1/4 데미지, 기술은 나가지 않는다
  if (user.vol.powdered && (user.vol.electrified ? 'electric' : move.type) === 'fire') {
    rec.say('분진에 불이 붙어 폭발했다!');
    hurt(rec, user, Math.max(1, Math.floor(user.stats.hp / 4)));
    return;
  }
  performMove(state, side, move, dex, rng, rec, batonTo);
}

/**
 * 기술 효과 실행 (PP·행동 가능 판정·"○○의 △△!" 뒤). 손가락흔들기·잠꼬대처럼 다른 기술을 불러 쓰는 기술도 이걸 부른다.
 */
function performMove(state: BattleState, side: Side, move: Move, dex: Dex, rng: Rng, rec: Recorder, batonTo?: number) {
  const userSide = state[side];
  const targetSide = state[side === 'player' ? 'enemy' : 'player'];
  const user = userSide.party[userSide.activeIdx];
  const target = targetSide.party[targetSide.activeIdx];
  // 송전: 이번 턴 기술이 전기 타입 / 플라스마샤워: 노말 기술이 전기 타입
  if (move !== STRUGGLE && (user.vol.electrified || (state.ionDeluge && move.type === 'normal'))) move = { ...move, type: 'electric' };
  const selfTarget = SELF_TARGETS.has(move.target);
  const targetsFoe = !selfTarget && !FIELD_TARGETS.has(move.target);
  // 방어·판별: 상대를 노리는 기술은 막힌다
  if (targetsFoe && target.currentHp > 0 && blockedByProtection(state, move, user, target, rng, rec)) return;

  // ── 변화기 ──
  if (move.category === 'status') {
    const meta = move.meta;
    // 대타: 상대를 노리는 변화기는 대타에 막힌다 (울부짖기·날려버리기는 대타를 무시)
    if (targetsFoe && target.vol.substitute > 0 && move.slug !== 'roar' && move.slug !== 'whirlwind') return void rec.say('하지만 실패했다!');
    // 매직코트: 상대를 노린 변화기를 되받아친다 (되받아친 기술은 다시 되받아치지 않는다)
    if (targetsFoe && target.vol.magicCoat && target.currentHp > 0 && !NOT_REFLECTED.has(move.slug)) {
      rec.say(`${target.name}은(는) ${move.name}을(를) 되받아쳤다!`);
      const saved = user.vol.magicCoat;
      user.vol.magicCoat = false;
      performMove(state, side === 'player' ? 'enemy' : 'player', move, dex, rng, rec);
      user.vol.magicCoat = saved;
      return;
    }
    if (specialStatus(state, side, move, dex, rng, rec, batonTo)) return;
    if (!meta || UNSUPPORTED_STATUS.has(meta.category)) {
      rec.say('(아직 구현되지 않은 효과다)');
      return;
    }
    if (!selfTarget && target.currentHp <= 0) return void rec.say('하지만 실패했다!');
    if (!selfTarget && !accuracyCheck(move, user, target, rng, state.gravity > 0)) return void rec.say(`${target.name}에게는 맞지 않았다!`);
    // 전기 변화기(전기자석파 등)는 땅 타입에 무효
    if (!selfTarget && move.type === 'electric' && target.types.includes('ground')) {
      return void rec.say(`${target.name}에게는 효과가 없는 것 같다...`);
    }
    if (meta.category === 'heal') {
      const who = selfTarget ? user : target;
      if (who.currentHp >= who.stats.hp) return void rec.say(`${who.name}의 체력은 가득 차 있다!`);
      heal(rec, who, Math.floor((who.stats.hp * meta.healing) / 100));
      rec.say(`${who.name}의 체력이 회복되었다!`);
      return;
    }
    // 신비의부적: 상대가 거는 상태이상·혼란·하품을 막는다
    const guard = !selfTarget ? statusGuard(state, targetSide, target, meta.ailment) : null;
    // 흰안개: 상대가 거는 능력 하락을 막는다
    const misted = !selfTarget && targetSide.mist > 0 && meta.statChanges.some((c) => c.change < 0);
    if (misted) rec.say(`${target.name}은(는) 흰안개에 둘러싸여 있다!`);
    if (meta.category === 'swagger') {
      if (!misted) applyStatChanges(move, user, target, rng, rec, false);
      if (guard) rec.say(guard);
      else inflictConfusion(target, rng, rec, false);
      return;
    }
    if (!misted) applyStatChanges(move, user, target, rng, rec, false);
    if (guard) return void rec.say(guard);
    applyMoveAilment(move, target, rng, rec, false);
    return;
  }

  // ── 공격기 ──
  if (target.currentHp <= 0) return void rec.say('하지만 실패했다!');
  if (!accuracyCheck(move, user, target, rng, state.gravity > 0)) return void rec.say(`${target.name}에게는 맞지 않았다!`);

  let effectiveness = typeEffectiveness(move.type, target.types, dex);
  if (move.type === 'ground') {
    // 중력: 비행 타입도 땅 기술을 맞는다 / 전자부유: 땅 기술 무효 (중력이면 풀린다)
    if (state.gravity > 0 && target.types.includes('flying')) effectiveness = typeEffectiveness('ground', target.types.filter((t) => t !== 'flying'), dex);
    else if (target.vol.magnetRise > 0) effectiveness = 0;
  }
  const isStruggle = move === STRUGGLE;
  if (!isStruggle && effectiveness === 0) return void rec.say(`${target.name}에게는 효과가 없는 것 같다...`);

  // 일격필살
  if (move.meta?.category === 'ohko') {
    const r = endure(target, target.currentHp, rng);
    target.lastHit = { damage: r.dmg, category: move.category };
    hurt(rec, target, r.dmg, effectiveness);
    rec.say('일격필살!');
    enduredMessage(rec, dex, target, r.item);
    return;
  }

  let power = move.power ?? 0;
  if (move.variablePower) {
    const r = variablePower(move, user, target, rng);
    if (r.kind === 'fail') return void rec.say(r.reason);
    if (r.kind === 'heal') {
      heal(rec, target, r.amount);
      return void rec.say(`${target.name}의 체력이 회복되었다!`);
    }
    if (r.kind === 'fixed') {
      const dmg = hurtByAttack(rec, dex, rng, target, r.damage);
      target.lastHit = { damage: dmg, category: move.category };
      if (move.effectId === EFFECT.FINAL_GAMBIT) hurt(rec, user, user.currentHp);
      return;
    }
    if (r.message) rec.say(r.message);
    power = r.power;
  }
  if (!isStruggle) power = Math.floor(power * powerMultiplier(user.item, move));

  // 연속기 횟수: 2~5회는 35/35/15/15%
  const meta = move.meta;
  let hits = 1;
  if (meta?.minHits && meta.maxHits) {
    if (meta.minHits === 2 && meta.maxHits === 5) {
      const r = rng();
      hits = r < 0.35 ? 2 : r < 0.7 ? 3 : r < 0.85 ? 4 : 5;
    } else {
      hits = meta.minHits + Math.floor(rng() * (meta.maxHits - meta.minHits + 1));
    }
  }

  const physical = move.category === 'physical';
  const atkKey = physical ? 'atk' : 'spAtk';
  const defKey = physical ? 'def' : 'spDef';
  // 원더룸: 방어·특수방어 실능력치를 바꿔 계산 (랭크는 그대로)
  const rawDefKey = state.wonderRoom > 0 ? (physical ? 'spDef' : 'def') : defKey;
  const fieldMod = fieldMultiplier(state, move, user, target);
  const laser = user.vol.laserFocus > 0;
  const critStage = Math.min(3, (meta?.critRate ?? 0) + critBonus(user.item) + (user.vol.focusEnergy ? 2 : 0));
  const atkMult = attackMultiplier(user.item, move.category);
  const defMult = defenseMultiplier(target.item, move.category, canEvolve(target, dex));

  let total = 0;
  let landed = 0;
  let hitSubstitute = false;
  for (let h = 0; h < hits && target.currentHp > 0 && user.currentHp > 0; h++) {
    // 예민해지기는 반드시 급소, 주술이면 급소에 맞지 않는다 (난수는 늘 같은 횟수로 쓴다)
    const crit = (rng() < CRIT_CHANCE[critStage] || laser) && targetSide.luckyChant === 0;
    let modifier = isStruggle ? 1 : finalMultiplier(user.item, effectiveness) * weatherMultiplier(state, move.type) * fieldMod;
    // 리플렉터·빛의장막·오로라베일: 급소가 아니면 데미지 1/2 (겹쳐도 1/2)
    if (!crit && ((physical ? targetSide.screens.reflect : targetSide.screens.lightScreen) > 0 || targetSide.auroraVeil > 0)) modifier *= 0.5;
    const berry = !isStruggle && resistBerryTriggers(target.item, move.type, effectiveness) ? target.item : null;
    if (berry) {
      modifier *= 0.5;
      target.item = null;
    }
    // 급소: 공격 측 하락 랭크, 방어 측 상승 랭크 무시
    const aStage = crit ? Math.max(0, user.stages[atkKey]) : user.stages[atkKey];
    const dStage = crit ? Math.min(0, target.stages[defKey]) : target.stages[defKey];
    const dmg = calcDamage({
      level: user.card.level,
      power,
      attack: Math.floor(user.stats[atkKey] * stageMult(aStage) * atkMult),
      defense: Math.floor(target.stats[rawDefKey] * stageMult(dStage) * defMult),
      stab: !isStruggle && user.types.includes(move.type),
      effectiveness: isStruggle ? 1 : effectiveness,
      crit,
      burned: physical && user.ailment === 'burn',
      randomRoll: 85 + Math.floor(rng() * 16),
      modifier,
    });
    if (berry) rec.say(`${target.name}은(는) ${itemName(dex, berry)}을(를) 먹고 데미지를 줄였다!`);
    if (target.vol.substitute > 0) {
      // 대타가 대신 맞는다 (본체 HP는 그대로, 추가 효과도 없다)
      hitSubstitute = true;
      target.vol.substitute = Math.max(0, target.vol.substitute - dmg);
      rec.say('대타가 대신 공격을 받았다!');
      if (target.vol.substitute === 0) rec.say(`${target.name}의 대타는 사라져 버렸다...`);
      landed++;
      continue;
    }
    total += hurtByAttack(rec, dex, rng, target, dmg, isStruggle ? 1 : effectiveness, crit);
    landed++;
    if (crit) rec.say('급소에 맞았다!');
    // 울퉁불퉁멧: 접촉 기술로 때린 쪽이 최대 HP 1/6 데미지 (5세대, 연속기는 맞을 때마다)
    if (move.contact && target.item === 'rocky-helmet' && user.currentHp > 0) {
      hurt(rec, user, Math.max(1, Math.floor(user.stats.hp / 6)));
      rec.say(`${user.name}은(는) ${itemName(dex, 'rocky-helmet')}(으)로 데미지를 입었다!`);
    }
  }
  target.lastHit = { damage: total, category: move.category };
  if (laser && landed > 0) user.vol.laserFocus = 0;
  // 파괴광선류: 맞혔으면 다음 턴 반동 (빗나가거나 무효면 반동 없음, 4세대 이후)
  if (move.effectId === EFFECT.RECHARGE && landed > 0) user.mustRecharge = true;

  if (!isStruggle) {
    if (effectiveness > 1) rec.say('효과가 굉장했다!');
    else if (effectiveness < 1) rec.say('효과가 별로인 듯하다...');
  }
  if (hits > 1) rec.say(`${landed}번 맞았다!`);

  // 흡수 / 반동
  if (isStruggle) {
    hurt(rec, user, Math.max(1, Math.floor(user.stats.hp / 4)));
    rec.say(`${user.name}은(는) 반동으로 데미지를 입었다!`);
  } else if (meta?.drain) {
    let amount = Math.max(1, Math.floor((total * Math.abs(meta.drain)) / 100));
    if (meta.drain > 0) {
      if (user.item === 'big-root') amount = Math.floor(amount * 1.3); // 큰뿌리: 흡수량 ×1.3 (4세대)
      heal(rec, user, amount);
      rec.say(`${target.name}(으)로부터 체력을 흡수했다!`);
    } else {
      hurt(rec, user, amount);
      rec.say(`${user.name}은(는) 반동으로 데미지를 입었다!`);
    }
  }

  // 추가 효과 (상대가 쓰러졌으면 상대 대상 효과는 무시됨, 대타에 맞았으면 상대에게 가는 효과 없음)
  if (meta) {
    if (!hitSubstitute && !statusGuard(state, targetSide, target, meta.ailment)) applyMoveAilment(move, target, rng, rec, true);
    const selfStat = meta.category === 'damage-raise';
    if (selfStat || (!hitSubstitute && targetSide.mist === 0)) applyStatChanges(move, user, target, rng, rec, true);
    if (!hitSubstitute && meta.flinchChance && target.currentHp > 0 && rng() * 100 < meta.flinchChance) target.flinched = true;
    if (meta.category === 'damage-heal' && meta.healing) {
      heal(rec, user, Math.floor((user.stats.hp * meta.healing) / 100));
    }
  }
  // 고속스핀: 맞히면 우리 편 설치기·조이기·씨뿌리기를 걷어낸다
  if (move.slug === 'rapid-spin' && total > 0 && user.currentHp > 0) {
    const h = userSide.hazards;
    if (h.stealthRock || h.spikes || h.toxicSpikes) rec.say(`${user.name}은(는) 발밑의 설치물을 날려버렸다!`);
    userSide.hazards = noHazards();
    user.vol.trapTurns = 0;
    user.vol.seeded = false;
  }

  // 공격한 쪽 도구: 조개껍질방울 준 데미지 1/8 회복, 생명의구슬 최대 HP 1/10 반동 (4세대)
  if (!isStruggle && total > 0 && user.currentHp > 0) {
    if (user.item === 'shell-bell' && user.currentHp < user.stats.hp) {
      heal(rec, user, Math.max(1, Math.floor(total / 8)));
      rec.say(`${user.name}은(는) ${itemName(dex, 'shell-bell')}(으)로 체력을 조금 회복했다!`);
    }
    if (user.item === 'life-orb') {
      hurt(rec, user, Math.max(1, Math.floor(user.stats.hp / 10)));
      rec.say(`${user.name}은(는) 생명이 조금 깎였다!`);
    }
  }
}

// ════════════════════════════════════════════
// 가방 약 (플레이어만, 기술보다 먼저)
// ════════════════════════════════════════════

/**
 * 이 약을 이 포켓몬에게 쓸 수 있는지. 쓸 수 없으면 이유.
 * 회복약은 쓰러지지 않고 HP가 덜 찬 포켓몬, 기력의조각은 쓰러진 포켓몬, PP 회복약은 PP가 덜 찬 기술이 있을 때.
 */
export function bagItemProblem(mon: BattleMon, itemId: string, moves: Record<string, Move>, moveId?: string): string | null {
  const heal = HEAL_ITEMS.find((i) => i.id === itemId);
  if (heal) {
    if (heal.heal === 'revive') return mon.currentHp > 0 ? '쓰러진 포켓몬에게만 쓸 수 있다.' : null;
    if (mon.currentHp <= 0) return '쓰러진 포켓몬에게는 쓸 수 없다.';
    return mon.currentHp >= mon.stats.hp ? 'HP가 가득 차 있다.' : null;
  }
  const pp = PP_ITEMS.find((i) => i.id === itemId);
  if (!pp) return '전투에서 쓸 수 없는 도구다.';
  if (mon.currentHp <= 0) return '쓰러진 포켓몬에게는 쓸 수 없다.';
  if (pp.single && (!moveId || !(moveId in mon.pp))) return 'PP를 회복할 기술을 골라야 한다.';
  const targets = pp.single ? [moveId!] : Object.keys(mon.pp);
  return targets.some((id) => mon.pp[id] < (moves[id]?.pp ?? 0)) ? null : 'PP가 가득 차 있다.';
}

function useBagItem(state: BattleState, action: Extract<BattleAction, { kind: 'item' }>, dex: Dex, rec: Recorder) {
  const mon = state.player.party[action.targetIdx];
  const idx = action.targetIdx === state.player.activeIdx ? undefined : action.targetIdx;
  state.itemsUsed.push(action.itemId);
  const heal = HEAL_ITEMS.find((i) => i.id === action.itemId);
  rec.say(`${mon.name}에게 ${heal?.name ?? PP_ITEMS.find((i) => i.id === action.itemId)!.name}을(를) 사용했다!`);
  if (heal) {
    const from = mon.currentHp;
    const to = heal.heal === 'revive' ? Math.max(1, Math.floor(mon.stats.hp / 2)) : Math.min(mon.stats.hp, from + heal.heal);
    mon.currentHp = to;
    rec.emit({ type: 'heal', side: 'player', from, to, ...(idx === undefined ? {} : { idx }) });
    rec.say(heal.heal === 'revive' ? `${mon.name}은(는) 기운을 되찾았다!` : `${mon.name}의 체력이 회복되었다!`);
    return;
  }
  const pp = PP_ITEMS.find((i) => i.id === action.itemId)!;
  for (const id of pp.single ? [action.moveId!] : Object.keys(mon.pp)) {
    const max = dex.moves[id]?.pp ?? 0;
    mon.pp[id] = pp.restore === null ? max : Math.min(max, mon.pp[id] + pp.restore);
  }
  rec.say(`${mon.name}의 PP가 회복되었다!`);
}

// ════════════════════════════════════════════
// 턴 진행
// ════════════════════════════════════════════

function active(side: BattleSide) {
  return side.party[side.activeIdx];
}

function firstAlive(side: BattleSide) {
  return side.party.findIndex((m) => m.currentHp > 0);
}

function switchIn(state: BattleState, who: Side, idx: number, dex: Dex, rec: Recorder) {
  const side = state[who];
  const out = active(side);
  // 교체 시 랭크·혼란 초기화 (상태이상은 유지, 맹독 카운트는 초기화)
  out.stages = { ...ZERO_STAGES };
  out.confusedTurns = 0;
  out.toxicCounter = 0;
  out.choiceLock = null;
  out.mustRecharge = false;
  if (out.vol.originalTypes) out.types = out.vol.originalTypes; // 텍스처로 바뀐 타입 되돌리기
  if (out.vol.statBackup) out.stats = out.vol.statBackup; // 파워트릭·셰어로 바뀐 실능력치 되돌리기
  if (out.vol.imprison) active(state[who === 'player' ? 'enemy' : 'player']).vol.imprisoned = []; // 봉인한 쪽이 물러나면 풀린다
  out.vol = freshVolatile();
  side.activeIdx = idx;
  rec.emit({ type: 'switchIn', side: who, idx });
  const name = side.party[idx].name;
  rec.say(who === 'player' ? `가랏! ${name}!` : `상대는 ${name}을(를) 내보냈다!`);
  const mon = active(side);
  // 치유소원·초승달춤: 들어온 포켓몬의 HP·상태이상(초승달춤은 PP도)을 모두 회복
  if (side.healingWish && mon.currentHp > 0) {
    const lunar = side.healingWish === 'lunar';
    side.healingWish = null;
    if (mon.currentHp < mon.stats.hp) heal(rec, mon, mon.stats.hp);
    if (mon.ailment !== 'none') {
      mon.ailment = 'none';
      mon.sleepTurns = 0;
      mon.toxicCounter = 0;
      rec.emit({ type: 'status', side: who, ailment: 'none' });
    }
    if (lunar) for (const id of mon.card.moves) if (dex.moves[id]) mon.pp[id] = dex.moves[id].pp;
    rec.say(`${name}은(는) ${lunar ? '신비로운 달빛' : '치유의 소원'}을 받아 회복했다!`);
  }
  suppressItem(state, mon);
  entryHazards(side, dex, rec, state.gravity > 0);
}

/** 매직룸 동안은 지닌 도구를 잠시 맡아 둔다 (전투가 끝나거나 매직룸이 풀리면 돌려놓는다) */
function suppressItem(state: BattleState, mon: BattleMon) {
  if (state.magicRoom > 0 && mon.item) {
    mon.suppressedItem = mon.item;
    mon.item = null;
  }
}

/** 부식가스로 막힌 도구 표시 (매직룸이 풀려도 돌아오지 않고 전투가 끝나야 돌아온다) */
const CORRODED = 'corroded:';

/** 맡아 둔 도구를 돌려놓는다. all이 아니면(매직룸이 풀릴 때) 부식가스로 막힌 도구는 그대로 둔다 */
function restoreItems(state: BattleState, all: boolean) {
  for (const mon of [...state.player.party, ...state.enemy.party]) {
    const held = mon.suppressedItem;
    if (!held) continue;
    const corroded = held.startsWith(CORRODED);
    if (corroded && !all) continue;
    mon.item = corroded ? held.slice(CORRODED.length) : held;
    mon.suppressedItem = null;
  }
}

/**
 * 들어온 포켓몬이 설치기를 밟는다 (5세대 이후 수치).
 * 스텔스록: 최대 HP 1/8 × 바위 상성, 압정뿌리기: 1/8·1/6·1/4, 독압정: 1겹 독·2겹 맹독.
 * 비행 타입은 땅에 닿지 않아 압정류를 밟지 않고(중력이면 밟는다), 독 타입이 독압정 위에 내리면 걷어낸다. 신비의부적이면 독에 걸리지 않는다.
 */
function entryHazards(side: BattleSide, dex: Dex, rec: Recorder, gravity: boolean) {
  const mon = active(side);
  const h = side.hazards;
  const grounded = !mon.types.includes('flying') || gravity; // 중력이면 비행 타입도 땅에 닿는다
  if (h.stealthRock && mon.currentHp > 0) {
    const dmg = Math.floor((mon.stats.hp * typeEffectiveness('rock', mon.types, dex)) / 8);
    rec.say(`뾰족한 바위가 ${mon.name}에게 박혔다!`);
    hurt(rec, mon, Math.max(1, dmg));
  }
  if (h.spikes > 0 && grounded && mon.currentHp > 0) {
    const div = [0, 8, 6, 4][h.spikes];
    rec.say(`${mon.name}은(는) 압정뿌리기의 데미지를 입었다!`);
    hurt(rec, mon, Math.max(1, Math.floor(mon.stats.hp / div)));
  }
  if (h.stickyWeb && grounded && mon.currentHp > 0) {
    rec.say(`${mon.name}은(는) 끈적끈적네트에 걸렸다!`);
    changeStage(mon, 'spd', -1, rec);
  }
  if (h.toxicSpikes > 0 && grounded && mon.currentHp > 0) {
    if (mon.types.includes('poison')) {
      h.toxicSpikes = 0;
      rec.say(`${mon.name}이(가) 독압정을 걷어냈다!`);
    } else if (mon.ailment === 'none' && !mon.types.includes('steel') && side.safeguard === 0) {
      mon.ailment = h.toxicSpikes >= 2 ? 'toxic' : 'poison';
      mon.toxicCounter = 0;
      rec.emit({ type: 'status', side: rec.sideOf(mon), ailment: mon.ailment });
      rec.say(`${mon.name}은(는) ${h.toxicSpikes >= 2 ? '맹독' : '독'}에 걸렸다!`);
    }
  }
}

function endOfTurnDamage(mon: BattleMon, rec: Recorder) {
  if (mon.currentHp <= 0) return;
  let dmg = 0;
  if (mon.ailment === 'burn') {
    dmg = Math.floor(mon.stats.hp / 16);
    rec.say(`${mon.name}은(는) 화상 데미지를 입었다!`);
  } else if (mon.ailment === 'poison') {
    dmg = Math.floor(mon.stats.hp / 8);
    rec.say(`${mon.name}은(는) 독 데미지를 입었다!`);
  } else if (mon.ailment === 'toxic') {
    mon.toxicCounter = Math.min(15, mon.toxicCounter + 1);
    dmg = Math.floor((mon.stats.hp * mon.toxicCounter) / 16);
    rec.say(`${mon.name}은(는) 독 데미지를 입었다!`);
  }
  if (dmg) hurt(rec, mon, Math.max(1, dmg));
}

/** 쓰러짐 처리. 상대는 자동 교체, 플레이어는 pendingSwitch */
function resolveFaints(state: BattleState, dex: Dex, rec: Recorder) {
  // 새로 들어온 포켓몬이 설치기로 바로 쓰러질 수 있어 더 쓰러질 게 없을 때까지 반복한다
  for (let guard = 0; guard < 16 && state.result === 'ongoing'; guard++) {
    let any = false;
    for (const who of ['enemy', 'player'] as const) {
      const side = state[who];
      const mon = active(side);
      if (mon.currentHp > 0) continue;
      if (who === 'player' && state.pendingSwitch) continue; // 이미 처리됨
      any = true;
      rec.emit({ type: 'faint', side: who });
      rec.say(`${who === 'enemy' ? '상대 ' : ''}${mon.name}은(는) 쓰러졌다!`);
      // 4세대: 쓰러뜨린 시점에 살아 있는, 그 포켓몬과 싸운 아군만 경험치를 나눠 받는다
      if (who === 'enemy') {
        const participants = mon.facedBy.filter((i) => state.player.party[i].currentHp > 0);
        state.knockouts.push({ enemyIdx: side.activeIdx, participants });
      }
      const next = firstAlive(side);
      if (next === -1) {
        state.result = who === 'enemy' ? 'win' : 'lose';
        rec.say(who === 'enemy' ? '승리했다!' : '눈앞이 깜깜해졌다...');
        return;
      }
      if (who === 'enemy') {
        switchIn(state, 'enemy', next, dex, rec);
        markFaced(state);
      } else state.pendingSwitch = true;
    }
    if (!any) return;
  }
}

type Resolved = { side: Side; action: BattleAction };

function priorityOf(r: Resolved, dex: Dex) {
  if (r.action.kind !== 'move') return 7; // 교체·가방은 항상 먼저
  return dex.moves[r.action.moveId]?.priority ?? 0;
}

/**
 * 한 턴 진행. 플레이어 행동을 받아 상대 AI 행동과 함께 처리.
 * pendingSwitch 상태에서는 교체만 받으며 턴이 소모되지 않음.
 * 무효한 행동이면 prev를 그대로 돌려준다 (UI는 참조가 같으면 events를 다시 재생하지 않는다).
 */
export function battle(prev: BattleState, action: BattleAction, dex: Dex): BattleState {
  if (prev.result !== 'ongoing') return prev;
  const state: BattleState = structuredClone(prev);
  const rng = createRng(state.seed);
  state.events = [];
  const rec = recorder(state);

  if (state.pendingSwitch) {
    if (action.kind !== 'switch' || state.player.party[action.toIdx]?.currentHp <= 0) return prev;
    state.pendingSwitch = false;
    switchIn(state, 'player', action.toIdx, dex, rec);
    markFaced(state);
    if (active(state.player).currentHp <= 0) resolveFaints(state, dex, rec); // 설치기로 쓰러짐
    state.seed = Math.floor(rng() * 2 ** 32);
    return finalize(state);
  }

  if (action.kind === 'switch') {
    const t = state.player.party[action.toIdx];
    if (!t || t.currentHp <= 0 || action.toIdx === state.player.activeIdx || !canEscape(active(state.player))) return prev;
  } else if (action.kind === 'item') {
    const target = state.player.party[action.targetIdx];
    if (!state.itemsAllowed || !target || bagItemProblem(target, action.itemId, dex.moves, action.moveId)) return prev;
  } else {
    // 구애 고정·돌격조끼로 막힌 기술 (UI에서 비활성화한다)
    const me = active(state.player);
    const usable = usableMoves(me, dex.moves);
    if ((me.pp[action.moveId] ?? 0) > 0 && usable.length && !usable.includes(action.moveId)) return prev;
  }

  for (const m of [active(state.player), active(state.enemy)]) {
    m.flinched = false;
    m.lastHit = null;
    m.vol.protected = false;
    m.vol.enduring = false;
    m.vol.shield = null;
    m.vol.guard = null;
    m.vol.magicCoat = false;
    m.vol.powdered = false;
    m.vol.electrified = false;
    suppressItem(state, m);
  }
  state.ionDeluge = false;

  const order: Resolved[] = [
    { side: 'player', action },
    { side: 'enemy', action: enemyAction(state, dex, rng) },
  ];
  // 선제공격손톱: 20%로 같은 우선도 안에서 먼저 움직인다 (지닌 경우에만 난수를 쓴다)
  const quick = new Set<Side>();
  for (const o of order) {
    if (o.action.kind === 'move' && active(state[o.side]).item === 'quick-claw' && rng() < 0.2) quick.add(o.side);
  }
  order.sort((a, b) => {
    const p = priorityOf(b, dex) - priorityOf(a, dex);
    if (p) return p;
    const q = Number(quick.has(b.side)) - Number(quick.has(a.side));
    if (q) return q;
    // 순풍은 스피드 ×2, 트릭룸이면 느린 쪽부터
    const spd = (side: Side) => effectiveSpeed(active(state[side])) * (state[side].tailwind > 0 ? 2 : 1);
    const s = spd(b.side) - spd(a.side);
    return (state.trickRoom > 0 ? -s : s) || (rng() < 0.5 ? -1 : 1); // 동속은 랜덤
  });

  // 행동 순서 결정 시점의 포켓몬. 중간에 쓰러져 교체되면 새 포켓몬은 이번 턴 행동하지 않음
  const actors = order.map((o) => active(state[o.side]));

  rec.say(`── ${state.turn}턴 ──`);
  for (const side of quick) {
    const mon = active(state[side]);
    rec.say(`${mon.name}은(는) ${itemName(dex, 'quick-claw')}(으)로 행동이 빨라졌다!`);
  }
  for (const [i, { side, action: act }] of order.entries()) {
    if (state.result !== 'ongoing') break;
    const me = active(state[side]);
    if (me !== actors[i] || me.currentHp <= 0) continue;
    if (act.kind === 'switch') {
      switchIn(state, side, act.toIdx, dex, rec);
      if (side === 'enemy') state.enemySwitchTurn = state.turn;
    } else if (act.kind === 'item') useBagItem(state, act, dex, rec);
    else {
      useMove(state, side, act.moveId, dex, rng, rec, act.toIdx);
      // 길동무: 내 기술로 쓰러진 상대가 길동무 상태였으면 나도 쓰러진다
      const foeMon = active(state[side === 'player' ? 'enemy' : 'player']);
      if (foeMon.currentHp <= 0 && foeMon.vol.destinyBond && me.currentHp > 0) {
        rec.say(`${foeMon.name}은(는) ${me.name}을(를) 길동무로 삼았다!`);
        hurt(rec, me, me.currentHp);
      }
      // 원념: 쓰러뜨린 기술의 PP가 0이 된다
      const used = me.vol.lastMoveId;
      if (foeMon.currentHp <= 0 && foeMon.vol.grudge && used && (me.pp[used] ?? 0) > 0) {
        me.pp[used] = 0;
        rec.say(`${me.name}의 ${dex.moves[used]?.name ?? used}은(는) 원념으로 PP가 0이 되었다!`);
      }
    }
    checkBerries(active(state.player), dex, rec);
    checkBerries(active(state.enemy), dex, rec);
    markFaced(state);
    // 행동 중 쓰러진 쪽 확인 (상대 쓰러지면 남은 행동 생략)
    if (active(state.player).currentHp <= 0 || active(state.enemy).currentHp <= 0) {
      resolveFaints(state, dex, rec);
      if (state.result !== 'ongoing' || state.pendingSwitch) break;
    }
  }

  if (state.result === 'ongoing') {
    for (const mon of [active(state.player), active(state.enemy)]) {
      endOfTurnDamage(mon, rec);
      endOfTurnItem(mon, dex, rec);
      checkBerries(mon, dex, rec);
    }
    endOfTurnField(state, rng, rec);
    resolveFaints(state, dex, rec);
  }

  state.turn++;
  state.seed = Math.floor(rng() * 2 ** 32);
  return finalize(state);
}

// ════════════════════════════════════════════
// 상대 AI: 기대 데미지가 가장 높은 기술 (상대를 쓰러뜨릴 수 있으면 우선)
// ════════════════════════════════════════════

/** 무작위 AI (야생, 쉬움): PP가 남은 기술 중 무작위 (spec §5.3) */
function randomEnemyAction(state: BattleState, dex: Dex, rng: Rng): BattleAction {
  const me = active(state.enemy);
  const usable = usableMoves(me, dex.moves);
  if (!usable.length) return { kind: 'move', moveId: me.card.moves[0] ?? 'struggle' };
  return { kind: 'move', moveId: usable[Math.floor(rng() * usable.length)] };
}

/**
 * 기대 데미지 (AI용 어림): 난수 92, 급소 없음, 명중률을 곱한다. 위력 가변 기술은 60으로 본다.
 * 무효면 0. 반동 기술의 절반 계산 등은 고르는 쪽에서.
 */
export function expectedDamage(user: BattleMon, target: BattleMon, mv: Move, dex: Dex): number {
  if (mv.category === 'status') return 0;
  const eff = typeEffectiveness(mv.type, target.types, dex);
  if (eff === 0) return 0;
  const physical = mv.category === 'physical';
  return calcDamage({
    level: user.card.level, power: mv.power ?? 60,
    attack: user.stats[physical ? 'atk' : 'spAtk'],
    defense: target.stats[physical ? 'def' : 'spDef'],
    stab: user.types.includes(mv.type), effectiveness: eff,
    crit: false, burned: physical && user.ailment === 'burn', randomRoll: 92,
  }) * ((mv.accuracy ?? 100) / 100);
}

/** 상대 행동: AI 수준에 따라 (smart·expert는 ai.ts) */
function enemyAction(state: BattleState, dex: Dex, rng: Rng): BattleAction {
  if (state.ai === 'random') return randomEnemyAction(state, dex, rng);
  if (state.ai === 'basic') return chooseEnemyAction(state, dex);
  return smartEnemyAction(state, dex, state.ai);
}

export function chooseEnemyAction(state: BattleState, dex: Dex): BattleAction {
  const me = active(state.enemy);
  const foe = active(state.player);
  const usable = usableMoves(me, dex.moves);
  if (!usable.length) return { kind: 'move', moveId: me.card.moves[0] ?? 'struggle' };

  // 보통·어려움은 "기대 데미지 최대" (spec §5.3). 변화기는 공격기가 없을 때만 쓴다
  // (예전에는 변화기에 고정 점수 15를 줘서, 초반처럼 데미지가 작을 때 울음소리만 반복했다).
  // 우선순위: 공격기(기대 데미지순, 쓰러뜨릴 수 있으면 최우선) > 변화기 > 무효인 공격기 > 낭비되는 상태이상기
  let best = usable[0];
  let bestScore = -Infinity;
  for (const id of usable) {
    const mv = dex.moves[id];
    let score: number;
    if (mv.category === 'status') {
      const wasted = mv.meta?.ailment !== 'none' && foe.ailment !== 'none';
      score = wasted ? -3 : -1;
    } else {
      const eff = typeEffectiveness(mv.type, foe.types, dex);
      const expected = expectedDamage(me, foe, mv, dex);
      // 반동이 있는 기술은 두 턴에 한 번 치는 셈이라, 쓰러뜨릴 수 없으면 기대 데미지를 절반으로 본다
      const perTurn = mv.effectId === EFFECT.RECHARGE ? expected / 2 : expected;
      score = eff === 0 ? -2 : expected >= foe.currentHp ? 10000 + expected : perTurn;
    }
    if (score > bestScore) {
      bestScore = score;
      best = id;
    }
  }
  return { kind: 'move', moveId: best };
}
