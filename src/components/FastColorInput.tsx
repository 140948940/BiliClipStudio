import { useEffect, useRef, useState } from 'react';

/** 高频拖动防卡顿拾色器 Props：拖动期间按 50ms 节流实时预览，释放后一次性提交单条撤销快照。 */
export interface FastColorInputProps {
  value: string;
  testId?: string;
  onPreviewChange: (hex: string) => void;
  onCommit: () => void;
}

const THROTTLE_MS = 50;

/** 60fps 零卡顿拾色器：本地色块即时响应，节流推送至 Store 预览且不重复压撤销栈。 */
export function FastColorInput({
  value,
  testId,
  onPreviewChange,
  onCommit,
}: FastColorInputProps): JSX.Element {
  const [localHex, setLocalHex] = useState(value);
  const lastEmitRef = useRef(0);
  const timerRef = useRef<number | null>(null);
  const pendingHexRef = useRef<string | null>(null);
  const latestCallbacksRef = useRef({ onPreviewChange, onCommit });
  latestCallbacksRef.current = { onPreviewChange, onCommit };

  useEffect(() => {
    setLocalHex(value);
  }, [value]);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  const flushPending = (): void => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (pendingHexRef.current !== null) {
      const hex = pendingHexRef.current;
      pendingHexRef.current = null;
      lastEmitRef.current = performance.now();
      latestCallbacksRef.current.onPreviewChange(hex);
    }
  };

  const handleChange = (raw: string): void => {
    const upper = raw.toUpperCase();
    setLocalHex(upper);
    const now = performance.now();
    const elapsed = now - lastEmitRef.current;

    if (elapsed >= THROTTLE_MS) {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      pendingHexRef.current = null;
      lastEmitRef.current = now;
      latestCallbacksRef.current.onPreviewChange(upper);
    } else {
      pendingHexRef.current = upper;
      if (timerRef.current === null) {
        timerRef.current = window.setTimeout(() => {
          flushPending();
        }, THROTTLE_MS - elapsed);
      }
    }
  };

  const handleCommit = (): void => {
    flushPending();
    latestCallbacksRef.current.onCommit();
  };

  return (
    <input
      type="color"
      value={localHex}
      data-testid={testId}
      onChange={(e) => handleChange(e.target.value)}
      onBlur={handleCommit}
      style={{ width: 42, height: 22, border: 'none', background: 'transparent', cursor: 'pointer' }}
    />
  );
}
