"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";

// Runs before paint on the client, falls back to useEffect during SSR.
const useIsoLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

const REDUCED = "(prefers-reduced-motion: reduce)";

// Mounted once. Enables the .js state (content is visible without JS),
// reveals [data-reveal] elements as they enter the viewport, and tints the header on scroll.
export function Motion() {
  useEffect(() => {
    const root = document.documentElement;
    root.classList.add("js");

    const reduce = window.matchMedia(REDUCED).matches;
    const targets = document.querySelectorAll<HTMLElement>("[data-reveal]");

    let io: IntersectionObserver | undefined;
    if (reduce || !("IntersectionObserver" in window)) {
      targets.forEach((el) => el.classList.add("in"));
    } else {
      io = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            if (!entry.isIntersecting) continue;
            entry.target.classList.add("in");
            io?.unobserve(entry.target);
          }
        },
        { threshold: 0.15, rootMargin: "0px 0px -6% 0px" },
      );
      targets.forEach((el) => io?.observe(el));
    }

    const header = document.querySelector<HTMLElement>(".mast");
    let ticking = false;
    const onScroll = () => {
      if (ticking) return;
      ticking = true;
      requestAnimationFrame(() => {
        header?.classList.toggle("scrolled", window.scrollY > 8);
        ticking = false;
      });
    };
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });

    return () => {
      io?.disconnect();
      window.removeEventListener("scroll", onScroll);
    };
  }, []);

  return null;
}

// Counts from 0 to `to` once, when the number is at least 60% visible.
// Renders the final value on the server and before the client effect, so there is no layout shift.
export function CountUp({ to, duration = 1400 }: { to: number; duration?: number }) {
  const [value, setValue] = useState(to);
  const ref = useRef<HTMLSpanElement>(null);

  useIsoLayoutEffect(() => {
    const el = ref.current;
    if (!el || window.matchMedia(REDUCED).matches || !("IntersectionObserver" in window)) return;

    setValue(0);
    let raf = 0;
    let started = false;

    const io = new IntersectionObserver(
      ([entry]) => {
        if (!entry?.isIntersecting || started) return;
        started = true;
        io.disconnect();
        const t0 = performance.now();
        const tick = (now: number) => {
          const p = Math.min(1, (now - t0) / duration);
          const eased = 1 - Math.pow(1 - p, 3);
          setValue(Math.round(to * eased));
          if (p < 1) raf = requestAnimationFrame(tick);
        };
        raf = requestAnimationFrame(tick);
      },
      { threshold: 0.6 },
    );
    io.observe(el);

    return () => {
      io.disconnect();
      cancelAnimationFrame(raf);
    };
  }, [to, duration]);

  return <span ref={ref}>{value}</span>;
}
