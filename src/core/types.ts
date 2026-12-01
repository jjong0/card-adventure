// src/core/types.ts
// 정적 데이터는 src/data/*.json (scripts/build-data.mjs로 생성)

export type ElementType =
  | 'normal' | 'fighting' | 'flying' | 'poison' | 'ground' | 'rock'
  | 'bug' | 'ghost' | 'steel' | 'fire' | 'water' | 'grass'
  | 'electric' | 'psychic' | 'ice' | 'dragon' | 'dark' | 'fairy';

export type Rarity = 'N' | 'R' | 'SR' | 'UR';

/** 원작 6스탯 */
export interface Stats {
  hp: number;
  atk: number;
  def: number;
  spAtk: number;
  spDef: number;
  spd: number;
}

export type BattleStat = Exclude<keyof Stats, 'hp'> | 'accuracy' | 'evasion';

/** 종족 (species.json) */
export interface Species {
  id: string;
  name: string;
  slug: string;
  generation: number;
  types: ElementType[];
  weight: number;           // kg (안다리걸기·헤비봄버 등 계산용)
  baseStats: Stats;
  bst: number;
  baseExp: number;          // 쓰러뜨렸을 때 기초 경험치
  growthRate: string;       // expTable.json 키 (medium-slow 등)
  rarity: Rarity;
  evolvesFrom: string | null;
  sprite: string;
}

/** typeChart.json: typeChart[공격][방어] = 0 | 0.5 | 1 | 2 */
export type TypeChart = Record<ElementType, Record<ElementType, number>>;

export type MoveCategory = 'physical' | 'special' | 'status';

export type MetaCategory =
  | 'damage' | 'ailment' | 'net-good-stats' | 'heal' | 'damage-ailment' | 'swagger'
  | 'damage-lower' | 'damage-raise' | 'damage-heal' | 'ohko'
  | 'whole-field-effect' | 'field-effect' | 'force-switch' | 'unique';

export interface MoveMeta {
  category: MetaCategory;
  ailment: string;          // 'none' | 'paralysis' | 'sleep' | 'freeze' | 'burn' | 'poison' | 'confusion' ...
  ailmentChance: number;    // % (0 = 상태기술이면 100% 적용)
  minHits: number | null;   // 연속기
  maxHits: number | null;
  minTurns: number | null;
  maxTurns: number | null;
  drain: number;            // % 흡수 (음수 = 반동)
  healing: number;          // % 최대 HP 회복
  critRate: number;         // 급소 랭크 보정
  flinchChance: number;     // % 풀죽음
  statChance: number;       // % 능력치 변화 (0 = 항상)
  statChanges: { stat: BattleStat; change: number }[];
}

/** 기술 (moves.json) */
export interface Move {
  id: string;
  name: string;
  slug: string;
  type: ElementType;
  category: MoveCategory;
  power: number | null;
  variablePower: boolean;   // true면 effectId로 위력 계산 (자이로볼, 지구던지기 등)
  accuracy: number | null;  // null = 반드시 명중
  pp: number;
  priority: number;
  target: string;
  effectId: number | null;
  /** 접촉 기술 (울퉁불퉁멧 반동 판정) */
  contact: boolean;
  effectChance: number | null;
  meta: MoveMeta | null;
  description: string;
  /** 'ko' 공식 | 'ko-unofficial' 직접 번역(overrides/move-desc-ko.json) | 'en' 영어 대체 */
  descriptionLang: 'ko' | 'ko-unofficial' | 'en' | null;
}

/**
 * evolutions.json: 진화 전 speciesId → 진화 목록 (scripts/build-evolutions.mjs, spec §4.6)
 * substitute = 교환·친밀도·기타 조건을 대체 레벨로 바꾼 진화
 */
export type Evolution =
  | { to: string; method: 'level'; level: number }
  | { to: string; method: 'item'; item: string; itemName: string }
  | { to: string; method: 'substitute'; level: number; reason: 'trade' | 'friendship' | 'other' | 'override' };
export type Evolutions = Record<string, Evolution[]>;

/** learnsets.json: speciesId → 레벨업 기술 (level 0 = 진화 시 습득) */
export type Learnsets = Record<string, { moveId: string; level: number; fallback?: boolean }[]>;

/**
 * 카드 = 보유 포켓몬 1마리. 같은 진화 계열(lineId)은 보관함에 1장만 존재하고
 * 중복은 자동으로 합쳐져 ★등급이 오른다 (docs/spec.md §4).
 */
