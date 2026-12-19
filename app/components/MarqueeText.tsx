"use client";

import { CSSProperties, useEffect, useRef, useState } from "react";

export function MarqueeText({ text }: { text: string }) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const textRef = useRef<HTMLSpanElement>(null);
  const [overflow, setOverflow] = useState(0);

  useEffect(() => {
    const measure = () => { const wrap = wrapRef.current; const span = textRef.current; if (!wrap || !span) return; setOverflow(Math.max(0, span.scrollWidth - wrap.clientWidth)); };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [text]);

  return (
    <div ref={wrapRef} className="marquee" style={overflow > 0 ? { "--marquee-distance": `-${overflow + 16}px`, "--marquee-duration": `${Math.max(4, overflow / 22)}s` } as CSSProperties : undefined}>
      <span ref={textRef} className={overflow > 0 ? "marquee-track" : undefined}>{text}</span>
    </div>
  );
}
