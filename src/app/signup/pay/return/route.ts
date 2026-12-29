// Where Stripe sends a company back after its hosted Checkout page (success_url in src/lib/signup-fee.ts).
//
// WHY A ROUTE HANDLER (not a page): this address only DOES something (confirm the payment, then redirect); it never
// shows anything. A GET route handler is the plain way to say that.
//
// WHY WE DON'T TRUST THIS ADDRESS: anyone can type /signup/pay/return?session_id=anything. The `session_id` Stripe
// adds is only checked for shape; what we actually confirm is the session id stored in OUR table when this company
// started paying, by asking Stripe directly (checkStoredPayment -> validatePaidSession). So a forged address, or a
// session id from someone else's purchase, can never unlock an account.
import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { checkStoredPayment } from "@/lib/signup-fee-server";
import { PAY_PATH, isTestSessionId } from "@/lib/signup-fee";

export async function GET(request: NextRequest) {
  // The proxy already sends signed-out visitors to /login; this is belt and braces.
  const supabase = await createClient();
  const { data } = await supabase.auth.getUser();
  const to = (path: string) => NextResponse.redirect(new URL(path, request.url));
  if (!data.user) return to("/login");

  // Junk in the address is refused before we spend a Stripe call on it.
  if (!isTestSessionId(request.nextUrl.searchParams.get("session_id"))) return to(`${PAY_PATH}?error=not_confirmed`);

  const check = await checkStoredPayment(data.user.id);
  if (check.kind === "paid") return to("/profile/edit?fee=paid");
  if (check.kind === "unavailable") return to(`${PAY_PATH}?error=unavailable`);
  return to(`${PAY_PATH}?error=not_confirmed`);
}
