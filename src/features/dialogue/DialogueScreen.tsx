// 대화 화면 (spec §8 화면 4): 배경, 인물 그림, 이름표, 한 글자씩 나오는 대사, 다음·건너뛰기·로그.
// 클릭·Enter·Space: 글자가 나오는 중이면 한 줄을 다 보여주고, 다 나왔으면 다음 줄.
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { useEffect, useState } from 'react';
import { useAssetImage } from '../../lib/assetImage';
import { BattleBackdrop } from '../battle/BattleBackdrop';

interface Props {
  /** 이름표 (예: 관장 비상) */
  speaker: string;
  /** 인물 그림 후보. 없으면 이름 첫 글자로 대체 */
  srcs: string[];
  lines: string[];
  /** 배경 장소 (battleEnv) */
  env?: string;
  onDone: () => void;
}

/** 한 글자가 나오는 간격 (ms) */
const CHAR_MS = 32;

function Portrait({ srcs, speaker }: { srcs: string[]; speaker: string }) {
  const src = useAssetImage(srcs);
  if (src === undefined) return null; // 확인 중
  if (src) {
    return <img src={src} alt="" draggable={false} className="h-[300px] w-[300px] object-contain" style={{ imageRendering: 'pixelated' }} aria-hidden />;
  }
  // 그림이 없으면 이름 마지막 단어의 첫 글자 (관장 비상 → 비)
  const name = speaker.split(' ').at(-1) ?? speaker;
  return (
    <div className="flex h-[200px] w-[200px] items-center justify-center rounded-full border-4 border-line bg-surface-2 font-title text-[88px] text-accent" aria-hidden>
      {name.slice(0, 1)}
    </div>
  );
}

export function DialogueScreen({ speaker, srcs, lines, env, onDone }: Props) {
  const reduce = useReducedMotion();
  const [idx, setIdx] = useState(0);
  const [chars, setChars] = useState(0);
  const [log, setLog] = useState(false);
  const line = lines[idx] ?? '';
  const typing = chars < line.length;

  // 글자를 하나씩 (움직임 줄이기 설정이면 한 번에)
  useEffect(() => {
    if (reduce) return setChars(line.length);
    setChars(0);
    const t = setInterval(() => setChars((c) => (c >= line.length ? c : c + 1)), CHAR_MS);
    return () => clearInterval(t);
  }, [line, reduce]);

  const advance = () => {
    if (typing) return setChars(line.length);
    if (idx + 1 < lines.length) setIdx(idx + 1);
    else onDone();
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (log) {
        if (e.key === 'Escape') setLog(false);
        return;
      }
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        advance();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const small = 'rounded px-2 py-0.5 font-pixel text-[13px] text-text-dim hover:text-text focus-visible:outline-2 focus-visible:outline-accent';

  return (
    <div className="relative h-full w-full select-none overflow-hidden">
      <div className="absolute inset-x-0 top-0 h-[520px]">
        <BattleBackdrop env={env} />
        <div className="absolute inset-0 bg-bg/35" />
      </div>

      <motion.div
        className="absolute bottom-[200px] left-1/2 -translate-x-1/2 pb-6"
        initial={{ opacity: 0, y: reduce ? 0 : 24 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: reduce ? 0 : 0.35, ease: 'easeOut' }}
      >
        <Portrait srcs={srcs} speaker={speaker} />
      </motion.div>

      <div className="absolute inset-x-0 bottom-0 h-[200px] border-t-2 border-line bg-bg p-3">
        <div className="relative h-full rounded-xl border-2 border-line bg-surface-2">
          <span className="absolute -top-4 left-6 rounded-md border-2 border-line bg-surface px-3 py-0.5 font-pixel text-[16px] font-bold text-accent">
            {speaker}
          </span>
          <button
            type="button"
            onClick={advance}
            autoFocus
            className="block h-full w-full cursor-pointer whitespace-pre-line px-7 pb-5 pt-7 text-left font-pixel text-[24px] leading-[1.6] focus-visible:outline-2 focus-visible:outline-accent"
            aria-label={`${line} (${idx + 1}/${lines.length}, 눌러서 다음)`}
          >
            <span aria-hidden>{line.slice(0, chars)}</span>
          </button>
          {!typing && (
            <span className="pointer-events-none absolute bottom-4 right-6 animate-bounce font-pixel text-accent motion-reduce:animate-none" aria-hidden>
              ▼
            </span>
          )}
          <div className="absolute right-4 top-3 flex gap-1">
            <button type="button" onClick={() => setLog(true)} className={small}>로그</button>
            <button type="button" onClick={onDone} className={small}>건너뛰기 ≫</button>
          </div>
        </div>
      </div>

      <AnimatePresence>
        {log && (
          <motion.div
            className="absolute inset-0 flex items-center justify-center bg-bg/75"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: reduce ? 0 : 0.15 }}
            onClick={() => setLog(false)}
          >
            <div
              role="dialog"
              aria-label="대화 기록"
              className="max-h-[560px] w-[640px] overflow-y-auto rounded-2xl border border-line bg-surface p-6 font-pixel"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="mb-3 flex items-center justify-between">
                <span className="text-[14px] text-text-dim">대화 기록</span>
                <button type="button" autoFocus onClick={() => setLog(false)} className={small}>닫기</button>
              </div>
              <ul className="space-y-3">
                {lines.slice(0, idx + 1).map((l, i) => (
                  <li key={i} className="text-[17px] leading-7">
                    <span className="mr-2 text-accent">{speaker}</span>
                    {l}
                  </li>
                ))}
              </ul>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
