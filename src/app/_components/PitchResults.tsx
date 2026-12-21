"use client";

// The result of the Pitch deck designer: the six slides drawn on canvases, their words editable, optional photos, and the PDF download.
//
// EVERYTHING HERE IS TEMPORARY, and the page says so (twice): nothing is stored on the server and nothing in the browser either. The
// deck exists only in this component's state. The one way to keep it is the PDF, which is built in the browser from what is on screen
// (no server involved), and a "leave this page?" prompt is shown while a deck is open.
//
// WHERE THE RULES ARE: the words are checked with the SAME validator as Claude's answer (`checkPitchSlide`, so an edit is no more
// trusted than the model); the look is decided by `buildSlideScene`; the PDF is built by `buildImagePdf`. This file only holds the
// edited text and the ticked boxes, and shows the answers in plain words. (Same shape as AdResults.tsx, the ad generator's result.)
//
// PICTURES: each slide may have a photo (AdImagePicker.tsx, shared with the ad generator): found on Unsplash or added from the person's
// own computer, with a credit line printed under it. A picture from the computer never leaves the browser. When the PDF is downloaded,
// Unsplash is told (a Server Action) which of its photos were used, as its API guidelines ask.
import { useEffect, useMemo, useRef, useState } from "react";
import { FONT_PAIRINGS, type BrandKit } from "@/lib/creative-brief";
import { DEFAULT_ALIGN, DEFAULT_PHOTO_SIDE, DEFAULT_SCHEME, DEFAULT_TEXT_STYLE, KIT_FONTS_ID, MAX_TEXT_SCALE, MIN_TEXT_SCALE, TEXT_SCALE_STEP, cleanTextStyle, kitWithFonts, DEFAULT_PITCH_LAYOUT, MAX_SLIDE_BULLET, MAX_SLIDE_HEADLINE, PITCH_ALIGNS, PITCH_LAYOUTS, PITCH_PHOTO_SIDES, PITCH_SCHEMES, PITCH_SLIDES, PITCH_SLIDE_COUNT, PITCH_TEMPORARY_NOTE, SLIDE_HEIGHT, SLIDE_WIDTH, pitchAlignById, pitchLayoutById, pitchPhotoSideById, pitchSchemeById, type PitchAlign, type PitchLayoutId, type PitchPhotoSide, type PitchScheme, type PitchTextStyle } from "@/lib/pitch-formats";
import { checkPitchSlide, pitchEditErrorMessage, pitchErrorMessage, type PitchBrief, type PitchSlide } from "@/lib/pitch-copy";
import { slideOverlayBlock, slidePhotoBlock } from "@/lib/pitch-layout";
import { UNSPLASH_LICENSE_URL, UNSPLASH_NOTE, cleanCredit, type AdPhoto } from "@/lib/ad-photo";
import { withUtm } from "@/lib/unsplash-map";
import { trackAdPhotoDownloads } from "../ad-image-actions";
import { regeneratePitchSlide } from "../pitch-actions";
import { buildImagePdf, type PdfPage } from "@/lib/pdf-image";
import { nextTabIndex } from "@/lib/tab-nav";
import SlideCanvas from "./SlideCanvas";
import AdImagePicker, { NO_IMAGE, releasePicture, type AdImageValue } from "./AdImagePicker";
import { renderSlideJpeg, type AdPicture } from "./ad-draw";
import { loadKitFonts } from "./useKitFonts";

// The photo finder wants an "ad size": a photo on the left or right is close to square (half the slide), a photo across the top or bottom
// is wide. Unsplash is asked for photos of that shape, cropped to exactly the block (slidePhotoBlock). The credit strip is always
// counted, because the finder asks before the person has written a credit.
// With the text on the photo, the photo fills the whole slide, so it is always wide.
function photoFormat(side: PitchPhotoSide, overlay: boolean) {
  return { id: overlay || side === "top" || side === "bottom" ? "wide" : "square", width: SLIDE_WIDTH, height: SLIDE_HEIGHT } as const;
}

type Edit = { headline: string; bullets: string[] };