export interface Card {
  uid: string;
  speciesId: string;      // 현재 종 (진화하면 바뀜)
  lineId: string;         // 진화 계열의 최초 종 id (합치기 기준)
  level: number;
  exp: number;
  star: 1 | 2 | 3 | 4 | 5;
  dupProgress: number;    // 현재 ★에서 다음 ★까지 모은 중복 수
  ivBase: Stats;          // 획득 시 랜덤 개체값 (0~31)
  ivAlloc: Stats;         // 사용자가 포인트로 올린 값
  ivPoints: number;       // 아직 안 찍은 포인트
  learnedMoves: string[]; // 배운 기술 전체 (레벨업·기술머신·합친 카드)
  moves: string[];        // 장착한 기술 최대 4개 (learnedMoves의 부분집합)
  heldItem: string | null;
}

export type PackKind = 'type' | 'starter';

export interface PackDef {
  kind: PackKind;
  cardsPerPack: number;           // 5
  typeFilter?: ElementType;       // 속성 팩
  minRarity?: Rarity;             // 엘리트 R 이상, 관장 SR 이상
  level: number;                  // 나오는 카드 레벨 (챕터 기준)
}

// ── 전투 ───────────────────────────────────
export type Ailment = 'none' | 'paralysis' | 'sleep' | 'freeze' | 'burn' | 'poison' | 'toxic';

export interface BattleMon {
  card: Card;
  name: string;
  types: ElementType[];
  weight: number;
  stats: Stats;                               // 레벨/개체값 반영 실능력치
  currentHp: number;
  pp: Record<string, number>;
  ailment: Ailment;
  sleepTurns: number;                         // 잠듦 남은 턴
  toxicCounter: number;                       // 맹독 누적 (n/16)
  confusedTurns: number;                      // 혼란 남은 턴
  flinched: boolean;                          // 이번 턴 풀죽음
  stages: Record<BattleStat, number>;         // 랭크 -6~+6
  lastHit: { damage: number; category: MoveCategory } | null; // 이번 턴 받은 공격 (카운터류)
  facedBy: number[];                          // 이 포켓몬과 마주한 상대 파티 idx (경험치 분배용)
  item: string | null;
  /** 매직룸·부식가스로 효과가 막힌 도구 (전투가 끝나면 item으로 돌려놓는다) */
  suppressedItem?: string | null;                        // 지금 지닌 도구 (열매·기합의띠는 쓰면 null)
  choiceLock: string | null;                  // 구애 도구로 고정된 기술 (교체하면 풀림)
  /** 파괴광선류를 맞힌 다음 턴: 반동으로 움직일 수 없다 */
  mustRecharge: boolean;
  /** 교체하면 사라지는 일시 상태 (방어·대타·씨뿌리기 등) */
  vol: Volatile;
}

