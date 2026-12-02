import { redirect } from "next/navigation";

export default function Home() {
  // Proxy sends signed-out users to /login; signed-in users land on search.
  redirect("/search");
}