// Every options panel has the SAME fixed height and scrolls inside it when it has more to show, so the card never changes size when the
// person switches tabs (the slide beside it stays put). `tabIndex` 0 lets a keyboard user scroll a panel that has no control in view.
// `grid-cols-[minmax(0,1fr)]` pins the one column to the panel's width: without it a grid column grows to fit its widest content (a long font
// name in a select, a button that does not wrap) and pushes the panel off the side of a phone. 38rem is the room the tallest panel needs (the
// Text tab of a slide with four lines, measured at 600 px).
// On a phone there are no tabs: every panel is shown, one after another, at its natural height (`max-md:h-auto`, no inner scrolling).
const PANEL = "h-[38rem] min-w-0 grid-cols-[minmax(0,1fr)] content-start gap-3 overflow-y-auto pr-2 max-md:h-auto max-md:overflow-visible max-md:pr-0";
// The panel's classes. The open tab is a grid; the others are `hidden` on a wide screen and a grid again on a phone (`max-md:grid` comes
// after `hidden` in the generated CSS, so it wins there). No `hidden` ATTRIBUTE is used, because the global [hidden] rule is `!important`
// and an earlier cascade layer's `!important` always beats a utility's.
function panelClass(open: boolean): string {
  return open ? `grid ${PANEL}` : `hidden max-md:grid ${PANEL}`;
}

// The sets of options a slide's tab bar switches between: one is shown at a time, next to the slide itself.
const TABS = [
  { id: "text", label: "Text" },
  { id: "font", label: "Font" },
  { id: "layout", label: "Layout" },
  { id: "colours", label: "Colours" },
  { id: "photo", label: "Photo" },
] as const;
type TabId = (typeof TABS)[number]["id"];

