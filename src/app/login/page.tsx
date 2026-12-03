import { signIn } from "../actions";

export default async function LoginPage({ searchParams }: PageProps<"/login">) {
  const { error } = await searchParams;
  return (
    <>
      <h1>Log in</h1>
      {/*
        Welcome blurb. There is no separate home page: the proxy (src/lib/supabase/proxy.ts)
        redirects every signed-out visitor to /login, so this is the first page new people see.
        Putting the welcome message here means it reaches them without changing any routing.
        It's static text, so it needs no data fetching and works fine in a Server Component.
      */}
      <p>
        Welcome to NotLinkedIn, where you can find networking opportunities for multiple
        industries across the world.
      </p>
      {error && <p role="alert">{error}</p>}
      <form action={signIn}>
        <p>
          <label>
            Email <input name="email" type="email" required />
          </label>
        </p>
        <p>
          <label>
            Password <input name="password" type="password" required />
          </label>
        </p>
        <button type="submit">Log in</button>
      </form>
      <p>
        No account? <a href="/signup">Sign up</a>
      </p>
    </>
  );
}
