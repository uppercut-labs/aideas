import { createContext, type ReactNode, useContext, useEffect, useState } from "react";
import { useNavigate } from "react-router";
import { ApiError, api, type Me, SIGNED_OUT_EVENT } from "@/lib/api";

/** The signed-in person's email, for every page behind sign-in. */
const SessionContext = createContext<string | null>(null);

export function useSessionEmail(): string | null {
  return useContext(SessionContext);
}

/**
 * Loads who is signed in (GET /api/me) and sends the browser to /sign-in when the session is
 * gone, now or after any later 401 from the API.
 */
export function SessionProvider({ children }: { children: ReactNode }) {
  const navigate = useNavigate();
  const [email, setEmail] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    api<Me>("GET", "/api/me")
      .then((me) => {
        if (active) {
          setEmail(me.person?.email ?? me.owner.email);
        }
      })
      .catch((error: unknown) => {
        if (active && error instanceof ApiError && error.status === 401) {
          navigate("/sign-in", { replace: true });
        }
      });
    const signedOut = () => navigate("/sign-in", { replace: true });
    window.addEventListener(SIGNED_OUT_EVENT, signedOut);
    return () => {
      active = false;
      window.removeEventListener(SIGNED_OUT_EVENT, signedOut);
    };
  }, [navigate]);

  return <SessionContext value={email}>{children}</SessionContext>;
}
