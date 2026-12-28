/*
  The "Questions?" block at the bottom of the login page (the front page): a short FAQ and a
  contact-us form.

  THE CONTACT FORM IS REAL. It is a plain <form> bound to the `sendContactMessage` Server Action
  (src/app/contact-actions.ts), so it works without JavaScript. The visitor is signed out: the action checks a
  hidden honeypot field and the rate limits, cleans and length-checks the fields (src/lib/contact.ts) and
  stores the message where only staff can read it (admin panel, /admin/contact). Nothing is emailed. The
  action always redirects back here with a fixed code, and the page turns it into the sentence passed in
  as `error` / `notice` (looked up from a fixed list, never free text from the address).

  The FAQ answers are written from what the site really does (see CLAUDE.md): keep them exactly true, and
  update them when matching, privacy or the company score change.

  It is a Server Component (no "use client"): the questions are native <details> elements, which open and
  close with no JavaScript and work with the keyboard.
*/

import { CONTACT_TOPICS, CONTACT_ANCHOR, HONEYPOT_FIELD, MAX_EMAIL_LENGTH, MAX_MESSAGE_LENGTH, MAX_NAME_LENGTH } from "@/lib/contact";
import { sendContactMessage } from "../contact-actions";
import ShowToast from "@/app/_components/ShowToast";

// The questions. Plain text only, so React escapes everything. Keep each answer short.
const FAQ: { q: string; a: string }[] = [
  {
    q: "What is NotLinkedIn?",
    a: "A job network built around the people who do the work: skill-based job matches, anonymous company reviews and a community board called Happy Hour. There is no feed.",
  },
  {
    q: "Are company reviews really anonymous?",
    a: "Yes. A review only says whether the reviewer is a current or former employee, with the date rounded to the month. Individual reviews stay hidden until a company has at least 3 of them, so nobody can be picked out.",
  },
  {
    q: "How are job matches worked out?",
    a: "By comparing the skills on your profile with the skills a job posting asks for. Skills a posting calls required count more than nice-to-have ones. It is a simple comparison, not a prediction of whether you will get the job.",
  },
  {
    q: "Who can see whether I am looking for a job?",
    a: "Only you. That setting is private. Companies find you in their candidate matches only if you opt in with a separate checkbox, which is off until you turn it on.",
  },
  {
    q: "What goes into a company's score?",
    a: "Anonymous employee reviews count the most, then the tone of recent news headlines, then the share-price trend for listed companies. It is an experimental summary, not advice.",
  },
  {
    q: "I am a company. Can I join too?",
    a: "Yes. Choose Company when you sign up. Companies can post jobs, see the candidates who opted in to matches, and review the screening interviews of people who apply.",
  },
];

