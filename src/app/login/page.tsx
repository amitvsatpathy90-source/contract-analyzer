"use client";

import { createAuthClient } from "better-auth/react";
import { twoFactorClient } from "better-auth/client/plugins";
import { useRouter } from "next/navigation";
import { useState } from "react";

const authClient = createAuthClient({ plugins: [twoFactorClient()] });

/** Password sign-in followed by the TOTP or backup code step. */
export default function LoginPage() {
  const router = useRouter();
  const [needsCode, setNeedsCode] = useState(false);
  const [message, setMessage] = useState("");

  async function submit(form: FormData) {
    const value = (name: string) => String(form.get(name) ?? "").trim();

    if (needsCode) {
      const code = value("code");
      const { error } = /^\d{6}$/.test(code)
        ? await authClient.twoFactor.verifyTotp({ code })
        : await authClient.twoFactor.verifyBackupCode({ code });
      if (error) return setMessage(error.message ?? "Invalid code.");
      return router.push("/");
    }

    const { data, error } = await authClient.signIn.email({
      email: value("email"),
      password: String(form.get("password") ?? ""),
    });
    if (error) return setMessage(error.message ?? "Sign in failed.");
    if (data && "twoFactorRedirect" in data) return setNeedsCode(true);
    router.push("/setup-mfa");
  }

  return (
    <form action={submit} className="m-auto flex w-80 flex-col gap-3">
      <h1 className="text-xl font-semibold">Sign in</h1>
      {needsCode ? (
        <input key="code" name="code" placeholder="Authenticator or backup code" required className="border p-2" />
      ) : (
        <>
          <input name="email" type="email" placeholder="Email" required className="border p-2" />
          <input name="password" type="password" placeholder="Password" required className="border p-2" />
        </>
      )}
      <button className="border p-2">Continue</button>
      <p role="alert">{message}</p>
    </form>
  );
}
