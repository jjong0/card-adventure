// 1280×720 기준 화면을 창 크기에 맞춰 비율 유지로 확대·축소 (spec §8 기준 해상도)
// 모바일은 가로 화면만 지원한다: 노치(safe area)를 피하고, 세로로 들면 돌려 달라는 안내를 띄운다.
// 많이 줄어드는 작은 화면에서는 .compact를 붙여 작은 글자를 키운다 (index.css).
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';

export const STAGE_W = 1280;
export const STAGE_H = 720;

/** 이 비율보다 작게 줄어들면 작은 글자를 키운다 (폰 가로 화면은 0.5 안팎) */
const COMPACT_BELOW = 0.75;

/** 터치가 주 입력인 기기 (폰·태블릿) */
const coarse = () => typeof window !== 'undefined' && window.matchMedia('(pointer: coarse)').matches;

export function Stage({ children }: { children: ReactNode }) {
  const outer = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  const [portrait, setPortrait] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);

  useLayoutEffect(() => {
    const el = outer.current;
    if (!el) return;
    // 노치를 뺀 안쪽 영역(padding 안쪽)에 맞춘다
    const fit = () => {
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      const w = r.width - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
      const h = r.height - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
      setScale(Math.min(w / STAGE_W, h / STAGE_H));
      setPortrait(coarse() && window.innerHeight > window.innerWidth);
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    window.addEventListener('orientationchange', fit);
    const onFs = () => setFullscreen(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', onFs);
    return () => {
      ro.disconnect();
      window.removeEventListener('orientationchange', fit);
      document.removeEventListener('fullscreenchange', onFs);
    };
  }, []);

  // 전체 화면 (안드로이드 등 지원하는 브라우저만). 들어가면 가로로 고정을 시도한다
  const canFullscreen = coarse() && typeof document !== 'undefined' && !!document.documentElement.requestFullscreen;
  const enterFullscreen = async () => {
    try {
      await document.documentElement.requestFullscreen();
      await (screen.orientation as ScreenOrientation & { lock?: (o: string) => Promise<void> }).lock?.('landscape');
    } catch {
      // 거절되거나 지원하지 않으면 그대로 둔다
    }
  };

  return (
    <div
      ref={outer}
      className="relative flex h-full w-full items-center justify-center overflow-hidden bg-bg"
      style={{ padding: 'env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)' }}
    >
      <div className="relative shrink-0 overflow-hidden" style={{ width: STAGE_W * scale, height: STAGE_H * scale }}>
        <div
          className={`absolute left-0 top-0 origin-top-left ${scale < COMPACT_BELOW ? 'compact' : ''}`}
          style={{ width: STAGE_W, height: STAGE_H, transform: `scale(${scale})` }}
        >
          {children}
        </div>
      </div>

      {canFullscreen && !fullscreen && !portrait && (
        <button
          type="button"
          onClick={enterFullscreen}
          className="absolute right-1.5 top-1.5 flex h-8 w-8 items-center justify-center rounded-md border border-line bg-surface/90 text-[16px] text-text-dim shadow focus-visible:outline-2 focus-visible:outline-accent"
          aria-label="전체 화면으로 보기"
          title="전체 화면"
        >
          ⛶
        </button>
      )}

      {portrait && (
        <div className="absolute inset-0 z-50 flex flex-col items-center justify-center gap-5 bg-bg px-8 text-center font-pixel" role="alert">
          <svg width="72" height="72" viewBox="0 0 72 72" aria-hidden className="motion-safe:animate-[rotate-hint_2.4s_ease-in-out_infinite]">
            <rect x="22" y="8" width="28" height="48" rx="5" fill="none" stroke="#F2C14E" strokeWidth="4" />
            <circle cx="36" cy="49" r="2.5" fill="#F2C14E" />
          </svg>
          <p className="text-[18px] font-bold text-text">기기를 가로로 돌려 주세요</p>
          <p className="text-[14px] leading-6 text-text-dim">이 게임은 가로 화면에서만 플레이할 수 있습니다.</p>
        </div>
      )}
    </div>
  );
}
