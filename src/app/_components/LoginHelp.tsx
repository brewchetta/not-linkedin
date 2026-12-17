/*
  The "Questions?" block at the bottom of the login page (the front page): a short FAQ and a
  contact-us form.

  THE CONTACT FORM IS A STAND-IN. It is drawn so the page can be designed around it, but it does not
  send anything yet: the button is not a submit button (it does nothing) and a visible note says so, so
  nobody types a message into a form that goes nowhere. When the real feature is built (the "Report a bug"
  / contact flow has its own plan), replace the <ContactStandIn> pieces with a real <form action={...}> that
  calls a Server Action (rate limit, length limits, language screen, security event: see CLAUDE.md).

  The FAQ answers are written from what the site really does (see CLAUDE.md): keep them exactly true, and
  update them when matching, privacy or the company score change.

  It is a Server Component (no "use client"): the questions are native <details> elements, which open and
  close with no JavaScript and work with the keyboard.
*/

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

export default function LoginHelp() {
  return (
    <section aria-labelledby="help-heading" className="my-14 sm:mx-6">
      <p className="eyebrow mb-3 text-emphasis">Questions?</p>
      <h2 id="help-heading" className="section-heading m-0 mb-8 leading-[0.9]">
        Help &amp; contact
      </h2>

      {/* Two cards side by side on large screens, stacked on phones. */}
      <div className="grid items-start gap-6 lg:grid-cols-2">
        {/* ---------- FAQ ---------- */}
        <div className="card p-6 sm:p-8">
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

        {/* ---------- Contact us (stand-in) ---------- */}
        <div className="card p-6 sm:p-8">
          <h3 className="m-0 mb-2 text-xl">Contact us</h3>
          {/* The honest note: this form does not send anything yet. role="note" so it is read with the form. */}
          <p role="note" className="tag-quiet mb-5 mt-0 inline-block px-3 py-2 text-sm">
            Stand-in only: messages are not sent yet.
          </p>
          {/* Not a real <form>: nothing can be submitted. The fields are normal inputs so the layout is
              real, and the button is `type="button"` with aria-disabled so it never does anything. The button is
              level (`transform-none` cancels the worker button's slant) and only as wide as its label. */}
          <div className="space-y-5">
            <label className="eyebrow block" htmlFor="contact-name">
              Your name
              <input id="contact-name" type="text" autoComplete="name" className="mt-2 w-full text-base normal-case tracking-normal" />
            </label>
            <label className="eyebrow block" htmlFor="contact-email">
              Email
              <input id="contact-email" type="email" autoComplete="email" className="mt-2 w-full text-base normal-case tracking-normal" />
            </label>
            <label className="eyebrow block" htmlFor="contact-message">
              Message
              <textarea id="contact-message" rows={5} className="mt-2 w-full text-base normal-case tracking-normal" />
            </label>
            <button type="button" aria-disabled="true" className="btn transform-none" title="The contact form is not connected yet">
              Send message
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}
