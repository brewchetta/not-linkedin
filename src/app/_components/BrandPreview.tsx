// The brand PREVIEW (Stage 4): the kit drawn as a logo lockup, a business card and a landing-page hero.
//
// This file only DRAWS. Every position, size, colour and line of text comes from `src/lib/brand-preview.ts` (pure and
// tested), which already made sure text fits and is readable on the colour behind it. Everything is plain SVG, so
// it scales to any screen width, and React escapes all the text (the name and tagline are never put in as markup).
//
// The fonts are the same Google Fonts the font cards use (KitEditor loads them); until they arrive the browser shows
// the fallback fonts. The previews are for LOOKING at: they are hidden from screen readers (the kit's words are
// already on the page as real text, and a mock-up button that does nothing shouldn't be announced as a button).
import type { ReactNode } from "react";
import type { BrandKit } from "@/lib/creative-brief";
import { CARD_SIZE, HERO_SIZE, LOCKUP_SIZE, blockLines, cardLayout, fontStacks, heroLayout, lockupLayout, type Text, type TextBlock } from "@/lib/brand-preview";

export default function BrandPreview({ kit }: { kit: BrandKit }) {
  const fonts = fontStacks(kit);
  const light = lockupLayout(kit, "light");
  const reversed = lockupLayout(kit, "reversed");
  const card = cardLayout(kit);
  const hero = heroLayout(kit);

  // One text element. `family` is the heading or body stack; `anchor` is where x sits (start, middle or end).
  const label = (t: Text, family: string, key: string, anchor: "start" | "middle" | "end" = "start", weight?: number) => (
    <text key={key} x={t.x} y={t.y} fontSize={t.size} fill={t.fill} fontFamily={family} textAnchor={anchor} fontWeight={weight}>
      {t.text}
    </text>
  );
  const lines = (block: TextBlock, family: string, key: string) => blockLines(block).map((t, i) => label(t, family, `${key}-${i}`));

  const lockup = (l: typeof light, key: string) => (
    <>
      <rect x={l.background.x} y={l.background.y} width={l.background.width} height={l.background.height} fill={l.background.fill} />
      <circle cx={l.mark.cx} cy={l.mark.cy} r={l.mark.r} fill={l.mark.fill} />
      {label(l.monogram, fonts.heading, `${key}-mono`, "middle")}
      {label(l.name, fonts.heading, `${key}-name`)}
      {lines(l.tagline, fonts.body, `${key}-tag`)}
    </>
  );

  return (
    <div aria-hidden="true" className="grid gap-6">
      <Figure caption="Logo lockup" ratio={LOCKUP_SIZE}>
        {lockup(light, "light")}
      </Figure>
      <Figure caption="Logo lockup, reversed" ratio={LOCKUP_SIZE}>
        {lockup(reversed, "rev")}
      </Figure>
      <Figure caption="Business card" ratio={CARD_SIZE} narrow>
        <rect {...card.background} />
        <rect {...card.stripe} />
        <rect {...card.accentBar} />
        {label(card.name, fonts.heading, "card-name")}
        {lines(card.tagline, fonts.body, "card-tag")}
        {label(card.person, fonts.body, "card-person", "start", 700)}
        {label(card.contact, fonts.body, "card-contact")}
      </Figure>
      <Figure caption="Landing page" ratio={HERO_SIZE}>
        <rect {...hero.background} />
        <circle {...hero.mark} />
        {label(hero.monogram, fonts.heading, "hero-mono", "middle")}
        {label(hero.brand, fonts.heading, "hero-brand")}
        {hero.links.map((t, i) => label(t, fonts.body, `hero-link-${i}`, "end"))}
        {lines(hero.headline, fonts.heading, "hero-head")}
        {lines(hero.subline, fonts.body, "hero-sub")}
        <rect {...hero.button} />
        {label(hero.buttonLabel, fonts.body, "hero-button", "middle", 700)}
        <rect {...hero.band} />
        {label(hero.bandText, fonts.body, "hero-band")}
      </Figure>
    </div>
  );
}

// An SVG with a caption. `ratio` is the drawing's own size (its viewBox); `narrow` keeps small things (a card) from
// stretching across the whole column.
function Figure({ caption, ratio, narrow, children }: { caption: string; ratio: { width: number; height: number }; narrow?: boolean; children: ReactNode }) {
  return (
    <figure className="m-0 grid gap-2">
      <svg viewBox={`0 0 ${ratio.width} ${ratio.height}`} className={`keep-font block h-auto w-full border border-line/30 ${narrow ? "max-w-sm" : "max-w-2xl"}`} xmlns="http://www.w3.org/2000/svg">
        {children}
      </svg>
      <figcaption className="eyebrow">{caption}</figcaption>
    </figure>
  );
}