// `error` / `notice` are the ready-made sentences for the result of the last send (or null). The page looks
// them up from the fixed lists in src/lib/contact.ts.
export default function LoginHelp({ error = null, notice = null }: { error?: string | null; notice?: string | null }) {
  return (
    <section aria-labelledby="help-heading" className="my-14 sm:mx-6">
      <p className="eyebrow mb-3 text-emphasis">Questions?</p>
      <h2 id="help-heading" className="section-heading m-0 mb-8 leading-[0.9]">
        Help &amp; contact
      </h2>

      {/* Two cards side by side on large screens, stacked on phones. */}
      <div className="grid items-start gap-6 lg:grid-cols-2">
        {/* ---------- FAQ ---------- (`id="faq"` is the target of the "FAQ" link in the signed-out nav bar, SiteNav.tsx;
            `scroll-mt-6` leaves a little air above the card when the link scrolls to it) */}
        <div id="faq" className="card scroll-mt-6 p-6 sm:p-8">
          <h3 className="m-0 mb-4 text-xl">Frequently asked</h3>
          <div>
            {FAQ.map((item) => (
              // `group` lets the plus/minus sign react to the <details> being open (`group-open:`).
              <details key={item.q} className="group border-b border-line/30 py-1">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-4 py-3 font-heading text-base uppercase leading-snug [&::-webkit-details-marker]:hidden">
                  {item.q}
                  {/* A plus that turns into a minus when open. Decoration: the open state is also
                      announced by the browser, so it is hidden from screen readers. */}
                  <span aria-hidden="true" className="flex-none font-mono text-xl leading-none">
                    <span className="group-open:hidden">+</span>
                    <span className="hidden group-open:inline">−</span>
                  </span>
                </summary>
                <p className="mb-3 mt-0 max-w-[60ch] text-base">{item.a}</p>
              </details>
            ))}
          </div>
        </div>

        {/* ---------- Contact us ---------- */}
        {/* `id` is the anchor the Server Action's redirect ends with (#contact), so after sending the
            visitor lands on the "Thanks!" or the error instead of at the top of the page. `scroll-mt-6`
            keeps the box from touching the top of the window. */}
        <div id={CONTACT_ANCHOR} className="card scroll-mt-6 p-6 sm:p-8">
          <h3 className="m-0 mb-2 text-xl">Contact us</h3>
          <p className="mb-5 mt-0 max-w-[60ch] text-base">
            Send us a question or some feedback. We read every message and answer by email. Your email address is only used to reply.
          </p>

          {/* The result of the last send pops up as a toast (Toaster.tsx). Both are fixed sentences (see the header
              comment); each <ShowToast> then removes its code from the address. */}
          <ShowToast kind="error" text={error} clear={["contact_error"]} />
          <ShowToast kind="notice" text={notice} clear={["contact_notice"]} />

          {/* A real form: plain HTML posting to the Server Action, no JavaScript needed. The `maxLength`s are a
              convenience only; the server checks every limit again (and REFUSES, not cuts, a text that is too long). */}
          <form action={sendContactMessage} className="space-y-5">
            <label className="eyebrow block" htmlFor="contact-name">
              Your name (optional)
              <input id="contact-name" name="name" type="text" autoComplete="name" maxLength={MAX_NAME_LENGTH} className="mt-2 w-full text-base normal-case tracking-normal" />
            </label>
            <label className="eyebrow block" htmlFor="contact-email">
              Email (so we can reply)
              <input id="contact-email" name="email" type="email" required autoComplete="email" maxLength={MAX_EMAIL_LENGTH} className="mt-2 w-full text-base normal-case tracking-normal" />
            </label>
            <label className="eyebrow block" htmlFor="contact-topic">
              What is it about?
              <select id="contact-topic" name="topic" required defaultValue="question" className="mt-2 w-full text-base normal-case tracking-normal">
                {(Object.keys(CONTACT_TOPICS) as (keyof typeof CONTACT_TOPICS)[]).map((topic) => (
                  <option key={topic} value={topic}>{CONTACT_TOPICS[topic]}</option>
                ))}
              </select>
            </label>
            <label className="eyebrow block" htmlFor="contact-message">
              Message
              <textarea id="contact-message" name="message" rows={6} required maxLength={MAX_MESSAGE_LENGTH} className="mt-2 w-full text-base normal-case tracking-normal" />
            </label>

            {/* The honeypot: a field no person sees or fills. It is moved far off-screen (not `display: none`,
                which some robots skip), hidden from screen readers and out of the tab order. A robot that fills in
                every field gives itself away, and the server then stores nothing. */}
            <div aria-hidden="true" className="absolute -left-[9999px] top-auto h-px w-px overflow-hidden">
              <label htmlFor="contact-website">
                Leave this field empty
                <input id="contact-website" name={HONEYPOT_FIELD} type="text" tabIndex={-1} autoComplete="off" />
              </label>
            </div>

            {/* `transform-none` cancels the worker button's slant; the button is only as wide as its label. */}
            <button type="submit" className="btn transform-none">Send message</button>
          </form>
        </div>
      </div>
    </section>
  );
}
