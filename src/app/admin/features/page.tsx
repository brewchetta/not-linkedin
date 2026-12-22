// /admin/features: site-wide feature switches. For now one switch: Barter / Trade CALLS (migration 0054),
// a localhost test that starts OFF and can be turned off again at a moment's notice.
//
// Staff only, in three layers: the admin layout hides this page from everyone else, the Server Action
// (setBarterCalls) checks the staff list again, and the database functions check it a third time inside
// Postgres (`admin_get_site_settings` returns no row to non-staff; `admin_set_barter_calls` refuses them).
//
// Turning calls OFF hangs up every call in progress, so it sits behind ConfirmAction (an "Are you sure?"
// step, WCAG 3.3.4). Turning them ON is a plain button: nothing is lost, and it can be undone at once.
import ConfirmAction from "../../_components/ConfirmAction";
import { createClient } from "@/lib/supabase/server";
import { featureNotice } from "@/lib/barter-call";
import { setBarterCalls } from "../../admin-actions";
import { boardTime, firstParam } from "../../happy-hour/shared";

// Page title for the browser tab and screen readers (WCAG 2.4.2). The root layout's title template adds " | NotLinkedIn".
export const metadata = { title: "Admin: feature switches" };

type Settings = { barter_calls_enabled: boolean; updated_at: string; updated_by_handle: string | null };

export default async function AdminFeaturesPage({ searchParams }: PageProps<"/admin/features">) {
  const query = await searchParams;
  // A fixed code from the address, looked up in our own list: never free text from the URL.
  const notice = featureNotice(firstParam(query.notice));

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("admin_get_site_settings");
  const row = (Array.isArray(data) ? data[0] : data) as Settings | undefined;
  // No row or an error (e.g. an older database without migration 0054): say so, and offer no button.
  const known = !error && !!row && typeof row.barter_calls_enabled === "boolean";
  const on = known && row.barter_calls_enabled;

  return (
    <section aria-labelledby="features-title" className="space-y-6">
      <h2 id="features-title" className="m-0 text-2xl">
        Feature switches
      </h2>
      {notice && (
        <p role="status" className="tag">
          {notice}
        </p>
      )}

      <div className="card space-y-4 p-6">
        <h3 className="m-0 text-xl">Barter / Trade calls</h3>
        <p className="m-0">
          Voice and video calls between people who matched on Barter / Trade. <strong>Localhost test only:</strong> calls go
          straight from browser to browser, so they connect on one computer or local network, and each side can see the
          other&apos;s IP address.
        </p>
        {!known ? (
          <p role="alert" className="alert m-0">
            The switch can&apos;t be read right now (is migration 0054 applied?).
          </p>
        ) : (
          <>
            {/* The state is words and a tag, never colour alone. */}
            <p className="m-0 text-lg">
              Status: <span className={on ? "tag tag-accent" : "tag tag-quiet"}>{on ? "On" : "Off"}</span>
            </p>
            <p className="m-0 text-base text-fg-soft">
              Last changed {boardTime(row.updated_at)}
              {row.updated_by_handle ? ` by ${row.updated_by_handle}` : ""}.
            </p>
            {on ? (
              <ConfirmAction
                action={setBarterCalls}
                label="Turn calls off"
                warning="Every call that is ringing or in progress ends right away, and nobody can start a new one until calls are turned on again."
                confirmLabel="Yes, turn calls off"
              >
                <input type="hidden" name="on" value="false" />
              </ConfirmAction>
            ) : (
              <form action={setBarterCalls}>
                <input type="hidden" name="on" value="true" />
                <button type="submit" className="btn">
                  Turn calls on
                </button>
              </form>
            )}
          </>
        )}
      </div>
    </section>
  );
}
