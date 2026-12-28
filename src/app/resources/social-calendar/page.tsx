// Social media calendar (a Resource, companies only): upload a trend report PDF, write a short brief, and get a 90-day
// posting plan shaped by the buyer's journey. Edit it on the page and download it as an Excel spreadsheet. NOTHING IS SAVED
// (the page says so): not the PDF, not the brief, not the plan.
//
// The page is a thin Server Component: the form and the editor live in the SocialCalendar client component, the rules in
// `src/lib/social-calendar.ts`, the spreadsheet in `src/lib/xlsx-writer.ts`, and the Claude call in the Server Action
// (`src/app/social-calendar-actions.ts`).
//
// COMPANIES ONLY, like all of Resources (the owner's rule, Dec 23 2026): anyone else sees a short note instead of the tool
// (`mayUseResources`, src/lib/resources-access.ts). The Server Action checks again, because it can be called directly.
import SocialCalendar from "../../_components/SocialCalendar";
import { Breadcrumb } from "../../_components/Breadcrumb";
import ResourcesForCompanies from "../../_components/ResourcesForCompanies";
import { mayUseResources } from "@/lib/resources-access";
import { perAccountBudget } from "@/lib/api-limits";
import { CALENDAR_TEMPORARY_NOTE } from "@/lib/social-calendar";

export const metadata = { title: "Social media calendar" };

// The hourly limit, read from the same place the server enforces it (the id is irrelevant: only the number is used), so this
// note can never say a different number than the limit.
const HOURLY_LIMIT = perAccountBudget.socialCalendarGenerate("-").limit;

export default async function SocialCalendarPage() {
  if (!(await mayUseResources())) return <ResourcesForCompanies title="Social media calendar" />;
  return (
    <div className="social-calendar">
      <Breadcrumb className="eyebrow m-0 text-muted" items={[{ label: "Resources", href: "/resources" }, { label: "Social media calendar" }]} />
      <h1>Social media calendar</h1>
      <p>
        Upload a social media trend report you downloaded (a PDF), tell us about your business, and get a 90-day posting plan.
        The plan follows the buyer&apos;s journey: it starts by getting you noticed, moves on to helping people compare and
        choose, and ends by turning buyers into regulars. Edit any post, then download the plan as a spreadsheet.
      </p>
      {/* Privacy and honesty notes, up front: what we send, what we keep, and that AI can be wrong. */}
      <ul className="grid max-w-6xl gap-3">
        <li>
          <strong>{CALENDAR_TEMPORARY_NOTE}</strong>
        </li>
        <li>
          Your browser reads the trend report itself: the PDF is never uploaded. Only its words, and what you type, are sent to
          Anthropic (the company behind Claude) to write the plan, and we don&apos;t keep a copy. Don&apos;t use anything
          private or confidential.
        </li>
        <li>
          The plan is written by AI and can be wrong. Check every post before you publish it, and make sure it only says
          things that are true about your business.
        </li>
        <li>
          The report must be a PDF of 20 MB or less with selectable text: charts and pictures aren&apos;t read, and a scanned
          report (pictures of pages) can&apos;t be used. For a very long report only the first part is used. You can make up to{" "}
          {HOURLY_LIMIT} plans an hour.
        </li>
      </ul>
      {/* "Today" is read here on the server (UTC) and passed down, so the server-drawn form and the browser agree on the
          suggested start date (a date computed in the browser could differ and make React warn about a mismatch). */}
      <SocialCalendar today={new Date().toISOString().slice(0, 10)} />
    </div>
  );
}