/** 포켓몬별 일시 상태. 교체하면 모두 초기화된다 */
export interface Volatile {
  /** 이번 턴 방어·판별로 몸을 지킴 */
  protected: boolean;
  /** 방어·판별·버티기를 연달아 쓴 횟수 (성공 확률 1/3^n) */
  protectStreak: number;
  /** 이번 턴 버티기: 쓰러질 공격을 HP 1로 버틴다 */
  enduring: boolean;
  /** 대타 남은 HP (0 = 없음) */
  substitute: number;
  seeded: boolean;
  cursed: boolean;
  infatuated: boolean;
  focusEnergy: boolean;
  disabled: { moveId: string; turns: number } | null;
  /** 마지막으로 쓴 기술 (사슬묶기 대상) */
  lastMoveId: string | null;
  /** 김밥말이·회오리불꽃 등에 조인 남은 턴 */
  trapTurns: number;
  /** 하품: 0이 되는 턴 끝에 잠든다 (0 = 없음) */
  yawnTurns: number;
  /** 검은눈빛·블록·거미집: 교체·도망 불가 */
  cantEscape: boolean;
  /** 앙코르: 이 기술만 쓸 수 있다 */
  encore: { moveId: string; turns: number } | null;
  /** 길동무: 다음 행동 전까지, 상대 기술로 쓰러지면 상대도 쓰러진다 */
  destinyBond: boolean;
  /** 록온: 다음 기술이 반드시 맞는다 */
  lockOn: boolean;
  /** 아쿠아링: 턴 끝에 최대 HP 1/16 회복 */
  aquaRing: boolean;
  /** 전자부유: 남은 턴 (땅 기술 무효) */
  magnetRise: number;
  /** 비축하기 횟수 0~3 */
  stockpile: number;
  /** 텍스처로 타입이 바뀌기 전 타입 (교체하면 되돌린다) */
  originalTypes: ElementType[] | null;
  /** 킹실드·니들가드·토치카·블로킹: 방어 성공 시 접촉한 상대에게 주는 반격 종류 */
  shield: 'king' | 'spiky' | 'bunker' | 'obstruct' | null;
  /** 와이드가드·패스트가드·트릭가드·마룻바닥세워막기 (이번 턴) */
  guard: 'wide' | 'quick' | 'crafty' | 'mat' | null;
  /** 도발: 남은 턴 (변화기 금지) */
  taunt: number;
  /** 봉인을 쓴 쪽 */
  imprison: boolean;
  /** 봉인당해 쓸 수 없는 기술 */
  imprisoned: string[];
  /** 원념: 다음 행동 전까지, 상대 기술로 쓰러지면 그 기술 PP를 0으로 */
  grudge: boolean;
  /** 매직코트 (이번 턴) */
  magicCoat: boolean;
  /** 예민해지기: 남은 턴 (다음 공격은 반드시 급소) */
  laserFocus: number;
  /** 분진 (이번 턴, 불꽃 기술을 쓰면 폭발) */
  powdered: boolean;
  /** 송전 (이번 턴, 다음 기술이 전기 타입) */
  electrified: boolean;
  /** 문어굳히기: 교체 불가, 턴 끝 방어·특수방어 −1 */
  octolocked: boolean;
  /** 페어리록: 남은 턴 (교체 불가) */
  fairyLocked: number;
  /** 파워트릭·셰어·스피드스왑으로 바뀌기 전 실능력치 (교체하면 되돌린다) */
  statBackup: Stats | null;
  /** 나와서 지난 턴 수 (마룻바닥세워막기는 나온 첫 턴만) */
  turnsOut: number;
}

export type Weather = 'sun' | 'rain' | 'sand' | 'hail';

export type Side = 'player' | 'enemy';

/**
 * 상대 AI 수준 (spec §5.3, ai.ts)
 * - random: PP가 남은 기술 중 무작위 (야생, 쉬움)
 * - basic: 기대 데미지가 가장 큰 기술 (보통)
 * - smart: 불리하면 교체, 쓸모 있을 때 변화기, 선공기로 마무리 (어려움)
 * - expert: smart + 스피드와 "먼저 쓰러뜨릴 수 있는지"를 읽고 가장 안전한 수 (익스트림)
 */
export type AiLevel = 'random' | 'basic' | 'smart' | 'expert';

export interface BattleSide {
  party: BattleMon[];
  activeIdx: number;
  /** 리플렉터(물리)·빛의장막(특수) 남은 턴 */
  screens: { reflect: number; lightScreen: number };
  /** 이 편에 깔린 설치기 (들어오는 포켓몬이 맞는다) */
  hazards: Hazards;
  /** 순풍: 남은 턴 (스피드 ×2) */
  tailwind: number;
  /** 신비의부적: 남은 턴 (상태이상·혼란 막음) */
  safeguard: number;
  /** 흰안개: 남은 턴 (상대가 거는 능력 하락 막음) */
  mist: number;
  /** 주술: 남은 턴 (급소에 맞지 않음) */
  luckyChant: number;
  /** 오로라베일: 남은 턴 (물리·특수 데미지 ½) */
  auroraVeil: number;
  /** 희망사항: 남은 턴이 0이 되면 그때 나와 있는 포켓몬이 amount만큼 회복 */
  wish: { turns: number; amount: number } | null;
  /** 치유소원·초승달춤: 다음에 들어오는 포켓몬을 회복 */
  healingWish: 'wish' | 'lunar' | null;
}

export interface Hazards {
  stealthRock: boolean;
  /** 압정뿌리기 겹 수 0~3 */
  spikes: number;
  /** 독압정 겹 수 0~2 (1겹 독, 2겹 맹독) */
  toxicSpikes: number;
  /** 끈적끈적네트: 들어오면 스피드 −1 */
  stickyWeb: boolean;
}

export type Terrain = 'electric' | 'grassy' | 'misty' | 'psychic';

