import { signIn } from "../actions";

export default async function LoginPage({ searchParams }: PageProps<"/login">) {
  const { error } = await searchParams;
  return (
    <>
      <h1>Log in</h1>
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
