"use client";

import { createAuthClient } from "better-auth/react";
import { twoFactorClient } from "better-auth/client/plugins";
import { useRouter } from "next/navigation";
import { useState } from "react";

const authClient = createAuthClient({ plugins: [twoFactorClient()] });

/** Enrols an authenticator app; codes are entered manually, no third-party QR service. */
export default function SetupMfaPage() {
  const router = useRouter();
  const [setup, setSetup] = useState<{ secret: string; backupCodes: string[] } | null>(null);
  const [message, setMessage] = useState("");

  async function submit(form: FormData) {
    if (!setup) {
      const { data, error } = await authClient.twoFactor.enable({ password: String(form.get("password")) });
      if (error || !data || !("totpURI" in data)) return setMessage(error?.message ?? "Setup failed.");
      const secret = new URL(data.totpURI).searchParams.get("secret") ?? "";
      return setSetup({ secret, backupCodes: data.backupCodes });
    }

    const { error } = await authClient.twoFactor.verifyTotp({ code: String(form.get("code")).trim() });
    if (error) return setMessage(error.message ?? "Invalid code.");
    router.push("/");
  }

  return (
    <form action={submit} className="m-auto flex w-96 flex-col gap-3">
      <h1 className="text-xl font-semibold">Set up two-factor authentication</h1>
      {setup ? (
        <>
          <p>Add this time-based key to your authenticator app:</p>
          <code className="break-all">{setup.secret}</code>
          <p>Save these backup codes now; they are not shown again.</p>
          <pre>{setup.backupCodes.join("\n")}</pre>
          <input key="code" name="code" inputMode="numeric" placeholder="6-digit code" required className="border p-2" />
        </>
      ) : (
        <input name="password" type="password" placeholder="Confirm your password" required className="border p-2" />
      )}
      <button className="border p-2">Continue</button>
      <p role="alert">{message}</p>
    </form>
  );
}