export interface BattleState {
  turn: number;
  seed: number;
  /** 야생전: 등장 문구가 다르고, 경험치 배율이 1 */
  wild: boolean;
  /** 상대 AI 수준 (야생은 늘 random) */
  ai: AiLevel;
  /** 상대가 마지막으로 교체한 턴 (AI가 교체를 연달아 하지 않게) */
  enemySwitchTurn: number;
  /** 플레이어가 가방 약을 쓸 수 있다 (익스트림 관장전은 불가) */
  itemsAllowed: boolean;
  /** 이번 전투에서 쓴 약 id (누적). 전투가 끝나면 가방에서 뺀다 */
  itemsUsed: string[];
  player: BattleSide;
  enemy: BattleSide;
  /** 날씨 (쾌청·비바라기·모래바람·싸라기눈, 5턴) */
  weather: { kind: Weather; turns: number } | null;
  /** 트릭룸: 남은 턴 (같은 우선도면 느린 쪽부터) */
  trickRoom: number;
  /** 중력: 남은 턴 (명중률 ×5/3, 비행·전자부유도 땅 기술을 맞는다) */
  gravity: number;
  /** 필드 (그래스·미스트·일렉트릭·사이코) */
  terrain: { kind: Terrain; turns: number } | null;
  /** 원더룸: 남은 턴 (방어·특수방어 실능력치를 바꿔 계산) */
  wonderRoom: number;
  /** 매직룸: 남은 턴 (지닌 도구 효과 없음) */
  magicRoom: number;
  /** 흙놀이·물놀이: 남은 턴 (전기·불꽃 기술 위력 ⅓) */
  mudSport: number;
  waterSport: number;
  /** 플라스마샤워 (이번 턴, 노말 기술이 전기 타입) */
  ionDeluge: boolean;
  log: string[];
  /** 마지막 battle()/createBattle() 호출에서 생긴 연출 이벤트 (호출마다 새로 채움, 누적 아님) */
  events: BattleEvent[];
  /** 쓰러뜨린 상대와, 그 시점에 살아 있던 함께 싸운 아군 파티 idx (전투 후 경험치 분배, 누적) */
  knockouts: { enemyIdx: number; participants: number[] }[];
  /** 플레이어 포켓몬이 쓰러져 교체를 골라야 하는 상태 */
  pendingSwitch: boolean;
  result: 'ongoing' | 'win' | 'lose';
}

/**
 * UI가 하나씩 재생하는 전투 연출 단위. 발생 순서대로 들어있고,
 * message 이벤트의 text를 이어 붙이면 이번 호출에서 늘어난 log와 같다.
 * status의 ailment 'none'은 상태이상이 풀렸다는 뜻.
 */
export type BattleEvent =
  | { type: 'switchIn'; side: Side; idx: number }
  | { type: 'move'; side: Side; moveId: string }
  | { type: 'damage'; side: Side; from: number; to: number; effectiveness: number; crit: boolean }
  /** idx가 있으면 교체 대기 중인 포켓몬(가방 약), 없으면 출전 중인 포켓몬 */
  | { type: 'heal'; side: Side; from: number; to: number; idx?: number }
  /** idx가 있으면 벤치 포켓몬(치료방울 등), 없으면 출전 중인 포켓몬 */
  | { type: 'status'; side: Side; ailment: Ailment; idx?: number }
  | { type: 'stage'; side: Side; stat: BattleStat; delta: number }
  | { type: 'faint'; side: Side }
  | { type: 'message'; text: string };

/** 전투 계산에 필요한 정적 데이터 묶음 */
export interface Dex {
  species: Record<string, Species>;
  moves: Record<string, Move>;
  typeChart: TypeChart;
  /** 진화의휘석 판정용 (없으면 진화 전으로 보지 않음) */
  evolutions?: Evolutions;
  /** 지닌 도구 이름 (전투 문구용, 없으면 slug) */
  items?: Record<string, { name: string }>;
}

/** 지닌 도구 등급: 보상 노드에서 나오는 확률이 다르다 */
export type HeldItemTier = 'common' | 'uncommon' | 'rare';

export type BattleAction =
  /** toIdx: 배턴터치로 넘겨줄 포켓몬 (없으면 엔진이 고른다) */
  | { kind: 'move'; moveId: string; toIdx?: number }
  | { kind: 'switch'; toIdx: number }
  /** 가방 약 사용 (플레이어만). PP 회복약 중 기술 1개용은 moveId가 필요하다 */
  | { kind: 'item'; itemId: string; targetIdx: number; moveId?: string };

// ── 트레이너 · 챕터 · 기술머신 데이터 ─────────
/** trainers.json (scripts/build-trainers.mjs, 하트골드 원본) */
export interface TrainerMon {
  speciesId: string;
  level: number;
  iv: number;                         // 전 스탯 동일 (difficulty × 31 / 255)
  item: { slug: string; name: string } | null;
  moves: string[];                    // 비어 있으면 원작처럼 레벨업 기본 기술
}

