"use client";

// The preview STAGE of the design tools (/resources/design-tools): a sample page made of the components a design
// system has to get right (nav bar, headings and text, buttons, a form, cards, tags, alerts, a dark section), drawn
// ONLY from the `--dt-<role>` variables it is given. Change a token, the variables change, and this redraws at once.
//
// WHY A SHADOW ROOT. The site styles plain elements (`[data-side="worker"] button` is an ink block in capitals, h1-h3
// are uppercase Archivo Black, fields are underline-only...). A preview of SOME OTHER design system drawn as ordinary
// children of the page would be restyled by NotLinkedIn and show nothing true. A shadow root is a separate style
// scope: the page's rules do not match anything inside it, and ours do not leak out. (The spike in December 2026
// checked this on both looks.) Three things still cross the boundary, and they are wanted:
//   - inherited properties (color, font...): the host gets `all: initial` to cut those off;
//   - custom properties: that is how the variables below reach the preview. They are set with `style.setProperty`,
//     never built into a stylesheet string, and every value was validated by the token gate before it got here;
//   - `@font-face` and the page's font variables: that is how the NotLinkedIn sample can be drawn in its real fonts
//     (see `withSiteFonts` in src/lib/design-roles.ts).
//
// WIDTH TOGGLE. A media query inside a shadow root still measures the BROWSER window, not the preview, so the preview
// CSS uses a CONTAINER query on the stage wrapper (`@container`), which measures the wrapper that the toggle resizes.
//
// Links and the form do nothing (the preview is a picture you can also tab through to check focus rings).
import { useEffect, useRef, useState, type FormEvent, type MouseEvent } from "react";
import { createPortal } from "react-dom";

/** The three widths of the width toggle, in CSS pixels. `null` = fill the available space. */
export const STAGE_WIDTHS = { phone: 375, tablet: 768, desktop: null } as const;
export type StageWidth = keyof typeof STAGE_WIDTHS;

