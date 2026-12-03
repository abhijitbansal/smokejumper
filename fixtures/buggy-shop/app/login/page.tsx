export default function Login() {
  return (
    <>
      <h1>Log in</h1>
      <form method="post" action="/api/login">
        <label htmlFor="email">Email</label>
        <input id="email" name="email" type="email" autoComplete="username" defaultValue="user@example.com" />
        <label htmlFor="password">Password</label>
        <input id="password" name="password" type="password" autoComplete="current-password" defaultValue="test" />
        <button type="submit">Sign in</button>
      </form>
    </>
  );
}
