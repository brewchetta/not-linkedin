import { signUp } from "../actions";

export default async function SignupPage({ searchParams }: PageProps<"/signup">) {
  const { error } = await searchParams;
  return (
    <>
      <h1>Sign up</h1>
      {error && <p role="alert">{error}</p>}
      <form action={signUp}>
        <fieldset>
          <legend>I am a…</legend>
          <label>
            <input type="radio" name="account_type" value="person" defaultChecked /> Person
          </label>{" "}
          <label>
            <input type="radio" name="account_type" value="company" /> Company
          </label>
        </fieldset>
        <p>
          <label>
            Name (your name or company name) <input name="display_name" required />
          </label>
        </p>
        <p>
          <label>
            Handle (used in your profile URL){" "}
            <input name="handle" required pattern="[a-zA-Z0-9][a-zA-Z0-9\-]{1,38}" />
          </label>
        </p>
        <p>
          <label>
            Email <input name="email" type="email" required />
          </label>
        </p>
        <p>
          <label>
            Password <input name="password" type="password" minLength={8} required />
          </label>
        </p>
        <button type="submit">Create account</button>
      </form>
      <p>
        Have an account? <a href="/login">Log in</a>
      </p>
    </>
  );
}