export default function PitchResults({ kit, slides, company, brief }: { kit: BrandKit; slides: PitchSlide[]; company: string; brief: PitchBrief }) {
  // The words the person is editing (start as Claude's), and which slides go in the PDF.
  const [edits, setEdits] = useState<Edit[]>(() => slides.map((s) => ({ headline: s.headline, bullets: [...s.bullets] })));
  const [included, setIncluded] = useState(() => slides.map(() => true));
  // The layout template chosen for each slide (PITCH_LAYOUTS). Only a choice of how to DRAW the slide: it changes no word, so it needs no
  // check beyond being one of our ids (`pitchLayoutById`, applied again where the slide is drawn). Temporary, like everything here.
  // Which side each slide's photo goes on (PITCH_PHOTO_SIDES): the same kind of choice, and only used when the slide has a photo.
  const [sides, setSides] = useState<PitchPhotoSide[]>(() => slides.map(() => DEFAULT_PHOTO_SIDE));
  // Which set of options is open on each slide (the tab bar). Only a view choice: it changes nothing about the slide.
  const [tabs, setTabs] = useState<TabId[]>(() => slides.map(() => "text"));
  // The fonts and text style of each slide: a font pairing id (or "kit" for the kit's own) and a size / bold / capitals style. Only choices
  // about how to DRAW the slide. The style objects are kept in state (not rebuilt on every render) so a canvas only redraws when its own changes.
  const [fontIds, setFontIds] = useState<string[]>(() => slides.map(() => KIT_FONTS_ID));
  const [styles, setStyles] = useState<PitchTextStyle[]>(() => slides.map(() => DEFAULT_TEXT_STYLE));
  const slideKits = useMemo(() => fontIds.map((id) => kitWithFonts(kit, id)), [kit, fontIds]);
  // How the text is aligned on each slide (PITCH_ALIGNS), and whether the text goes ON the photo. Choices about how to DRAW the slide only.
  const [aligns, setAligns] = useState<PitchAlign[]>(() => slides.map(() => DEFAULT_ALIGN));
  // The colour of each slide, from the palette (PITCH_SCHEMES): "auto" is the colours made for that kind of slide.
  const [schemes, setSchemes] = useState<PitchScheme[]>(() => slides.map(() => DEFAULT_SCHEME));
  const [overlays, setOverlays] = useState<boolean[]>(() => slides.map(() => false));
  // "Write this slide again": which slides are being written now, the message under each, and the version before the last rewrite so the
  // person can go back to it. All temporary, like the deck.
  const [regenBusy, setRegenBusy] = useState<boolean[]>(() => slides.map(() => false));
  const [regenMessage, setRegenMessage] = useState<string[]>(() => slides.map(() => ""));
  const [previous, setPrevious] = useState<(Edit | null)[]>(() => slides.map(() => null));
  const [layouts, setLayouts] = useState<PitchLayoutId[]>(() => slides.map(() => DEFAULT_PITCH_LAYOUT));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  // Each slide's picture (or none), its credit line and its loading state (AdImagePicker.tsx).
  const [images, setImages] = useState<AdImageValue[]>(() => slides.map(() => NO_IMAGE));
  const setImage = (i: number, patch: Partial<AdImageValue>) => setImages((all) => all.map((img, n) => (n === i ? { ...img, ...patch } : img)));
  // The Unsplash photos whose download Unsplash has already been told about, so one photo is counted once per visit.
  const reported = useRef(new Set<string>());

  // Frees the decoded pictures when the results go away (a new deck, or leaving the page).
  const latestImages = useRef(images);
  useEffect(() => {
    latestImages.current = images;
  });
  useEffect(() => () => latestImages.current.forEach((img) => releasePicture(img.picture)), []);

  // What each canvas draws: the decoded picture with its cleaned credit, or null. Memoised so a canvas only redraws when its own
  // picture or credit changes, not on every keystroke elsewhere.
  const pictures = useMemo<(AdPicture | null)[]>(
    () => images.map((img) => (img.picture ? { ...img.picture, credit: cleanCredit(img.credit) } : null)),
    [images],
  );
  const unsplashPhotos: AdPhoto[] = images.flatMap((img) => (img.choice?.kind === "unsplash" ? [img.choice.photo] : []));
  const anyUpload = images.some((img) => img.choice?.kind === "upload");

  // While a deck is on screen, ask the browser to confirm before the page is closed or reloaded (it shows its own wording).
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, []);

  // Each slide, checked with the same rules as Claude's answer. Only valid slides are drawn and go into the PDF.
  const checked = slides.map((s, i) => checkPitchSlide(s.id, edits[i]));

  async function download() {
    const picks = checked.flatMap((c, i) => (c.ok && included[i] ? [{ i, slide: c.slide }] : []));
    if (picks.length === 0) {
      setMessage("Tick at least one slide that has no problem to put in the PDF.");
      return;
    }
    if (picks.some(({ i }) => images[i].loading)) {
      setMessage("A photo is still loading. Wait a moment, then download again.");
      return;
    }
    setBusy(true);
    setMessage("Making your PDF…");
    try {
      // The fonts must be loaded before drawing, or the PDF would silently use a fallback font.
      // Each slide may have its own fonts, so each slide's fonts are loaded before it is drawn (capital letters included when the headline is
      // in capitals).
      let fontsOk = true;
      for (const { i, slide } of picks) {
        const sample = `${company} ${slide.headline} ${slide.headline.toUpperCase()} ${slide.bullets.join(" ")}`;
        fontsOk = (await loadKitFonts(slideKits[i].fonts, sample)) && fontsOk;
      }
      const pages: PdfPage[] = [];
      for (const { i, slide } of picks) {
        const jpeg = await renderSlideJpeg({ kit: slideKits[i], slide, company, number: i + 1, total: PITCH_SLIDE_COUNT, layout: layouts[i], photoSide: sides[i], align: aligns[i], photoOverlay: overlays[i], scheme: schemes[i], textStyle: styles[i], picture: pictures[i] });
        if (jpeg === null) throw new Error("encode");
        pages.push({ jpeg, width: SLIDE_WIDTH, height: SLIDE_HEIGHT });
      }
      // The deck may have as many pages as it has slides (the ad generator's cap is 3).
      const pdf = buildImagePdf(pages, PITCH_SLIDE_COUNT);
      if (!pdf.ok) throw new Error(pdf.error);
      // A download made in the browser from bytes we already have: nothing goes to a server. The file name is fixed.
      const url = URL.createObjectURL(new Blob([new Uint8Array(pdf.bytes)], { type: "application/pdf" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = "pitch-deck.pdf";
      link.click();
      URL.revokeObjectURL(url);

      // Tell Unsplash which of its photos were used (once each), as its API guidelines ask. The PDF is already made, so a failure
      // here changes nothing for the person.
      const used = picks.flatMap(({ i }) => {
        const choice = images[i].choice;
        return choice?.kind === "unsplash" && pictures[i] !== null && !reported.current.has(choice.photo.id) ? [choice.photo] : [];
      });
      const locations = [...new Set(used.map((photo) => photo.downloadLocation))];
      if (locations.length > 0) {
        trackAdPhotoDownloads(locations)
          .then((result) => {
            if (result.status === "done") for (const photo of used) reported.current.add(photo.id);
          })
          .catch(() => {});
      }

      // A photo that was chosen but could not be loaded is simply not on its slide: say so.
      const missing = picks.filter(({ i }) => images[i].choice !== null && pictures[i] === null).length;
      const parts = [fontsOk ? "Your PDF was downloaded." : "Your PDF was downloaded, but one of the fonts could not be loaded, so it uses a similar font."];
      if (missing > 0) parts.push(`${missing === 1 ? "One slide" : `${missing} slides`} could not load its photo, so ${missing === 1 ? "it was" : "they were"} made without.`);
      parts.push("We don't keep your deck, so keep the PDF.");
      setMessage(parts.join(" "));
    } catch {
      setMessage("Sorry, we couldn't make the PDF. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  // Asks the server for a new version of slide `i` (a paid Claude call, limited per account). The slide as it is now is sent too, only so
  // the model is asked for something DIFFERENT. The answer was checked on the server; the person's previous words are kept for "go back".
  async function regenerate(i: number) {
    const say = (text: string) => setRegenMessage((all) => all.map((m, n) => (n === i ? text : m)));
    setRegenBusy((all) => all.map((b, n) => (n === i ? true : b)));
    say("Writing a new version…");
    try {
      const result = await regeneratePitchSlide({ slideId: slides[i].id, brief, current: edits[i] });
      if (result.status === "error") {
        say(pitchErrorMessage(result.error) ?? "Sorry, that didn't work. Please try again.");
        return;
      }
      setPrevious((all) => all.map((p, n) => (n === i ? edits[i] : p)));
      setEdits((all) => all.map((e, n) => (n === i ? { headline: result.slide.headline, bullets: [...result.slide.bullets] } : e)));
      say("Here is a new version. You can go back to the previous one.");
    } catch {
      say("Sorry, that didn't work. Please try again.");
    } finally {
      setRegenBusy((all) => all.map((b, n) => (n === i ? false : b)));
    }
  }
  function goBack(i: number) {
    const before = previous[i];
    if (before === null) return;
    setEdits((all) => all.map((e, n) => (n === i ? before : e)));
    setPrevious((all) => all.map((p, n) => (n === i ? null : p)));
    setRegenMessage((all) => all.map((m, n) => (n === i ? "Went back to the previous version." : m)));
  }

  function selectTab(i: number, id: TabId, focus = false) {
    setTabs((all) => all.map((t, n) => (n === i ? id : t)));
    if (focus) document.getElementById(`slide-${i}-tab-${id}`)?.focus();
  }
  // The keyboard pattern for tabs (the rule is `nextTabIndex`, src/lib/tab-nav.ts): the tab that gets focus is also selected.
  function tabKey(i: number, e: React.KeyboardEvent) {
    const next = nextTabIndex(e.key, TABS.findIndex((t) => t.id === tabs[i]), TABS.length);
    if (next === null) return;
    e.preventDefault();
    selectTab(i, TABS[next].id, true);
  }

  const setHeadline = (i: number, headline: string) => setEdits((all) => all.map((e, n) => (n === i ? { ...e, headline } : e)));
  const setBullet = (i: number, b: number, text: string) =>
    setEdits((all) => all.map((e, n) => (n === i ? { ...e, bullets: e.bullets.map((x, m) => (m === b ? text : x)) } : e)));

  return (
    <section aria-labelledby="deck-heading" className="mt-10 grid gap-6">
      <div>
        <p className="tag m-0 w-fit">AI generated: check it before you use it</p>
        <h2 id="deck-heading" className="mb-0 mt-3">
          Your deck
        </h2>
        <p className="mt-1">
          Six slides, drawn in your look. Change any words you like: each slide is checked as you type. Check every fact and number
          yourself before you show it to anyone.
        </p>
        <p role="note" className="alert-notice mt-2">
          {PITCH_TEMPORARY_NOTE}
        </p>
      </div>

      <ul className="m-0 grid list-none gap-6 p-0">
        {slides.map((s, i) => {
          const result = checked[i];
          const def = PITCH_SLIDES[i];
          return (
            <li key={s.id} className="card grid grid-cols-[minmax(0,1fr)] gap-4 p-4 md:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
              <div className="grid min-w-0 content-start gap-3">
                <p className="eyebrow m-0">
                  Slide {i + 1}: {def.label}
                </p>
                {/* One set of options at a time, so the controls stay next to the slide they change. A tab bar (tabs, not links: nothing
                    here leaves the page); the selected tab is bold and underlined as well as filled, so colour is not the only signal.
                    Left and right arrows, Home and End move between tabs, and only the selected tab is in the tab order. */}
                {/* The tab bar is for wider screens. On a phone (below `md`, where the card goes single-column) the buttons would take up too much room, so
                    they are hidden and every section is shown, one after another (see `panelClass`). */}
                <div role="tablist" aria-label={`Edit slide ${i + 1}`} className="flex flex-wrap gap-2 max-md:hidden" onKeyDown={(e) => tabKey(i, e)}>
                  {TABS.map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      role="tab"
                      id={`slide-${i}-tab-${t.id}`}
                      aria-selected={tabs[i] === t.id}
                      aria-controls={`slide-${i}-panel-${t.id}`}
                      tabIndex={tabs[i] === t.id ? 0 : -1}
                      className={tabs[i] === t.id ? "btn underline underline-offset-4" : "btn-secondary"}
                      onClick={() => selectTab(i, t.id)}
                    >
                      {t.label}
                    </button>
                  ))}
                </div>

                {/* Every panel stays on the page and the others are just hidden, so nothing a person has typed or searched for (a photo
                    search, say) is lost when they switch tabs. */}
                <div role="tabpanel" id={`slide-${i}-panel-text`} aria-labelledby={`slide-${i}-tab-text`} tabIndex={0} className={panelClass(tabs[i] === "text")}>
                  <label className="grid grid-cols-1 gap-1">
                    <span className="eyebrow">Headline</span>
                    <input type="text" value={edits[i].headline} onChange={(e) => setHeadline(i, e.target.value)} aria-describedby={`slide-${i}-problem`} />
                    <span className="text-sm text-fg-soft">
                      {Array.from(edits[i].headline).length} of {MAX_SLIDE_HEADLINE} characters
                    </span>
                  </label>
                  {edits[i].bullets.map((text, b) => (
                    <label key={b} className="grid gap-1">
                      <span className="eyebrow">{def.maxBullets === 1 ? "Line under the name" : `Line ${b + 1}`}</span>
                      <input type="text" value={text} onChange={(e) => setBullet(i, b, e.target.value)} aria-describedby={`slide-${i}-problem`} />
                      <span className="text-sm text-fg-soft">
                        {Array.from(text).length} of {MAX_SLIDE_BULLET} characters
                      </span>
                    </label>
                  ))}
                  <div className="grid gap-2">
                    <div className="flex flex-wrap items-center gap-3">
                      <button type="button" className="btn max-w-full text-center max-sm:!h-auto max-sm:!whitespace-normal max-sm:py-3" onClick={() => regenerate(i)} disabled={regenBusy[i]}>
                        {regenBusy[i] ? "Writing…" : "Write this slide again"}
                      </button>
                      {previous[i] !== null && !regenBusy[i] && (
                        <button type="button" className="btn max-w-full text-center max-sm:!h-auto max-sm:!whitespace-normal max-sm:py-3" onClick={() => goBack(i)}>
                          Go back to the previous version
                        </button>
                      )}
                    </div>
                    <span role="status" className="text-sm text-fg-soft">
                      {regenMessage[i]}
                    </span>
                  </div>
                </div>

                <div role="tabpanel" id={`slide-${i}-panel-font`} aria-labelledby={`slide-${i}-tab-font`} tabIndex={0} className={panelClass(tabs[i] === "font")}>
                  {/* The fonts are always one of the six pairings a brand kit may use (a fixed list of real fonts), or the kit's own. The size is a scale
                      on the sizes the layout would use: text that does not fit is still shrunk, so no choice can make a slide overflow. */}
                  <label className="grid grid-cols-1 gap-1">
                    <span className="eyebrow">Fonts</span>
                    <select className="w-full min-w-0" value={fontIds[i]} onChange={(e) => setFontIds((all) => all.map((x, n) => (n === i ? e.target.value : x)))}>
                      <option value={KIT_FONTS_ID}>
                        Your fonts: {kit.fonts.heading} + {kit.fonts.body}
                      </option>
                      {FONT_PAIRINGS.map((f) => (
                        <option key={f.id} value={f.id}>
                          {f.heading} + {f.body}: {f.feel}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="grid grid-cols-1 gap-1">
                    <span className="eyebrow">Text size: {Math.round(styles[i].scale * 100)}%</span>
                    <input
                      type="range"
                      min={Math.round(MIN_TEXT_SCALE * 100)}
                      max={Math.round(MAX_TEXT_SCALE * 100)}
                      step={Math.round(TEXT_SCALE_STEP * 100)}
                      value={Math.round(styles[i].scale * 100)}
                      aria-valuetext={`${Math.round(styles[i].scale * 100)} percent`}
                      onChange={(e) => setStyles((all) => all.map((x, n) => (n === i ? cleanTextStyle({ ...x, scale: Number(e.target.value) / 100 }) : x)))}
                    />
                    <span className="text-sm text-fg-soft">Bigger text still shrinks to fit the slide, so it stops growing once the slide is full.</span>
                  </label>
                  <label className="flex items-center gap-2">
                    <input type="checkbox" checked={styles[i].bold} onChange={(e) => setStyles((all) => all.map((x, n) => (n === i ? cleanTextStyle({ ...x, bold: e.target.checked }) : x)))} />
                    <span>Bold lines</span>
                  </label>
                  <label className="flex items-center gap-2">
                    <input type="checkbox" checked={styles[i].upper} onChange={(e) => setStyles((all) => all.map((x, n) => (n === i ? cleanTextStyle({ ...x, upper: e.target.checked }) : x)))} />
                    <span>Headline in capital letters</span>
                  </label>
                  <div>
                    {/* `max-sm:!whitespace-normal` (the codebase's pattern, as in DesignTools): the shared button style never wraps its text, so on a phone a long label would push past the edge. */}
                    <button
                      type="button"
                      className="btn-secondary max-w-full text-center max-sm:!h-auto max-sm:!whitespace-normal max-sm:py-3"
                      onClick={() => {
                        setFontIds((all) => all.map((x, n) => (n === i ? KIT_FONTS_ID : x)));
                        setStyles((all) => all.map((x, n) => (n === i ? DEFAULT_TEXT_STYLE : x)));
                      }}
                    >
                      Reset fonts and text style
                    </button>
                  </div>
                </div>

                <div role="tabpanel" id={`slide-${i}-panel-layout`} aria-labelledby={`slide-${i}-tab-layout`} tabIndex={0} className={panelClass(tabs[i] === "layout")}>
                  {/* The layout templates: a plain choice of how this slide is drawn. Radio buttons, so it works from the keyboard and
                      a screen reader reads each name with its description. */}
                  <fieldset className="grid gap-1">
                    <legend className="eyebrow">Layout</legend>
                    {PITCH_LAYOUTS.map((l) => (
                      <label key={l.id} className="flex items-start gap-2">
                        <input
                          type="radio"
                          name={`layout-${i}`}
                          value={l.id}
                          checked={layouts[i] === l.id}
                          onChange={() => setLayouts((all) => all.map((x, n) => (n === i ? (pitchLayoutById(l.id)?.id ?? DEFAULT_PITCH_LAYOUT) : x)))}
                        />
                        <span>
                          {l.label}: <span className="text-fg-soft">{l.words}</span>
                        </span>
                      </label>
                    ))}
                  </fieldset>
                  <fieldset className="grid gap-1">
                    <legend className="eyebrow">Text alignment</legend>
                    {PITCH_ALIGNS.map((a) => (
                      <label key={a.id} className="flex items-start gap-2">
                        <input
                          type="radio"
                          name={`align-${i}`}
                          value={a.id}
                          checked={aligns[i] === a.id}
                          onChange={() => setAligns((all) => all.map((x, n) => (n === i ? (pitchAlignById(a.id)?.id ?? DEFAULT_ALIGN) : x)))}
                        />
                        <span>
                          {a.label}: <span className="text-fg-soft">{a.words}</span>
                        </span>
                      </label>
                    ))}
                  </fieldset>
                </div>

                <div role="tabpanel" id={`slide-${i}-panel-colours`} aria-labelledby={`slide-${i}-tab-colours`} tabIndex={0} className={panelClass(tabs[i] === "colours")}>
                  {/* The slide's colour, from the person's own palette. Each choice shows its colour as a swatch (decorative: the name says it). */}
                  <fieldset className="grid gap-1">
                    <legend className="eyebrow">Colours</legend>
                    {PITCH_SCHEMES.map((c) => {
                      const hex = c.role === null ? null : kit.palette.find((p) => p.role === c.role)?.hex;
                      return (
                        <label key={c.id} className="flex items-start gap-2">
                          <input
                            type="radio"
                            name={`scheme-${i}`}
                            value={c.id}
                            checked={schemes[i] === c.id}
                            onChange={() => setSchemes((all) => all.map((x, n) => (n === i ? (pitchSchemeById(c.id)?.id ?? DEFAULT_SCHEME) : x)))}
                          />
                          {hex !== null && hex !== undefined && <span aria-hidden="true" className="mt-1 inline-block h-4 w-4 shrink-0 border border-line" style={{ backgroundColor: hex }} />}
                          <span>
                            {c.label}: <span className="text-fg-soft">{c.words}</span>
                          </span>
                        </label>
                      );
                    })}
                  </fieldset>
                </div>

                <div role="tabpanel" id={`slide-${i}-panel-photo`} aria-labelledby={`slide-${i}-tab-photo`} tabIndex={0} className={panelClass(tabs[i] === "photo")}>
                  <AdImagePicker index={i} format={photoFormat(sides[i], overlays[i])} block={(overlays[i] ? slideOverlayBlock(sides[i], true) : slidePhotoBlock(sides[i], true)).photo} noun="slide" modal value={images[i]} onChange={(patch) => setImage(i, patch)} />
                  {/* Where the photo goes: only offered once the slide has a photo. */}
                  {images[i].choice !== null && (
                    <fieldset className="grid gap-1">
                      <legend className="eyebrow">Photo position</legend>
                      {PITCH_PHOTO_SIDES.map((p) => (
                        <label key={p.id} className="flex items-start gap-2">
                          <input
                            type="radio"
                            name={`photo-side-${i}`}
                            value={p.id}
                            checked={sides[i] === p.id}
                            onChange={() => setSides((all) => all.map((x, n) => (n === i ? (pitchPhotoSideById(p.id)?.id ?? DEFAULT_PHOTO_SIDE) : x)))}
                          />
                          <span>
                            {p.label}: <span className="text-fg-soft">{p.words}</span>
                          </span>
                        </label>
                      ))}
                      <label className="mt-1 flex items-start gap-2">
                        <input type="checkbox" checked={overlays[i]} onChange={(e) => setOverlays((all) => all.map((x, n) => (n === i ? e.target.checked : x)))} />
                        <span>
                          Put the text on the photo{" "}
                          <span className="text-fg-soft">
                            (the photo fills the slide and the text sits on a tinted panel over it; the position above is the part of the photo left clear)
                          </span>
                        </span>
                      </label>
                    </fieldset>
                  )}
                </div>

                {/* Always visible, whatever tab is open: whether the slide goes in the PDF, and a problem with its words. */}
                <label className="flex items-center gap-2">
                  <input type="checkbox" checked={included[i]} onChange={(e) => setIncluded((all) => all.map((x, n) => (n === i ? e.target.checked : x)))} />
                  <span>Include this slide in the PDF</span>
                </label>
                <p id={`slide-${i}-problem`} role={result.ok ? undefined : "alert"} className={result.ok ? "sr-only" : "alert m-0"}>
                  {result.ok ? "" : `${pitchEditErrorMessage(result.error, s.id) ?? "Something in this slide needs fixing."} It is left out of the PDF until this is fixed.`}
                </p>
              </div>
              {/* The slide sits beside the options and scrolls with the page (it is not sticky). Only a valid slide is drawn: the canvas always
                  shows a version that could go in the PDF. */}
              {/* On a phone the slide comes FIRST (above its options), on wider screens it sits beside them. */}
              <div className="min-w-0 max-md:order-first md:self-start">
                {result.ok ? (
                  <SlideCanvas kit={slideKits[i]} slide={result.slide} company={company} number={i + 1} total={PITCH_SLIDE_COUNT} layout={layouts[i]} photoSide={sides[i]} align={aligns[i]} photoOverlay={overlays[i]} scheme={schemes[i]} textStyle={styles[i]} picture={pictures[i]} />
                ) : (
                  <p className="eyebrow m-0 text-muted">Fix the words to see this slide.</p>
                )}
              </div>
            </li>
          );
        })}
      </ul>

      <div className="grid gap-2">
        <h3 className="m-0">Download</h3>
        <p className="eyebrow m-0 text-muted">
          One PDF with a page for each ticked slide, at {SLIDE_WIDTH} × {SLIDE_HEIGHT} pixels. {PITCH_TEMPORARY_NOTE}
        </p>
        {unsplashPhotos.length > 0 && (
          <div className="grid gap-1">
            <p role="note" className="alert-notice m-0">
              {UNSPLASH_NOTE}{" "}
              <a href={UNSPLASH_LICENSE_URL} target="_blank" rel="noopener noreferrer">
                Unsplash License
              </a>
              . When you download, we tell Unsplash its photos were downloaded, as its guidelines ask.
            </p>
            <p className="eyebrow m-0 text-muted [overflow-wrap:anywhere]">
              Photos:{" "}
              {unsplashPhotos.map((photo, n) => (
                <span key={photo.id}>
                  {n > 0 && ", "}
                  <a href={photo.photographerUrl} target="_blank" rel="noopener noreferrer">
                    {photo.photographerName}
                  </a>{" "}
                  on{" "}
                  <a href={withUtm("https://unsplash.com/")} target="_blank" rel="noopener noreferrer">
                    Unsplash
                  </a>
                </span>
              ))}
            </p>
          </div>
        )}
        {anyUpload && <p className="eyebrow m-0 text-muted">Pictures you added from your computer are your responsibility: only use ones you own or have permission to use.</p>}
        <div className="flex flex-wrap items-center gap-3">
          <button type="button" className="btn" onClick={download} disabled={busy}>
            {busy ? "Making PDF…" : "Download PDF"}
          </button>
          <span role="status" className="eyebrow">
            {message}
          </span>
        </div>
      </div>
    </section>
  );
}
