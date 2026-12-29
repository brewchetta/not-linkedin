import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { checkStoredPayment } from "@/lib/signup-fee-server";
import { feeLabel, signupFeeErrorMessage } from "@/lib/signup-fee";
import { startSignupCheckout } from "../../signup-fee-actions";
import { signOut } from "../../actions";
import ShowToast from "../../_components/ShowToast";

// Page title for the browser tab and screen readers (WCAG 2.4.2). The root layout's template adds " | NotLinkedIn".
export const metadata = { title: "Pay the company signup fee" };

// The last step of a COMPANY's sign-up (migration 0068): a one-time fee, paid on Stripe's hosted page.
// Stripe's SANDBOX only: the test card below works, real cards are never charged.
//
// A Server Component: it decides on the server, before anything is shown, whether this account still owes the fee.
// The proxy (src/lib/supabase/proxy.ts) sends an unpaid company here from every other page.
export default async function SignupPayPage({ searchParams }: PageProps<"/signup/pay">) {
  const supabase = await createClient();
  const { data } = await supabase.auth.getUser();
  if (!data.user) redirect("/login");

  // Nothing owed (a person, an exempt company, or already paid)? Then this page has nothing to do.
  const { data: due } = await supabase.rpc("signup_fee_due");
  if (due !== true) redirect("/profile/edit");

  // The company may have paid and closed the tab before Stripe sent it back. If a stored session turns out paid,
  // checkStoredPayment marks the fee paid and we go straight on: nobody is asked to pay twice.
  const check = await checkStoredPayment(data.user.id);
  if (check.kind === "paid") redirect("/profile/edit?fee=paid");

  // `error` is a short code (cancelled, unavailable...) looked up in a fixed table; anything else shows nothing.
  const { error } = await searchParams;
  const fee = feeLabel();

  return (
    <section className="mx-auto max-w-xl py-6">
      <p className="eyebrow mb-4 text-emphasis">Company sign-up / Last step</p>
      <h1 className="mb-8">One last step</h1>

      <div className="card p-8">
        <ShowToast kind="error" text={signupFeeErrorMessage(error)} clear={["error"]} />
        <p className="mt-0 text-lg">
          Company accounts pay a one-time <strong>{fee}</strong> signup fee. Your account is created; it opens as soon as
          the payment goes through.
        </p>
        <p className="text-fg-soft">
          You&apos;ll pay on Stripe&apos;s secure page; NotLinkedIn never sees your card details.
        </p>

        {/* Said plainly, not only by colour: this is Stripe's sandbox, so only Stripe's test cards work. */}
        <div className="alert-notice my-6" role="note">
          <p className="m-0">
            <strong>Sandbox mode:</strong> no real money is charged. Use the test card{" "}
            <span className="font-mono">4242 4242 4242 4242</span>, any future expiry date, any CVC and any postcode.
          </p>
        </div>

        <form action={startSignupCheckout}>
          <button type="submit" className="btn">
            {check.kind === "open" ? `Continue paying ${fee} with Stripe` : `Pay ${fee} with Stripe`}
          </button>
        </form>

        {/* A way out that doesn't involve paying. The account stays waiting; signing in again brings you back here. */}
        <form action={signOut} className="mt-6">
          <button type="submit" className="btn-quiet">
            Not now: sign out
          </button>
        </form>
      </div>
    </section>
  );
}