export interface Trainer {
  index: number;                      // 원본 트레이너 번호
  key: string;
  class: string;                      // 직업 (assets.json trainerClasses 키)
  name: string;                       // 표시 이름 (일반 트레이너는 직업 이름)
  nameEn: string;
  role: 'gym' | 'elite4' | 'champion' | 'final' | 'rival' | 'trainer';
  battle: 'story' | 'rematch';
  chapter: number | null;             // 관장 등 스토리 보스만
  aiFlags: number;
  double: boolean;                    // 원작 더블배틀 (이 게임은 싱글로 진행)
  bagItems: { slug: string; name: string }[];
  party: TrainerMon[];
}

/** chapters.json (scripts/build-chapters.mjs + overrides/chapters.json) */
export interface ChapterData {
  chapter: number;
  place: string;
  /** 관장 주 타입. null = 여러 타입 (그린·레드) */
  type: ElementType | null;
  leader: { key: string; name: string; trainerIndex: number; aceLevel: number };
  areas: string[];                    // PokeAPI 지역 식별자
  wild: { speciesId: string; minLevel: number; maxLevel: number; weight: number }[]; // weight: %
  packLevel: number;
  trainerLevel: { above: number; upTo: number }; // 파티 최고 레벨 (above, upTo]
  trainers: number[];                 // 일반 트레이너 원본 번호
  /** 플레이어 스타터 타입 → 라이벌전 원본 번호. 이 챕터에 라이벌전이 없으면 null */
  rivals: Record<'grass' | 'fire' | 'water', number> | null;
  /** 관장을 이기면 받는 기술머신. 사천왕·챔피언·레드는 원작처럼 없음(null) */
  rewardTm: { id: string; name: string; moveId: string } | null;
}

/** tmCompat.json (scripts/build-tm-compat.mjs) */
export interface TmData {
  machines: { id: string; name: string; moveId: string }[]; // 하트골드 TM01~92, HM01~08
  compat: Record<string, string[]>;   // speciesId → 배울 수 있는 기술머신의 moveId
}

// ── 진행 · 저장 ─────────────────────────────
export type Difficulty = 'easy' | 'normal' | 'hard' | 'extreme';

/** 세이브 슬롯 1개 = JSON 1개 (localStorage + 파일 내보내기/불러오기). 검사·마이그레이션은 core/save.ts */
export interface SaveData {
  version: number;
  createdAt: string;
  updatedAt: string;
  difficulty: Difficulty;           // 시작 시 고정
  challenges: { nuzlocke: boolean; randomStarter: boolean };
  /** 세이브 고정 시드: 지도와 노드 상대를 정한다 */
  runSeed: number;
  /** 굴릴 때마다 바뀌는 시드: 팩·전투 난수 */
  seed: number;
  chapter: number;                  // 1~22
  /** 준비된 챕터를 모두 끝냄 */
  finished: boolean;
  /** 마지막으로 끝낸 노드. 진행 중이던 노드는 저장하지 않는다(다시 들어가게) */
  mapNodeId: string | null;
  visitedNodes: string[];
  gold: number;
  badges: string[];
  collection: Card[];               // 보관함 (계열당 1장)
  party: string[];                  // Card.uid 최대 6
  starterType: 'grass' | 'fire' | 'water';
  /** 스타터 팩에서 고를 5장 (고르기 전에 닫아도 같은 5장) */
  starterChoices: Card[] | null;
  /** 현재 HP (Card.uid → HP, 없는 카드는 가득) */
  hp: Record<string, number>;
  /** 남은 PP (Card.uid → 기술 id → PP, 없으면 가득). 이 필드가 생기기 전 세이브에는 없다 */
  pp?: Record<string, Record<string, number>>;
  bag: Record<string, number>;      // 아이템 slug → 개수
  tms: string[];                    // 보유 기술머신 (move id)
  /** 이기고 아직 열지 않은 보상 팩 (불러오면 팩 화면부터) */
  pendingReward: 'wild' | 'trainer' | 'elite' | 'leader' | null;
  /** 열지 않은 보상 팩의 카드 레벨 (없으면 챕터 기본값) */
  pendingRewardLevel?: number | null;
  /** 관장을 이기고 아직 다음 챕터로 넘어가지 않음 (불러오면 클리어 화면부터) */
  pendingClear: boolean;
  playTimeSec: number;
}
