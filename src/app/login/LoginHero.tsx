"use client";
/*
  The login page's hero section (everything before the Clock in form), exactly one screen tall.

  Why a Client Component? "One screen tall" means 100% of the screen minus whatever sits above the hero
  (the nav bar plus <main>'s top padding). The nav bar's height changes with the screen: on a phone the
  signed-out bar wraps onto two rows, on a desktop it is one. CSS cannot ask "how tall is that?", so this
  small component measures how far down the page the hero starts and hands the number to the CSS as the
  variable `--login-hero-top` (see `.login-hero` in globals.css). It re-measures whenever the page resizes
  (rotating a phone, the nav wrapping, fonts loading).

  Without JavaScript the CSS falls back to fixed estimates, so the hero is still about a screen tall.
  The content is still built on the server and passed in as `children`.
*/
import { useEffect, useRef, type ReactNode } from "react";

export default function LoginHero({ className, children }: { className: string; children: ReactNode }) {
  const ref = useRef<HTMLElement>(null);

  useEffect(() => {
    const hero = ref.current;
    if (!hero) return;
    // Distance from the very top of the page to the top of the hero (viewport position + how far we've scrolled).
    const measure = () => {
      const top = hero.getBoundingClientRect().top + window.scrollY;
      hero.style.setProperty("--login-hero-top", `${Math.round(top)}px`);
    };
    measure();
    // The <html> element changes size when the nav wraps, fonts arrive or the window turns; watch it.
    const observer = new ResizeObserver(measure);
    observer.observe(document.documentElement);
    return () => observer.disconnect();
  }, []);

  return (
    <section ref={ref} className={className}>
      {children}
    </section>
  );
}
