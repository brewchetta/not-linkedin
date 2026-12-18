"use client";
/*
  The hamburger button and its full-screen menu for the top navigation bar (phones and small tablets).
  The button is fixed in the top right corner; the menu fills the screen with a colour and centres the links.

  Why a Client Component? Opening and closing needs state, a keyboard handler and the current page,
  none of which exist on the server. The CONTENT of the panel (the links, "My profile", the Clock out
  barcode form with its signOut Server Action) is still built by the Server Component SiteNav and
  handed in as `children`. React lets a Client Component receive server-rendered children, so the
  Server Action and the avatar lookup stay on the server and only this small toggle ships to the browser.

  Below the `lg` breakpoint (1024px) the CSS hides the full link row and shows this instead; at lg and
  wider this whole component is hidden (see `.site-menu` in globals.css). Hiding is only about layout:
  every page and Server Action still checks who is signed in.

  Accessibility: the button is a real <button> with `aria-expanded` and `aria-controls`, Escape closes the
  panel and gives focus back to the button, and the icon is hidden from screen readers because the
  button's `aria-label` is its name.
*/
import { useId, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { usePathname } from "next/navigation";

export default function NavMenu({ children }: { children: ReactNode }) {
  const pathname = usePathname() ?? "";
  // We remember WHICH PAGE the menu was opened on, instead of a plain true/false. The menu counts as
  // open only while the visitor is still on that page, so following a link (which changes the page)
  // closes it with no effect hook and no extra render.
  const [openedOn, setOpenedOn] = useState<string | null>(null);
  const open = openedOn === pathname;
  const panelId = useId();
  const buttonRef = useRef<HTMLButtonElement>(null);

  function close() {
    setOpenedOn(null);
  }

  // Escape closes the panel and returns focus to the button, so keyboard users are not left behind.
  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape" && open) {
      close();
      buttonRef.current?.focus();
    }
  }

  // Choosing the link for the page you are already on does not change `pathname`, so close on any
  // click that lands on a link. (The Clock out button submits a form, which signs out and redirects.)
  function onPanelClick(event: MouseEvent<HTMLDivElement>) {
    if ((event.target as HTMLElement).closest("a")) close();
  }

  return (
    <div className="site-menu" onKeyDown={onKeyDown}>
      <button
        ref={buttonRef}
        type="button"
        className="site-menu-button"
        aria-expanded={open}
        aria-controls={panelId}
        aria-label={open ? "Close menu" : "Open menu"}
        onClick={() => setOpenedOn(open ? null : pathname)}
      >
        {/* Three bars that turn into an X while open. Drawn with currentColor so the button's own
            colours (white on ink, black on red when hovered) apply on both sides. */}
        <svg aria-hidden="true" width="22" height="22" viewBox="0 0 22 22" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="square">
          {open ? (
            <path d="M4 4 L18 18 M18 4 L4 18" />
          ) : (
            <path d="M3 5 H19 M3 11 H19 M3 17 H19" />
          )}
        </svg>
      </button>
      {/* The panel fills the screen with a colour (see `.site-menu-panel`). Closed, it fades out and the CSS
          sets `visibility: hidden`, and `inert` also keeps it out of the tab order and away from screen
          readers (CSS alone would hide it only after the fade). */}
      <div id={panelId} className="site-menu-panel" data-open={open} inert={!open} onClick={onPanelClick}>
        {children}
      </div>
    </div>
  );
}
