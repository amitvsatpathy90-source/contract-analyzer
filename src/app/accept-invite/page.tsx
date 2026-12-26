"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

/** Sets the invited user's name and password. */
export default function AcceptInvitePage() {
  const router = useRouter();
  const [message, setMessage] = useState("");

  async function submit(form: FormData) {
    const response = await fetch("/api/invites/accept", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        token: window.location.hash.slice(1),
        name: form.get("name"),
        password: form.get("password"),
      }),
    });

    if (response.ok) return router.push("/login");
    setMessage((await response.json()).error);
  }

  return (
    <form action={submit} className="m-auto flex w-80 flex-col gap-3">
      <h1 className="text-xl font-semibold">Accept invitation</h1>
      <input name="name" placeholder="Full name" required className="border p-2" />
      <input name="password" type="password" minLength={12} placeholder="Password (12+ characters)" required className="border p-2" />
      <button className="border p-2">Create account</button>
      <p role="alert">{message}</p>
    </form>
  );
}
