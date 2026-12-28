// Reads ONE shared job for the signed-out preview page and its card picture (migration 0067).
//
// Only through get_public_job, the one function open to visitors who aren't signed in: it returns the advert's
// fields (title, description, company name, pay) and the known skill names found in the advert's own text, never
// an id. Kept beside the page because both src/app/jobs/[id]/share/page.tsx and ./image/route.tsx use it (a page
// file may only export what Next.js expects).
import "server-only";
import { cache } from "react";
import { createClient } from "@/lib/supabase/server";
import { isJobId, topSkills } from "@/lib/job-share";
import { payFromRow, type Pay } from "@/lib/job-pay";

// What get_public_job returns (migration 0067).
type PublicJobRow = {
  title: string;
  description: string;
  company_name: string;
  created_at: string;
  pay_min: string | number | null;
  pay_max: string | number | null;
  pay_period: string | null;
  skill_names: string[] | null;
};
export type PublicJob = { title: string; description: string; companyName: string; pay: Pay | null; skills: string[] };

// `cache`: generateMetadata, the page (and, separately, the card picture's route) need the job; this makes it one
// database call per request. 
export const loadPublicJob = cache(async (id: string): Promise<PublicJob | null> => {
  if (!isJobId(id)) return null;
  const supabase = await createClient();
  const { data } = await supabase.rpc("get_public_job", { p_id: id });
  const row = ((data ?? []) as PublicJobRow[])[0];
  if (!row) return null;
  return {
    title: row.title,
    description: row.description,
    companyName: row.company_name,
    pay: payFromRow(row),
    // The posting's top required skills, found by the same matcher the signed-in site uses.
    skills: topSkills({ title: row.title, description: row.description, vocabulary: row.skill_names ?? [] }),
  };
});