// The preview's own stylesheet. It lives INSIDE the shadow root, so it can style bare elements freely and needs no
// prefixes. It reads only `--dt-*` variables (never the site's `--color-*`). Text is never smaller than 14px, the
// site's floor.
const STAGE_CSS = `
  :host { all: initial; display: block; }
  .stage { container-type: inline-size; margin-inline: auto; }
  .frame {
    background: var(--dt-surface); color: var(--dt-text); font-family: var(--dt-font-body);
    font-size: 16px; line-height: 1.5; padding: 16px; display: grid; gap: 20px;
  }
  * { box-sizing: border-box; }
  p { margin: 0 0 12px; }
  a { color: var(--dt-link); }
  mark { background: var(--dt-highlight); color: var(--dt-text); padding: 0 0.2em; }
  h1 { font-family: var(--dt-font-heading); font-size: 32px; line-height: 1.15; margin: 0 0 8px; }
  h2 { font-family: var(--dt-font-heading); font-size: 20px; line-height: 1.2; margin: 0 0 8px; }
  .eyebrow { font-size: 14px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; color: var(--dt-emphasis); margin: 0 0 6px; }
  .soft { color: var(--dt-text-soft); }
  .emphasis { color: var(--dt-emphasis); font-weight: 700; }

  .nav {
    display: flex; align-items: center; gap: 16px; padding: 10px 16px; background: var(--dt-surface-raised);
    border: 1px solid var(--dt-border); border-radius: var(--dt-radius-large); box-shadow: var(--dt-shadow);
  }
  .logo { font-family: var(--dt-font-heading); font-size: 20px; font-weight: 700; margin-right: auto; }
  .links { display: flex; gap: 16px; }
  .links a { color: var(--dt-text); text-decoration: none; }
  .links a[aria-current] { text-decoration: underline; }

  button {
    font: inherit; font-weight: 600; min-height: 44px; padding: 0 18px; cursor: pointer;
    border: 1px solid transparent; border-radius: var(--dt-radius);
  }
  .primary { background: var(--dt-accent); color: var(--dt-on-accent); }
  .primary:hover { filter: brightness(0.9); }
  .secondary { background: transparent; color: var(--dt-text); border-color: var(--dt-border); }
  .secondary:hover { background: var(--dt-surface-raised); }
  .quiet { background: transparent; color: var(--dt-link); text-decoration: underline; padding: 0 8px; }
  .danger { background: transparent; color: var(--dt-danger); border-color: var(--dt-danger); }
  button:disabled {
    cursor: not-allowed; background: var(--dt-surface-raised); color: var(--dt-text-soft);
    border: 1px dashed var(--dt-border); filter: none;
  }
  .row { display: flex; flex-wrap: wrap; gap: 12px; align-items: center; }

  .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; align-items: start; }
  .card {
    background: var(--dt-surface-raised); border: 1px solid var(--dt-border);
    border-radius: var(--dt-radius-large); box-shadow: var(--dt-shadow); padding: 16px;
  }

  label { display: block; font-weight: 600; margin-bottom: 4px; }
  .field { margin-bottom: 12px; }
  input[type="text"], textarea, select {
    font: inherit; width: 100%; min-height: 44px; padding: 8px 12px; color: var(--dt-text);
    background: var(--dt-surface-raised); border: 1px solid var(--dt-border); border-radius: var(--dt-radius);
  }
  ::placeholder { color: var(--dt-placeholder); opacity: 1; }
  input[type="checkbox"], input[type="radio"] { width: 18px; height: 18px; accent-color: var(--dt-accent); margin-right: 8px; }
  .choice { display: flex; align-items: center; font-weight: 400; margin-bottom: 6px; }
  .error-text { color: var(--dt-danger); font-size: 14px; margin: 4px 0 0; }

  .tags { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 8px; }
  .tag { padding: 2px 10px; font-size: 14px; font-weight: 700; background: var(--dt-text); color: var(--dt-surface); border-radius: var(--dt-radius); }
  .tag.quiet-tag { background: transparent; color: var(--dt-text); border: 1px dashed var(--dt-text); }
  .tag.accent-tag { background: var(--dt-accent); color: var(--dt-on-accent); }

  .alert {
    background: var(--dt-danger-bg); color: var(--dt-on-danger-bg); border: 1px solid var(--dt-danger);
    border-radius: var(--dt-radius); padding: 12px 16px;
  }
  .inverse { background: var(--dt-inverse); color: var(--dt-on-inverse); border-radius: var(--dt-radius-large); padding: 16px; }
  .inverse a { color: var(--dt-on-inverse); }
  .inverse h2 { color: var(--dt-on-inverse); }

  :focus-visible { outline: 3px solid var(--dt-text); outline-offset: 2px; }
  .inverse :focus-visible { outline-color: var(--dt-on-inverse); }

  @container (max-width: 640px) {
    .grid { grid-template-columns: 1fr; }
    .links { display: none; }
    h1 { font-size: 26px; }
  }
`;

