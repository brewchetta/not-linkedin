// Motion and microinteraction tools (a Resource): design animations for ads and interfaces with live previews, then
// hand them to developers as CSS, a JSON spec, Web Animations or GSAP code, SwiftUI or Jetpack Compose.
//
// FOR COMPANIES ONLY (the owner's rule, Dec 22 2026; the mirror image of the people-only Pitch deck designer). A person's
// account sees a short explanation instead of the tool, and the Resources index hides the card from people (`audience`
// in src/lib/resources.ts). This page check IS the whole lock: the tool runs entirely in the browser, has no Server
// Action, stores nothing and calls nothing outside, so there is no other door to guard (and no private data behind it).
//
// The page is a thin Server Component: the interactive tool is the MotionTools client component, and all of its rules
// live in `src/lib/` (motion-spec.ts, easing.ts, motion-safety.ts, the motion-export*.ts exporters; all unit tested).
// The page reads the account's saved brand kits on the server (`loadSavedKits`, limited to the owner by row level
// security) so the ad preview can use their colours and fonts; nothing is written back.
//
// Signed-out visitors never get here: `src/proxy.ts` redirects every page except login to /login.
import Link from "next/link";
import { redirect } from "next/navigation";
import MotionTools from "../../_components/MotionTools";
import { createClient } from "@/lib/supabase/server";
import { loadSavedKits } from "@/lib/saved-kits";
import { Breadcrumb } from "../../_components/Breadcrumb";

export const metadata = { title: "Motion tools" };

export default async function MotionToolsPage() {
  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) redirect("/login");
  // Only a company may use this tool: anything but exactly "company" (a person, a missing row) gets the explanation.
  const { data: account } = await supabase.from("accounts").select("account_type").eq("id", auth.user.id).maybeSingle();
  const breadcrumb = <Breadcrumb className="eyebrow mb-4 mt-0 text-muted" items={[{ label: "Resources", href: "/resources" }, { label: "Motion tools" }]} />;
  if (account?.account_type !== "company") {
    return (
      <div className="motion-tools">
        {breadcrumb}
        <h1>Motion tools</h1>
        <p>This tool is for companies. Personal accounts can&apos;t use it.</p>
      </div>
    );
  }

  const savedKits = await loadSavedKits();
  return (
    // `.motion-tools` (globals.css) gives this page, and only this page, sans-serif text at 16px, like the other tools.
    <div className="motion-tools">
      {breadcrumb}
      <h1>Motion tools</h1>
      <p>
        Design the motion for an ad or a piece of interface. Animate each part with its own timing, curve and keyframes, watch it play at phone, tablet
        and desktop sizes, check it against accessibility rules, then hand it to your developers as CSS, a JSON spec, JavaScript, SwiftUI or Jetpack
        Compose.
      </p>
      <p role="note" className="alert-notice md:hidden">
        This tool works best on a tablet or a larger screen. You can use it on a phone, but there is more to scroll through.
      </p>
      <ul className="grid max-w-6xl gap-3">
        <li>
          Everything happens in your browser. Nothing you make here is uploaded or saved: copy or download the code before you leave.
        </li>
        <li>
          Pictures you add to the ad preview stay in your browser too. Your brand kit&apos;s colours and fonts come from your{" "}
          <Link href="/resources/brand-kit">saved kits</Link>.
        </li>
        <li>
          If your device is set to reduce motion, the preview starts in the reduced version and nothing plays until you press Play.
        </li>
      </ul>
      <MotionTools savedKits={savedKits} />
    </div>
  );
}