// The sample page. Every colour, corner, font and shadow comes from a `--dt-*` variable in the stylesheet above.
function Preview() {
  // Nothing in the preview goes anywhere: stop links and the form from navigating or reloading the page.
  const stopLinks = (event: MouseEvent) => {
    if ((event.target as HTMLElement).closest("a")) event.preventDefault();
  };
  const stopSubmit = (event: FormEvent) => event.preventDefault();

  return (
    <div className="frame" onClick={stopLinks}>
      <nav className="nav" aria-label="Sample navigation">
        <span className="logo">Brand</span>
        <span className="links">
          <a href="#search">Search</a>
          <a href="#jobs" aria-current="page">
            Jobs
          </a>
          <a href="#watchlist">Watchlist</a>
        </span>
        <button type="button" className="primary">
          Sign up
        </button>
      </nav>

      <section>
        <p className="eyebrow">Eyebrow label</p>
        <h1>A heading in the heading font</h1>
        <p>
          Body text in the body font, with a <a href="#link">link</a>, a <mark>highlighted phrase</mark> and some{" "}
          <span className="emphasis">small coloured text</span>. <span className="soft">Secondary text looks like this.</span>
        </p>
        <div className="row">
          <button type="button" className="primary">
            Main action
          </button>
          <button type="button" className="secondary">
            Second action
          </button>
          <button type="button" className="quiet">
            Quiet action
          </button>
          <button type="button" className="danger">
            Delete
          </button>
          <button type="button" disabled>
            Disabled
          </button>
        </div>
      </section>

      <section className="grid">
        <div className="card">
          <h2>A card</h2>
          <p className="soft">Cards group related content on a raised surface, with a border, a corner radius and a shadow.</p>
          <div className="tags">
            <span className="tag">Tag</span>
            <span className="tag quiet-tag">Quiet tag</span>
            <span className="tag accent-tag">Accent tag</span>
          </div>
        </div>
        <form className="card" onSubmit={stopSubmit} aria-label="Sample form">
          <h2>A form</h2>
          <div className="field">
            <label htmlFor="dt-name">Name</label>
            <input id="dt-name" type="text" placeholder="Placeholder text" />
          </div>
          <div className="field">
            <label htmlFor="dt-role">Role</label>
            <select id="dt-role" defaultValue="b">
              <option value="a">Designer</option>
              <option value="b">Engineer</option>
            </select>
          </div>
          <div className="field">
            <label htmlFor="dt-email">Email</label>
            <input id="dt-email" type="text" defaultValue="not an email" aria-invalid="true" aria-describedby="dt-email-error" />
            <p className="error-text" id="dt-email-error">
              Enter an email address like name@example.com.
            </p>
          </div>
          <label className="choice">
            <input type="checkbox" defaultChecked /> Remember me
          </label>
          <label className="choice">
            <input type="radio" name="dt-plan" defaultChecked /> Free plan
          </label>
          <label className="choice">
            <input type="radio" name="dt-plan" /> Paid plan
          </label>
          <button type="submit" className="primary">
            Save
          </button>
        </form>
      </section>

      <div className="alert" role="note">
        <strong>Something went wrong.</strong> This is how an error box reads.
      </div>

      <section className="inverse">
        <h2>A dark section</h2>
        <p>
          Text on the dark colour, with <a href="#dark-link">a link</a> that must stay readable.
        </p>
      </section>
    </div>
  );
}

export default function DesignStage({ vars, width }: { vars: Record<string, string>; width: StageWidth }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLElement | null>(null);
  const [mount, setMount] = useState<HTMLElement | null>(null);

  // A shadow root can only be attached to a real element, after it exists, so this runs in an effect. (Attaching
  // twice throws, hence the `shadowRoot ??`: React Strict Mode runs effects twice in development.)
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const root = host.shadowRoot ?? host.attachShadow({ mode: "open" });
    root.replaceChildren();
    const style = document.createElement("style");
    style.textContent = STAGE_CSS; // our own constant text, never user input
    const stage = document.createElement("div");
    stage.className = "stage";
    root.append(style, stage);
    stageRef.current = stage;
    setMount(stage);
  }, []);

  // Token values reach the preview ONLY as custom properties set with setProperty.
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    for (const [name, value] of Object.entries(vars)) host.style.setProperty(name, value);
  }, [vars]);

  // The width is set on the DOM element through a ref (React forbids changing the `mount` state value itself).
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const px = STAGE_WIDTHS[width];
    stage.style.width = px === null ? "100%" : `${px}px`;
    stage.style.maxWidth = "100%";
  }, [mount, width]);

  return (
    <div ref={hostRef} role="region" aria-label="Preview of the design system">
      {/* React draws the sample INTO the shadow root's wrapper through a portal. */}
      {mount ? createPortal(<Preview />, mount) : null}
    </div>
  );
}
